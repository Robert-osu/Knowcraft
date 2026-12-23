"""Durable dialogue inbox and cooperative background processing."""
import asyncio
import hashlib
import logging
import time
import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from typing import Literal
from sqlalchemy import String, Text, select
from sqlalchemy.orm import Mapped, Session, mapped_column

from .database import Base, SessionLocal, get_db
from .knowledge_graph import (GraphEvidence, GraphFact, GraphNode, dump_json, load_json, now_iso, record_revision, run_relational_inference)
from .thought_scheduler import ThoughtScheduler
from .logic_engine import explain_formula

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/assistant", tags=["assistant"])


class ThoughtResult(Base):
    __tablename__ = "assistant_thought_results"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    result_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), index=True, nullable=False)


class DialogueInbox(Base):
    __tablename__ = "assistant_dialogue_inbox"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    state: Mapped[str] = mapped_column(String(20), index=True, default="pending")
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    processed_at: Mapped[str | None] = mapped_column(String(40), nullable=True)


class DialogueClaim(BaseModel):
    text: str = Field(min_length=1, max_length=420)
    kind: str = Field(min_length=1, max_length=40)
    subject: str = Field(min_length=1, max_length=180)
    predicate: str = Field(min_length=1, max_length=160)
    value: str = Field(max_length=420)
    polarity: str = Field(default="positive", pattern="^(positive|negative)$")
    temporalScope: str = Field(default="unspecified", max_length=80)
    sourceTurn: int | None = None
    references: list[dict] = Field(default_factory=list, max_length=8)
    semanticClaimId: str | None = Field(default=None, max_length=120)
    speechAct: str | None = Field(default=None, pattern="^(assertion|hypothesis)$")
    subjectConceptId: str | None = Field(default=None, max_length=180)
    objectConceptId: str | None = Field(default=None, max_length=180)
    sourceMessageId: str | None = Field(default=None, max_length=120)
    sourceSpeaker: str | None = Field(default=None, max_length=40)
    sourceOrigin: str | None = Field(default=None, max_length=80)
    sourceRecordedAt: str | None = Field(default=None, max_length=40)
    originalText: str | None = Field(default=None, max_length=420)
    correctedText: str | None = Field(default=None, max_length=420)


class DialogueSubmission(BaseModel):
    claims: list[DialogueClaim] = Field(min_length=1, max_length=32)
    submission_id: str = Field(min_length=1, max_length=100)


class DialogueEvidenceSubmission(BaseModel):
    fact_id: str = Field(min_length=1, max_length=36)
    stance: Literal["supports", "refutes", "unclear"]
    evidence_text: str = Field(min_length=1, max_length=3000)
    source_key: str = Field(min_length=8, max_length=160)
    source_message_id: str = Field(min_length=1, max_length=120)
    source_speaker: str = Field(min_length=1, max_length=40)
    source_origin: str = Field(default="conversation", min_length=1, max_length=80)
    observed_at: str | None = Field(default=None, max_length=40)


class DialogueEvidenceMatchSubmission(BaseModel):
    subject_concept_id: str = Field(min_length=1, max_length=180)
    object_concept_id: str = Field(min_length=1, max_length=180)
    predicate: str = Field(min_length=1, max_length=160)
    stance: Literal["supports", "refutes", "unclear"]
    evidence_text: str = Field(min_length=1, max_length=3000)
    source_key: str = Field(min_length=8, max_length=160)
    source_message_id: str = Field(min_length=1, max_length=120)
    source_speaker: str = Field(min_length=1, max_length=40)
    source_origin: str = Field(default="conversation", min_length=1, max_length=80)


class DialogueTurn(Base):
    __tablename__ = "assistant_dialogue_turns"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(100), index=True, nullable=False)
    role: Mapped[str] = mapped_column(String(12), nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    topic: Mapped[str | None] = mapped_column(String(180), nullable=True)
    created_at: Mapped[str] = mapped_column(String(40), index=True, nullable=False)


class DialogueTurnPayload(BaseModel):
    session_id: str = Field(min_length=8, max_length=100)
    turn_id: str = Field(min_length=1, max_length=36)
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=420)
    topic: str | None = Field(default=None, max_length=180)


