"""Durable dialogue inbox and cooperative background processing."""
import asyncio
import hashlib
import logging
import time
import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field, model_validator
from typing import Literal
from sqlalchemy import String, Text, select
from sqlalchemy.orm import Mapped, Session, mapped_column

from .database import Base, SessionLocal, get_db
from .assistant_activity import AssistantActivity, AssistantActivityEvent
from .knowledge_graph import (GraphEvidence, GraphFact, GraphNode, build_provenance, dump_json, load_json, now_iso, record_revision, run_relational_inference)
from .thought_scheduler import ThoughtScheduler
from .logic_engine import explain_formula
from .storage import ASSISTANT_LIBRARY_DIR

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


class CrossSourceReviewSubmission(BaseModel):
    records: list[dict] = Field(default_factory=list, max_length=40)
    source_fact_ids: list[str] = Field(default_factory=list, max_length=300)
    source_channels: list[str] = Field(default_factory=list, max_length=3)
    source_counts: dict[str, int] = Field(default_factory=dict)


def _thought_source_channel(source: dict) -> str | None:
    channel = source.get("channel")
    aliases = {
        "pre-entered-knowledge": "preloaded_knowledge",
        "game-observation": "game_observation",
    }
    if channel is not None:
        channel = aliases.get(channel, channel)
        return channel if channel in {"preloaded_knowledge", "dialogue", "game_observation"} else None
    source_type = str(source.get("source_type") or source.get("type") or "").casefold()
    origin = str(source.get("origin") or "").casefold()
    if source_type in {
        "book", "book-claim", "book_learning",
        "knowledge-base", "ontology", "curated-logical-rule",
    }:
        return "preloaded_knowledge"
    if source_type in {"dialogue-user-claim", "dialogue-evidence"} or origin in {"conversation", "dialogue"}:
        return "dialogue"
    if "game" in source_type or origin in {"game", "game-observation", "game_observation"}:
        return "game_observation"
    return None


