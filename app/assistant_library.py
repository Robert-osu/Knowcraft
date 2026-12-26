"""Persistent book library and incremental reading API for the assistant."""
from __future__ import annotations
from html.parser import HTMLParser
import hashlib, json, re, uuid, zipfile
from pathlib import Path
from datetime import datetime, timezone
from xml.etree import ElementTree
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from .database import get_db
from .knowledge_graph import GraphEvidence, GraphFact, GraphNode, build_provenance, dump_json, now_iso, record_revision
from .storage import ASSISTANT_LIBRARY_DIR

router = APIRouter(prefix="/api/assistant/library", tags=["assistant-library"])
MAX_BOOK_BYTES = 80 * 1024 * 1024
CHUNK_CHARS = 6000
ALLOWED_EXTENSIONS = {".epub", ".pdf", ".txt"}

class ReadingProgress(BaseModel):
    cursor: int = Field(ge=0)
    notes: list[str] = Field(default_factory=list, max_length=100)


class BookProposition(BaseModel):
    subject: str = Field(min_length=2, max_length=180)
    predicate: str = Field(min_length=2, max_length=120)
    object: str = Field(min_length=2, max_length=180)
    excerpt: str = Field(min_length=8, max_length=420)
    sentence_index: int = Field(ge=0, le=500)
    parser_version: str = Field(default="unknown", max_length=40)



class BookThoughtRecord(BaseModel):
    id: str = Field(min_length=8, max_length=100)
    method: str = Field(min_length=2, max_length=60)
    kind: str = Field(min_length=2, max_length=40)
    status: str = Field(min_length=2, max_length=40)
    content: str = Field(min_length=12, max_length=1200)
    source_indexes: list[int] = Field(default_factory=list, max_length=20)
    dependency_ids: list[str] = Field(default_factory=list, max_length=20)
    rationale: str = Field(default="", max_length=500)
    model_signature: str = Field(default="", max_length=600)
    model_components: list[dict] = Field(default_factory=list, max_length=20)
    revision_of: str = Field(default="", max_length=100)
    revision_status: str = Field(default="", max_length=40)
    new_fact_ids: list[str] = Field(default_factory=list, max_length=20)
    counterexample_fact_ids: list[str] = Field(default_factory=list, max_length=20)
    inquiry_priority: float = Field(default=-1.0, ge=-1.0, le=1.0)
    priority_factors: dict = Field(default_factory=dict)
    target_channels: list[str] = Field(default_factory=list, max_length=3)
    target_fact_ids: list[str] = Field(default_factory=list, max_length=20)
    question_type: str = Field(default="", max_length=80)
    verification_plan: dict = Field(default_factory=dict)
    verification_result: dict = Field(default_factory=dict)


class BookAnalysisSubmission(BaseModel):
    cursor: int = Field(ge=0)
    activity_id: str | None = Field(default=None, max_length=64)
    next_cursor: int = Field(ge=0)
    finished: bool = False
    sentences_seen: int = Field(default=0, ge=0, le=200)
    sentences_parsed: int = Field(default=0, ge=0, le=200)
    propositions: list[BookProposition] = Field(default_factory=list, max_length=64)
    thoughts: list[BookThoughtRecord] = Field(default_factory=list, max_length=100)

class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.skip_depth = 0
    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "svg", "nav"}:
            self.skip_depth += 1
        elif tag in {"p", "div", "br", "h1", "h2", "h3", "li"} and not self.skip_depth:
            self.parts.append("\n")
    def handle_endtag(self, tag):
        if tag in {"script", "style", "svg", "nav"} and self.skip_depth:
            self.skip_depth -= 1
        elif tag in {"p", "div", "h1", "h2", "h3", "li"} and not self.skip_depth:
            self.parts.append("\n")
    def handle_data(self, data):
        if not self.skip_depth:
            self.parts.append(data)

def clean_text(value):
    value = value.replace("\r", "\n").replace("\x00", "")
    value = re.sub(r"[ \t]+", " ", value)
    value = re.sub(r" *\n *", "\n", value)
    return re.sub(r"\n{3,}", "\n\n", value).strip()