@router.post("/dialogue-memory/turn", status_code=202)
def store_dialogue_turn(payload: DialogueTurnPayload, db: Session = Depends(get_db)):
    """Persist a dialogue episode without treating it as verified knowledge."""
    existing = db.get(DialogueTurn, payload.turn_id)
    if existing is None:
        db.add(DialogueTurn(
            id=payload.turn_id, session_id=payload.session_id, role=payload.role,
            text=payload.text.strip(), topic=payload.topic, created_at=now_iso(),
        ))
        db.flush()
        old_ids = db.scalars(
            select(DialogueTurn.id).where(DialogueTurn.session_id == payload.session_id)
            .order_by(DialogueTurn.created_at.desc(), DialogueTurn.id.desc()).offset(1000)
        ).all()
        if old_ids:
            db.query(DialogueTurn).filter(DialogueTurn.id.in_(old_ids)).delete(synchronize_session=False)
        db.commit()
    return {"stored": True, "duplicate": existing is not None}


@router.get("/dialogue-memory")
def restore_dialogue_memory(
    session_id: str,
    db: Session = Depends(get_db),
):
    """Restore the latest bounded episode history for one browser session."""
    if not 8 <= len(session_id) <= 100:
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail="Invalid dialogue session id.")
    rows = db.scalars(
        select(DialogueTurn).where(DialogueTurn.session_id == session_id)
        .order_by(DialogueTurn.created_at.desc(), DialogueTurn.id.desc()).limit(100)
    ).all()
    rows.reverse()
    return {"turns": [{
        "id": row.id, "role": row.role, "text": row.text,
        "topic": row.topic, "created_at": row.created_at,
    } for row in rows]}


@router.post("/dialogue-claims", status_code=202)
def enqueue_claims(payload: DialogueSubmission, db: Session = Depends(get_db)):
    # A retry with the same submission id must not create duplicate evidence.
    key = str(uuid.uuid5(uuid.NAMESPACE_URL, "knowcraft-dialogue:" + payload.submission_id))
    existing = db.get(DialogueInbox, key)
    if existing is None:
        db.add(DialogueInbox(id=key, payload_json=dump_json(payload.model_dump()),
                             state="pending", created_at=now_iso()))
        db.commit()
    return {"id": key, "state": existing.state if existing else "pending"}


@router.get("/thought-results")
def get_thought_results(limit: int = 10, db: Session = Depends(get_db)):
    """Return raw structured results from completed background thought tasks."""
    bounded_limit = max(1, min(int(limit), 50))
    rows = db.scalars(
        select(ThoughtResult).order_by(ThoughtResult.created_at.desc(), ThoughtResult.id.desc())
        .limit(bounded_limit)
    ).all()
    return {"results": [{
        "id": row.id, "created_at": row.created_at,
        "result": load_json(row.result_json, {}),
    } for row in reversed(rows)]}


@router.get("/dialogue-claims/{submission_id}")
def claim_status(submission_id: str, db: Session = Depends(get_db)):
    key = str(uuid.uuid5(uuid.NAMESPACE_URL, "knowcraft-dialogue:" + submission_id))
    item = db.get(DialogueInbox, key)
    if item is None:
        return {"state": "missing"}
    return {"state": item.state, "processed_at": item.processed_at}


@router.post("/dialogue-evidence/match", status_code=202)
def match_and_enqueue_dialogue_evidence(
    payload: DialogueEvidenceMatchSubmission,
    db: Session = Depends(get_db),
):
    """Attach evidence only when the message maps to one exact existing graph fact."""
    from fastapi import HTTPException

    subject = db.get(GraphNode, payload.subject_concept_id)
    target = db.get(GraphNode, payload.object_concept_id)
    if subject is None or target is None:
        return {"stored": False, "reason": "concept_not_in_graph"}

    candidates = db.scalars(select(GraphFact).where(
        GraphFact.subject_id == subject.id,
        GraphFact.predicate == payload.predicate,
        GraphFact.valid_to.is_(None),
    ).order_by(GraphFact.recorded_at.desc()).limit(50)).all()
    exact = []
    for fact in candidates:
        value = load_json(fact.value_json, {})
        if isinstance(value, dict):
            object_id = value.get("object_node_id")
            scalar_value = value.get("value")
        else:
            object_id = None
            scalar_value = value
        if object_id == target.id or (
            isinstance(scalar_value, str)
            and scalar_value.strip().casefold() == target.name.strip().casefold()
        ):
            exact.append(fact)

    # Ambiguous or absent matches must not be guessed.
    unique = {fact.id: fact for fact in exact}
    if len(unique) != 1:
        return {
            "stored": False,
            "reason": "fact_not_found" if not unique else "ambiguous_fact_match",
            "candidate_count": len(unique),
        }

    fact = next(iter(unique.values()))
    result = enqueue_dialogue_evidence(DialogueEvidenceSubmission(
        fact_id=fact.id,
        stance=payload.stance,
        evidence_text=payload.evidence_text,
        source_key=payload.source_key,
        source_message_id=payload.source_message_id,
        source_speaker=payload.source_speaker,
        source_origin=payload.source_origin,
    ), db)
    return {"stored": True, "fact_id": fact.id, **result}


