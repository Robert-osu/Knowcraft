"""Persistent book library and incremental reading API for the assistant."""
from __future__ import annotations
from html.parser import HTMLParser
import hashlib, json, re, uuid, zipfile
from pathlib import Path
from datetime import datetime, timezone
from xml.etree import ElementTree
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field
from .storage import ASSISTANT_LIBRARY_DIR

router = APIRouter(prefix="/api/assistant/library", tags=["assistant-library"])
MAX_BOOK_BYTES = 80 * 1024 * 1024
CHUNK_CHARS = 6000
ALLOWED_EXTENSIONS = {".epub", ".pdf", ".txt"}

class ReadingProgress(BaseModel):
    cursor: int = Field(ge=0)
    notes: list[str] = Field(default_factory=list, max_length=100)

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
            "reading_cursor", "chunk_count", "status", "notes")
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

@router.delete("/books/{book_id}")
def delete_book(book_id: str):
    data = read_metadata(book_id)
    (ASSISTANT_LIBRARY_DIR / data["stored_filename"]).unlink(missing_ok=True)
    metadata_path(book_id).unlink(missing_ok=True)
    return {"deleted": book_id}
    return {"deleted": book_id}