@router.get("/thought-process/cross-source-context")
def get_cross_source_thought_context(limit: int = 240, db: Session = Depends(get_db)):
    """Return bounded, source-attributed claims and prior reflections for cross-source review."""
    limit = max(30, min(int(limit), 300))
    facts = db.scalars(select(GraphFact).where(
        GraphFact.valid_to.is_(None)
    ).order_by(GraphFact.recorded_at.desc(), GraphFact.id).limit(1200)).all()
    node_ids = {fact.subject_id for fact in facts}
    for fact in facts:
        value = load_json(fact.value_json, {})
        if isinstance(value, dict) and value.get("object_node_id"):
            node_ids.add(str(value["object_node_id"]))
    nodes = {node.id: node for node in db.scalars(
        select(GraphNode).where(GraphNode.id.in_(node_ids))
    ).all()} if node_ids else {}

    claims = []
    fact_ids = []
    counts = {"preloaded_knowledge": 0, "dialogue": 0, "game_observation": 0}
    for fact in facts:
        source = load_json(fact.source_json, {})
        channel = _thought_source_channel(source)
        if channel is None:
            continue
        subject = nodes.get(fact.subject_id)
        if subject is None:
            continue
        value = load_json(fact.value_json, {})
        object_id = value.get("object_node_id") if isinstance(value, dict) else None
        object_node = nodes.get(str(object_id)) if object_id else None
        object_value = object_node.name if object_node else (
            value.get("value") if isinstance(value, dict) else value
        )
        if object_value is None:
            continue
        claim = {
            "subject": subject.name,
            "predicate": fact.predicate,
            "object": str(object_value)[:300],
            "sentence_index": len(claims),
            "fact_id": fact.id,
            "status": fact.status,
            "source": {
                "channel": channel,
                "source_type": source.get("source_type") or source.get("type"),
                "filename": source.get("filename"),
                "book_id": source.get("book_id"),
                "entry_id": source.get("entry_id"),
                "atomic_fact_id": source.get("atomic_fact_id"),
                "registry": source.get("registry"),
                "rule_type": source.get("rule_type"),
                "chunk_index": source.get("chunk_index"),
                "origin": source.get("origin"),
                "speaker": source.get("speaker"),
                "recorded_at": fact.recorded_at,
                "method": source.get("method"),
                "record_type": source.get("record_type"),
                "source_id": source.get("source_id") or source.get("source_message_id"),
                "world_session_id": source.get("world_session_id"),
                "tile": ({
                    "x": source.get("tile_x"),
                    "y": source.get("tile_y"),
                } if channel == "game_observation" else None),
                "resource_id": source.get("resource_id"),
                "event_id": source.get("event_id"),
                "observation": (value if channel == "game_observation" else None),
                "excerpt": source.get("excerpt") or source.get("text"),
            },
        }
        claims.append(claim)
        fact_ids.append(fact.id)
        counts[channel] += 1
        if len(claims) >= limit:
            break

    previous_thoughts = []
    for path in ASSISTANT_LIBRARY_DIR.glob("*.thoughts.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            records = payload.get("records", []) if isinstance(payload, dict) else []
            book_id = path.name[:-len(".thoughts.json")]
            for record in records[-80:] if isinstance(records, list) else []:
                if not isinstance(record, dict):
                    continue
                previous_thoughts.append({
                    **record,
                    "provenance": record.get("provenance") or {
                        "channel": "pre-entered-knowledge", "source_type": "book",
                        "book_id": book_id,
                    },
                })
        except (OSError, ValueError):
            logger.warning("Skipping unreadable book thought memory: %s", path.name)

    prior_rows = db.scalars(select(ThoughtResult).order_by(
        ThoughtResult.created_at.desc()
    ).limit(20)).all()
    for row in prior_rows:
        result = load_json(row.result_json, {})
        if result.get("task") != "cross-source-thought-review":
            continue
        for record in result.get("records", [])[-20:]:
            if isinstance(record, dict):
                previous_thoughts.append(record)
        if len(previous_thoughts) >= 300:
            break

    previous_thoughts.sort(key=lambda item: str(item.get("recorded_at") or ""))
    return {
        "schema": "knowcraft.cross-source-context.v1",
        "claims": claims,
        "source_fact_ids": fact_ids,
        "source_counts": counts,
        "source_channels": [key for key, count in counts.items() if count],
        "previous_thoughts": previous_thoughts[-300:],
        "limits": {
            "facts_scanned": len(facts),
            "claims_returned": len(claims),
            "claims_limit": limit,
            "external_sources_accessed": False,
            "claim_statuses_preserved": True,
        },
    }


@router.post("/thought-process/cross-source-reviews", status_code=201)
def save_cross_source_thought_review(payload: CrossSourceReviewSubmission,
                                     db: Session = Depends(get_db)):
    """Persist cross-source thought artifacts without promoting them to graph facts."""
    channel_aliases = {
        "pre-entered-knowledge": "preloaded_knowledge",
        "game-observation": "game_observation",
    }
    allowed_channels = {"preloaded_knowledge", "dialogue", "game_observation"}
    channels = sorted({
        channel_aliases.get(channel, channel)
        for channel in payload.source_channels
        if channel_aliases.get(channel, channel) in allowed_channels
    })
    records = []
    for item in payload.records:
        if not isinstance(item, dict):
            continue
        content = " ".join(str(item.get("content") or "").split()).strip()
        if len(content) < 12:
            continue
        records.append({
            "id": str(item.get("id") or "")[:100],
            "method": str(item.get("method") or "")[:60],
            "kind": str(item.get("kind") or "")[:40],
            "status": str(item.get("status") or "")[:40],
            "content": content[:1200],
            "source_indexes": [int(value) for value in item.get("source_indexes", [])
                               if isinstance(value, int) and 0 <= value < 300][:20],
            "dependency_ids": [str(value)[:100] for value in item.get("dependency_ids", [])[:20]],
            "rationale": str(item.get("rationale") or "")[:500],
            "model_signature": str(item.get("model_signature") or "")[:600],
            "model_components": item.get("model_components", [])[:20] if isinstance(item.get("model_components"), list) else [],
            "revision_of": str(item.get("revision_of") or "")[:100],
            "revision_status": str(item.get("revision_status") or "")[:40],
            "new_fact_ids": [str(value)[:100] for value in item.get("new_fact_ids", [])[:20]],
            "counterexample_fact_ids": [str(value)[:100] for value in item.get("counterexample_fact_ids", [])[:20]],
            "inquiry_priority": max(-1.0, min(float(item.get("inquiry_priority", -1.0)), 1.0)),
            "priority_factors": item.get("priority_factors", {}) if isinstance(item.get("priority_factors"), dict) else {},
            "target_channels": [str(value)[:40] for value in item.get("target_channels", [])[:3]],
            "target_fact_ids": [str(value)[:100] for value in item.get("target_fact_ids", [])[:20]],
            "question_type": str(item.get("question_type") or "")[:80],
            "verification_plan": item.get("verification_plan", {}) if isinstance(item.get("verification_plan"), dict) else {},
            "verification_result": item.get("verification_result", {}) if isinstance(item.get("verification_result"), dict) else {},
            "quality_score": float(item.get("quality_score") or 0.0),
            "quality_score_meaning": "traceability_and_structure_not_truth",
            "retained": bool(item.get("retained")),
            "provenance": {
                "channels": channels,
                "source_fact_ids": payload.source_fact_ids[:300],
                "kind": "cross-source-reflection",
            },
            "recorded_at": now_iso(),
        })
    result = {
        "task": "cross-source-thought-review",
        "completed_at": now_iso(),
        "source_channels": channels,
        "source_counts": {
            channel: min(300, sum(
                max(0, min(int(value), 300))
                for key, value in payload.source_counts.items()
                if channel_aliases.get(key, key) == channel
            ))
            for channel in allowed_channels
            if any(channel_aliases.get(key, key) == channel for key in payload.source_counts)
        },
        "source_fact_ids": payload.source_fact_ids[:300],
        "records": records[:40],
        "retained_count": sum(1 for item in records if item["retained"]),
        "policy": {
            "creates_graph_facts": False,
            "changes_fact_status": False,
            "claims_are_proven": False,
            "preserves_source_attribution": True,
        },
    }
    review_id = str(uuid.uuid4())
    db.add(ThoughtResult(
        id=review_id, result_json=dump_json(result),
        created_at=result["completed_at"],
    ))
    db.commit()
    return {
        "id": review_id,
        "task": result["task"], "source_channels": channels,
        "records_saved": len(records), "retained_count": result["retained_count"],
        "completed_at": result["completed_at"],
    }


class DialogueClaim(BaseModel):
    text: str = Field(min_length=1, max_length=420)
    kind: str = Field(min_length=1, max_length=40)
    subject: str = Field(min_length=1, max_length=180)
    predicate: str = Field(min_length=1, max_length=160)
    value: str = Field(min_length=1, max_length=420)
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
    act: Mapped[str | None] = mapped_column(String(100), nullable=True)
    social_rule_id: Mapped[str | None] = mapped_column(String(180), nullable=True)
    social_step_id: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[str] = mapped_column(String(40), index=True, nullable=False)


class DialogueTurnPayload(BaseModel):
    session_id: str = Field(min_length=8, max_length=100)
    turn_id: str = Field(min_length=1, max_length=36)
    role: Literal["user", "assistant"]
    # The browser stores assistant answers up to MAX_ASSISTANT_TEXT (4000),
    # while player messages intentionally remain capped at MAX_TEXT (420).
    text: str = Field(min_length=1, max_length=4000)
    topic: str | None = Field(default=None, max_length=180)
    act: str | None = Field(default=None, max_length=100)
    social_rule_id: str | None = Field(default=None, max_length=180)
    social_step_id: str | None = Field(default=None, max_length=100)

    @model_validator(mode="after")
    def validate_role_text_length(self):
        limit = 420 if self.role == "user" else 4000
        if len(self.text) > limit:
            raise ValueError(f"text for {self.role} turns must not exceed {limit} characters")
        return self


class DialogueSemanticRecord(Base):
    """Full semantic trace attached to a persisted dialogue turn."""
    __tablename__ = "assistant_dialogue_semantic_records"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(100), index=True, nullable=False)
    turn_id: Mapped[str] = mapped_column(String(120), index=True, nullable=False)
    semantic_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(40), nullable=False)