@router.post("/dialogue-evidence", status_code=202)
def _normalized_evidence_text(value: str) -> str:
    import re
    return re.sub(r"\s+", " ", re.sub(r"[^\w]+", " ", value.casefold(), flags=re.UNICODE)).strip()


def _contains_evidence_entity(text: str, candidates: list[str]) -> bool:
    import re
    for candidate in candidates:
        normalized = _normalized_evidence_text(candidate)
        if len(normalized) < 3:
            continue
        pattern = r"(?<!\w)" + re.escape(normalized) + r"(?!\w)"
        if re.search(pattern, text, flags=re.UNICODE):
            return True
    return False


def assess_dialogue_evidence_content(fact: GraphFact, evidence_text: str, db: Session) -> dict:
    """Check whether submitted material contains the fact's subject and object.

    This is a relevance gate only. It does not validate the source, relation,
    stance, sufficiency, or truth of the claim.
    """
    subject = db.get(GraphNode, fact.subject_id)
    value = load_json(fact.value_json, {})
    object_id = value.get("object_node_id") if isinstance(value, dict) else None
    object_node = db.get(GraphNode, object_id) if object_id else None
    object_value = value.get("value") if isinstance(value, dict) else value

    def names(node):
        if node is None:
            return []
        aliases = load_json(node.aliases_json, [])
        return [node.name, *(aliases if isinstance(aliases, list) else [])]

    subject_names = names(subject)
    object_names = names(object_node)
    if not object_names and isinstance(object_value, str):
        object_names = [object_value]
    normalized = _normalized_evidence_text(evidence_text)
    subject_present = _contains_evidence_entity(normalized, subject_names)
    object_present = _contains_evidence_entity(normalized, object_names)
    return {
        "status": "entity_mentions_present" if subject_present and object_present else "insufficient_content",
        "subject_present": subject_present,
        "object_present": object_present,
        "assessment_method": "exact_normalized_entity_mentions",
        "limits": [
            "relation_semantics_not_assessed",
            "stance_correctness_not_assessed",
            "source_authenticity_not_assessed",
            "evidence_sufficiency_not_assessed",
            "temporal_validity_not_assessed",
            "claim_truth_not_established",
        ],
    }