def metadata_path(book_id):
    if not re.fullmatch(r"[a-f0-9]{32}", book_id):
        raise HTTPException(status_code=404, detail="Книга не найдена.")
    return ASSISTANT_LIBRARY_DIR / (book_id + ".json")

def read_metadata(book_id):
    try:
        data = json.loads(metadata_path(book_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=404, detail="Книга не найдена.")
    if not isinstance(data, dict) or data.get("id") != book_id:
        raise HTTPException(status_code=404, detail="Книга не найдена.")
    return data

def extract_epub(path):
    with zipfile.ZipFile(path) as archive:
        container = ElementTree.fromstring(archive.read("META-INF/container.xml"))
        rootfile = next((x.attrib.get("full-path") for x in container.iter() if x.tag.endswith("rootfile")), None)
        if not rootfile:
            raise ValueError("В EPUB отсутствует OPF-каталог.")
        opf = ElementTree.fromstring(archive.read(rootfile))
        base = Path(rootfile).parent
        manifest, spine = {}, []
        for item in opf.iter():
            if item.tag.endswith("item") and item.attrib.get("id"):
                manifest[item.attrib["id"]] = item.attrib.get("href", "")
            elif item.tag.endswith("itemref") and item.attrib.get("idref"):
                spine.append(item.attrib["idref"])
        chapters = []
        for item_id in spine:
            href = manifest.get(item_id)
            if not href:
                continue
            parser = TextExtractor()
            parser.feed(archive.read((base / href).as_posix()).decode("utf-8", errors="replace"))
            chapter = clean_text("".join(parser.parts))
            if chapter:
                chapters.append(chapter)
        return "\n\n".join(chapters)

def extract_text(path, extension):
    if extension == ".txt":
        return clean_text(path.read_text(encoding="utf-8-sig", errors="replace"))
    if extension == ".epub":
        return clean_text(extract_epub(path))
    if extension == ".pdf":
        try:
            from pypdf import PdfReader
        except ImportError as error:
            raise HTTPException(status_code=503, detail="Для чтения PDF установи pypdf.") from error
        return clean_text("\n\n".join(page.extract_text() or "" for page in PdfReader(str(path)).pages))
    raise HTTPException(status_code=415, detail="Поддерживаются EPUB, PDF и TXT.")

def make_chunks(text):
    paragraphs = [x.strip() for x in re.split(r"\n\s*\n", text) if x.strip()]
    chunks, current = [], ""
    for paragraph in paragraphs:
        while len(paragraph) > CHUNK_CHARS:
            if current:
                chunks.append(current)
                current = ""
            split_at = paragraph.rfind(" ", 0, CHUNK_CHARS)
            split_at = split_at if split_at > CHUNK_CHARS // 2 else CHUNK_CHARS
            chunks.append(paragraph[:split_at].strip())
            paragraph = paragraph[split_at:].strip()
        candidate = (current + "\n\n" + paragraph).strip()
        if current and len(candidate) > CHUNK_CHARS:
            chunks.append(current)
            current = paragraph
        else:
            current = candidate
    if current:
        chunks.append(current)
    return chunks

def public_book(data):
    keys = ("id", "title", "filename", "format", "size_bytes", "sha256", "uploaded_at",
            "reading_cursor", "chunk_count", "status", "notes", "learning")
    return {key: data.get(key) for key in keys}

def discover_dropped_books():
    """Register supported files copied directly into the persistent library folder."""
    known = set()
    for metadata_file in ASSISTANT_LIBRARY_DIR.glob("*.json"):
        try:
            item = json.loads(metadata_file.read_text(encoding="utf-8"))
            if isinstance(item, dict) and item.get("stored_filename"):
                known.add(item["stored_filename"])
        except (OSError, ValueError):
            continue
    for path in ASSISTANT_LIBRARY_DIR.iterdir():
        if not path.is_file() or path.suffix.lower() not in ALLOWED_EXTENSIONS or path.name in known:
            continue
        book_id = uuid.uuid4().hex
        content_hash = hashlib.sha256(path.read_bytes()).hexdigest()
        metadata = {
            "id": book_id, "title": path.stem, "filename": path.name,
            "stored_filename": path.name, "format": path.suffix.lower()[1:],
            "size_bytes": path.stat().st_size, "sha256": content_hash,
            "uploaded_at": datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(),
            "reading_cursor": 0, "chunk_count": None, "status": "uploaded", "notes": []
        }
        metadata_path(book_id).write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
        known.add(path.name)

@router.post("/books", status_code=201)
async def upload_book(file: UploadFile = File(...)):
    original = Path(file.filename or "book").name
    extension = Path(original).suffix.lower()
    if extension not in ALLOWED_EXTENSIONS:
        raise HTTPException(status_code=415, detail="Поддерживаются EPUB, PDF и TXT.")
    content = await file.read(MAX_BOOK_BYTES + 1)
    if not content:
        raise HTTPException(status_code=422, detail="Файл книги пуст.")
    if len(content) > MAX_BOOK_BYTES:
        raise HTTPException(status_code=413, detail="Размер книги превышает 80 МБ.")
    book_id = uuid.uuid4().hex
    stem = re.sub(r"[^\w.-]+", "_", Path(original).stem, flags=re.UNICODE).strip("._")[:100] or "book"
    stored = book_id + extension
    (ASSISTANT_LIBRARY_DIR / stored).write_bytes(content)
    data = {
        "id": book_id, "title": stem.replace("_", " "), "filename": original,
        "stored_filename": stored, "format": extension[1:], "size_bytes": len(content),
        "sha256": hashlib.sha256(content).hexdigest(),
        "uploaded_at": datetime.now(timezone.utc).isoformat(), "reading_cursor": 0,
        "chunk_count": None, "status": "uploaded", "notes": []
    }
    metadata_path(book_id).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return public_book(data)

@router.get("/books")
def list_books():
    discover_dropped_books()
    books = []
    for path in sorted(ASSISTANT_LIBRARY_DIR.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict) and data.get("id") == path.stem:
                books.append(public_book(data))
        except (OSError, ValueError):
            continue
    return {"books": books, "supported_formats": ["epub", "pdf", "txt"]}

@router.get("/books/{book_id}/next")
def read_next_chunk(book_id: str, cursor: int | None = Query(default=None, ge=0)):
    data = read_metadata(book_id)
    path = ASSISTANT_LIBRARY_DIR / data["stored_filename"]
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Файл книги отсутствует.")
    try:
        chunks = make_chunks(extract_text(path, "." + data["format"]))
    except (OSError, ValueError, zipfile.BadZipFile, KeyError) as error:
        raise HTTPException(status_code=422, detail="Не удалось извлечь текст книги: " + str(error)[:300]) from error
    if not chunks:
        raise HTTPException(status_code=422, detail="В книге не найден извлекаемый текст.")
    index = data.get("reading_cursor", 0) if cursor is None else cursor
    data["chunk_count"] = len(chunks)
    if index >= len(chunks):
        data["status"] = "completed"
        metadata_path(book_id).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"book": public_book(data), "finished": True, "chunk": None, "cursor": index, "chunk_count": len(chunks)}
    data["status"] = "reading"
    metadata_path(book_id).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "book": public_book(data), "finished": False, "chunk": chunks[index],
        "cursor": index, "next_cursor": index + 1, "chunk_count": len(chunks),
        "provenance": {"channel": "pre-entered-knowledge", "source_type": "book",
                       "book_id": book_id, "filename": data["filename"], "chunk_index": index}
    }