class DialogueSemanticRecordPayload(BaseModel):
    session_id: str = Field(min_length=8, max_length=100)
    turn_id: str = Field(min_length=1, max_length=120)
    semantic_record: dict


class DialogueBehaviorRule(Base):
    """User-authored assistant behavior directives, separate from factual knowledge."""
    __tablename__ = "assistant_dialogue_behavior_rules"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(100), index=True, nullable=False)
    turn_id: Mapped[str] = mapped_column(String(120), index=True, nullable=False)
    rule_json: Mapped[str] = mapped_column(Text, nullable=False)
    created_at: Mapped[str] = mapped_column(String(40), index=True, nullable=False)


class DialogueBehaviorRulePayload(BaseModel):
    session_id: str = Field(min_length=8, max_length=100)
    turn_id: str = Field(min_length=1, max_length=120)
    rule: dict


@router.post("/dialogue-memory/turn", status_code=202)
def store_dialogue_turn(payload: DialogueTurnPayload, db: Session = Depends(get_db)):
    """Persist a dialogue episode without treating it as verified knowledge."""
    existing = db.get(DialogueTurn, payload.turn_id)
    if existing is None:
        db.add(DialogueTurn(
            id=payload.turn_id, session_id=payload.session_id, role=payload.role,
            text=payload.text.strip(), topic=payload.topic,
            act=payload.act if payload.role == "assistant" else None,
            social_rule_id=payload.social_rule_id if payload.role == "assistant" else None,
            social_step_id=payload.social_step_id if payload.role == "assistant" else None,
            created_at=now_iso(),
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
    semantic_rows = db.scalars(
        select(DialogueSemanticRecord).where(DialogueSemanticRecord.session_id == session_id)
        .order_by(DialogueSemanticRecord.created_at.desc(), DialogueSemanticRecord.turn_id.desc())
        .limit(1000)
    ).all()
    return {
        "turns": [{
            "id": row.id, "role": row.role, "text": row.text,
            "topic": row.topic, "act": row.act,
            "social_rule_id": row.social_rule_id, "social_step_id": row.social_step_id,
            "created_at": row.created_at,
        } for row in rows],
        "semantic_records": [{
            "turn_id": row.turn_id,
            "semantic_record": load_json(row.semantic_json, {}),
            "created_at": row.created_at,
            "updated_at": row.updated_at,
        } for row in semantic_rows],
    }


@router.post("/dialogue-memory/semantic", status_code=202)
def store_dialogue_semantic_record(payload: DialogueSemanticRecordPayload,
                                   db: Session = Depends(get_db)):
    """Persist every corrected utterance's complete semantic trace, including partial parses."""
    key = hashlib.sha256(
        (payload.session_id + "\\0" + payload.turn_id).encode("utf-8")
    ).hexdigest()
    stamp = now_iso()
    record = db.get(DialogueSemanticRecord, key)
    serialized = dump_json(payload.semantic_record)
    if record is None:
        db.add(DialogueSemanticRecord(
            id=key, session_id=payload.session_id, turn_id=payload.turn_id,
            semantic_json=serialized, created_at=stamp, updated_at=stamp,
        ))
    else:
        record.semantic_json = serialized
        record.updated_at = stamp
    db.commit()
    return {"stored": True, "duplicate": record is not None, "turn_id": payload.turn_id}


@router.post("/dialogue-memory/behavior-rules", status_code=201)
def store_dialogue_behavior_rule(payload: DialogueBehaviorRulePayload, db: Session = Depends(get_db)):
    """Persist a direct user instruction about assistant behavior, not a verified fact."""
    from fastapi import HTTPException

    rule = payload.rule
    if rule.get("schema") != "knowcraft.behavior-rule" or rule.get("schemaVersion") != 1:
        raise HTTPException(status_code=422, detail="Unsupported behavior rule schema.")
    instruction = str(rule.get("instruction") or "").strip()
    if not instruction or len(instruction) > 2000:
        raise HTTPException(status_code=422, detail="Behavior rule instruction must contain 1–2000 characters.")
    if rule.get("kind") != "assistant-behavior-directive":
        raise HTTPException(status_code=422, detail="Unsupported behavior rule kind.")

    key = hashlib.sha256(
        (payload.session_id + "\\0" + payload.turn_id).encode("utf-8")
    ).hexdigest()
    stamp = now_iso()
    stored_rule = {
        "schema": "knowcraft.behavior-rule",
        "schemaVersion": 1,
        "id": key,
        "kind": "assistant-behavior-directive",
        "status": "active",
        "instruction": instruction,
        "scope": rule.get("scope") if isinstance(rule.get("scope"), dict) else {"type": "assistant-behavior"},
        "effect": rule.get("effect") if isinstance(rule.get("effect"), dict) else {"type": "follow-directive"},
        "semantic": rule.get("semantic") if isinstance(rule.get("semantic"), dict) else {},
        "provenance": {
            "channel": "dialogue",
            "author": "user",
            "turn_id": payload.turn_id,
            "session_id": payload.session_id,
            "record_type": "behavior-rule",
        },
        "created_at": stamp,
    }
    record = db.get(DialogueBehaviorRule, key)
    duplicate = record is not None
    if record is None:
        record = DialogueBehaviorRule(
            id=key, session_id=payload.session_id, turn_id=payload.turn_id,
            rule_json=dump_json(stored_rule), created_at=stamp,
        )
        db.add(record)
        db.commit()
    else:
        stored_rule = load_json(record.rule_json, stored_rule)
    return {"stored": True, "duplicate": duplicate,
            "rule": stored_rule, "created_at": record.created_at}


@router.get("/dialogue-memory/behavior-rules")
def restore_dialogue_behavior_rules(session_id: str, db: Session = Depends(get_db)):
    """Restore behavior directives for the persistent dialogue session."""
    if not 8 <= len(session_id) <= 100:
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail="Invalid dialogue session id.")
    rows = db.scalars(
        select(DialogueBehaviorRule).where(DialogueBehaviorRule.session_id == session_id)
        .order_by(DialogueBehaviorRule.created_at, DialogueBehaviorRule.id).limit(500)
    ).all()
    return {"rules": [load_json(row.rule_json, {}) for row in rows]}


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
    source = build_provenance(
        channel="dialogue", source_id=payload.source_message_id,
        author=payload.source_speaker, recorded_at=now_iso(),
        method="dialogue-evidence-submission", record_type="observation",
        type="dialogue-evidence", origin=payload.source_origin,
        source_key_hash=hashlib.sha256(payload.source_key.encode("utf-8")).hexdigest(),
        source_message_id=payload.source_message_id,
        source_recorded_at=payload.observed_at,
    )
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


def _tracked_background_step(action_type: str, goal: str, step):
    """Persist each bounded server-side thought task and its batch progress."""
    state = {"activity_id": None, "batch_count": 0}

    def run() -> bool:
        if action_type == "dialogue-inbox":
            with SessionLocal() as check_db:
                pending = check_db.scalar(select(DialogueInbox.id).where(DialogueInbox.state == "pending").limit(1))
                recoverable = check_db.scalar(select(AssistantActivity.id).where(
                    AssistantActivity.action_type == action_type,
                    AssistantActivity.initiator == "scheduler",
                    AssistantActivity.status == "running").limit(1))
            if pending is None and recoverable is None:
                return True
        stamp = now_iso()
        if not state["activity_id"]:
            with SessionLocal() as db:
                recovered = db.scalar(
                    select(AssistantActivity).where(
                        AssistantActivity.action_type == action_type,
                        AssistantActivity.initiator == "scheduler",
                        AssistantActivity.status == "running",
                    ).order_by(AssistantActivity.updated_at.desc(), AssistantActivity.started_at.desc()).limit(1)
                )
                if recovered is not None:
                    state["activity_id"] = recovered.id
                    prior_result = load_json(recovered.result_json, {})
                    state["batch_count"] = int(prior_result.get("batch_count") or 0)
                    db.add(AssistantActivityEvent(
                        event_key=str(uuid.uuid4()), activity_id=recovered.id,
                        event_type="resumed-after-server-restart", status="running",
                        payload_json=dump_json({
                            "recovered_at": stamp,
                            "previous_batch_count": state["batch_count"],
                            "action_type": action_type,
                        }),
                        occurred_at=stamp,
                    ))
                    recovered.updated_at = stamp
                    db.commit()
            if not state["activity_id"]:
                activity_id = str(uuid.uuid4())
                with SessionLocal() as db:
                    db.add(AssistantActivity(
                        id=activity_id, action_type=action_type, initiator="scheduler",
                        status="running", goal=goal,
                        context_json=dump_json({"scheduler": "server", "batch_count": 0}),
                        result_json="{}", error_text="",
                        provenance_json=dump_json({"source_type": "scheduled-thought-process"}),
                        started_at=stamp, updated_at=stamp,
                    ))
                    db.add(AssistantActivityEvent(
                        event_key=activity_id + ":started", activity_id=activity_id,
                        event_type="started", status="running",
                        payload_json=dump_json({"goal": goal, "scheduler": "server"}),
                        occurred_at=stamp,
                    ))
                    db.commit()
                state["activity_id"] = activity_id
                state["batch_count"] = 0
        activity_id = state["activity_id"]
        try:
            complete = bool(step())
        except Exception as error:
            failed_at = now_iso()
            with SessionLocal() as db:
                activity = db.get(AssistantActivity, activity_id)
                if activity is not None:
                    activity.status = "failed"
                    activity.error_text = str(error)[:3000]
                    activity.updated_at = failed_at
                    activity.finished_at = failed_at
                    db.add(AssistantActivityEvent(
                        event_key=activity_id + ":failed:" + str(uuid.uuid4()), activity_id=activity_id,
                        event_type="failed", status="failed",
                        payload_json=dump_json({"error": str(error)[:3000]}), occurred_at=failed_at,
                    ))
                    db.commit()
            state["activity_id"] = None
            raise
        state["batch_count"] += 1
        finished_at = now_iso()
        with SessionLocal() as db:
            activity = db.get(AssistantActivity, activity_id)
            if activity is not None:
                activity.status = "completed" if complete else "running"
                activity.updated_at = finished_at
                if complete:
                    activity.finished_at = finished_at
                result_row = db.scalar(select(ThoughtResult).order_by(ThoughtResult.created_at.desc(), ThoughtResult.id.desc()).limit(1))
                result = {"batch_count": state["batch_count"], "step_complete": complete}
                if result_row is not None and result_row.created_at >= stamp:
                    raw_result = load_json(result_row.result_json, {})
                    result["thought_result_id"] = result_row.id
                    result["thought_result_summary"] = {
                        key: raw_result[key] for key in (
                            "task", "state", "claims_received", "new_derivations",
                            "rounds", "completed_at", "automatic_changes"
                        ) if key in raw_result
                    }
                    if isinstance(raw_result.get("summary"), dict):
                        result["thought_result_summary"]["summary"] = raw_result["summary"]
                activity.result_json = dump_json(result)
                db.add(AssistantActivityEvent(
                    event_key=activity_id + ":batch:" + str(state["batch_count"]),
                    activity_id=activity_id,
                    event_type="batch-completed" if complete else "batch-progress",
                    status="completed" if complete else "running",
                    payload_json=dump_json(result), occurred_at=finished_at,
                ))
                db.commit()
        if complete:
            state["activity_id"] = None
            state["batch_count"] = 0
        return complete

    return run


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

            # Materialize the object as a graph node as well. Keeping only a
            # scalar value_json made dialogue assertions searchable but
            # disconnected from graph traversal and relation-based reasoning.
            object_name = str(claim.get("value") or "").strip()
            object_concept_id = claim.get("objectConceptId")
            object_node = db.get(GraphNode, object_concept_id) if object_concept_id else None
            object_node_id = object_node.id if object_node else (
                "dialogue-object:" + hashlib.sha256(object_name.casefold().encode()).hexdigest()
            )
            object_node_created = object_node is None
            if object_node is None:
                object_node = db.get(GraphNode, object_node_id)
            if object_node is None:
                object_node = GraphNode(
                    id=object_node_id, node_type="dialogue_entity", name=object_name,
                    aliases_json="[]",
                    metadata_json=dump_json({
                        "semantic_concept_id": object_concept_id,
                        "origin": "semantic-message"
                    } if object_concept_id else {}),
                    created_at=now_iso(), updated_at=now_iso()
                )
                db.add(object_node)
                db.flush()
            else:
                object_node_id = object_node.id
                object_node_created = False

            fact_id = str(uuid.uuid5(uuid.UUID(item.id), str(index)))
            existing_fact = db.get(GraphFact, fact_id)
            if existing_fact is not None:
                previous_value = load_json(existing_fact.value_json, {})
                if not isinstance(previous_value, dict) or not previous_value.get("object_node_id"):
                    existing_fact.value_json = dump_json({
                        "value": object_name, "object_node_id": object_node_id,
                        "polarity": claim["polarity"]
                    })
                    record_revision(db, "fact", existing_fact.logical_key, "link_dialogue_claim_object",
                                    {"fact_id": fact_id, "object_node_id": object_node_id},
                                    "dialogue")
                claim_results.append({
                    "claim": claim, "action": "already_exists", "fact_id": fact_id,
                    "subject_node_id": node_id, "subject_node_created": node_created,
                    "object_node_id": object_node_id, "object_node_created": object_node_created,
                })
                continue
            fact = GraphFact(id=fact_id, logical_key="dialogue:" + fact_id,
                             subject_id=node_id, predicate=claim["predicate"],
                             value_json=dump_json({
                                 "value": object_name, "object_node_id": object_node_id,
                                 "polarity": claim["polarity"]
                             }),
                             status="unverified", confidence=0.0,
                             source_json=dump_json(build_provenance(
                                  channel="dialogue",
                                  source_id=claim.get("sourceMessageId") or payload["submission_id"],
                                  author=claim.get("sourceSpeaker") or "user",
                                  recorded_at=now_iso(),
                                  method="semantic-core-dialogue-claim-extraction",
                                  record_type="assertion",
                                  type="dialogue-user-claim",
                                  message_id=claim.get("sourceMessageId"),
                                  submission_id=payload["submission_id"],
                                  source_turn=claim.get("sourceTurn"),
                                  source_message_id=claim.get("sourceMessageId"),
                                  speaker=claim.get("sourceSpeaker") or "user",
                                  origin="dialogue",
                                  source_origin=claim.get("sourceOrigin") or "conversation",
                                  source_recorded_at=claim.get("sourceRecordedAt"),
                                  text=claim["text"],
                                  original_text=claim.get("originalText"),
                                  corrected_text=claim.get("correctedText"),
                              )),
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
                "object_node_id": object_node_id, "object_node_created": object_node_created,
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
    scheduler.submit("dialogue-inbox", _tracked_background_step("dialogue-inbox", "Обработать очередь утверждений из диалога.", process_one_claim_batch), priority=100)
    now = time.monotonic()
    with SessionLocal() as db:
        recovering_inference = db.scalar(select(AssistantActivity.id).where(
            AssistantActivity.action_type == "relational-inference",
            AssistantActivity.initiator == "scheduler",
            AssistantActivity.status == "running").limit(1)) is not None
        recovering_maintenance = db.scalar(select(AssistantActivity.id).where(
            AssistantActivity.action_type == "knowledge-graph-maintenance",
            AssistantActivity.initiator == "scheduler",
            AssistantActivity.status == "running").limit(1)) is not None
    next_inference_at = now if recovering_inference else now + 300.0
    next_maintenance_at = now if recovering_maintenance else now + 86400.0
    while True:
        try:
            await asyncio.to_thread(scheduler.tick)
            if "dialogue-inbox" not in scheduler.pending:
                scheduler.submit("dialogue-inbox", _tracked_background_step("dialogue-inbox", "Обработать очередь утверждений из диалога.", process_one_claim_batch), priority=100)
            now = time.monotonic()
            if now >= next_inference_at and "relational-inference" not in scheduler.pending:
                scheduler.submit("relational-inference", _tracked_background_step("relational-inference", "Выполнить ограниченный поиск логических следствий в графе знаний.", process_relational_inference_batch), priority=-1)
                next_inference_at = now + 300.0
            if now >= next_maintenance_at and "knowledge-graph-maintenance" not in scheduler.pending:
                scheduler.submit("knowledge-graph-maintenance", _tracked_background_step("knowledge-graph-maintenance", "Проверить целостность и качество графа знаний.", process_graph_maintenance_batch), priority=-2)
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