def enqueue_dialogue_evidence(
    payload: DialogueEvidenceSubmission,
    db: Session = Depends(get_db),
):
    """Store explicitly linked conversational evidence as pending, never as accepted."""
    fact = db.get(GraphFact, payload.fact_id)
    if fact is None:
        from fastapi import HTTPException
        raise HTTPException(status_code=404, detail="Факт не найден.")

    # The source key is a pseudonymous continuity key, not a trust score.
    # Repeated statements from the same source stay in one independence group.
    independence_group = "dialogue:" + hashlib.sha256(
        (payload.source_origin + ":" + payload.source_key).encode("utf-8")
    ).hexdigest()
    source = {
        "type": "dialogue-evidence",
        "origin": payload.source_origin,
        "speaker": payload.source_speaker,
        "source_key_hash": hashlib.sha256(payload.source_key.encode("utf-8")).hexdigest(),
        "source_message_id": payload.source_message_id,
    }
    content_check = assess_dialogue_evidence_content(fact, payload.evidence_text, db)
    details = {
        "evidence_text": payload.evidence_text.strip(),
        "collection_method": "same_clause_semantic_relation",
        "content_assessment": content_check["status"],
        "content_check": content_check,
        "assessment_limits": content_check["limits"],
    }

    # Make retries for the same message/fact/stance idempotent.
    existing = db.query(GraphEvidence).filter(
        GraphEvidence.fact_id == payload.fact_id,
        GraphEvidence.stance == payload.stance,
        GraphEvidence.independence_group == independence_group,
    ).all()
    for item in existing:
        previous = load_json(item.details_json, {})
        previous_source = load_json(item.source_json, {})
        if previous_source.get("source_message_id") == payload.source_message_id:
            return {
                "id": item.id, "fact_id": item.fact_id, "stance": item.stance,
                "assessment_status": item.assessment_status,
                "content_assessment": previous.get("content_assessment", "unassessed"),
                "content_check": previous.get("content_check"),
                "duplicate": True,
            }

    evidence = GraphEvidence(
        fact_id=payload.fact_id,
        stance=payload.stance,
        strength=0.0,
        independence_group=independence_group,
        assessment_status="pending",
        source_json=dump_json(source),
        details_json=dump_json(details),
        observed_at=payload.observed_at or now_iso(),
        recorded_at=now_iso(),
    )
    db.add(evidence)
    db.flush()
    record_revision(db, "evidence", evidence.id, "dialogue_submit_pending", {
        "fact_id": payload.fact_id, "stance": payload.stance,
        "independence_group": independence_group, "source": source,
        "details": details, "assessment_status": "pending", "strength": 0.0,
    }, "dialogue_evidence")
    db.commit()
    return {
        "id": evidence.id, "fact_id": evidence.fact_id, "stance": evidence.stance,
        "strength": evidence.strength, "independence_group": evidence.independence_group,
        "assessment_status": evidence.assessment_status,
        "content_assessment": details["content_assessment"],
        "content_check": content_check,
        "duplicate": False,
    }


def process_one_claim_batch() -> bool:
    """Persist claims and the exact structured outcome of this background step."""
    with SessionLocal() as db:
        item = db.scalar(select(DialogueInbox).where(DialogueInbox.state == "pending")
                         .order_by(DialogueInbox.created_at, DialogueInbox.id).limit(1))
        if item is None:
            return True
        payload = load_json(item.payload_json, {})
        claim_results = []
        for index, claim in enumerate(payload["claims"]):
            subject = claim["subject"]
            concept_id = claim.get("subjectConceptId")
            node = db.get(GraphNode, concept_id) if concept_id else None
            node_id = node.id if node else "dialogue-subject:" + hashlib.sha256(subject.casefold().encode()).hexdigest()
            if node is None:
                node = db.get(GraphNode, node_id)
            node_created = node is None
            if node is None:
                node = GraphNode(id=node_id, node_type="dialogue_subject", name=subject,
                                 aliases_json="[]", metadata_json=dump_json({
                                     "semantic_concept_id": concept_id,
                                     "origin": "semantic-message"
                                 } if concept_id else {}),
                                 created_at=now_iso(), updated_at=now_iso())
                db.add(node)
                db.flush()
            fact_id = str(uuid.uuid5(uuid.UUID(item.id), str(index)))
            if db.get(GraphFact, fact_id) is not None:
                claim_results.append({
                    "claim": claim, "action": "already_exists", "fact_id": fact_id,
                    "subject_node_id": node_id, "subject_node_created": node_created,
                })
                continue
            fact = GraphFact(id=fact_id, logical_key="dialogue:" + fact_id,
                             subject_id=node_id, predicate=claim["predicate"],
                             value_json=dump_json({"value": claim["value"], "polarity": claim["polarity"]}),
                             status="unverified", confidence=0.0,
                             source_json=dump_json({"type": "dialogue-user-claim",
                                 "submission_id": payload["submission_id"],
                                 "source_turn": claim.get("sourceTurn"),
                                 "source_message_id": claim.get("sourceMessageId"),
                                 "speaker": claim.get("sourceSpeaker") or "user",
                                 "origin": claim.get("sourceOrigin") or "conversation",
                                 "recorded_at": claim.get("sourceRecordedAt"),
                                 "text": claim["text"],
                                 "original_text": claim.get("originalText"),
                                 "corrected_text": claim.get("correctedText")}),
                             context_json=dump_json({"kind": claim["kind"],
                                 "speech_act": claim.get("speechAct"),
                                 "semantic_claim_id": claim.get("semanticClaimId"),
                                 "subject_concept_id": claim.get("subjectConceptId"),
                                 "object_concept_id": claim.get("objectConceptId"),
                                 "temporal_scope": claim["temporalScope"],
                                 "references": claim["references"]}), recorded_at=now_iso())
            db.add(fact)
            db.flush()
            logical_check = explain_formula(
                {"type": "atom", "fact_id": fact_id},
                resolve_fact=lambda candidate_id: (
                    True if (candidate := db.get(GraphFact, candidate_id)) is not None
                    and candidate.status == "verified" and candidate.valid_to is None
                    else None
                ),
                describe_fact=lambda candidate_id: (
                    {
                        "fact_id": candidate_id,
                        "status": (candidate := db.get(GraphFact, candidate_id)).status,
                        "source": load_json(candidate.source_json, {}),
                    } if (candidate := db.get(GraphFact, candidate_id)) is not None else None
                ),
            )
            record_revision(db, "fact", fact.logical_key, "add_dialogue_claim",
                            {"fact_id": fact_id, "claim": claim, "status": "unverified"}, "dialogue")
            claim_results.append({
                "claim": claim, "action": "created", "fact_id": fact_id,
                "subject_node_id": node_id, "subject_node_created": node_created,
                "fact_status": "unverified", "confidence": 0.0,
                "logical_check": logical_check,
            })
        item.state = "processed"
        item.processed_at = now_iso()
        raw_result = {
            "task": "dialogue-inbox",
            "submission_id": payload.get("submission_id"),
            "inbox_id": item.id,
            "state": item.state,
            "processed_at": item.processed_at,
            "claims_received": len(payload.get("claims", [])),
            "claims": claim_results,
        }
        db.add(ThoughtResult(
            id=str(uuid.uuid4()),
            result_json=dump_json(raw_result),
            created_at=item.processed_at,
        ))
        db.commit()
    return False