@router.put("/books/{book_id}/progress")
def update_progress(book_id: str, payload: ReadingProgress):
    data = read_metadata(book_id)
    data["reading_cursor"] = payload.cursor
    data["notes"] = [str(note).strip()[:1000] for note in payload.notes if str(note).strip()]
    data["status"] = "completed" if data.get("chunk_count") is not None and payload.cursor >= data["chunk_count"] else "reading"
    metadata_path(book_id).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return public_book(data)



@router.get("/books/{book_id}/thoughts")
def list_book_thoughts(book_id: str, limit: int = Query(default=200, ge=1, le=500)):
    read_metadata(book_id)
    path = ASSISTANT_LIBRARY_DIR / (book_id + ".thoughts.json")
    if not path.exists():
        return {"book_id": book_id, "records": [], "total": 0}
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=500, detail="Не удалось прочитать память мыслительного процесса.")
    records = payload.get("records", []) if isinstance(payload, dict) else []
    if not isinstance(records, list):
        raise HTTPException(status_code=500, detail="Повреждена структура памяти мыслительного процесса.")
    return {"book_id": book_id, "records": records[-limit:], "total": len(records)}


@router.post("/books/{book_id}/analysis")
def save_book_analysis(book_id: str, payload: BookAnalysisSubmission, db: Session = Depends(get_db)):
    """Persist parser-grounded book claims as source-attributed knowledge without treating parsing as truth verification."""
    data = read_metadata(book_id)
    if payload.sentences_parsed > payload.sentences_seen:
        raise HTTPException(status_code=422, detail="Число разобранных предложений не может превышать общее число.")
    if any(item.sentence_index >= payload.sentences_seen for item in payload.propositions):
        raise HTTPException(status_code=422, detail="Индекс предложения выходит за пределы обработанного фрагмента.")
    current_cursor = int(data.get("reading_cursor") or 0)
    if payload.cursor < current_cursor:
        return {"duplicate": True, "book": public_book(data), "claims_created": 0}
    if payload.cursor > current_cursor:
        raise HTTPException(status_code=409, detail="Позиция чтения устарела; перечитай текущий фрагмент.")
    if payload.finished:
        if payload.next_cursor < payload.cursor:
            raise HTTPException(status_code=422, detail="Некорректная позиция завершения чтения.")
        data["reading_cursor"] = payload.next_cursor
        data["status"] = "completed"
        learning = data.setdefault("learning", {})
        learning["completed"] = True
        learning["completed_at"] = now_iso()
        metadata_path(book_id).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        return {"duplicate": False, "book": public_book(data), "claims_created": 0, "finished": True}
    if payload.next_cursor != payload.cursor + 1:
        raise HTTPException(status_code=422, detail="Следующий курсор должен указывать на один обработанный фрагмент.")

    filename = str(data.get("filename") or data.get("stored_filename") or book_id)
    title = str(data.get("title") or Path(filename).stem)
    source_base = build_provenance(
        channel="preloaded_knowledge", source_id=book_id, author=None,
        recorded_at=now_iso(), method="semantic-core-gf-rgl-parse",
        record_type="assertion", type="book-text-assertion",
        origin="preloaded_knowledge", source_type="book",
        book_id=book_id, title=title, filename=filename,
        chunk_index=payload.cursor, activity_id=payload.activity_id,
        uploaded_at=data.get("uploaded_at"),
        document_sha256=data.get("sha256"),
        recorded_by="book_learning",
    )
    created = 0
    duplicates = 0
    for index, proposition in enumerate(payload.propositions):
        subject_name = " ".join(proposition.subject.split()).strip()
        predicate = " ".join(proposition.predicate.split()).strip()
        object_name = " ".join(proposition.object.split()).strip()
        if not subject_name or not predicate or not object_name:
            continue

        def ensure_concept(name: str) -> GraphNode:
            node_id = "book-concept:" + hashlib.sha256(name.casefold().encode("utf-8")).hexdigest()
            node = db.get(GraphNode, node_id)
            if node is None:
                timestamp = now_iso()
                node = GraphNode(
                    id=node_id, node_type="concept", name=name,
                    aliases_json="[]",
                    metadata_json=dump_json({
                        "managed_by": "book-learning",
                        "provenance_channel": "pre-entered-knowledge",
                    }),
                    created_at=timestamp, updated_at=timestamp,
                )
                db.add(node)
                db.flush()
                record_revision(db, "node", node_id, "create_book_concept", {
                    "name": name, "node_type": "concept",
                    "provenance_channel": "pre-entered-knowledge",
                }, "book_learning")
            return node

        subject_node = ensure_concept(subject_name)
        object_node = ensure_concept(object_name)
        logical_key = f"book:{book_id}:{payload.cursor}:{proposition.sentence_index}:{index}"
        existing = db.scalar(select(GraphFact).where(
            GraphFact.logical_key == logical_key, GraphFact.valid_to.is_(None)
        ).limit(1))
        if existing is not None:
            duplicates += 1
            continue
        fact_id = str(uuid.uuid5(uuid.NAMESPACE_URL, "knowcraft:" + logical_key))
        source = {
            **source_base,
            "sentence_index": proposition.sentence_index,
            "excerpt": proposition.excerpt,
            "parser": "KnowcraftSemanticCore/GF-RGL",
            "parser_version": proposition.parser_version,
        }
        context = {
            "record_type": "assertion",
            "textual_status": "source_assertion",
            "fictionality": "unknown",
            "analysis_method": "semantic-core-gf-rgl",
            "analysis_status": "parsed_relation_candidate",
            "source_excerpt": proposition.excerpt,
            "dependencies": [],
            "limits": [
                "semantic_parse_is_not_truth_verification",
                "book_content_may_be_fictional_or_speculative",
                "source_origin_must_be_preserved",
            ],
        }
        fact = GraphFact(
            id=fact_id, logical_key=logical_key, subject_id=subject_node.id,
            predicate=predicate,
            value_json=dump_json({
                "object_node_id": object_node.id,
                "value": object_name,
                "polarity": "positive",
            }),
            status="unknown", confidence=0.0,
            source_json=dump_json(source), context_json=dump_json(context),
            recorded_at=now_iso(),
        )
        db.add(fact)
        db.flush()
        evidence = GraphEvidence(
            fact_id=fact_id, stance="supports", strength=0.0,
            independence_group="book:" + book_id,
            assessment_status="pending",
            source_json=dump_json(source),
            details_json=dump_json({
                "excerpt": proposition.excerpt,
                "collection_method": "semantic-core-gf-rgl-parse",
                "verification_note": (
                    "This evidence establishes that the book contains this statement; "
                    "it does not establish that the statement is true."
                ),
            }),
            observed_at=now_iso(), recorded_at=now_iso(),
        )
        db.add(evidence)
        record_revision(db, "fact", logical_key, "add_source_attributed_book_assertion", {
            "fact_id": fact_id, "subject": subject_name, "predicate": predicate,
            "object": object_name, "source": source, "context": context,
            "status": "unknown", "confidence": 0.0,
        }, "book_learning")
        record_revision(db, "evidence", logical_key, "add_pending_book_evidence", {
            "fact_id": fact_id, "source": source, "assessment_status": "pending",
            "note": "Book text is traceable source material, not independent truth verification.",
        }, "book_learning")
        created += 1

    db.commit()

    # Thought artifacts are kept separately from factual graph records. Their quality
    # score measures traceability/structure, never the truth of their content.
    if payload.thoughts:
        allowed_methods = {"interpretation", "decomposition", "association", "critical-thinking",
                           "counterfactual-thinking", "imagination", "synthesis", "reflection",
                           "causal-chain-analysis", "analogy-search", "knowledge-gap-analysis",
                           "relation-scope-review", "cross-source-comparison",
                           "cross-source-association", "source-convergence-analysis",
                           "explanatory-model-building", "counterexample-search",
                           "alternative-explanation-generation", "explanatory-model-revision",
                           "research-question-generation", "inquiry-prioritization",
                           "hypothesis-test-design", "observation-planning",
                           "prediction-outcome-comparison", "hypothesis-revision-planning"}
        allowed_kinds = {"interpretation", "association", "open-question", "hypothesis",
                         "thought-experiment", "synthesis", "inference-candidate", "analogy",
                         "knowledge-gap", "scope-check", "cross-source-comparison",
                         "cross-source-association", "source-convergence", "explanatory-model",
                         "counterexample-candidate", "alternative-explanation",
                         "model-revision", "inquiry-question", "verification-plan",
                         "observation-request", "verification-result", "revision-plan",
                         "awaiting-observation", "matched", "mismatched", "inconclusive", "revision-proposed"}
        thought_path = ASSISTANT_LIBRARY_DIR / (book_id + ".thoughts.json")
        try:
            thought_data = json.loads(thought_path.read_text(encoding="utf-8")) if thought_path.exists() else {
                "book_id": book_id, "schema": "knowcraft.thought-memory.v1", "records": []
            }
        except (OSError, ValueError):
            raise HTTPException(status_code=500, detail="Не удалось прочитать память мыслительного процесса.")
        records = thought_data.get("records") if isinstance(thought_data, dict) else None
        if not isinstance(records, list):
            raise HTTPException(status_code=500, detail="Повреждена структура памяти мыслительного процесса.")
        known_ids = {str(item.get("id")) for item in records if isinstance(item, dict)}
        for thought in payload.thoughts:
            if thought.method not in allowed_methods or thought.kind not in allowed_kinds:
                continue
            if thought.status not in allowed_kinds:
                continue
            if thought.id in known_ids:
                continue
            source_indexes = sorted({int(value) for value in thought.source_indexes
                                     if 0 <= int(value) < payload.sentences_seen})
            if not source_indexes:
                continue
            content = " ".join(thought.content.split()).strip()
            if len(content) < 12:
                continue
            # This is a quality/traceability score, not a confidence or truth score.
            traceability = 0.40 if source_indexes else 0.0
            structure = 0.25 if len(content) >= 40 else 0.12
            method_score = 0.15
            dependency_score = 0.10 if thought.dependency_ids else 0.0
            kind_score = 0.10 if thought.kind in {"interpretation", "synthesis", "association"} else 0.06
            quality_score = round(min(1.0, traceability + structure + method_score
                                      + dependency_score + kind_score), 3)
            records.append({
                "id": thought.id, "method": thought.method, "kind": thought.kind,
                "status": thought.status, "content": content,
                "source_indexes": source_indexes,
                "dependency_ids": thought.dependency_ids,
                "rationale": thought.rationale,
                "model_signature": thought.model_signature,
                "model_components": thought.model_components,
                "revision_of": thought.revision_of,
                "revision_status": thought.revision_status,
                "new_fact_ids": thought.new_fact_ids,
                "counterexample_fact_ids": thought.counterexample_fact_ids,
                "inquiry_priority": thought.inquiry_priority,
                "priority_factors": thought.priority_factors,
                "target_channels": thought.target_channels,
                "target_fact_ids": thought.target_fact_ids,
                "question_type": thought.question_type,
                "verification_plan": thought.verification_plan,
                "verification_result": thought.verification_result,
                "quality_score": quality_score,
                "quality_score_meaning": "traceability_and_structure_not_truth",
                "retained": quality_score >= 0.55,
                "provenance": {**source_base, "sentence_indexes": source_indexes},
                "recorded_at": now_iso(),
            })
            known_ids.add(thought.id)
        thought_data["records"] = records[-5000:]
        thought_data["updated_at"] = now_iso()
        temporary_path = thought_path.with_suffix(".thoughts.tmp")
        temporary_path.write_text(json.dumps(thought_data, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary_path.replace(thought_path)
        learning = data.setdefault("learning", {})
        learning["thoughts_total"] = len(thought_data["records"])
        learning["thoughts_retained"] = sum(1 for item in thought_data["records"] if item.get("retained"))
    learning = data.setdefault("learning", {})
    learning["chunks_processed"] = int(learning.get("chunks_processed") or 0) + 1
    learning["sentences_seen"] = int(learning.get("sentences_seen") or 0) + payload.sentences_seen
    learning["sentences_parsed"] = int(learning.get("sentences_parsed") or 0) + payload.sentences_parsed
    learning["claims_created"] = int(learning.get("claims_created") or 0) + created
    learning["claims_duplicate"] = int(learning.get("claims_duplicate") or 0) + duplicates
    learning["last_processed_at"] = now_iso()
    data["reading_cursor"] = payload.next_cursor
    data["status"] = "reading"
    metadata_path(book_id).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return {
        "duplicate": False, "book": public_book(data), "claims_created": created,
        "claims_duplicate": duplicates, "sentences_seen": payload.sentences_seen,
        "sentences_parsed": payload.sentences_parsed,
    }

@router.delete("/books/{book_id}")
def delete_book(book_id: str):
    data = read_metadata(book_id)
    (ASSISTANT_LIBRARY_DIR / data["stored_filename"]).unlink(missing_ok=True)
    metadata_path(book_id).unlink(missing_ok=True)
    (ASSISTANT_LIBRARY_DIR / (book_id + ".thoughts.json")).unlink(missing_ok=True)
    return {"deleted": book_id}
    return {"deleted": book_id}