def process_relational_inference_batch() -> bool:
    """Run one bounded graph-inference pass and persist its diagnostic result."""
    with SessionLocal() as db:
        result = run_relational_inference(
            db,
            max_rounds=2,
            max_new_derivations=12,
        )
        if result.get("new_derivations"):
            result["task"] = "relational-inference"
            result["completed_at"] = now_iso()
            db.add(ThoughtResult(
                id=str(uuid.uuid4()),
                result_json=dump_json(result),
                created_at=result["completed_at"],
            ))
            db.commit()
    if result.get("new_derivations"):
        logger.info(
            "Relational inference created %s derivations in %s rounds",
            result["new_derivations"], result["rounds"],
        )
    return True


def process_graph_maintenance_batch() -> bool:
    """Run a bounded, report-only graph review; never mutate graph knowledge."""
    from .knowledge_graph_curation import build_curation_report

    with SessionLocal() as db:
        report = build_curation_report(db, limit=500)
        result = {
            "task": "knowledge-graph-maintenance",
            "completed_at": now_iso(),
            "scope": report.get("scope", {}),
            "summary": report.get("summary", {}),
            "candidates": report.get("candidates", {}),
            "policy": report.get("policy", {}),
            "automatic_changes": False,
        }
        db.add(ThoughtResult(
            id=str(uuid.uuid4()),
            result_json=dump_json(result),
            created_at=result["completed_at"],
        ))
        db.commit()
    logger.info("Knowledge graph maintenance completed: %s", result["summary"])
    return True


async def run_thought_scheduler():
    """Single process owner; restart resumes pending inbox entries and periodic work."""
    scheduler = ThoughtScheduler()
    scheduler.submit("dialogue-inbox", process_one_claim_batch, priority=100)
    now = time.monotonic()
    next_inference_at = now + 300.0
    next_maintenance_at = now + 86400.0
    while True:
        try:
            await asyncio.to_thread(scheduler.tick)
            if "dialogue-inbox" not in scheduler.pending:
                scheduler.submit("dialogue-inbox", process_one_claim_batch, priority=100)
            now = time.monotonic()
            if now >= next_inference_at and "relational-inference" not in scheduler.pending:
                scheduler.submit("relational-inference", process_relational_inference_batch, priority=-1)
                next_inference_at = now + 300.0
            if now >= next_maintenance_at and "knowledge-graph-maintenance" not in scheduler.pending:
                scheduler.submit("knowledge-graph-maintenance", process_graph_maintenance_batch, priority=-2)
                next_maintenance_at = now + 86400.0
        except Exception:
            logger.exception("Background thought processing failed; retrying")
        await asyncio.sleep(1)


class DialogueRecallRequest(BaseModel):
    subject: str = Field(min_length=1, max_length=180)
    predicate: str | None = Field(default=None, max_length=160)
    limit: int = Field(default=20, ge=1, le=50)


class DialogueRecallSearchRequest(BaseModel):
    query: str = Field(min_length=2, max_length=420)
    limit: int = Field(default=5, ge=1, le=20)


@router.post("/dialogue-recall/search")
def search_dialogue_claims(payload: DialogueRecallSearchRequest, db: Session = Depends(get_db)):
    """Find earlier conversational assertions as unverified answer candidates."""
    import re

    stop_words = {"это", "что", "как", "где", "когда", "если", "или", "для", "при",
                  "про", "мне", "меня", "моя", "мой", "мое", "ты", "она", "они",
                  "был", "была", "были", "есть", "будет", "будут", "так", "то"}
    terms = {
        token for token in re.findall(r"[a-zа-яё0-9]{3,}", payload.query.casefold())
        if token not in stop_words
    }
    if not terms:
        return {"claims": [], "has_more": False}

    # Search is deliberately bounded. Dialogue claims are candidates, never promoted
    # to verified knowledge by retrieval.
    rows = db.scalars(select(GraphFact).where(
        GraphFact.valid_to.is_(None),
        GraphFact.status == "unverified",
    ).order_by(GraphFact.recorded_at.desc()).limit(1000)).all()
    matches = []
    for fact in rows:
        source = load_json(fact.source_json, {})
        if source.get("type") != "dialogue-user-claim":
            continue
        context = load_json(fact.context_json, {})
        value = load_json(fact.value_json, {})
        searchable = " ".join([
            str(fact.predicate or ""), str(value.get("value", "") if isinstance(value, dict) else value),
            str(source.get("text", "")), str((db.get(GraphNode, fact.subject_id).name if db.get(GraphNode, fact.subject_id) else "")),
        ]).casefold()
        matched = [term for term in terms if term in searchable]
        if not matched:
            continue
        score = len(matched) / max(1, len(terms))
        matches.append((score, fact))
    matches.sort(key=lambda item: (item[0], item[1].recorded_at), reverse=True)
    selected = matches[:payload.limit]
    return {
        "claims": [{
            "id": fact.id, "predicate": fact.predicate,
            "value": load_json(fact.value_json), "status": fact.status,
            "confidence": fact.confidence, "source": load_json(fact.source_json, {}),
            "context": load_json(fact.context_json, {}), "recorded_at": fact.recorded_at,
            "match_score": round(score, 4),
        } for score, fact in selected],
        "has_more": len(matches) > payload.limit,
    }


@router.post("/dialogue-recall")
def recall_dialogue_claims(payload: DialogueRecallRequest, db: Session = Depends(get_db)):
    """Retrieve stored user assertions, not verified knowledge.

    Match the same normalized subject key used by the inbox. Return provenance
    and status so callers cannot mistake an assertion for an established fact.
    """
    subject = payload.subject.strip().casefold()
    node_id = "dialogue-subject:" + hashlib.sha256(subject.encode()).hexdigest()
    query = select(GraphFact).where(
        GraphFact.subject_id == node_id,
        GraphFact.valid_to.is_(None),
    )
    if payload.predicate:
        query = query.where(GraphFact.predicate == payload.predicate)
    rows = db.scalars(query.order_by(GraphFact.recorded_at.desc(), GraphFact.id)
                      .limit(payload.limit + 1)).all()
    return {
        "claims": [{
            "id": fact.id, "subject": payload.subject.strip(),
            "predicate": fact.predicate, "value": load_json(fact.value_json),
            "status": fact.status, "confidence": fact.confidence,
            "source": load_json(fact.source_json, {}),
            "context": load_json(fact.context_json, {}),
            "recorded_at": fact.recorded_at,
        } for fact in rows[:payload.limit]],
        "has_more": len(rows) > payload.limit,
    }
