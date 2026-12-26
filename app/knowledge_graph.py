"""Persistent knowledge graph for the Knowcraft assistant.

The graph is stored in the existing SQLite database. Logical facts are updated in place;
GraphRevision keeps an audit trail of changes without temporal fact versioning.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import Float, ForeignKey, Index, Integer, String, Text, UniqueConstraint, event, inspect as sa_inspect, select
from sqlalchemy.orm import Mapped, Session, mapped_column

from .database import Base, get_db
from .storage import PROJECT_ROOT
from .logic_engine import FormulaValidationError, check_entailment, evaluate_formula, explain_formula, match_relation_rule, truth_label, validate_formula
from .knowledge_reliability import EvidenceValidationError, assess_evidence, assess_evidence_quality

router = APIRouter(prefix="/api/knowledge-graph", tags=["knowledge-graph"])
ALLOWED_STATUSES = {"verified", "unverified", "planned", "unknown", "disputed"}


PROVENANCE_CHANNELS = frozenset({"game_observation", "dialogue", "preloaded_knowledge"})
PROVENANCE_RECORD_TYPES = frozenset({"observation", "assertion", "rule", "inference"})


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def build_provenance(
    *, channel: str, source_id: str | None, author: str | None,
    recorded_at: str, method: str | None, record_type: str | None,
    **details: Any,
) -> dict[str, Any]:
    """Create canonical provenance without inventing missing source metadata."""
    if channel not in PROVENANCE_CHANNELS:
        raise ValueError(f"Unsupported provenance channel: {channel!r}")
    if not isinstance(recorded_at, str) or not recorded_at.strip():
        raise ValueError("Provenance recorded_at must be a non-empty timestamp")
    if record_type is not None and record_type not in PROVENANCE_RECORD_TYPES:
        raise ValueError(f"Unsupported provenance record type: {record_type!r}")
    result = {
        "channel": channel,
        "source_id": source_id.strip() if isinstance(source_id, str) and source_id.strip() else None,
        "author": author.strip() if isinstance(author, str) and author.strip() else None,
        "recorded_at": recorded_at,
        "method": method.strip() if isinstance(method, str) and method.strip() else None,
        "record_type": record_type,
    }
    result.update({key: value for key, value in details.items() if value is not None})
    return result


def dump_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def load_json(value: str | None, fallback: Any = None) -> Any:
    if not value:
        return fallback
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return fallback


def provenance_source_key(item: dict[str, Any]) -> tuple[str, str]:
    channel = str(item.get("channel") or "")
    source_id = item.get("sourceId") or item.get("source_id")
    return (channel, str(source_id)) if source_id else (channel, dump_json(item))


def canonical_provenance_channel(value: Any) -> str | None:
    aliases = {
        "pre-entered-knowledge": "preloaded_knowledge",
        "game-observation": "game_observation",
    }
    channel = aliases.get(value, value) if isinstance(value, str) else None
    return channel if channel in PROVENANCE_CHANNELS else None


class GraphNode(Base):
    __tablename__ = "knowledge_graph_nodes"

    id: Mapped[str] = mapped_column(String(180), primary_key=True)
    node_type: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(300), nullable=False, index=True)
    aliases_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    metadata_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    updated_at: Mapped[str] = mapped_column(String(40), nullable=False)


class GraphFact(Base):
    __tablename__ = "knowledge_graph_facts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    logical_key: Mapped[str] = mapped_column(String(240), nullable=False, index=True)
    subject_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_nodes.id"), nullable=False, index=True)
    predicate: Mapped[str] = mapped_column(String(160), nullable=False, index=True)
    value_json: Mapped[str] = mapped_column(Text, nullable=False)
    assertion_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="unverified", index=True)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    source_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    context_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)
    valid_from: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    valid_to: Mapped[str | None] = mapped_column(String(40), nullable=True, index=True)
    supersedes_id: Mapped[str | None] = mapped_column(String(36), nullable=True)


Index("ix_knowledge_graph_fact_current", GraphFact.logical_key, GraphFact.valid_to)


class GraphRelation(Base):
    __tablename__ = "knowledge_graph_relations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    logical_key: Mapped[str] = mapped_column(String(240), nullable=False, index=True)
    source_node_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_nodes.id"), nullable=False, index=True)
    target_node_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_nodes.id"), nullable=False, index=True)
    relation_type: Mapped[str] = mapped_column(String(100), nullable=False, index=True)
    assertion_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="unverified", index=True)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    source_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False)
    valid_from: Mapped[str | None] = mapped_column(String(40), nullable=True)
    valid_to: Mapped[str | None] = mapped_column(String(40), nullable=True)
    supersedes_id: Mapped[str | None] = mapped_column(String(36), nullable=True)




class GraphFormula(Base):
    __tablename__ = "knowledge_graph_formulas"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    logical_key: Mapped[str] = mapped_column(String(240), nullable=False, unique=True, index=True)
    expression_json: Mapped[str] = mapped_column(Text, nullable=False)
    source_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    actor: Mapped[str] = mapped_column(String(120), nullable=False, default="assistant")
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)


class GraphDerivation(Base):
    __tablename__ = "knowledge_graph_derivations"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    derived_fact_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_facts.id"), nullable=False, index=True)
    derived_assertion_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    expression_json: Mapped[str] = mapped_column(Text, nullable=False)
    rule_fact_id: Mapped[str | None] = mapped_column(ForeignKey("knowledge_graph_facts.id"), nullable=True, index=True)
    premise_fact_ids_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]")
    proof_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    active: Mapped[bool] = mapped_column(default=True, nullable=False)
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False)


class GraphDependency(Base):
    __tablename__ = "knowledge_graph_dependencies"
    __table_args__ = (
        UniqueConstraint("derivation_id", "premise_fact_id", name="uq_knowledge_graph_dependency"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    derivation_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_derivations.id"), nullable=False, index=True)
    premise_fact_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_facts.id"), nullable=False, index=True)
    premise_assertion_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)


class GraphRevision(Base):
    __tablename__ = "knowledge_graph_revisions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity_type: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    entity_key: Mapped[str] = mapped_column(String(240), nullable=False, index=True)
    operation: Mapped[str] = mapped_column(String(24), nullable=False)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    actor: Mapped[str] = mapped_column(String(120), nullable=False, default="system")
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)


class GraphArgumentationRevision(Base):
    __tablename__ = "knowledge_graph_argumentation_revisions"
    __table_args__ = (
        UniqueConstraint("thread_id", "revision_number", name="uq_argumentation_thread_revision"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    thread_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    revision_number: Mapped[int] = mapped_column(Integer, nullable=False)
    question: Mapped[str] = mapped_column(Text, nullable=False, default="")
    snapshot_json: Mapped[str] = mapped_column(Text, nullable=False)
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)


class GraphVerificationPrompt(Base):
    __tablename__ = "knowledge_graph_verification_prompts"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    derivation_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_derivations.id"), nullable=False, index=True)
    target_fact_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_facts.id"), nullable=False, index=True)
    question: Mapped[str] = mapped_column(Text, nullable=False)
    rationale: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(String(20), nullable=False, default="pending", index=True)
    created_at: Mapped[str] = mapped_column(String(40), nullable=False)
    asked_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    closed_at: Mapped[str | None] = mapped_column(String(40), nullable=True)


class GraphHumanEvidence(Base):
    __tablename__ = "knowledge_graph_human_evidence"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    prompt_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_verification_prompts.id"), nullable=False, index=True)
    target_fact_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_facts.id"), nullable=False, index=True)
    response_text: Mapped[str] = mapped_column(Text, nullable=False)
    stance: Mapped[str] = mapped_column(String(16), nullable=False, default="unclear")
    respondent_key: Mapped[str | None] = mapped_column(String(160), nullable=True, index=True)
    source_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    status: Mapped[str] = mapped_column(String(24), nullable=False, default="unverified")
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False)


class GraphEvidence(Base):
    __tablename__ = "knowledge_graph_evidence"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))
    fact_id: Mapped[str] = mapped_column(ForeignKey("knowledge_graph_facts.id"), nullable=False, index=True)
    assertion_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    stance: Mapped[str] = mapped_column(String(16), nullable=False)
    strength: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    independence_group: Mapped[str] = mapped_column(String(240), nullable=False, index=True)
    assessment_status: Mapped[str] = mapped_column(String(16), nullable=False, default="pending", index=True)
    source_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    details_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    observed_at: Mapped[str | None] = mapped_column(String(40), nullable=True)
    valid_from: Mapped[str | None] = mapped_column(String(40), nullable=True)
    valid_to: Mapped[str | None] = mapped_column(String(40), nullable=True)
    review_after: Mapped[str | None] = mapped_column(String(40), nullable=True)
    recorded_at: Mapped[str] = mapped_column(String(40), nullable=False, index=True)


@event.listens_for(Session, "before_flush")
def synchronize_assertion_links(session: Session, _flush_context, _instances) -> None:
    """Keep assertion evidence/proof links synchronized with their canonical rows."""
    for record in list(session.new) + list(session.dirty):
        if isinstance(record, GraphEvidence):
            fact_id = record.fact_id
            link_kind = "evidence"
            link_id = record.id
        elif isinstance(record, GraphDerivation):
            fact_id = record.derived_fact_id
            link_kind = "derivation"
            link_id = record.id
        else:
            continue
        if not link_id:
            link_id = str(uuid.uuid4())
            record.id = link_id
        fact = session.get(GraphFact, fact_id)
        if fact is None:
            continue
        assertion = load_json(fact.assertion_json, {}) if fact.assertion_json else assertion_from_fact(fact)
        if link_kind == "evidence":
            evidence_ids = list(assertion.get("evidenceIds") or [])
            if link_id and link_id not in evidence_ids:
                evidence_ids.append(link_id)
            assertion["evidenceIds"] = evidence_ids
        elif not assertion.get("derivationId") and link_id:
            assertion["derivationId"] = link_id
        fact.assertion_json = dump_json(assertion)


@event.listens_for(GraphEvidence, "before_insert")
@event.listens_for(GraphEvidence, "before_update")
def synchronize_evidence_assertion(_mapper, _connection, evidence: GraphEvidence) -> None:
    evidence.assertion_id = evidence.fact_id


@event.listens_for(GraphDerivation, "before_insert")
@event.listens_for(GraphDerivation, "before_update")
def synchronize_derivation_assertion(_mapper, _connection, derivation: GraphDerivation) -> None:
    derivation.derived_assertion_id = derivation.derived_fact_id


@event.listens_for(GraphDependency, "before_insert")
@event.listens_for(GraphDependency, "before_update")
def synchronize_dependency_assertion(_mapper, _connection, dependency: GraphDependency) -> None:
    dependency.premise_assertion_id = dependency.premise_fact_id


class NodeCreate(BaseModel):
    id: str = Field(min_length=1, max_length=180)
    node_type: str = Field(default="concept", min_length=1, max_length=40)
    name: str = Field(min_length=1, max_length=300)
    aliases: list[str] = Field(default_factory=list)
    metadata: dict[str, Any] = Field(default_factory=dict)


class FactCreate(BaseModel):
    logical_key: str = Field(min_length=1, max_length=240)
    subject_id: str = Field(min_length=1, max_length=180)
    predicate: str = Field(min_length=1, max_length=160)
    value: Any
    status: str = "unverified"
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    source: dict[str, Any] = Field(default_factory=dict)
    context: dict[str, Any] = Field(default_factory=dict)
    actor: str = "assistant"


class ExplicitCausalClaimCreate(BaseModel):
    cause_event: str = Field(min_length=2, max_length=300)
    effect_event: str = Field(min_length=2, max_length=300)
    corrected_text: str = Field(min_length=5, max_length=1200)
    turn_id: str | None = Field(default=None, max_length=120)


class GameObservationCreate(BaseModel):
    event_id: str = Field(min_length=8, max_length=120)
    world_session_id: str = Field(min_length=8, max_length=120)
    tile_x: int = Field(ge=-1000000, le=1000000)
    tile_y: int = Field(ge=-1000000, le=1000000)
    resource_id: str = Field(pattern="^(stone-cliff|crystal-cluster)$")
    hit_points_remaining: float = Field(ge=0, le=1000000)
    max_hit_points: float = Field(gt=0, le=1000000)
    damage_dealt: float = Field(ge=0, le=1000000)
    depleted: bool
    observed_at: str | None = Field(default=None, max_length=40)


class EvidenceCreate(BaseModel):
    stance: str = Field(pattern="^(supports|refutes|unclear)$")
    strength: float = Field(default=0.0, ge=0.0, le=1.0)
    independence_group: str = Field(min_length=1, max_length=240)
    source: dict[str, Any] = Field(default_factory=dict)
    details: dict[str, Any] = Field(default_factory=dict)
    observed_at: str | None = None
    valid_from: str | None = None
    valid_to: str | None = None
    review_after: str | None = None


class EvidenceReview(BaseModel):
    assessment_status: str = Field(pattern="^(accepted|rejected|pending)$")
    strength: float | None = Field(default=None, ge=0.0, le=1.0)
    rationale: str = Field(default="", max_length=2000)
    reviewer: str = Field(default="knowledge_review", min_length=1, max_length=120)


class FactVerificationReview(BaseModel):
    reviewer: str = Field(min_length=1, max_length=120)
    rationale: str = Field(min_length=8, max_length=2000)


class RelationCreate(BaseModel):
    logical_key: str = Field(min_length=1, max_length=240)
    source_node_id: str = Field(min_length=1, max_length=180)
    target_node_id: str = Field(min_length=1, max_length=180)
    relation_type: str = Field(min_length=1, max_length=100)
    status: str = "unverified"
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    source: dict[str, Any] = Field(default_factory=dict)
    actor: str = "assistant"




class FormulaCreate(BaseModel):
    logical_key: str = Field(min_length=1, max_length=240)
    expression: dict[str, Any]
    source: dict[str, Any] = Field(default_factory=dict)
    actor: str = "assistant"


class DerivationCreate(BaseModel):
    logical_key: str = Field(min_length=1, max_length=240)
    subject_id: str = Field(min_length=1, max_length=180)
    predicate: str = Field(min_length=1, max_length=160)
    value: Any
    rule_fact_id: str = Field(min_length=1, max_length=36)
    premise_fact_ids: list[str] = Field(min_length=1)
    expression: dict[str, Any]
    source: dict[str, Any] = Field(default_factory=dict)
    verification_question: str | None = Field(default=None, min_length=8, max_length=600)
    verification_rationale: str = Field(default="", max_length=1000)
    actor: str = "assistant"


class RelationalDerivationCreate(BaseModel):
    rule_fact_id: str = Field(min_length=1, max_length=36)
    premise_fact_ids: list[str] = Field(min_length=1, max_length=32)
    bindings: dict[str, Any]
    source: dict[str, Any] = Field(default_factory=dict)
    verification_question: str | None = Field(default=None, min_length=8, max_length=600)
    verification_rationale: str = Field(default="", max_length=1000)
    actor: str = "assistant"


class VerificationPromptCreate(BaseModel):
    derivation_id: str = Field(min_length=1, max_length=36)
    question: str = Field(min_length=8, max_length=600)
    rationale: str = Field(default="", max_length=1000)


class VerificationResponseCreate(BaseModel):
    response_text: str = Field(min_length=1, max_length=3000)
    stance: str = Field(default="unclear", pattern="^(supports|refutes|unclear)$")
    requirement_assessment: dict[str, Any] = Field(default_factory=dict)
    respondent_key: str | None = Field(default=None, max_length=160)


class VerificationPromptClaim(BaseModel):
    relevant_fact_ids: list[str] = Field(min_length=1, max_length=100)


class ArgumentationRevisionCreate(BaseModel):
    thread_id: str = Field(pattern="^[a-f0-9]{16,64}$")
    question: str = Field(default="", max_length=1000)
    snapshot: dict[str, Any]


class GraphQuery(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    limit: int = Field(default=40, ge=1, le=200)
    depth: int = Field(default=1, ge=0, le=2)
    include_unverified: bool = False


class RelationalRuleMatchRequest(BaseModel):
    rule: dict[str, Any]
    max_matches: int = Field(default=100, ge=1, le=100)


class FormulaQuery(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    limit: int = Field(default=5, ge=1, le=20)




MAX_FORMULA_DEPTH = 16
MAX_FORMULA_NODES = 256


def normalize_formula_expression(expression: Any, depth: int = 0,
                                 counter: list[int] | None = None) -> dict[str, Any]:
    """Return the canonical formula AST.

    Canonical atoms describe a proposition and its evidence. Logical negation
    is represented only by a NOT node, never by an atom-level truth flag.
    Legacy atom truth values are converted when old formulas are read.
    """
    if counter is None:
        counter = [0]
    counter[0] += 1
    if counter[0] > MAX_FORMULA_NODES or depth > MAX_FORMULA_DEPTH:
        raise HTTPException(status_code=422, detail="Логическая формула превышает допустимую сложность.")
    if not isinstance(expression, dict):
        raise HTTPException(status_code=422, detail="Узел логической формулы должен быть объектом.")

    node_type = expression.get("type")
    if node_type in {"and", "or"}:
        if set(expression.keys()) != {"type", "children"}:
            raise HTTPException(status_code=422, detail=f"{node_type.upper()} должен содержать только поле children.")
        children = expression.get("children")
        if not isinstance(children, list):
            raise HTTPException(status_code=422, detail=f"{node_type.upper()} должен содержать список children.")
        return {
            "type": node_type,
            "children": [
                normalize_formula_expression(child, depth + 1, counter)
                for child in children
            ],
        }
    if node_type == "not":
        if set(expression.keys()) != {"type", "child"}:
            raise HTTPException(status_code=422, detail="NOT должен содержать ровно одно поле child.")
        return {
            "type": "not",
            "child": normalize_formula_expression(expression.get("child"), depth + 1, counter),
        }
    if node_type == "atom":
        if "fact_id" in expression:
            if set(expression.keys()) != {"type", "fact_id"}:
                raise HTTPException(status_code=422, detail="Атомарная ссылка на факт содержит лишние поля.")
            return {"type": "atom", "fact_id": expression.get("fact_id")}

        claim = expression.get("claim")
        evidence = expression.get("evidence")
        # Backward compatibility for formulas saved with the initial API shape.
        if evidence is None and "status" in expression and "source" in expression:
            if not {"type", "claim", "truth", "status", "source"}.issubset(expression.keys()) or not set(expression.keys()).issubset(
                {"type", "claim", "truth", "status", "source", "confidence"}
            ):
                raise HTTPException(status_code=422, detail="Старая форма атома содержит некорректные поля.")
            evidence = {
                "status": expression.get("status"),
                "source": expression.get("source"),
                "confidence": expression.get("confidence", 0.0),
            }
            legacy_truth = expression.get("truth", True)
            if legacy_truth is not True and legacy_truth is not False and legacy_truth is not None:
                raise HTTPException(status_code=422, detail="Старое поле truth должно быть true, false или null.")
        else:
            if set(expression.keys()) != {"type", "claim", "evidence"}:
                raise HTTPException(status_code=422, detail="Атом должен содержать только claim и evidence.")
            legacy_truth = True

        atom = {"type": "atom", "claim": claim, "evidence": evidence}
        if legacy_truth is False:
            return {"type": "not", "child": atom}
        if legacy_truth is None and isinstance(evidence, dict):
            evidence = dict(evidence)
            evidence["status"] = "unknown"
            atom["evidence"] = evidence
        return atom

    raise HTTPException(status_code=422, detail="Неизвестный тип узла логической формулы.")


def validate_formula_expression(expression: Any, db: Session, depth: int = 0,
                                counter: list[int] | None = None) -> None:
    try:
        validate_formula(expression)
    except FormulaValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error

    def validate_fact_references(node: dict[str, Any]) -> None:
        if node["type"] == "atom":
            if "fact_id" in node and db.get(GraphFact, node["fact_id"]) is None:
                raise HTTPException(status_code=404, detail=f"Факт {node['fact_id']} не найден.")
            return
        if node["type"] == "not":
            validate_fact_references(node["child"])
            return
        for child in node["children"]:
            validate_fact_references(child)

    validate_fact_references(expression)



def evaluate_formula_expression(expression: dict[str, Any], db: Session) -> dict[str, Any]:
    evidence_items: list[dict[str, Any]] = []
    fact_cache: dict[str, GraphFact | None] = {}

    def get_fact(fact_id: str) -> GraphFact | None:
        if fact_id not in fact_cache:
            fact_cache[fact_id] = db.get(GraphFact, fact_id)
        return fact_cache[fact_id]

    def resolve_fact(fact_id: str) -> bool | None:
        fact = get_fact(fact_id)
        if fact is None:
            return None
        fact_value = load_json(fact.value_json)
        if fact.status != "verified" or fact.valid_to is not None:
            return None
        return fact_value if isinstance(fact_value, bool) else True

    def describe_fact(fact_id: str) -> dict[str, Any] | None:
        fact = get_fact(fact_id)
        if fact is None:
            return None
        subject = db.get(GraphNode, fact.subject_id)
        fact_value = load_json(fact.value_json)
        object_id = fact_value.get("object_node_id") if isinstance(fact_value, dict) else None
        object_node = db.get(GraphNode, object_id) if object_id else None
        return {
            "fact_id": fact.id,
            "logical_key": fact.logical_key,
            "subject": {
                "id": fact.subject_id,
                "name": subject.name if subject else fact.subject_id,
                "type": subject.node_type if subject else None,
                "metadata": load_json(subject.metadata_json, {}) if subject else {},
            },
            "predicate": fact.predicate,
            "value": fact_value,
            "object": ({
                "id": object_node.id,
                "name": object_node.name,
                "type": object_node.node_type,
                "metadata": load_json(object_node.metadata_json, {}),
            } if object_node else None),
            "status": fact.status,
            "confidence": fact.confidence,
            "source": load_json(fact.source_json, {}),
            "context": load_json(fact.context_json, {}),
            "recorded_at": fact.recorded_at,
        }

    def collect_inline_evidence(node: dict[str, Any]) -> None:
        if node["type"] == "atom":
            if "fact_id" not in node:
                proof = node["evidence"]
                evidence_items.append({
                    "claim": node["claim"],
                    "status": proof["status"],
                    "confidence": proof.get("confidence", 0.0),
                    "source": proof["source"],
                    "value": True if proof["status"] == "verified" else None,
                })
            return
        if node["type"] == "not":
            collect_inline_evidence(node["child"])
            return
        for child in node["children"]:
            collect_inline_evidence(child)

    collect_inline_evidence(expression)
    proof = explain_formula(
        expression,
        resolve_fact=resolve_fact,
        describe_fact=describe_fact,
    )
    for fact_id in fact_cache:
        fact = fact_cache[fact_id]
        if fact is not None:
            evidence_items.append({
                "fact_id": fact.id,
                "status": fact.status,
                "confidence": fact.confidence,
                "source": load_json(fact.source_json, {}),
                "value": resolve_fact(fact_id),
            })

    value = evaluate_formula(expression, resolve_fact=resolve_fact)
    return {
        "value": value,
        "truth": truth_label(value),
        "evidence": evidence_items,
        "explanation": proof["tree"],
    }


def _contains_claim(expression: dict[str, Any], claim: dict[str, Any]) -> bool:
    node_type = expression.get("type")
    if node_type == "atom":
        return expression.get("claim") == claim
    if node_type == "not":
        return _contains_claim(expression["child"], claim)
    return any(_contains_claim(child, claim) for child in expression.get("children", []))


def _contains_inline_verified_atom(expression: dict[str, Any]) -> bool:
    node_type = expression.get("type")
    if node_type == "atom":
        return (
            "fact_id" not in expression
            and expression.get("evidence", {}).get("status") == "verified"
        )
    if node_type == "not":
        return _contains_inline_verified_atom(expression["child"])
    return any(_contains_inline_verified_atom(child) for child in expression.get("children", []))


def _all_fact_reference_ids(expression: dict[str, Any]) -> list[str]:
    """Collect every fact reference so inactive OR branches can trigger re-evaluation."""
    result: list[str] = []

    def visit(node: dict[str, Any]) -> None:
        if node.get("type") == "atom":
            fact_id = node.get("fact_id")
            if fact_id:
                result.append(fact_id)
        elif node.get("type") == "not":
            visit(node["child"])
        else:
            for child in node.get("children", []):
                visit(child)

    visit(expression)
    return list(dict.fromkeys(result))


def _proof_dependency_ids(tree: dict[str, Any]) -> list[str]:
    """Collect leaves in one sufficient proof, including verified false leaves under NOT."""
    node_type = tree.get("type")
    truth = tree.get("truth")
    if node_type == "atom":
        fact_id = tree.get("fact_id")
        return [fact_id] if fact_id and truth in {"true", "false"} else []
    if node_type == "not":
        child = tree.get("child") or {}
        return _proof_dependency_ids(child) if child.get("truth") in {"true", "false"} else []
    children = tree.get("children") or []
    relevant = tree.get("relevant_children") or []
    if node_type == "and" and truth == "true":
        selected = children
    elif node_type == "and" and truth == "false":
        selected = [children[index] for index in relevant]
    elif node_type == "or" and truth == "true":
        selected = [children[relevant[0]]] if relevant else []
    elif node_type == "or" and truth == "false":
        selected = children
    else:
        selected = []
    result: list[str] = []
    for child in selected:
        result.extend(_proof_dependency_ids(child))
    return list(dict.fromkeys(result))

def _resolve_verified_fact(db: Session, fact_id: str) -> bool | None:
    fact = db.get(GraphFact, fact_id)
    if fact is None or fact.status != "verified" or fact.valid_to is not None:
        return None
    value = load_json(fact.value_json)
    return value if isinstance(value, bool) else True


def _fact_truth(fact: GraphFact) -> bool | None:
    if fact.status != "verified":
        return None
    value = load_json(fact.value_json)
    return value if isinstance(value, bool) else True


def _would_create_dependency_cycle(
    db: Session, derived_fact_id: str, premise_fact_ids: list[str]
) -> bool:
    descendants: set[str] = set()
    frontier = {derived_fact_id}
    while frontier:
        rows = db.scalars(select(GraphDependency).where(
            GraphDependency.premise_fact_id.in_(frontier)
        )).all()
        next_frontier: set[str] = set()
        for dependency in rows:
            derivation = db.get(GraphDerivation, dependency.derivation_id)
            if derivation is None or not derivation.active:
                continue
            if derivation.derived_fact_id not in descendants:
                descendants.add(derivation.derived_fact_id)
                next_frontier.add(derivation.derived_fact_id)
        frontier = next_frontier
    return any(
        premise_id == derived_fact_id or premise_id in descendants
        for premise_id in premise_fact_ids
    )


def recalculate_derived_facts(db: Session, changed_fact_ids: set[str]) -> list[str]:
    """Re-evaluate every downstream proof and retain all alternative-proof watchers."""
    if not changed_fact_ids:
        return []
    frontier = set(changed_fact_ids)
    visited_facts = set(frontier)
    ordered_derived_ids: list[str] = []
    while frontier:
        rows = db.scalars(select(GraphDependency).where(
            GraphDependency.premise_fact_id.in_(frontier)
        )).all()
        next_frontier: set[str] = set()
        for dependency in rows:
            derivation = db.get(GraphDerivation, dependency.derivation_id)
            if derivation is None or not derivation.active:
                continue
            derived_id = derivation.derived_fact_id
            if derived_id not in visited_facts:
                visited_facts.add(derived_id)
                ordered_derived_ids.append(derived_id)
                next_frontier.add(derived_id)
        frontier = next_frontier

    changed: list[str] = []
    for derived_id in ordered_derived_ids:
        fact = db.get(GraphFact, derived_id)
        if fact is None:
            continue
        derivations = db.scalars(select(GraphDerivation).where(
            GraphDerivation.derived_fact_id == derived_id,
            GraphDerivation.active.is_(True),
        )).all()
        proof_states: list[tuple[str, float]] = []
        for derivation in derivations:
            dependencies = db.scalars(select(GraphDependency).where(
                GraphDependency.derivation_id == derivation.id
            )).all()
            watched_facts = [
                db.get(GraphFact, item.premise_fact_id) for item in dependencies
            ]
            if derivation.rule_fact_id:
                rule_fact = db.get(GraphFact, derivation.rule_fact_id)
                rule_value = load_json(rule_fact.value_json, {}) if rule_fact else {}
                rule_expression = rule_value.get("expression") if isinstance(rule_value, dict) else None
                premise_ids = load_json(derivation.premise_fact_ids_json, [])
                if rule_fact is None or rule_fact.valid_to is not None:
                    record_revision(db, "derivation", derivation.id, "recheck", {
                        "status": "unknown", "reason": "rule-missing-or-retired",
                        "triggered_by": sorted(changed_fact_ids),
                    }, "logic_engine")
                    proof_states.append(("unknown", 0.0))
                    continue
                if rule_fact.status != "verified":
                    rule_status = (
                        "disputed" if rule_fact.status == "disputed"
                        else "unknown" if rule_fact.status == "unknown"
                        else "unverified"
                    )
                    record_revision(db, "derivation", derivation.id, "recheck", {
                        "status": rule_status, "reason": "rule-status-changed",
                        "rule_fact_id": rule_fact.id,
                        "triggered_by": sorted(changed_fact_ids),
                    }, "logic_engine")
                    proof_states.append((rule_status, 0.0))
                    continue
                relational_proof = load_json(derivation.proof_json, {})
                if relational_proof.get("kind") == "relational-rule":
                    if rule_value.get("pattern") != relational_proof.get("pattern"):
                        proof_states.append(("disputed", 0.0))
                        record_revision(db, "derivation", derivation.id, "recheck", {
                            "status": "disputed", "reason": "relational-rule-pattern-changed",
                            "rule_fact_id": rule_fact.id,
                            "triggered_by": sorted(changed_fact_ids),
                        }, "logic_engine")
                        continue
                    premise_records = [
                        db.get(GraphFact, premise_id) for premise_id in premise_ids
                    ]
                    active_premises = [
                        item for item in premise_records
                        if item is not None and item.status == "verified" and item.valid_to is None
                    ]
                    if len(active_premises) != len(premise_ids):
                        statuses = [
                            item.status if item is not None and item.valid_to is None else "unknown"
                            for item in premise_records
                        ]
                        if "disputed" in statuses:
                            proof_states.append(("disputed", 0.0))
                        elif any(status in {"unverified", "planned"} for status in statuses):
                            proof_states.append(("unverified", 0.0))
                        else:
                            proof_states.append(("unknown", 0.0))
                        record_revision(db, "derivation", derivation.id, "recheck", {
                            "status": proof_states[-1][0], "reason": "relational-premise-not-verified",
                            "premise_fact_ids": premise_ids,
                            "triggered_by": sorted(changed_fact_ids),
                        }, "logic_engine")
                        continue
                    try:
                        relational_matches = match_relation_rule(
                            {
                                "premises": relational_proof["pattern"].get("premises"),
                                "conclusion": relational_proof["pattern"].get("conclusion"),
                            },
                            [{
                                "id": item.id, "subject_id": item.subject_id,
                                "predicate": item.predicate, "value": load_json(item.value_json),
                                "status": item.status, "valid_to": item.valid_to,
                            } for item in active_premises],
                            max_matches=100,
                        )
                        still_valid = any(
                            item["premise_fact_ids"] == premise_ids
                            and item["bindings"] == relational_proof.get("bindings")
                            and item["conclusion"] == relational_proof.get("conclusion")
                            for item in relational_matches
                        )
                    except (FormulaValidationError, KeyError, TypeError, ValueError):
                        still_valid = False
                    if still_valid:
                        confidence = min([rule_fact.confidence, *[item.confidence for item in active_premises]])
                        proof_states.append(("verified", confidence))
                        record_revision(db, "derivation", derivation.id, "recheck", {
                            "status": "entailed", "kind": "relational-rule",
                            "rule_fact_id": rule_fact.id, "premise_fact_ids": premise_ids,
                            "bindings": relational_proof.get("bindings"),
                            "triggered_by": sorted(changed_fact_ids),
                        }, "logic_engine")
                    else:
                        proof_states.append(("disputed", 0.0))
                        record_revision(db, "derivation", derivation.id, "recheck", {
                            "status": "disputed", "reason": "relational-match-no-longer-valid",
                            "rule_fact_id": rule_fact.id, "premise_fact_ids": premise_ids,
                            "bindings": relational_proof.get("bindings"),
                            "triggered_by": sorted(changed_fact_ids),
                        }, "logic_engine")
                    continue
                try:
                    normalized_rule = normalize_formula_expression(rule_expression)
                    conclusion = normalize_formula_expression(load_json(derivation.expression_json, {}))
                    entailment = check_entailment(
                        [normalized_rule, *[
                            {"type": "atom", "fact_id": premise_id}
                            for premise_id in premise_ids
                        ]],
                        conclusion,
                        resolve_fact=lambda fact_id: _resolve_verified_fact(db, fact_id),
                    )
                except (HTTPException, FormulaValidationError, TypeError, ValueError) as error:
                    record_revision(db, "derivation", derivation.id, "recheck", {
                        "status": "disputed", "reason": "invalid-rule-formula",
                        "error": str(error), "triggered_by": sorted(changed_fact_ids),
                    }, "logic_engine")
                    proof_states.append(("disputed", 0.0))
                    continue
                record_revision(db, "derivation", derivation.id, "recheck", {
                    "status": entailment["status"], "result": entailment,
                    "rule_fact_id": rule_fact.id,
                    "premise_fact_ids": premise_ids,
                    "triggered_by": sorted(changed_fact_ids),
                }, "logic_engine")
                if entailment["status"] == "entailed":
                    trusted_facts = [rule_fact, *[
                        db.get(GraphFact, premise_id) for premise_id in premise_ids
                    ]]
                    if all(item is not None and item.status == "verified" and item.valid_to is None
                           for item in trusted_facts):
                        confidence = min(item.confidence for item in trusted_facts)
                        derivation.proof_json = dump_json({
                            "status": "entailed", "rule_fact_id": rule_fact.id,
                            "premise_fact_ids": premise_ids, "result": entailment,
                        })
                        proof_states.append(("verified", confidence))
                        continue
                if entailment["status"] in {"refuted", "inconsistent-premises"}:
                    proof_states.append(("disputed", 0.0))
                    continue
                statuses = [
                    item.status if item is not None and item.valid_to is None else "unknown"
                    for item in watched_facts
                ]
                if "disputed" in statuses:
                    proof_states.append(("disputed", 0.0))
                elif any(status in {"unverified", "planned"} for status in statuses):
                    proof_states.append(("unverified", 0.0))
                else:
                    proof_states.append(("unknown", 0.0))
                continue

            # Legacy internal derivations remain readable, but new API writes require a verified rule fact.
            expression = normalize_formula_expression(load_json(derivation.expression_json, {}))
            evaluation = evaluate_formula_expression(expression, db)
            if evaluation["truth"] == "true":
                selected_ids = _proof_dependency_ids(evaluation["explanation"])
                selected_facts = [db.get(GraphFact, item) for item in selected_ids]
                if selected_facts and all(
                    item is not None and item.status == "verified" and item.valid_to is None
                    for item in selected_facts
                ):
                    confidence = min(item.confidence for item in selected_facts)
                    derivation.proof_json = dump_json(evaluation["explanation"])
                    proof_states.append(("verified", confidence))
                    continue
            if evaluation["truth"] == "false":
                proof_states.append(("disputed", 0.0))
                continue
            statuses = [
                item.status if item is not None and item.valid_to is None else "unknown"
                for item in watched_facts
            ]
            if "disputed" in statuses:
                proof_states.append(("disputed", 0.0))
            elif any(status in {"unverified", "planned"} for status in statuses):
                proof_states.append(("unverified", 0.0))
            else:
                proof_states.append(("unknown", 0.0))

        if any(status == "verified" for status, _ in proof_states):
            new_status = "verified"
            new_confidence = max(confidence for status, confidence in proof_states if status == "verified")
        elif any(status == "unverified" for status, _ in proof_states):
            # A failed proof path does not refute the conclusion when another
            # alternative proof is still unresolved.
            new_status, new_confidence = "unverified", 0.0
        elif any(status == "unknown" for status, _ in proof_states):
            new_status, new_confidence = "unknown", 0.0
        elif proof_states and all(status == "disputed" for status, _ in proof_states):
            new_status, new_confidence = "disputed", 0.0
        else:
            new_status, new_confidence = "unknown", 0.0

        if fact.status != new_status or fact.confidence != new_confidence:
            previous = {"status": fact.status, "confidence": fact.confidence}
            fact.status = new_status
            fact.confidence = new_confidence
            fact.recorded_at = now_iso()
            record_revision(db, "fact", fact.logical_key, "recalculate_derived_evidence", {
                "fact_id": fact.id, "previous": previous,
                "status": new_status, "confidence": new_confidence,
                "triggered_by": sorted(changed_fact_ids),
                "derivation_ids": [item.id for item in derivations],
            }, "logic_engine")
            changed.append(fact.id)
    return changed

def _recalculate_after_fact_change(session: Session, flush_context: Any, instances: Any) -> None:
    changed_ids: set[str] = set()
    for instance in session.dirty:
        if not isinstance(instance, GraphFact):
            continue
        state = sa_inspect(instance)
        if any(state.attrs[field].history.has_changes() for field in ("status", "confidence", "value_json", "valid_to")):
            changed_ids.add(instance.id)
    if changed_ids:
        recalculate_derived_facts(session, changed_ids)


event.listen(Session, "before_flush", _recalculate_after_fact_change)


def serialize_formula(formula: GraphFormula, db: Session) -> dict[str, Any]:
    expression = normalize_formula_expression(load_json(formula.expression_json, {}))
    return {
        "id": formula.id,
        "logical_key": formula.logical_key,
        "expression": expression,
        "source": load_json(formula.source_json, {}),
        "actor": formula.actor,
        "recorded_at": formula.recorded_at,
        "evaluation": evaluate_formula_expression(expression, db),
    }


def record_revision(db: Session, entity_type: str, entity_key: str, operation: str,
                    payload: dict[str, Any], actor: str = "system") -> None:
    canonical_entity_type = {"fact": "assertion", "relation": "relation_projection"}.get(entity_type, entity_type)
    db.add(GraphRevision(
        entity_type=canonical_entity_type,
        entity_key=entity_key,
        operation=operation,
        payload_json=dump_json(payload),
        actor=actor[:120],
        recorded_at=now_iso(),
    ))


def serialize_node(node: GraphNode) -> dict[str, Any]:
    return {
        "id": node.id, "type": node.node_type, "name": node.name,
        "aliases": load_json(node.aliases_json, []),
        "metadata": load_json(node.metadata_json, {}),
        "created_at": node.created_at, "updated_at": node.updated_at,
    }



def _fact_provenance_sources(
    db: Session, fact: GraphFact, visited: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Return leaf sources, recursively recovering legacy derivations when needed."""
    visited = set(visited or ())
    if fact.id in visited:
        return []
    visited.add(fact.id)
    source = load_json(fact.source_json, {})
    inherited = source.get("sources")
    result: list[dict[str, Any]] = (
        [item for item in inherited if isinstance(item, dict)]
        if isinstance(inherited, list) else []
    )

    source_type = str(source.get("type") or source.get("source_type") or "").casefold()
    if source_type == "logical-derivation":
        derivations = db.scalars(select(GraphDerivation).where(
            GraphDerivation.derived_fact_id == fact.id,
            GraphDerivation.active.is_(True),
        )).all()
        for derivation in derivations:
            dependency_rows = db.scalars(select(GraphDependency).where(
                GraphDependency.derivation_id == derivation.id
            )).all()
            dependency_ids = list(dict.fromkeys([
                *(load_json(derivation.premise_fact_ids_json, []) or []),
                *(row.premise_fact_id for row in dependency_rows),
                *([derivation.rule_fact_id] if derivation.rule_fact_id else []),
            ]))
            for dependency_id in dependency_ids:
                dependency = db.get(GraphFact, dependency_id)
                if dependency is not None:
                    result.extend(_fact_provenance_sources(db, dependency, visited.copy()))
    unique_sources = []
    seen_sources: set[tuple[str, str]] = set()
    for item in result:
        key = provenance_source_key(item)
        if key not in seen_sources:
            seen_sources.add(key)
            unique_sources.append(item)
    if unique_sources:
        return unique_sources
    channel = source.get("channel") or {
        "knowledge-base": "preloaded_knowledge",
        "ontology": "preloaded_knowledge",
        "user-claim": "dialogue",
        "dialogue-user-claim": "dialogue",
        "dialogue-evidence": "dialogue",
        "conversation": "dialogue",
        "game-observation": "game_observation",
        "game_observation": "game_observation",
    }.get(source_type)
    channel = canonical_provenance_channel(channel)
    if channel is None:
        return []
    return [{
        "channel": channel,
        "sourceId": (source.get("source_id") or source.get("source_message_id")
                     or source.get("message_id") or source.get("turn_id")
                     or source.get("entry_id")),
        "author": source.get("author") or source.get("speaker") or source.get("actor"),
        "recordType": source.get("record_type") or {
            "dialogue-user-claim": "assertion",
            "dialogue-evidence": "observation",
            "game-observation": "observation",
            "game_observation": "observation",
            "knowledge-base": "assertion",
            "ontology": "assertion",
        }.get(source_type),
        "method": source.get("method"),
    }]


def merge_derivation_provenance(fact: GraphFact, incoming: dict[str, Any]) -> None:
    """Union provenance across alternative active proofs of the same conclusion."""
    current = load_json(fact.source_json, {})
    sources = []
    seen: set[tuple[str, str]] = set()
    for item in [*(current.get("sources") or []), *(incoming.get("sources") or [])]:
        if not isinstance(item, dict):
            continue
        key = provenance_source_key(item)
        if key in seen:
            continue
        seen.add(key)
        sources.append(item)
    channels = sorted({item["channel"] for item in sources
                        if item.get("channel") in {"game_observation", "dialogue", "preloaded_knowledge"}})
    current.update({
        "type": "logical-derivation",
        "channel": channels[0] if len(channels) == 1 else None,
        "channels": channels,
        "sources": sources,
        "record_type": "inference",
    })
    # Retain every proof's identity and rule/premise set, not only the first one.
    proof_paths = list(current.get("proof_paths") or [])
    path = {
        "rule_fact_id": incoming.get("rule_fact_id"),
        "premise_fact_ids": incoming.get("premise_fact_ids") or [],
        "method": incoming.get("method"),
        "source": incoming.get("source") or {},
    }
    if path not in proof_paths:
        proof_paths.append(path)
    current["proof_paths"] = proof_paths
    fact.source_json = dump_json(current)


def build_derived_provenance(
    db: Session, rule_fact: GraphFact, premise_fact_ids: list[str],
    *, actor: str, derivation_type: str, source: dict[str, Any] | None = None,
    dependency_fact_ids: list[str] | None = None,
) -> dict[str, Any]:
    """Propagate all leaf channels and source identities through a proof."""
    dependency_ids = list(dict.fromkeys([
        *premise_fact_ids, *(dependency_fact_ids or []),
    ]))
    dependencies = [rule_fact, *(db.get(GraphFact, item_id) for item_id in dependency_ids)]
    leaf_sources: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for dependency in dependencies:
        if dependency is None:
            continue
        for item in _fact_provenance_sources(db, dependency):
            key = provenance_source_key(item)
            if key in seen:
                continue
            seen.add(key)
            leaf_sources.append(item)
    channels = sorted({item["channel"] for item in leaf_sources if item.get("channel")})
    return {
        "type": "logical-derivation",
        "channel": channels[0] if len(channels) == 1 else None,
        "channels": channels,
        "source_id": "derivation:" + str(uuid.uuid4()),
        "author": actor,
        "method": derivation_type,
        "record_type": "inference",
        "rule_fact_id": rule_fact.id,
        "premise_fact_ids": list(premise_fact_ids),
        "sources": leaf_sources,
        "source": source or {},
    }


def assertion_from_fact(fact: GraphFact) -> dict[str, Any]:
    """Build a knowcraft.assertion v2 document from the legacy SQLite adapter."""
    value = load_json(fact.value_json)
    provenance = load_json(fact.source_json, {})
    source_type = str(provenance.get("type") or provenance.get("source_type") or "").casefold()
    channel = provenance.get("channel") or {
        "knowledge-base": "preloaded_knowledge",
        "ontology": "preloaded_knowledge",
        "user-claim": "dialogue",
        "dialogue-user-claim": "dialogue",
        "dialogue-evidence": "dialogue",
        "conversation": "dialogue",
        "game-observation": "game_observation",
        "game_observation": "game_observation",
    }.get(source_type)
    channel = canonical_provenance_channel(channel)
    if channel is None:
        # Unknown origins remain explicitly unclassified; never relabel them
        # as preloaded knowledge merely because a legacy source name is unfamiliar.
        channel = None
    record_type = provenance.get("record_type") or {
        "dialogue-user-claim": "assertion",
        "dialogue-evidence": "observation",
        "game-observation": "observation",
        "game_observation": "observation",
        "logical-derivation": "inference",
        "knowledge-base": "assertion",
        "ontology": "assertion",
    }.get(source_type)
    if record_type not in {"observation", "assertion", "rule", "inference"}:
        record_type = None

    arguments = [{"role": "subject", "value": {"type": "entity_ref", "id": fact.subject_id}}]
    if isinstance(value, dict) and value.get("object_node_id"):
        arguments.append({
            "role": "object",
            "value": {"type": "entity_ref", "id": str(value["object_node_id"])},
        })
        kind = "relation"
    else:
        scalar = value
        unit = None
        if isinstance(value, dict) and "value" in value:
            scalar = value.get("value")
            unit = value.get("unit")
        if isinstance(scalar, bool):
            typed = {"type": "boolean", "value": scalar}
        elif isinstance(scalar, (int, float)) and not isinstance(scalar, bool):
            if isinstance(unit, str) and unit.strip():
                typed = {"type": "measurement", "value": scalar, "unit": unit}
                kind = "measurement"
            else:
                typed = {"type": "number", "value": scalar}
        elif isinstance(scalar, str):
            typed = {"type": "string", "value": scalar}
        else:
            typed = {"type": "string", "value": dump_json(value), "encoding": "json"}
        arguments.append({"role": "value", "value": typed})
        if "kind" not in locals() or kind != "measurement":
            kind = "attribute" if isinstance(scalar, (str, int, float, bool)) else "statement"

    existing = load_json(fact.assertion_json, {}) if fact.assertion_json else {}
    context_value = load_json(fact.context_json, {})
    context = []
    if context_value:
        context.append({
            "kind": "domain",
            "value": {"type": "string", "value": dump_json(context_value), "encoding": "json"},
        })
    source_id = (
        provenance.get("source_id") or provenance.get("source_message_id")
        or provenance.get("message_id") or provenance.get("turn_id")
        or provenance.get("turnId") or provenance.get("atomic_fact_id")
        or provenance.get("entry_id")
    )
    author = provenance.get("speaker") or provenance.get("author") or provenance.get("actor")
    method = provenance.get("method")
    message_id = (provenance.get("source_message_id") or provenance.get("message_id")
                  or provenance.get("turn_id") or provenance.get("turnId"))
    return {
        "schema": "knowcraft.assertion",
        "version": 2,
        "id": fact.id,
        "logicalKey": fact.logical_key,
        "kind": kind,
        "predicate": {"id": fact.predicate},
        "arguments": arguments,
        "epistemic": {
            "status": fact.status,
            "confidence": fact.confidence,
            "scope": str(provenance.get("verification_scope") or "record-level"),
        },
        "provenance": {
            "channel": channel,
            "channels": sorted({
                normalized for item in (provenance.get("channels") or [])
                if (normalized := canonical_provenance_channel(item)) is not None
            } | ({channel} if channel else set())),
            "sources": provenance.get("sources") or [],
            "sourceId": source_id,
            "author": author,
            "recordedAt": fact.recorded_at,
            "method": method,
            "messageId": message_id,
            "recordType": record_type,
            "sourceRecordedAt": provenance.get("source_recorded_at"),
            "details": provenance,
        },
        "context": context,
        "evidenceIds": existing.get("evidenceIds", []),
        "derivationId": existing.get("derivationId"),
        "validity": {"from": fact.valid_from, "to": fact.valid_to},
    }

@event.listens_for(GraphFact, "before_insert")
@event.listens_for(GraphFact, "before_update")
def synchronize_fact_assertion(_mapper, _connection, fact: GraphFact) -> None:
    fact.assertion_json = dump_json(assertion_from_fact(fact))


def serialize_fact(fact: GraphFact, node: GraphNode | None = None) -> dict[str, Any]:
    return {
        "id": fact.id, "logical_key": fact.logical_key,
        "subject": serialize_node(node) if node else {"id": fact.subject_id},
        "subject_id": fact.subject_id, "predicate": fact.predicate,
        "value": load_json(fact.value_json),
        "assertion": load_json(fact.assertion_json) or assertion_from_fact(fact),
        "status": fact.status,
        "confidence": fact.confidence, "source": load_json(fact.source_json, {}),
        "context": load_json(fact.context_json, {}),
        "recorded_at": fact.recorded_at,
    }



def semantic_node_id(value: Any, prefix: str = "semantic") -> str:
    raw = str(value or "").strip()
    safe = "".join(char if char.isalnum() or char in "-_." else "-" for char in raw)
    if not safe:
        safe = str(uuid.uuid5(uuid.NAMESPACE_URL, dump_json(value)))
    if len(safe) > 160:
        safe = str(uuid.uuid5(uuid.NAMESPACE_URL, raw))
    return f"{prefix}:{safe}"[:180]


def ensure_semantic_node(db: Session, node_id: str, node_type: str, name: str,
                         metadata: dict[str, Any], timestamp: str) -> GraphNode:
    node = db.get(GraphNode, node_id)
    if node is None:
        node = GraphNode(
            id=node_id, node_type=node_type, name=(name or node_id)[:300],
            aliases_json="[]", metadata_json=dump_json(metadata),
            created_at=timestamp, updated_at=timestamp,
        )
        db.add(node)
        db.flush()
        record_revision(db, "node", node_id, "import", {
            "name": node.name, "node_type": node_type, "metadata": metadata,
        })
    else:
        current_metadata = load_json(node.metadata_json, {})
        if current_metadata.get("knowledge_graph_import"):
            next_name = (name or node_id)[:300]
            next_metadata = {**current_metadata, **metadata}
            changed = (
                node.name != next_name
                or node.node_type != node_type
                or current_metadata != next_metadata
            )
            if changed:
                previous_state = {
                    "name": node.name, "node_type": node.node_type,
                    "metadata": current_metadata,
                }
                node.name = next_name
                node.node_type = node_type
                node.metadata_json = dump_json(next_metadata)
                node.updated_at = timestamp
                record_revision(db, "node", node_id, "update", {
                    "previous": previous_state, "name": node.name,
                    "node_type": node_type, "metadata": next_metadata,
                })
    return node


def ensure_semantic_relation(db: Session, logical_key: str, source_id: str,
                             target_id: str, relation_type: str, status: str,
                             source: dict[str, Any], timestamp: str) -> None:
    previous = db.scalar(select(GraphRelation).where(
        GraphRelation.logical_key == logical_key,
        GraphRelation.valid_to.is_(None),
    ).order_by(GraphRelation.recorded_at.desc()))
    confidence = 1.0 if status == "verified" else 0.0
    if previous and (
        previous.source_node_id == source_id
        and previous.target_node_id == target_id
        and previous.relation_type == relation_type
        and previous.status == status
        and load_json(previous.source_json, {}) == source
    ):
        return
    operation = "update" if previous else "import"
    if previous:
        previous.source_node_id = source_id
        previous.target_node_id = target_id
        previous.relation_type = relation_type
        previous.status = status
        previous.confidence = confidence
        previous.source_json = dump_json(source)
        previous.recorded_at = timestamp
        previous.valid_from = None
        previous.valid_to = None
        previous.supersedes_id = None
    else:
        db.add(GraphRelation(
            logical_key=logical_key, source_node_id=source_id, target_node_id=target_id,
            relation_type=relation_type, status=status, confidence=confidence,
            source_json=dump_json(source), recorded_at=timestamp,
        ))
    record_revision(db, "relation", logical_key, operation, {
        "source_node_id": source_id, "target_node_id": target_id,
        "relation_type": relation_type, "status": status,
    })


def import_semantic_terms(db: Session, parent_id: str, value: Any, relation_prefix: str,
                          provenance: dict[str, Any], status: str, timestamp: str) -> None:
    if isinstance(value, list):
        for index, item in enumerate(value):
            import_semantic_terms(
                db, parent_id, item, f"{relation_prefix}:{index}",
                provenance, status, timestamp,
            )
        return
    if not isinstance(value, dict):
        return

    preposition = value.get("preposition")
    if preposition:
        preposition_id = semantic_node_id(str(preposition).casefold(), "lexeme")
        ensure_semantic_node(db, preposition_id, "function_word", str(preposition), {
            "knowledge_graph_import": True, "lemma": str(preposition),
            "part_of_speech": "preposition",
        }, timestamp)
        ensure_semantic_relation(
            db, f"{provenance['entry_id']}:atomic:{provenance['atomic_fact_id']}:preposition:{relation_prefix}",
            parent_id, preposition_id, f"{relation_prefix}:preposition", status,
            provenance, timestamp,
        )

    lemma = value.get("lemma")
    part_of_speech = value.get("partOfSpeech")
    if not part_of_speech and (relation_prefix.endswith(":head") or relation_prefix.endswith(":container")):
        part_of_speech = "noun"
    if lemma and part_of_speech in {"noun", "adjective", "verb", "other"}:
        lexeme_id = semantic_node_id(str(lemma).casefold(), "lexeme")
        node_type = "function_word" if part_of_speech == "other" else "lexeme"
        ensure_semantic_node(db, lexeme_id, node_type, str(lemma), {
            "knowledge_graph_import": True, "lemma": str(lemma),
            "part_of_speech": part_of_speech,
        }, timestamp)
        grammatical_features = dict(value.get("features") or {})
        for source_key, feature_key in (
            ("grammaticalCase", "case"), ("number", "number"),
            ("gender", "gender"), ("animate", "animate"),
        ):
            if feature_key not in grammatical_features and value.get(source_key) is not None:
                grammatical_features[feature_key] = value[source_key]
        term_source = {
            **provenance,
            "features": grammatical_features,
            "agree_with": value.get("agreeWith"),
        }
        ensure_semantic_relation(
            db, f"{provenance['entry_id']}:atomic:{provenance['atomic_fact_id']}:term:{relation_prefix}",
            parent_id, lexeme_id, relation_prefix, status, term_source, timestamp,
        )

    for field, relation_type in (("head", "head"), ("verb", "action_verb"), ("container", "container")):
        nested = value.get(field)
        if isinstance(nested, dict):
            import_semantic_terms(db, parent_id, nested, f"{relation_prefix}:{relation_type}",
                                  provenance, status, timestamp)
    for field, relation_type in (("modifiers", "modifier"), ("phrase", "phrase_term")):
        nested = value.get(field)
        if isinstance(nested, list):
            import_semantic_terms(db, parent_id, nested, f"{relation_prefix}:{relation_type}",
                                  provenance, status, timestamp)
    for field in ("purpose",):
        nested = value.get(field)
        if isinstance(nested, dict):
            import_semantic_terms(db, parent_id, nested, f"{relation_prefix}:{field}",
                                  provenance, status, timestamp)
    for field in ("complements",):
        nested = value.get(field)
        if isinstance(nested, list):
            import_semantic_terms(db, parent_id, nested, f"{relation_prefix}:{field}",
                                  provenance, status, timestamp)
    for index, participant in enumerate(value.get("participants") or []):
        if not isinstance(participant, dict):
            continue
        entity = participant.get("entity")
        if not isinstance(entity, dict):
            continue
        entity_key = entity.get("id") or entity.get("name") or entity.get("lemma")
        if not entity_key:
            continue
        entity_name = entity.get("name") or entity.get("lemma") or str(entity_key)
        entity_id = semantic_node_id(entity_key)
        ensure_semantic_node(db, entity_id, "entity", str(entity_name), {
            "knowledge_graph_import": True, "semantic_id": str(entity_key),
            "entity_type": entity.get("type", "entity"),
        }, timestamp)
        role = str(participant.get("role") or "participant")
        ensure_semantic_relation(
            db, f"{provenance['entry_id']}:atomic:{provenance['atomic_fact_id']}:participant:{index}",
            parent_id, entity_id, f"participant:{role}", status, provenance, timestamp,
        )
        import_semantic_terms(db, parent_id, entity, f"{relation_prefix}:participant:{index}",
                              provenance, status, timestamp)

def set_event_proposition_reference(db: Session, event_node: GraphNode,
                                    fact: GraphFact, timestamp: str) -> None:
    """Attach an explicitly designated proposition fact to its event node."""
    if event_node.node_type != "event" or fact.subject_id != event_node.id:
        return
    if fact.predicate == "causes":
        return
    metadata = load_json(event_node.metadata_json, {})
    current_fact_id = metadata.get("event_proposition_fact_id")
    if current_fact_id == fact.id:
        return
    if isinstance(current_fact_id, str):
        current_fact = db.get(GraphFact, current_fact_id)
        if (
            current_fact is not None and current_fact.valid_to is None
            and current_fact.subject_id == event_node.id
            and (
                current_fact.status == "verified"
                or fact.status != "verified"
            )
        ):
            return
    previous = dict(metadata)
    metadata["event_proposition_fact_id"] = fact.id
    event_node.metadata_json = dump_json(metadata)
    event_node.updated_at = timestamp
    record_revision(db, "node", event_node.id, "link_event_proposition", {
        "previous_metadata": previous,
        "event_proposition_fact_id": fact.id,
    })


def downgrade_imported_causal_fact(db: Session, logical_key: str,
                                   source_id: str, target_id: str,
                                   timestamp: str) -> None:
    """Make a previously imported causal edge unusable when its event contract breaks."""
    fact = db.scalar(select(GraphFact).where(
        GraphFact.logical_key == logical_key,
        GraphFact.valid_to.is_(None),
    ).order_by(GraphFact.recorded_at.desc()))
    if fact is not None and fact.predicate == "causes":
        source = load_json(fact.source_json, {})
        if source.get("type") == "knowledge-base" and fact.status != "unverified":
            previous_status = fact.status
            fact.status = "unverified"
            fact.confidence = 0.0
            fact.recorded_at = timestamp
            record_revision(db, "fact", logical_key, "downgrade_invalid_causal_contract", {
                "previous_status": previous_status,
                "status": "unverified",
                "reason": "missing-or-unverified-event-proposition",
            })
    relation_key = logical_key + ":relation"
    relation = db.scalar(select(GraphRelation).where(
        GraphRelation.logical_key == relation_key,
        GraphRelation.valid_to.is_(None),
    ).order_by(GraphRelation.recorded_at.desc()))
    if relation is not None:
        source = load_json(relation.source_json, {})
        if source.get("type") == "knowledge-base":
            ensure_semantic_relation(
                db, relation_key, source_id, target_id, "causes",
                "unverified", source, timestamp,
            )


def verified_event_proposition(db: Session, event_node: GraphNode) -> GraphFact | None:
    if event_node.node_type != "event":
        return None
    metadata = load_json(event_node.metadata_json, {})
    fact_id = metadata.get("event_proposition_fact_id")
    if not isinstance(fact_id, str) or not fact_id:
        return None
    fact = db.get(GraphFact, fact_id)
    if (
        fact is None or fact.status != "verified" or fact.valid_to is not None
        or fact.subject_id != event_node.id or fact.predicate == "causes"
    ):
        return None
    return fact


def migrate_semantic_node_identities(db: Session, canonical_ids: set[str], timestamp: str) -> int:
    """Merge legacy semantic:<ontology-id> nodes into their canonical ontology identities."""
    migrated = 0
    legacy_nodes = db.scalars(select(GraphNode).where(GraphNode.id.like("semantic:%"))).all()
    for legacy in legacy_nodes:
        metadata = load_json(legacy.metadata_json, {})
        canonical_id = str(metadata.get("semantic_id") or legacy.id.removeprefix("semantic:"))
        if canonical_id not in canonical_ids or canonical_id == legacy.id:
            continue
        canonical = db.get(GraphNode, canonical_id)
        if canonical is None:
            canonical = GraphNode(
                id=canonical_id, node_type=legacy.node_type, name=legacy.name,
                aliases_json=legacy.aliases_json, metadata_json=legacy.metadata_json,
                created_at=legacy.created_at, updated_at=timestamp,
            )
            db.add(canonical)
            db.flush()
        else:
            aliases = list(dict.fromkeys([
                *load_json(canonical.aliases_json, []),
                legacy.name,
                *load_json(legacy.aliases_json, []),
            ]))
            canonical.aliases_json = dump_json(aliases)
            canonical_metadata = load_json(canonical.metadata_json, {})
            canonical.metadata_json = dump_json({**metadata, **canonical_metadata})
            canonical.updated_at = timestamp

        for fact in db.scalars(select(GraphFact).where(GraphFact.subject_id == legacy.id)).all():
            fact.subject_id = canonical_id
        for fact in db.scalars(select(GraphFact)).all():
            value = load_json(fact.value_json)
            if isinstance(value, dict) and value.get("object_node_id") == legacy.id:
                value["object_node_id"] = canonical_id
                fact.value_json = dump_json(value)
        for relation in db.scalars(select(GraphRelation)).all():
            if relation.source_node_id == legacy.id:
                relation.source_node_id = canonical_id
            if relation.target_node_id == legacy.id:
                relation.target_node_id = canonical_id
        record_revision(db, "node", canonical_id, "merge_legacy_semantic_identity", {
            "merged_node_id": legacy.id, "canonical_node_id": canonical_id,
        }, "ontology_migration")
        db.delete(legacy)
        migrated += 1
    if migrated:
        db.flush()
    return migrated


def initialize_knowledge_graph() -> None:
    """Import existing assistant knowledge once, without overwriting graph edits."""
    from .database import SessionLocal

    knowledge_path = PROJECT_ROOT / "app" / "static" / "assistant" / "knowledge" / "knowledge-base.json"
    if not knowledge_path.is_file():
        return
    ontology_path = PROJECT_ROOT / "app" / "static" / "assistant" / "knowledge" / "game-concepts.json"
    try:
        payload = json.loads(knowledge_path.read_text(encoding="utf-8"))
        ontology = json.loads(ontology_path.read_text(encoding="utf-8")) if ontology_path.is_file() else {}
    except (OSError, ValueError):
        return

    with SessionLocal() as db:
        imported = 0
        timestamp = now_iso()
        concepts = [item for item in ontology.get("concepts", []) if isinstance(item, dict) and item.get("id")]
        for concept in concepts:
            node_id = str(concept["id"])
            node = db.get(GraphNode, node_id)
            if node is None:
                node = GraphNode(
                    id=node_id,
                    node_type=str(concept.get("type") or "concept"),
                    name=str(concept.get("name") or node_id),
                    aliases_json=dump_json(concept.get("aliases") or []),
                    metadata_json=dump_json({
                        "description": concept.get("description", ""),
                        "source": concept.get("source"),
                        "ontology_version": ontology.get("version"),
                    }),
                    created_at=timestamp,
                    updated_at=timestamp,
                )
                db.add(node)
                record_revision(db, "node", node_id, "import", {
                    "name": node.name, "node_type": node.node_type,
                    "aliases": concept.get("aliases") or [],
                })
            else:
                node.name = str(concept.get("name") or node.name)
                node.node_type = str(concept.get("type") or node.node_type)
                node.aliases_json = dump_json(concept.get("aliases") or [])
                node.updated_at = timestamp

        db.flush()
        concept_ids = {str(item["id"]) for item in concepts}
        migrate_semantic_node_identities(db, concept_ids, timestamp)
        for concept in concepts:
            source_id = str(concept["id"])
            declared = []
            if concept.get("parent"):
                declared.append((str(concept["parent"]), "is_a", "verified"))
            for relation_type, targets in (concept.get("relations") or {}).items():
                for target_id in (targets if isinstance(targets, list) else [targets]):
                    if target_id:
                        declared.append((str(target_id), str(relation_type), "unverified"))
            for field in ("targets", "target_concepts", "default_targets", "capabilities", "actions"):
                for target_id in concept.get(field) or []:
                    declared.append((str(target_id), field, "unverified"))
            if concept.get("capability"):
                declared.append((str(concept["capability"]), "uses_capability", "unverified"))
            for target_id, relation_type, relation_status in declared:
                if target_id not in concept_ids:
                    placeholder = db.get(GraphNode, target_id)
                    if placeholder is None:
                        db.add(GraphNode(
                            id=target_id, node_type="concept", name=target_id,
                            aliases_json="[]", metadata_json="{}",
                            created_at=timestamp, updated_at=timestamp,
                        ))
                logical_key = "ontology:" + relation_type + ":" + source_id + ":" + target_id
                exists = db.scalar(select(GraphRelation.id).where(
                    GraphRelation.logical_key == logical_key, GraphRelation.valid_to.is_(None)
                ))
                assertion = db.scalar(select(GraphFact).where(
                    GraphFact.logical_key == logical_key, GraphFact.valid_to.is_(None)
                ).order_by(GraphFact.recorded_at.desc()))
                if assertion is None:
                    assertion = GraphFact(
                        logical_key=logical_key, subject_id=source_id,
                        predicate=relation_type,
                        value_json=dump_json({"object_node_id": target_id}),
                        status=relation_status,
                        confidence=1.0 if relation_status == "verified" else 0.0,
                        source_json=dump_json(build_provenance(
                            channel="preloaded_knowledge",
                            source_id="ontology:game-concepts.json", author=None,
                            recorded_at=timestamp, method="ontology-import",
                            record_type="assertion", type="ontology",
                            file="game-concepts.json",
                        )),
                        context_json="{}", recorded_at=timestamp,
                    )
                    db.add(assertion)
                    db.flush()
                    record_revision(db, "fact", logical_key, "import_ontology_assertion", {
                        "assertion_id": assertion.id, "subject_id": source_id,
                        "predicate": relation_type, "object_node_id": target_id,
                        "status": relation_status,
                    })
                if not exists:
                    projection = GraphRelation(
                        logical_key=logical_key, source_node_id=source_id,
                        target_node_id=target_id, relation_type=relation_type,
                        assertion_id=assertion.id,
                        status=assertion.status, confidence=assertion.confidence,
                        source_json=assertion.source_json, recorded_at=timestamp,
                    )
                    db.add(projection)
                    record_revision(db, "relation_projection", logical_key, "materialize", {
                        "assertion_id": assertion.id,
                    })
        db.flush()

        # Retire legacy sentence-shaped imports. Keep their revision history, but do not expose them as current graph facts.
        legacy_sentences = db.scalars(select(GraphFact).where(
            GraphFact.valid_to.is_(None),
            GraphFact.predicate.in_(["kind", "statement"])
        )).all()
        for legacy_fact in legacy_sentences:
            source = load_json(legacy_fact.source_json, {})
            value = load_json(legacy_fact.value_json)
            if source.get("type") == "knowledge-base" and (
                legacy_fact.predicate in {"kind", "statement"}
                or (isinstance(value, str) and not source.get("atomic_fact_id"))
            ):
                legacy_fact.valid_to = timestamp

        for entry in payload.get("entries", []):
            if not isinstance(entry, dict):
                continue
            facts = entry.get("facts") if isinstance(entry.get("facts"), dict) else {}
            name = str(facts.get("name") or facts.get("subject") or entry.get("id") or "").strip()
            if not name:
                continue
            entry_node_id = str((entry.get("concept_refs") or [None])[0] or ("entry:" + str(entry.get("id", ""))))
            structured_subject = next((
                item.get("subject") for item in (entry.get("atomicFacts") or [])
                if isinstance(item, dict) and isinstance(item.get("subject"), dict)
                and item["subject"].get("id")
            ), None)
            node_id = (str(structured_subject["id"]) if str(structured_subject["id"]) in concept_ids else semantic_node_id(structured_subject["id"])) if structured_subject else entry_node_id
            node_name = str((structured_subject or {}).get("name") or name)
            if structured_subject:
                node = ensure_semantic_node(
                    db, node_id, str(structured_subject.get("type") or "entity"), node_name,
                    {"knowledge_graph_import": True, "semantic_id": str(structured_subject["id"]),
                     "entry_id": entry.get("id")}, timestamp,
                )
            else:
                node = db.get(GraphNode, node_id)
                if node is None:
                    node = GraphNode(
                        id=node_id, node_type="entity", name=node_name,
                        aliases_json=dump_json([]), metadata_json=dump_json({"entry_id": entry.get("id")}),
                        created_at=timestamp, updated_at=timestamp,
                    )
                    db.add(node)
                    record_revision(db, "node", node_id, "create", {"name": node_name, "node_type": "entity"})
            status = (entry.get("verification") or {}).get("status", "unverified")
            if status not in ALLOWED_STATUSES:
                status = "unverified"
            properties = dict(facts.get("properties") or {})
            atomic_facts = [
                item for item in (entry.get("atomicFacts") or [])
                if isinstance(item, dict)
            ]
            # Event descriptions must be imported before explicit causal edges,
            # regardless of their order in the source entry.
            atomic_facts.sort(key=lambda item: item.get("eventProposition") is not True)
            for atomic_fact in atomic_facts:
                predicate = str(atomic_fact.get("predicate") or "").strip()
                value = atomic_fact.get("object")
                atomic_id = str(atomic_fact.get("id") or "")
                if not predicate or not atomic_id or not isinstance(value, (str, int, float, bool, dict, list)):
                    continue
                logical_key = str(entry.get("id", node_id)) + ":atomic:" + atomic_id
                fact_subject = atomic_fact.get("subject") if isinstance(atomic_fact.get("subject"), dict) else {}
                subject_key = fact_subject.get("id") or node_id
                subject_node_id = str(subject_key) if db.get(GraphNode, str(subject_key)) else semantic_node_id(subject_key) if fact_subject.get("id") else node_id
                subject_node = ensure_semantic_node(
                    db, subject_node_id, str(fact_subject.get("type") or "entity"),
                    str(fact_subject.get("name") or name),
                    {"knowledge_graph_import": True, "semantic_id": str(subject_key),
                     "entry_id": entry.get("id")}, timestamp,
                )
                object_value = value if isinstance(value, dict) else {"value": value}
                object_key = object_value.get("id") or atomic_id
                object_node_id = str(object_key) if db.get(GraphNode, str(object_key)) else semantic_node_id(object_key)
                object_name = (
                    object_value.get("name")
                    or object_value.get("head", {}).get("lemma")
                    or object_value.get("verb", {}).get("lemma")
                    or " ".join(str(part.get("lemma")) for part in object_value.get("phrase", [])
                                if isinstance(part, dict) and part.get("lemma"))
                    or str(object_key)
                )
                object_node = ensure_semantic_node(
                    db, object_node_id, str(object_value.get("type") or "value"),
                    str(object_name),
                    {"knowledge_graph_import": True, "entry_id": entry.get("id"),
                     "atomic_fact_id": atomic_id, "semantic_id": str(object_key)},
                    timestamp,
                )
                is_event_proposition = atomic_fact.get("eventProposition") is True
                if is_event_proposition and (
                    subject_node.node_type != "event" or predicate == "causes"
                ):
                    continue
                if predicate == "causes":
                    if (
                        subject_node.node_type != "event"
                        or object_node.node_type != "event"
                        or is_event_proposition
                    ):
                        downgrade_imported_causal_fact(
                            db, logical_key, subject_node.id, object_node.id, timestamp,
                        )
                        continue
                    cause_fact = verified_event_proposition(db, subject_node)
                    effect_fact = verified_event_proposition(db, object_node)
                    if (
                        cause_fact is None or effect_fact is None
                        or cause_fact.id == effect_fact.id
                    ):
                        downgrade_imported_causal_fact(
                            db, logical_key, subject_node.id, object_node.id, timestamp,
                        )
                        continue
                provenance = build_provenance(
                    channel="preloaded_knowledge",
                    source_id=("knowledge-base-entry:" + str(entry.get("id"))) if entry.get("id") else None,
                    author=entry.get("author"),
                    recorded_at=timestamp,
                    method="knowledge-base-import",
                    record_type="assertion",
                    type="knowledge-base", entry_id=entry.get("id"),
                    atomic_fact_id=atomic_id,
                )
                ensure_semantic_relation(
                    db, logical_key + ":relation", subject_node.id, object_node.id,
                    predicate, status, provenance, timestamp,
                )
                import_semantic_terms(
                    db, object_node.id, object_value, "object",
                    provenance, status, timestamp,
                )
                existing = db.scalar(select(GraphFact).where(
                    GraphFact.logical_key == logical_key, GraphFact.valid_to.is_(None)
                ).order_by(GraphFact.recorded_at.desc()))
                if existing and (
                    existing.subject_id == subject_node_id
                    and existing.predicate == predicate
                    and load_json(existing.value_json) == {"object_node_id": object_node_id}
                    and existing.status == status
                ):
                    if is_event_proposition:
                        set_event_proposition_reference(db, subject_node, existing, timestamp)
                    continue
                operation = "update" if existing else "import"
                if existing:
                    existing.subject_id = subject_node_id
                    existing.predicate = predicate
                    existing.value_json = dump_json({"object_node_id": object_node_id})
                    existing.status = status
                    existing.confidence = 1.0 if status == "verified" else 0.0
                    existing.source_json = dump_json(provenance)
                    existing.context_json = "{}"
                    existing.recorded_at = timestamp
                    existing.valid_from = None
                    existing.valid_to = None
                    existing.supersedes_id = None
                else:
                    imported_fact = GraphFact(
                        logical_key=logical_key, subject_id=subject_node_id, predicate=predicate,
                        value_json=dump_json({"object_node_id": object_node_id}), status=status,
                        confidence=1.0 if status == "verified" else 0.0,
                        source_json=dump_json(provenance), context_json="{}", recorded_at=timestamp,
                    )
                    db.add(imported_fact)
                    db.flush()
                if is_event_proposition:
                    set_event_proposition_reference(db, subject_node, existing or imported_fact, timestamp)
                record_revision(db, "fact", logical_key, operation, {
                    "subject_id": subject_node_id, "predicate": predicate,
                    "value": {"object_node_id": object_node_id}, "status": status,
                })
                imported += 1

            for predicate, value in properties.items():
                # Free-form strings are descriptions, not atomic graph facts.
                if not isinstance(value, (int, float, bool, type(None))):
                    continue
                logical_key = str(entry.get("id", node_id)) + ":" + str(predicate)
                exists = db.scalar(select(GraphFact.id).where(
                    GraphFact.logical_key == logical_key, GraphFact.valid_to.is_(None)
                ))
                if exists:
                    continue
                fact = GraphFact(
                    logical_key=logical_key, subject_id=node_id, predicate=str(predicate),
                    value_json=dump_json(value), status=status,
                    confidence=1.0 if status == "verified" else 0.0,
                    source_json=dump_json(build_provenance(
                        channel="preloaded_knowledge",
                        source_id=("knowledge-base-entry:" + str(entry.get("id"))) if entry.get("id") else None,
                        author=entry.get("author"),
                        recorded_at=timestamp, method="knowledge-base-import",
                        record_type="assertion", type="knowledge-base",
                        entry_id=entry.get("id"),
                        review=(entry.get("verification") or {}).get("review"),
                    )),
                    context_json="{}", recorded_at=timestamp,
                )
                db.add(fact)
                record_revision(db, "fact", logical_key, "import", {
                    "subject_id": node_id, "predicate": predicate, "value": value, "status": status
                })
                imported += 1

        for fact in db.scalars(select(GraphFact)).all():
            if not fact.assertion_json:
                fact.assertion_json = dump_json(assertion_from_fact(fact))
        for evidence in db.scalars(select(GraphEvidence)).all():
            if not evidence.assertion_id:
                evidence.assertion_id = evidence.fact_id
        for derivation in db.scalars(select(GraphDerivation)).all():
            if not derivation.derived_assertion_id:
                derivation.derived_assertion_id = derivation.derived_fact_id
        for dependency in db.scalars(select(GraphDependency)).all():
            if not dependency.premise_assertion_id:
                dependency.premise_assertion_id = dependency.premise_fact_id
        for relation in db.scalars(select(GraphRelation)).all():
            if relation.assertion_id:
                continue
            linked_fact = None
            if relation.logical_key.endswith(":relation"):
                fact_key = relation.logical_key[:-len(":relation")]
                linked_fact = db.scalar(select(GraphFact).where(
                    GraphFact.logical_key == fact_key, GraphFact.valid_to.is_(None)
                ).order_by(GraphFact.recorded_at.desc()))
            if linked_fact is None:
                linked_fact = db.scalar(select(GraphFact).where(
                    GraphFact.logical_key == relation.logical_key, GraphFact.valid_to.is_(None)
                ).order_by(GraphFact.recorded_at.desc()))
            if linked_fact is None:
                linked_fact = GraphFact(
                    logical_key=relation.logical_key, subject_id=relation.source_node_id,
                    predicate=relation.relation_type,
                    value_json=dump_json({"object_node_id": relation.target_node_id}),
                    status=relation.status, confidence=relation.confidence,
                    source_json=relation.source_json, context_json="{}",
                    recorded_at=relation.recorded_at,
                    valid_from=relation.valid_from, valid_to=relation.valid_to,
                    supersedes_id=relation.supersedes_id,
                )
                db.add(linked_fact)
                db.flush()
                record_revision(db, "assertion", relation.logical_key, "adopt_legacy_relation", {
                    "assertion_id": linked_fact.id, "legacy_relation_id": relation.id,
                }, "graph_migration")
            relation.assertion_id = linked_fact.id
        db.commit()




@router.post("/derivations", status_code=201)
def create_derivation(payload: DerivationCreate, db: Session = Depends(get_db)):
    """Persist a conclusion only when it follows from a separately verified rule."""
    if db.get(GraphNode, payload.subject_id) is None:
        raise HTTPException(status_code=404, detail="Узел-субъект не найден.")
    rule_fact = db.get(GraphFact, payload.rule_fact_id)
    if (
        rule_fact is None or rule_fact.status != "verified"
        or rule_fact.valid_to is not None or rule_fact.predicate != "logical_rule"
    ):
        raise HTTPException(
            status_code=409,
            detail="Для вывода требуется отдельный подтверждённый факт с predicate=logical_rule.",
        )
    rule_value = load_json(rule_fact.value_json, {})
    if not isinstance(rule_value, dict) or not isinstance(rule_value.get("expression"), dict):
        raise HTTPException(status_code=422, detail="Факт правила должен содержать expression.")
    rule_expression = normalize_formula_expression(rule_value["expression"])
    conclusion = normalize_formula_expression(payload.expression)
    validate_formula_expression(rule_expression, db)
    validate_formula_expression(conclusion, db)
    base_claim = {"subject_id": payload.subject_id, "predicate": payload.predicate}
    if isinstance(payload.value, bool):
        expected_claim = base_claim
        expected_shape = "not" if payload.value is False else "atom"
    else:
        expected_claim = {**base_claim, "value": payload.value}
        expected_shape = "atom"
    conclusion_atom = conclusion.get("child") if conclusion.get("type") == "not" else conclusion
    if (
        conclusion.get("type") != expected_shape
        or not isinstance(conclusion_atom, dict)
        or conclusion_atom.get("type") != "atom"
        or conclusion_atom.get("claim") != expected_claim
        or "fact_id" in conclusion_atom
        or conclusion_atom.get("evidence", {}).get("status") != "unknown"
        or not _contains_claim(rule_expression, expected_claim)
    ):
        raise HTTPException(
            status_code=422,
            detail="Заключение должно точно соответствовать создаваемому факту и присутствовать в правиле.",
        )
    if _contains_inline_verified_atom(rule_expression) or _contains_inline_verified_atom(conclusion):
        raise HTTPException(
            status_code=422,
            detail="Доказательство не может повышать статус за счёт inline evidence со статусом verified.",
        )

    premise_ids = list(dict.fromkeys(payload.premise_fact_ids))
    if len(premise_ids) != len(payload.premise_fact_ids):
        raise HTTPException(status_code=422, detail="Список premise_fact_ids не должен содержать повторы.")
    rule_references = set(_all_fact_reference_ids(rule_expression))
    if not set(premise_ids).issubset(rule_references):
        raise HTTPException(
            status_code=422,
            detail="Каждая предпосылка должна быть явно связана с подтверждённым правилом.",
        )
    premises = [db.get(GraphFact, fact_id) for fact_id in premise_ids]
    if any(
        item is None or item.status != "verified" or item.valid_to is not None
        for item in premises
    ):
        raise HTTPException(status_code=409, detail="Все предпосылки вывода должны быть подтверждены.")

    entailment = check_entailment(
        [rule_expression, *[
            {"type": "atom", "fact_id": fact_id} for fact_id in premise_ids
        ]],
        conclusion,
        resolve_fact=lambda fact_id: _resolve_verified_fact(db, fact_id),
    )
    if entailment["status"] != "entailed":
        raise HTTPException(
            status_code=409,
            detail={
                "message": "Заключение не следует из подтверждённого правила и указанных предпосылок.",
                "entailment": entailment,
            },
        )

    dependency_ids = list(dict.fromkeys([rule_fact.id, *premise_ids]))
    watched_fact_ids = list(dict.fromkeys([
        *dependency_ids,
        *_all_fact_reference_ids(rule_expression),
        *_all_fact_reference_ids(conclusion),
    ]))
    if not watched_fact_ids:
        raise HTTPException(status_code=422, detail="У вывода отсутствуют зависимости от графа знаний.")
    timestamp = now_iso()
    candidates = db.scalars(select(GraphFact).where(
        GraphFact.logical_key == payload.logical_key,
        GraphFact.value_json == dump_json(payload.value),
        GraphFact.valid_to.is_(None),
    ).order_by(GraphFact.recorded_at.desc())).all()
    fact = next((
        item for item in candidates
        if load_json(item.source_json, {}).get("type") == "logical-derivation"
    ), None)
    confidence = min([rule_fact.confidence, *[item.confidence for item in premises]])
    if fact is None:
        fact = GraphFact(
            logical_key=payload.logical_key, subject_id=payload.subject_id,
            predicate=payload.predicate, value_json=dump_json(payload.value),
            status="verified", confidence=confidence,
            source_json=dump_json(build_derived_provenance(
                db, rule_fact, premise_ids, actor=payload.actor,
                derivation_type="explicit-logical-derivation", source=payload.source,
            )),
            context_json="{}", recorded_at=timestamp,
        )
        db.add(fact)
        db.flush()
    elif fact.subject_id != payload.subject_id or fact.predicate != payload.predicate:
        raise HTTPException(status_code=409, detail="Ключ вывода уже используется для другого утверждения.")

    if _would_create_dependency_cycle(db, fact.id, watched_fact_ids):
        raise HTTPException(
            status_code=409,
            detail="Создание такой зависимости образует цикл доказательства.",
        )

    proof = {
        "status": "entailed",
        "rule_fact_id": rule_fact.id,
        "premise_fact_ids": premise_ids,
        "result": entailment,
    }
    existing_derivations = db.scalars(select(GraphDerivation).where(
        GraphDerivation.derived_fact_id == fact.id,
        GraphDerivation.rule_fact_id == rule_fact.id,
        GraphDerivation.active.is_(True),
    )).all()
    for existing_derivation in existing_derivations:
        if load_json(existing_derivation.premise_fact_ids_json, []) != premise_ids:
            continue
        existing_prompt = db.scalar(select(GraphVerificationPrompt).where(
            GraphVerificationPrompt.derivation_id == existing_derivation.id
        ).order_by(GraphVerificationPrompt.created_at.desc()))
        return {
            "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
            "derivation_id": existing_derivation.id,
            "rule_fact_id": rule_fact.id,
            "premise_fact_ids": premise_ids,
            "watched_fact_ids": watched_fact_ids,
            "proof": load_json(existing_derivation.proof_json, {}),
            "verification_prompt_id": existing_prompt.id if existing_prompt else None,
            "reused": True,
        }

    derivation = GraphDerivation(
        derived_fact_id=fact.id,
        derived_assertion_id=fact.id,
        expression_json=dump_json(conclusion),
        rule_fact_id=rule_fact.id,
        premise_fact_ids_json=dump_json(premise_ids),
        proof_json=dump_json(proof),
        active=True,
        recorded_at=timestamp,
    )
    db.add(derivation)
    db.flush()
    merge_derivation_provenance(
        fact, build_derived_provenance(
            db, rule_fact, premise_ids, actor=payload.actor,
            derivation_type="explicit-logical-derivation", source=payload.source,
            dependency_fact_ids=watched_fact_ids,
        )
    )
    for premise_id in watched_fact_ids:
        db.add(GraphDependency(derivation_id=derivation.id, premise_fact_id=premise_id, premise_assertion_id=premise_id))
    db.flush()
    # Every new logical conclusion enters human corroboration, but the question
    # remains neutral and can be specialized by the inference layer when available.
    verification_prompt = GraphVerificationPrompt(
        derivation_id=derivation.id, target_fact_id=fact.id,
        question=(payload.verification_question or
                  "Соответствует ли этот вывод твоим наблюдениям? Если нет, расскажи, что именно расходится.").strip(),
        rationale=payload.verification_rationale.strip(),
        status="pending", created_at=timestamp,
    )
    db.add(verification_prompt)
    db.flush()
    record_revision(db, "verification_prompt", verification_prompt.id, "created", {
        "derivation_id": derivation.id, "target_fact_id": fact.id,
        "question": verification_prompt.question,
        "rationale": verification_prompt.rationale, "status": "pending",
    }, payload.actor)
    record_revision(db, "fact", fact.logical_key, "derive", {
        "fact_id": fact.id, "derivation_id": derivation.id,
        "rule_fact_id": rule_fact.id, "premise_fact_ids": premise_ids,
        "watched_fact_ids": watched_fact_ids,
        "conclusion": conclusion, "proof": proof,
        "status": fact.status, "confidence": fact.confidence,
    }, payload.actor)
    recalculate_derived_facts(db, set(watched_fact_ids))
    db.commit()
    db.refresh(fact)
    return {
        "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
        "derivation_id": derivation.id,
        "rule_fact_id": rule_fact.id,
        "premise_fact_ids": premise_ids,
        "watched_fact_ids": watched_fact_ids,
        "proof": proof,
        "verification_prompt_id": verification_prompt.id if verification_prompt else None,
    }

@router.post("/derivations/relational", status_code=201)
def create_relational_derivation(
    payload: RelationalDerivationCreate,
    db: Session = Depends(get_db),
):
    """Persist one exact variable substitution as a provenance-backed derivation."""
    rule_fact = db.get(GraphFact, payload.rule_fact_id)
    if (rule_fact is None or rule_fact.predicate != "logical_rule"
            or rule_fact.status != "verified" or rule_fact.valid_to is not None):
        raise HTTPException(status_code=409, detail="Требуется активное подтверждённое логическое правило.")
    rule_value = load_json(rule_fact.value_json, {})
    pattern = rule_value.get("pattern") if isinstance(rule_value, dict) else None
    if not isinstance(pattern, dict):
        raise HTTPException(status_code=422, detail="Правило не содержит relational pattern.")
    premise_ids = list(dict.fromkeys(payload.premise_fact_ids))
    if len(premise_ids) != len(payload.premise_fact_ids):
        raise HTTPException(status_code=422, detail="Предпосылки не должны повторяться.")
    premises = [db.get(GraphFact, fact_id) for fact_id in premise_ids]
    if any(item is None or item.status != "verified" or item.valid_to is not None for item in premises):
        raise HTTPException(status_code=409, detail="Все предпосылки должны быть подтверждены и актуальны.")

    fact_records = [{
        "id": item.id, "subject_id": item.subject_id, "predicate": item.predicate,
        "value": load_json(item.value_json), "status": item.status, "valid_to": item.valid_to,
    } for item in premises]
    try:
        matches = match_relation_rule({
            "premises": pattern.get("premises"),
            "conclusion": pattern.get("conclusion"),
        }, fact_records, max_matches=25)
    except FormulaValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    match = next((item for item in matches
                  if item["premise_fact_ids"] == premise_ids
                  and item["bindings"] == payload.bindings), None)
    if match is None:
        raise HTTPException(status_code=409, detail="Подстановка не подтверждается указанными фактами.")
    conclusion = match["conclusion"]
    subject_id = conclusion["subject_id"]
    predicate = conclusion["predicate"]
    value = conclusion["value"]
    if not isinstance(subject_id, str) or db.get(GraphNode, subject_id) is None:
        raise HTTPException(status_code=404, detail="Узел заключения не найден.")
    if not isinstance(predicate, str) or not predicate or len(predicate) > 160:
        raise HTTPException(status_code=422, detail="Некорректный predicate заключения.")

    rule_id = str(rule_value.get("rule_id") or rule_fact.logical_key)
    # The fact identity is the proposition, not the proof path. Independent
    # rules must be able to add alternative derivations to the same conclusion.
    identity = dump_json(conclusion)
    stable_id = str(uuid.uuid5(uuid.NAMESPACE_URL, identity))
    logical_key = ("derived-relational:" + stable_id)[:240]
    timestamp = now_iso()
    fact = db.scalar(select(GraphFact).where(
        GraphFact.logical_key == logical_key,
        GraphFact.valid_to.is_(None),
    ).order_by(GraphFact.recorded_at.desc()))
    if fact is None:
        fact = GraphFact(
            logical_key=logical_key, subject_id=subject_id, predicate=predicate,
            value_json=dump_json(value), status="verified",
            confidence=min([rule_fact.confidence, *[item.confidence for item in premises]]),
            source_json=dump_json({
                **build_derived_provenance(
                    db, rule_fact, premise_ids, actor=payload.actor,
                    derivation_type="relational-rule-inference", source=payload.source,
                ),
                "rule_id": rule_id,
            }),
            context_json="{}", recorded_at=timestamp,
        )
        db.add(fact)
        db.flush()
    elif fact.subject_id != subject_id or fact.predicate != predicate or fact.value_json != dump_json(value):
        raise HTTPException(status_code=409, detail="Ключ вывода уже занят несовместимым фактом.")

    watched_ids = list(dict.fromkeys([rule_fact.id, *premise_ids]))
    if _would_create_dependency_cycle(db, fact.id, watched_ids):
        raise HTTPException(status_code=409, detail="Создание вывода образует цикл зависимостей.")
    existing = db.scalars(select(GraphDerivation).where(
        GraphDerivation.derived_fact_id == fact.id,
        GraphDerivation.rule_fact_id == rule_fact.id,
        GraphDerivation.active.is_(True),
    )).all()
    for derivation in existing:
        proof = load_json(derivation.proof_json, {})
        if (load_json(derivation.premise_fact_ids_json, []) == premise_ids
                and proof.get("bindings") == payload.bindings
                and proof.get("kind") == "relational-rule"):
            prompt = db.scalar(select(GraphVerificationPrompt).where(
                GraphVerificationPrompt.derivation_id == derivation.id
            ).order_by(GraphVerificationPrompt.created_at.desc()))
            return {
                "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
                "derivation_id": derivation.id, "rule_fact_id": rule_fact.id,
                "premise_fact_ids": premise_ids, "proof": proof,
                "verification_prompt_id": prompt.id if prompt else None, "reused": True,
            }

    proof = {
        "kind": "relational-rule", "status": "entailed",
        "rule_fact_id": rule_fact.id, "rule_id": rule_id,
        "rule_source": load_json(rule_fact.source_json, {}),
        "pattern": pattern, "bindings": payload.bindings,
        "premise_fact_ids": premise_ids, "conclusion": conclusion,
        "premise_sources": {
            item.id: load_json(item.source_json, {}) for item in premises
        },
    }
    derivation = GraphDerivation(
        derived_fact_id=fact.id, expression_json=dump_json(conclusion),
        rule_fact_id=rule_fact.id, premise_fact_ids_json=dump_json(premise_ids),
        proof_json=dump_json(proof), active=True, recorded_at=timestamp,
    )
    db.add(derivation)
    db.flush()
    merge_derivation_provenance(
        fact, build_derived_provenance(
            db, rule_fact, premise_ids, actor=payload.actor,
            derivation_type="relational-rule-inference", source=payload.source,
            dependency_fact_ids=watched_ids,
        )
    )
    for premise_id in watched_ids:
        db.add(GraphDependency(derivation_id=derivation.id, premise_fact_id=premise_id))
    db.flush()
    prompt = GraphVerificationPrompt(
        derivation_id=derivation.id, target_fact_id=fact.id,
        question=(payload.verification_question or
                  "Соответствует ли этот вывод твоим наблюдениям? Если нет, расскажи, что именно расходится.").strip(),
        rationale=payload.verification_rationale.strip(),
        status="pending", created_at=timestamp,
    )
    db.add(prompt)
    db.flush()
    record_revision(db, "verification_prompt", prompt.id, "created", {
        "derivation_id": derivation.id, "target_fact_id": fact.id,
        "question": prompt.question, "rationale": prompt.rationale, "status": "pending",
    }, payload.actor)
    record_revision(db, "fact", fact.logical_key, "derive_relational", {
        "fact_id": fact.id, "derivation_id": derivation.id,
        "rule_fact_id": rule_fact.id, "premise_fact_ids": premise_ids,
        "bindings": payload.bindings, "conclusion": conclusion, "proof": proof,
    }, payload.actor)
    recalculate_derived_facts(db, set(watched_ids))
    db.commit()
    db.refresh(fact)
    return {
        "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
        "derivation_id": derivation.id, "rule_fact_id": rule_fact.id,
        "premise_fact_ids": premise_ids, "watched_fact_ids": watched_ids,
        "bindings": payload.bindings, "proof": proof,
        "verification_prompt_id": prompt.id,
    }


def run_relational_inference(
    db: Session,
    *,
    max_rounds: int = 3,
    max_new_derivations: int = 20,
) -> dict[str, Any]:
    """Apply active verified relational rules to the graph until a bounded fixpoint.

    Each round sees conclusions from earlier rounds. Every new conclusion is
    persisted through the same provenance/dependency path as an explicit
    relational derivation. Only verified, current facts and rules participate.
    """
    if not 1 <= max_rounds <= 5 or not 1 <= max_new_derivations <= 100:
        raise ValueError("Invalid relational inference bounds.")

    created = 0
    reused = 0
    rounds = 0
    rule_count = 0
    seen_matches: set[tuple[str, tuple[str, ...], str]] = set()

    for round_index in range(max_rounds):
        rules = db.scalars(select(GraphFact).where(
            GraphFact.predicate == "logical_rule",
            GraphFact.status == "verified",
            GraphFact.valid_to.is_(None),
        ).order_by(GraphFact.recorded_at, GraphFact.id).limit(25)).all()
        rule_count = len(rules)
        if not rules:
            break

        facts = db.scalars(select(GraphFact).where(
            GraphFact.status == "verified",
            GraphFact.valid_to.is_(None),
        ).order_by(GraphFact.recorded_at, GraphFact.id).limit(5000)).all()
        fact_records = [{
            "id": item.id,
            "subject_id": item.subject_id,
            "predicate": item.predicate,
            "value": load_json(item.value_json),
            "status": item.status,
            "valid_to": item.valid_to,
        } for item in facts]

        round_created = 0
        for rule_fact in rules:
            rule_value = load_json(rule_fact.value_json, {})
            pattern = rule_value.get("pattern") if isinstance(rule_value, dict) else None
            if not isinstance(pattern, dict):
                continue
            try:
                matches = match_relation_rule({
                    "premises": pattern.get("premises"),
                    "conclusion": pattern.get("conclusion"),
                }, fact_records, max_matches=25)
            except FormulaValidationError:
                # A malformed stored rule is isolated; it must not block other rules.
                continue

            for match in matches:
                premise_ids = match["premise_fact_ids"]
                conclusion_key = dump_json(match["conclusion"])
                match_key = (rule_fact.id, tuple(premise_ids), conclusion_key)
                if match_key in seen_matches:
                    continue
                seen_matches.add(match_key)
                try:
                    result = create_relational_derivation(
                        RelationalDerivationCreate(
                            rule_fact_id=rule_fact.id,
                            premise_fact_ids=premise_ids,
                            bindings=match["bindings"],
                            source={
                                "type": "automatic-relational-inference",
                                "engine": "relational-rule-engine",
                                "round": round_index + 1,
                            },
                            actor="thought-cycle",
                        ),
                        db,
                    )
                except HTTPException as error:
                    # A stale/invalid match or dependency cycle is not a proof.
                    if error.status_code in {404, 409, 422}:
                        continue
                    raise

                if result.get("reused"):
                    reused += 1
                else:
                    created += 1
                    round_created += 1
                if created >= max_new_derivations:
                    return {
                        "engine": "relational-rule-engine",
                        "rules_checked": rule_count,
                        "rounds": round_index + 1,
                        "new_derivations": created,
                        "reused_derivations": reused,
                        "limit_reached": True,
                    }

        rounds = round_index + 1
        if round_created == 0:
            break

    return {
        "engine": "nemo-datalog",
        "rules_checked": rule_count,
        "rounds": rounds,
        "new_derivations": created,
        "reused_derivations": reused,
        "limit_reached": False,
    }


@router.get("/derivations/{fact_id}")
def get_fact_derivations(fact_id: str, db: Session = Depends(get_db)):
    fact = db.get(GraphFact, fact_id)
    if fact is None:
        raise HTTPException(status_code=404, detail="Факт не найден.")
    derivations = db.scalars(select(GraphDerivation).where(
        GraphDerivation.derived_fact_id == fact_id
    ).order_by(GraphDerivation.recorded_at.asc())).all()
    result = []
    for derivation in derivations:
        dependencies = db.scalars(select(GraphDependency).where(
            GraphDependency.derivation_id == derivation.id
        )).all()
        derivation_revisions = db.scalars(select(GraphRevision).where(
            GraphRevision.entity_type == "derivation",
            GraphRevision.entity_key == derivation.id,
        ).order_by(GraphRevision.recorded_at.asc())).all()
        verification_prompts = db.scalars(select(GraphVerificationPrompt).where(
            GraphVerificationPrompt.derivation_id == derivation.id
        ).order_by(GraphVerificationPrompt.created_at.asc())).all()
        human_verification = []
        for prompt in verification_prompts:
            responses = db.scalars(select(GraphHumanEvidence).where(
                GraphHumanEvidence.prompt_id == prompt.id
            ).order_by(GraphHumanEvidence.recorded_at.asc())).all()
            human_verification.append({
                "prompt_id": prompt.id,
                "question": prompt.question,
                "rationale": prompt.rationale,
                "status": prompt.status,
                "created_at": prompt.created_at,
                "asked_at": prompt.asked_at,
                "responses": [{
                    "id": item.id, "text": item.response_text,
                    "stance": item.stance, "status": item.status,
                    "source": load_json(item.source_json, {}),
                    "recorded_at": item.recorded_at,
                } for item in responses],
            })
        result.append({
            "id": derivation.id,
            "active": derivation.active,
            "expression": load_json(derivation.expression_json, {}),
            "proof": load_json(derivation.proof_json, {}),
            "rule_fact_id": derivation.rule_fact_id,
            "proof_premise_fact_ids": load_json(derivation.premise_fact_ids_json, []),
            "human_verification": human_verification,
            "history": [{
                "operation": item.operation,
                "payload": load_json(item.payload_json, {}),
                "actor": item.actor,
                "recorded_at": item.recorded_at,
            } for item in derivation_revisions],
            "premises": [
                serialize_fact(item, db.get(GraphNode, item.subject_id))
                for dependency in dependencies
                if (item := db.get(GraphFact, dependency.premise_fact_id)) is not None
            ],
            "recorded_at": derivation.recorded_at,
        })
    return {"fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)), "derivations": result}


@router.post("/dependencies/recalculate")
def recalculate_dependencies(payload: dict[str, list[str]], db: Session = Depends(get_db)):
    fact_ids = payload.get("fact_ids")
    if not isinstance(fact_ids, list) or not fact_ids or any(not isinstance(item, str) for item in fact_ids):
        raise HTTPException(status_code=422, detail="Укажите непустой список fact_ids.")
    missing = [fact_id for fact_id in fact_ids if db.get(GraphFact, fact_id) is None]
    if missing:
        raise HTTPException(status_code=404, detail={"missing_fact_ids": missing})
    changed = recalculate_derived_facts(db, set(fact_ids))
    db.commit()
    return {"triggered_by": fact_ids, "recalculated_fact_ids": changed, "count": len(changed)}


@router.post("/formulas")
def create_formula(payload: FormulaCreate, db: Session = Depends(get_db)):
    expression = normalize_formula_expression(payload.expression)
    validate_formula_expression(expression, db)
    timestamp = now_iso()
    formula = db.scalar(select(GraphFormula).where(GraphFormula.logical_key == payload.logical_key))
    operation = "update" if formula else "create"
    if formula:
        formula.expression_json = dump_json(expression)
        formula.source_json = dump_json(payload.source)
        formula.actor = payload.actor[:120]
        formula.recorded_at = timestamp
    else:
        formula = GraphFormula(
            logical_key=payload.logical_key,
            expression_json=dump_json(expression),
            source_json=dump_json(payload.source),
            actor=payload.actor[:120],
            recorded_at=timestamp,
        )
        db.add(formula)
    record_revision(db, "formula", payload.logical_key, operation, {
        "expression": expression, "source": payload.source,
    }, payload.actor)
    db.commit()
    db.refresh(formula)
    return serialize_formula(formula, db)


@router.post("/formulas/query")
def query_formulas(payload: FormulaQuery, db: Session = Depends(get_db)):
    terms = [term for term in payload.query.casefold().split() if len(term) > 1]
    if not terms:
        return {"query": payload.query, "formulas": []}

    nodes = db.scalars(select(GraphNode)).all()
    matched_node_scores: dict[str, int] = {}
    for node in nodes:
        searchable = " ".join([node.name, *load_json(node.aliases_json, [])]).casefold()
        score = sum(1 for term in terms if term in searchable)
        if score:
            matched_node_scores[node.id] = score

    def collect_fact_ids(node: dict[str, Any], output: set[str]) -> None:
        if node.get("type") == "atom":
            if isinstance(node.get("fact_id"), str):
                output.add(node["fact_id"])
            return
        if node.get("type") == "not":
            collect_fact_ids(node["child"], output)
            return
        for child in node.get("children", []):
            collect_fact_ids(child, output)

    candidates = []
    formulas = db.scalars(select(GraphFormula)).all()
    for formula in formulas:
        expression = normalize_formula_expression(load_json(formula.expression_json, {}))
        fact_ids: set[str] = set()
        collect_fact_ids(expression, fact_ids)
        facts = db.scalars(select(GraphFact).where(GraphFact.id.in_(fact_ids))).all() if fact_ids else []
        matched_subjects = [
            matched_node_scores[fact.subject_id]
            for fact in facts if fact.subject_id in matched_node_scores
        ]
        matched_objects = []
        for fact in facts:
            value = load_json(fact.value_json, {})
            object_id = value.get("object_node_id") if isinstance(value, dict) else None
            if object_id in matched_node_scores:
                matched_objects.append(matched_node_scores[object_id])
        key_score = sum(1 for term in terms if term in formula.logical_key.casefold())
        score = (sum(matched_subjects) * 2 + sum(matched_objects) + key_score) / len(terms)
        if score > 0:
            candidates.append((score, formula))

    candidates.sort(key=lambda item: (-item[0], item[1].logical_key))
    return {
        "query": payload.query,
        "formulas": [
            {**serialize_formula(formula, db), "match_score": round(score, 4)}
            for score, formula in candidates[:payload.limit]
        ],
    }


@router.get("/formulas/{logical_key:path}")
def get_formula(logical_key: str, db: Session = Depends(get_db)):
    formula = db.scalar(select(GraphFormula).where(GraphFormula.logical_key == logical_key))
    if formula is None:
        raise HTTPException(status_code=404, detail="Логическая формула не найдена.")
    return serialize_formula(formula, db)


@router.post("/verification/prompts", status_code=201)
def create_verification_prompt(payload: VerificationPromptCreate, db: Session = Depends(get_db)):
    derivation = db.get(GraphDerivation, payload.derivation_id)
    if derivation is None or not derivation.active:
        raise HTTPException(status_code=404, detail="Активный логический вывод не найден.")
    existing = db.scalar(select(GraphVerificationPrompt).where(
        GraphVerificationPrompt.derivation_id == derivation.id,
        GraphVerificationPrompt.status.in_(["pending", "asked"]),
    ))
    if existing:
        raise HTTPException(status_code=409, detail="Для этого вывода уже есть незавершённый вопрос проверки.")
    fact = db.get(GraphFact, derivation.derived_fact_id)
    if fact is None:
        raise HTTPException(status_code=404, detail="Выведенный факт не найден.")
    timestamp = now_iso()
    prompt = GraphVerificationPrompt(
        derivation_id=derivation.id, target_fact_id=fact.id,
        question=payload.question.strip(), rationale=payload.rationale.strip(),
        status="pending", created_at=timestamp,
    )
    db.add(prompt)
    db.flush()
    record_revision(db, "verification_prompt", prompt.id, "created", {
        "derivation_id": derivation.id, "target_fact_id": fact.id,
        "question": prompt.question, "rationale": prompt.rationale,
        "status": "pending",
    })
    db.commit()
    return {"id": prompt.id, "question": prompt.question, "status": prompt.status,
            "target_fact_id": fact.id, "derivation_id": derivation.id}


@router.post("/verification/prompts/next")
def claim_next_verification_prompt(
    payload: VerificationPromptClaim, db: Session = Depends(get_db)
):
    # Ask only when the pending conclusion is part of the answer just given.
    relevant_ids = list(dict.fromkeys(payload.relevant_fact_ids))
    prompt = db.scalar(select(GraphVerificationPrompt).where(
        GraphVerificationPrompt.status == "pending",
        GraphVerificationPrompt.target_fact_id.in_(relevant_ids),
    ).order_by(GraphVerificationPrompt.created_at.asc()))
    if prompt is None:
        return {"prompt": None}
    prompt.status = "asked"
    prompt.asked_at = now_iso()
    record_revision(db, "verification_prompt", prompt.id, "asked", {
        "status": "asked", "target_fact_id": prompt.target_fact_id,
    })
    db.commit()
    return {"prompt": {
        "id": prompt.id, "question": prompt.question,
        "rationale": prompt.rationale, "target_fact_id": prompt.target_fact_id,
        "derivation_id": prompt.derivation_id, "status": prompt.status,
    }}


@router.post("/verification/prompts/{prompt_id}/responses", status_code=201)
def record_verification_response(
    prompt_id: str, payload: VerificationResponseCreate, db: Session = Depends(get_db)
):
    prompt = db.get(GraphVerificationPrompt, prompt_id)
    if prompt is None:
        raise HTTPException(status_code=404, detail="Вопрос проверки не найден.")
    if prompt.status != "asked":
        raise HTTPException(status_code=409, detail="Ответ можно принять только на заданный вопрос.")
    if payload.respondent_key:
        duplicate = db.scalar(select(GraphHumanEvidence.id).where(
            GraphHumanEvidence.prompt_id == prompt.id,
            GraphHumanEvidence.respondent_key == payload.respondent_key,
        ))
        if duplicate:
            raise HTTPException(status_code=409, detail="Ответ этого участника уже учтён.")
    assessment = payload.requirement_assessment
    if len(assessment) > 20:
        raise HTTPException(status_code=422, detail="Слишком много оценок требований.")
    normalized_assessment: dict[str, Any] = {}
    for key, item in assessment.items():
        if not isinstance(key, str) or len(key) > 300 or not isinstance(item, dict):
            raise HTTPException(status_code=422, detail="Некорректная оценка требования.")
        status = item.get("status")
        if status not in {"reported_consistent", "reported_conflict", "unknown"}:
            raise HTTPException(status_code=422, detail="Недопустимый статус требования.")
        normalized_assessment[key] = {
            "status": status,
            "matched_terms": [
                str(term)[:100] for term in item.get("matched_terms", [])[:12]
                if isinstance(term, str)
            ] if isinstance(item.get("matched_terms", []), list) else [],
        }
    timestamp = now_iso()
    evidence_source = build_provenance(
        channel="dialogue", source_id=uuid.uuid4().hex,
        author=payload.respondent_key, recorded_at=timestamp,
        method="human-verification-response", record_type="assertion",
        type="human-dialogue", prompt_id=prompt.id,
        respondent_key=payload.respondent_key,
        requirement_assessment=normalized_assessment,
    )
    evidence = GraphHumanEvidence(
        prompt_id=prompt.id, target_fact_id=prompt.target_fact_id,
        response_text=payload.response_text.strip(), stance=payload.stance,
        respondent_key=payload.respondent_key,
        source_json=dump_json(evidence_source),
        status="unverified", recorded_at=timestamp,
    )
    db.add(evidence)
    prompt.status = "answered"
    prompt.closed_at = timestamp
    db.flush()
    record_revision(db, "verification_evidence", evidence.id, "received", {
        "prompt_id": prompt.id, "target_fact_id": prompt.target_fact_id,
        "stance": payload.stance, "status": "unverified",
        "requirement_assessment": normalized_assessment,
        "respondent_key_present": bool(payload.respondent_key),
    }, "human_dialogue")
    record_revision(db, "verification_prompt", prompt.id, "answered", {
        "evidence_id": evidence.id, "status": "answered",
    }, "human_dialogue")
    db.commit()
    return {
        "evidence_id": evidence.id, "prompt_id": prompt.id,
        "target_fact_id": prompt.target_fact_id, "stance": evidence.stance,
        "status": evidence.status,
        "evidence_summary": build_human_evidence_summary(db, prompt.target_fact_id),
        "notice": "Ответ сохранён как отдельное неподтверждённое свидетельство; статус вывода не изменён.",
    }


def build_human_evidence_summary(db: Session, target_fact_id: str) -> dict[str, Any]:
    evidence_rows = db.scalars(
        select(GraphHumanEvidence)
        .where(GraphHumanEvidence.target_fact_id == target_fact_id)
        .order_by(GraphHumanEvidence.recorded_at.asc(), GraphHumanEvidence.id.asc())
    ).all()
    requirement_reports: dict[str, list[dict[str, Any]]] = {}
    declared_sources: set[str] = set()
    stance_reports: list[dict[str, Any]] = []
    history = []
    graph_evidence_rows = db.scalars(
        select(GraphEvidence)
        .where(GraphEvidence.fact_id == target_fact_id)
        .order_by(GraphEvidence.recorded_at.asc(), GraphEvidence.id.asc())
    ).all()
    graph_evidence_history = []
    for item in graph_evidence_rows:
        group = "declared:" + item.independence_group
        declared_sources.add(group)
        graph_evidence_history.append({
            "evidence_id": item.id,
            "source_group": group,
            "stance": item.stance,
            "strength": item.strength,
            "assessment_status": item.assessment_status,
            "source": load_json(item.source_json, {}),
            "details": load_json(item.details_json, {}),
            "recorded_at": item.recorded_at,
        })

    for item in evidence_rows:
        source = load_json(item.source_json, {})
        assessment = source.get("requirement_assessment", {})
        source_group = ("respondent:" + item.respondent_key
                        if item.respondent_key else "anonymous-human")
        declared_sources.add(source_group)
        stance_reports.append({
            "evidence_id": item.id,
            "source_group": source_group,
            "stance": item.stance,
            "recorded_at": item.recorded_at,
        })
        history.append({
            "evidence_id": item.id,
            "prompt_id": item.prompt_id,
            "stance": item.stance,
            "status": item.status,
            "source_group": source_group,
            "source_identity_declared": bool(item.respondent_key),
            "recorded_at": item.recorded_at,
        })
        if not isinstance(assessment, dict):
            continue
        for requirement, report in assessment.items():
            if not isinstance(requirement, str) or not isinstance(report, dict):
                continue
            status = report.get("status")
            if status not in {"reported_consistent", "reported_conflict", "unknown"}:
                continue
            requirement_reports.setdefault(requirement, []).append({
                "evidence_id": item.id,
                "prompt_id": item.prompt_id,
                "source_group": source_group,
                "status": status,
                "matched_terms": report.get("matched_terms", []),
                "recorded_at": item.recorded_at,
            })
    aggregate = {}
    for requirement, reports in requirement_reports.items():
        substantive = [item for item in reports if item["status"] != "unknown"]
        statuses = {item["status"] for item in substantive}
        groups = {item["source_group"] for item in substantive}
        if len(statuses) > 1:
            aggregate_status = ("cross_source_conflict" if len(groups) > 1
                                else "single_source_inconsistency")
        elif statuses == {"reported_consistent"}:
            aggregate_status = "consistent_reports"
        elif statuses == {"reported_conflict"}:
            aggregate_status = "conflicting_reports"
        else:
            aggregate_status = "unknown"
        aggregate[requirement] = {
            "status": aggregate_status,
            "reports": reports,
            "distinct_declared_source_groups": len(groups),
            "independence": "unverified",
        }
    accepted_graph = [item for item in graph_evidence_history
                      if item["assessment_status"] == "accepted"
                      and item["stance"] in {"supports", "refutes"}]
    pending_graph = [item for item in graph_evidence_history
                     if item["assessment_status"] == "pending"
                     and item["stance"] in {"supports", "refutes"}]

    def classify_graph_conflict(rows: list[dict[str, Any]], prefix: str) -> str | None:
        stances = {item["stance"] for item in rows}
        if stances != {"supports", "refutes"}:
            return None
        groups = {item["source_group"] for item in rows}
        return prefix + ("cross_source_conflict" if len(groups) > 1
                         else "same_group_conflict")

    graph_conflict = (
        classify_graph_conflict(accepted_graph, "reviewed_")
        or classify_graph_conflict(accepted_graph + pending_graph, "potential_")
        or "none"
    )
    substantive_stances = [item for item in stance_reports
                           if item["stance"] in {"supports", "refutes"}]
    stance_values = {item["stance"] for item in substantive_stances}
    stance_groups = {item["source_group"] for item in substantive_stances}
    if len(stance_values) > 1:
        stance_status = ("cross_source_conflict" if len(stance_groups) > 1
                         else "single_source_inconsistency")
    elif stance_values == {"supports"}:
        stance_status = "supporting_reports"
    elif stance_values == {"refutes"}:
        stance_status = "refuting_reports"
    else:
        stance_status = "unknown"
    return {
        "target_fact_id": target_fact_id,
        "evidence_count": len(evidence_rows) + len(graph_evidence_history),
        "human_evidence_count": len(evidence_rows),
        "graph_evidence_count": len(graph_evidence_history),
        "distinct_declared_source_groups": len(declared_sources),
        "independent_source_count": 0,
        "independence_status": "unverified",
        "stance_summary": {
            "status": stance_status,
            "reports": stance_reports,
            "distinct_declared_source_groups": len(stance_groups),
        },
        "graph_evidence_summary": {
            "conflict_status": graph_conflict,
            "accepted_source_groups": len({
                item["source_group"] for item in accepted_graph
            }),
            "pending_source_groups": len({
                item["source_group"] for item in pending_graph
            }),
            "history": graph_evidence_history,
            "independence_status": "declared_not_independently_verified",
        },
        "requirements": aggregate,
        "history": history,
        "conclusion_promoted": False,
    }


@router.get("/verification/facts/{fact_id}/evidence-summary")
def get_verification_evidence_summary(fact_id: str, db: Session = Depends(get_db)):
    if db.get(GraphFact, fact_id) is None:
        raise HTTPException(status_code=404, detail="Проверяемый вывод не найден.")
    return build_human_evidence_summary(db, fact_id)


@router.post("/verification/prompts/{prompt_id}/skip")
def skip_verification_prompt(prompt_id: str, db: Session = Depends(get_db)):
    prompt = db.get(GraphVerificationPrompt, prompt_id)
    if prompt is None:
        raise HTTPException(status_code=404, detail="Вопрос проверки не найден.")
    if prompt.status != "asked":
        raise HTTPException(status_code=409, detail="Пропустить можно только заданный вопрос.")
    prompt.status = "skipped"
    prompt.closed_at = now_iso()
    record_revision(db, "verification_prompt", prompt.id, "skipped", {
        "status": "skipped", "reason": "respondent-skipped",
    }, "human_dialogue")
    db.commit()
    return {"id": prompt.id, "status": prompt.status}


@router.get("/verification/prompts/{prompt_id}")
def get_verification_prompt(prompt_id: str, db: Session = Depends(get_db)):
    prompt = db.get(GraphVerificationPrompt, prompt_id)
    if prompt is None:
        raise HTTPException(status_code=404, detail="Вопрос проверки не найден.")
    evidence = db.scalars(select(GraphHumanEvidence).where(
        GraphHumanEvidence.prompt_id == prompt.id
    ).order_by(GraphHumanEvidence.recorded_at.asc())).all()
    return {
        "id": prompt.id, "question": prompt.question, "rationale": prompt.rationale,
        "status": prompt.status, "target_fact_id": prompt.target_fact_id,
        "derivation_id": prompt.derivation_id,
        "responses": [{
            "id": item.id, "text": item.response_text, "stance": item.stance,
            "status": item.status, "recorded_at": item.recorded_at,
            "source": load_json(item.source_json, {}),
        } for item in evidence],
    }


@router.post("/rules/match")
def match_verified_graph_facts(
    payload: RelationalRuleMatchRequest,
    db: Session = Depends(get_db),
):
    """Unify a relational rule against current verified graph facts.

    This endpoint only returns candidate substitutions and their exact premises;
    it does not create facts or promote any evidence.
    """
    facts = db.scalars(select(GraphFact).where(
        GraphFact.status == "verified",
        GraphFact.valid_to.is_(None),
    ).order_by(GraphFact.recorded_at.asc()).limit(5001)).all()
    candidates = [{
        "id": fact.id,
        "subject_id": fact.subject_id,
        "predicate": fact.predicate,
        "value": load_json(fact.value_json),
        "status": fact.status,
        "valid_to": fact.valid_to,
    } for fact in facts]
    try:
        matches = match_relation_rule(
            payload.rule, candidates, max_matches=payload.max_matches
        )
    except FormulaValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    return {
        "matches": matches,
        "count": len(matches),
        "facts_considered": len(candidates),
        "creates_facts": False,
    }


@router.get("/rules")
def list_logical_rules(
    verified_only: bool = Query(default=True),
    db: Session = Depends(get_db),
):
    """Expose curated rule facts to the assistant's inference layer."""
    statement = select(GraphFact).where(
        GraphFact.predicate == "logical_rule",
        GraphFact.valid_to.is_(None),
    )
    if verified_only:
        statement = statement.where(GraphFact.status == "verified")
    facts = db.scalars(statement.order_by(GraphFact.logical_key.asc())).all()
    return {
        "rules": [{
            **serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
            "rule": load_json(fact.value_json, {}),
        } for fact in facts],
        "count": len(facts),
    }


@router.get("/stats")
def graph_stats(db: Session = Depends(get_db)):
    from sqlalchemy import func
    return {
        "nodes": db.scalar(select(func.count()).select_from(GraphNode)) or 0,
        "facts": db.scalar(select(func.count()).select_from(GraphFact).where(GraphFact.valid_to.is_(None))) or 0,
        "relations": db.scalar(select(func.count()).select_from(GraphRelation).where(GraphRelation.valid_to.is_(None))) or 0,
        "revisions": db.scalar(select(func.count()).select_from(GraphRevision)) or 0,
        "formulas": db.scalar(select(func.count()).select_from(GraphFormula)) or 0,
        "derivations": db.scalar(select(func.count()).select_from(GraphDerivation)) or 0,
        "dependencies": db.scalar(select(func.count()).select_from(GraphDependency)) or 0,
        "verification_prompts": db.scalar(select(func.count()).select_from(GraphVerificationPrompt)) or 0,
        "human_evidence": db.scalar(select(func.count()).select_from(GraphHumanEvidence)) or 0,
        "evidence_records": db.scalar(select(func.count()).select_from(GraphEvidence)) or 0,
    }


@router.post("/nodes")
def create_node(payload: NodeCreate, db: Session = Depends(get_db)):
    existing = db.get(GraphNode, payload.id)
    if existing:
        raise HTTPException(status_code=409, detail="Узел с таким id уже существует.")
    timestamp = now_iso()
    node = GraphNode(
        id=payload.id, node_type=payload.node_type, name=payload.name.strip(),
        aliases_json=dump_json(payload.aliases), metadata_json=dump_json(payload.metadata),
        created_at=timestamp, updated_at=timestamp,
    )
    db.add(node)
    record_revision(db, "node", node.id, "create", payload.model_dump())
    db.commit()
    return serialize_node(node)


@router.post("/causal-claims", status_code=201)
def create_explicit_causal_claim(payload: ExplicitCausalClaimCreate, db: Session = Depends(get_db)):
    cause_name = " ".join(payload.cause_event.split())
    effect_name = " ".join(payload.effect_event.split())
    if cause_name.casefold() == effect_name.casefold():
        raise HTTPException(status_code=422, detail="Причина и следствие должны обозначать разные события.")

    identity = payload.turn_id or uuid.uuid4().hex
    claim_key = uuid.uuid5(
        uuid.NAMESPACE_URL, "knowcraft:explicit-causal-claim:" + identity
    ).hex
    timestamp = now_iso()
    source = build_provenance(
        channel="dialogue", source_id=payload.turn_id, author="user",
        recorded_at=timestamp, method="semantic-causal-claim-parser",
        record_type="assertion", type="user-claim",
        origin="dialogue", turn_id=payload.turn_id,
        corrected_text=payload.corrected_text,
        construction="explicit-event-event-active-causative",
        claim_id=claim_key,
    )
    context = {"corrected_text": payload.corrected_text, "turn_id": payload.turn_id}

    event_class_id = semantic_node_id("explicit-event-class", "conversation")
    event_class = db.get(GraphNode, event_class_id)
    if event_class is None:
        event_class = GraphNode(
            id=event_class_id, node_type="concept", name="событие",
            aliases_json="[]", metadata_json=dump_json({"system_concept": True}),
            created_at=timestamp, updated_at=timestamp,
        )
        db.add(event_class)
        db.flush()
        record_revision(db, "node", event_class.id, "create", {
            "name": event_class.name, "node_type": event_class.node_type,
            "metadata": {"system_concept": True},
        })

    def ensure_event(role: str, name: str) -> tuple[GraphNode, GraphFact]:
        event_id = semantic_node_id(claim_key + ":" + role, "conversation-event")
        event_node = db.get(GraphNode, event_id)
        metadata = {
            "conversation_claim": True,
            "source_turn_id": payload.turn_id,
            "event_role": role,
            "source_text": payload.corrected_text,
        }
        if event_node is None:
            event_node = GraphNode(
                id=event_id, node_type="event", name=name,
                aliases_json="[]", metadata_json=dump_json(metadata),
                created_at=timestamp, updated_at=timestamp,
            )
            db.add(event_node)
            db.flush()
            record_revision(db, "node", event_id, "create_explicit_event_claim", {
                "name": name, "node_type": "event", "metadata": metadata,
            })
        else:
            previous_state = {
                "name": event_node.name,
                "node_type": event_node.node_type,
                "metadata": load_json(event_node.metadata_json, {}),
            }
            next_metadata = {**previous_state["metadata"], **metadata}
            if (
                event_node.name != name or event_node.node_type != "event"
                or previous_state["metadata"] != next_metadata
            ):
                event_node.name = name
                event_node.node_type = "event"
                event_node.metadata_json = dump_json(next_metadata)
                event_node.updated_at = timestamp
                record_revision(db, "node", event_id, "update_explicit_event_claim", {
                    "previous": previous_state,
                    "name": name,
                    "node_type": "event",
                    "metadata": next_metadata,
                }, "user_submission")

        logical_key = "conversation:" + claim_key + ":event:" + role + ":description"
        fact = db.scalar(select(GraphFact).where(
            GraphFact.logical_key == logical_key, GraphFact.valid_to.is_(None)
        ).order_by(GraphFact.recorded_at.desc()))
        if fact is None:
            fact = GraphFact(
                logical_key=logical_key, subject_id=event_id, predicate="is_a",
                value_json=dump_json({"object_node_id": event_class_id}),
                status="unverified", confidence=0.0,
                source_json=dump_json(source), context_json=dump_json(context),
                recorded_at=timestamp,
            )
            db.add(fact)
            db.flush()
            record_revision(db, "fact", logical_key, "add_explicit_event_claim", {
                "fact_id": fact.id, "subject_id": event_id, "predicate": "is_a",
                "value": {"object_node_id": event_class_id}, "status": "unverified",
            }, "user_submission")
        else:
            previous_fact = {
                "subject_id": fact.subject_id,
                "predicate": fact.predicate,
                "value": load_json(fact.value_json, {}),
                "status": fact.status,
            }
            fact.subject_id = event_id
            fact.predicate = "is_a"
            fact.value_json = dump_json({"object_node_id": event_class_id})
            fact.status = "unverified"
            fact.confidence = 0.0
            fact.source_json = dump_json(source)
            fact.context_json = dump_json(context)
            fact.recorded_at = timestamp
            record_revision(db, "fact", logical_key, "update_explicit_event_claim", {
                "previous": previous_fact,
                "fact_id": fact.id,
                "subject_id": event_id,
                "predicate": "is_a",
                "value": {"object_node_id": event_class_id},
                "status": "unverified",
            }, "user_submission")
        event_metadata = load_json(event_node.metadata_json, {})
        if event_metadata.get("event_proposition_fact_id") != fact.id:
            previous_metadata = dict(event_metadata)
            event_metadata["event_proposition_fact_id"] = fact.id
            event_node.metadata_json = dump_json(event_metadata)
            event_node.updated_at = timestamp
            record_revision(db, "node", event_node.id, "link_event_proposition", {
                "previous_metadata": previous_metadata,
                "event_proposition_fact_id": fact.id,
            }, "user_submission")

        event_relation_key = logical_key + ":relation"
        event_relation = db.scalar(select(GraphRelation).where(
            GraphRelation.logical_key == event_relation_key,
            GraphRelation.valid_to.is_(None),
        ).order_by(GraphRelation.recorded_at.desc()))
        if event_relation is None:
            event_relation = GraphRelation(
                logical_key=event_relation_key, source_node_id=event_node.id,
                target_node_id=event_class_id, relation_type="is_a", assertion_id=fact.id,
                status="unverified", confidence=0.0,
                source_json=dump_json(source), recorded_at=timestamp,
            )
            db.add(event_relation)
            record_revision(db, "relation", event_relation_key, "create_explicit_event_claim", {
                "source_node_id": event_node.id, "target_node_id": event_class_id,
                "relation_type": "is_a", "status": "unverified",
            }, "user_submission")
        else:
            previous_relation = {
                "source_node_id": event_relation.source_node_id,
                "target_node_id": event_relation.target_node_id,
                "relation_type": event_relation.relation_type,
                "status": event_relation.status,
            }
            event_relation.source_node_id = event_node.id
            event_relation.target_node_id = event_class_id
            event_relation.relation_type = "is_a"
            event_relation.assertion_id = fact.id
            event_relation.status = "unverified"
            event_relation.confidence = 0.0
            event_relation.source_json = dump_json(source)
            event_relation.recorded_at = timestamp
            record_revision(db, "relation", event_relation_key, "update_explicit_event_claim", {
                "previous": previous_relation,
                "source_node_id": event_node.id,
                "target_node_id": event_class_id,
                "relation_type": "is_a",
                "status": "unverified",
            }, "user_submission")
        return event_node, fact

    cause_node, cause_fact = ensure_event("cause", cause_name)
    effect_node, effect_fact = ensure_event("effect", effect_name)

    causal_key = "conversation:" + claim_key + ":causes"
    causal_fact = db.scalar(select(GraphFact).where(
        GraphFact.logical_key == causal_key, GraphFact.valid_to.is_(None)
    ).order_by(GraphFact.recorded_at.desc()))
    if causal_fact is None:
        causal_fact = GraphFact(
            logical_key=causal_key, subject_id=cause_node.id, predicate="causes",
            value_json=dump_json({"object_node_id": effect_node.id}),
            status="unverified", confidence=0.0,
            source_json=dump_json(source), context_json=dump_json(context),
            recorded_at=timestamp,
        )
        db.add(causal_fact)
        db.flush()
        operation = "add_explicit_causal_claim"
    else:
        causal_fact.subject_id = cause_node.id
        causal_fact.predicate = "causes"
        causal_fact.value_json = dump_json({"object_node_id": effect_node.id})
        causal_fact.status = "unverified"
        causal_fact.confidence = 0.0
        causal_fact.source_json = dump_json(source)
        causal_fact.context_json = dump_json(context)
        causal_fact.recorded_at = timestamp
        operation = "update_explicit_causal_claim"
    record_revision(db, "fact", causal_key, operation, {
        "fact_id": causal_fact.id, "subject_id": cause_node.id,
        "predicate": "causes", "object_node_id": effect_node.id,
        "status": "unverified", "source": source,
    }, "user_submission")

    relation_key = causal_key + ":relation"
    relation = db.scalar(select(GraphRelation).where(
        GraphRelation.logical_key == relation_key, GraphRelation.valid_to.is_(None)
    ).order_by(GraphRelation.recorded_at.desc()))
    if relation is None:
        relation = GraphRelation(
            logical_key=relation_key, source_node_id=cause_node.id,
            target_node_id=effect_node.id, relation_type="causes", assertion_id=causal_fact.id,
            status="unverified", confidence=0.0,
            source_json=dump_json(source), recorded_at=timestamp,
        )
        db.add(relation)
        relation_operation = "create_explicit_causal_claim"
    else:
        relation.source_node_id = cause_node.id
        relation.target_node_id = effect_node.id
        relation.relation_type = "causes"
        relation.assertion_id = causal_fact.id
        relation.status = "unverified"
        relation.confidence = 0.0
        relation.source_json = dump_json(source)
        relation.recorded_at = timestamp
        relation_operation = "update_explicit_causal_claim"
    record_revision(db, "relation", relation_key, relation_operation, {
        "source_node_id": cause_node.id, "target_node_id": effect_node.id,
        "relation_type": "causes", "status": "unverified", "source": source,
    }, "user_submission")

    db.commit()
    return {
        "status": "recorded_unverified",
        "cause_event": {"id": cause_node.id, "name": cause_node.name, "fact_id": cause_fact.id},
        "effect_event": {"id": effect_node.id, "name": effect_node.name, "fact_id": effect_fact.id},
        "causal_fact_id": causal_fact.id,
        "relation_id": relation.id,
        "verification": "unverified",
    }


@router.post("/facts")
def create_fact(payload: FactCreate, db: Session = Depends(get_db)):
    if payload.status not in ALLOWED_STATUSES:
        raise HTTPException(status_code=422, detail="Неизвестный статус достоверности.")
    if db.get(GraphNode, payload.subject_id) is None:
        raise HTTPException(status_code=404, detail="Узел-субъект не найден.")
    timestamp = now_iso()
    # This endpoint records claims, not verified knowledge. A caller cannot promote
    # their own assertion by sending status="verified" or confidence=1.
    if payload.status == "verified":
        raise HTTPException(
            status_code=403,
            detail="Пользовательское утверждение нельзя подтвердить через этот endpoint. Нужна отдельная проверка.",
        )
    submitted_source = build_provenance(
        channel="dialogue", source_id=uuid.uuid4().hex, author="user",
        recorded_at=timestamp, method="knowledge-graph-facts-api",
        record_type="assertion", type="user-claim",
        submitted_source=payload.source,
    )
    fact = GraphFact(
        logical_key=payload.logical_key, subject_id=payload.subject_id,
        predicate=payload.predicate, value_json=dump_json(payload.value),
        status="unverified", confidence=0.0,
        source_json=dump_json(submitted_source), context_json=dump_json(payload.context),
        recorded_at=timestamp,
    )
    db.add(fact)
    db.flush()
    record_revision(db, "fact", payload.logical_key, "add_unverified_claim", {
        **payload.model_dump(), "status": "unverified", "confidence": 0.0,
        "actor": "user_submission", "fact_id": fact.id,
    }, "user_submission")
    db.commit()
    db.refresh(fact)
    return serialize_fact(fact, db.get(GraphNode, fact.subject_id))


@router.post("/game-observations", status_code=201)
def create_game_observation(payload: GameObservationCreate, db: Session = Depends(get_db)):
    """Persist a bounded observation of a concrete resource state in a game session."""
    if payload.hit_points_remaining > payload.max_hit_points:
        raise HTTPException(status_code=422, detail="Остаток прочности не может превышать исходную прочность.")
    if payload.depleted != (payload.hit_points_remaining == 0):
        raise HTTPException(status_code=422, detail="Состояние истощения должно соответствовать остаточной прочности.")

    timestamp = payload.observed_at or now_iso()
    try:
        observed_time = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
        if observed_time.tzinfo is None:
            raise ValueError("timezone is required")
    except (AttributeError, TypeError, ValueError):
        raise HTTPException(status_code=422, detail="Некорректное время игрового наблюдения.")

    logical_key = "game-observation:" + payload.event_id
    existing = db.scalar(select(GraphFact).where(
        GraphFact.logical_key == logical_key, GraphFact.valid_to.is_(None)
    ).limit(1))
    if existing is not None:
        return {"duplicate": True, "observation": serialize_fact(existing, db.get(GraphNode, existing.subject_id))}

    node_id = semantic_node_id(
        f"{payload.world_session_id}:{payload.tile_x}:{payload.tile_y}:{payload.resource_id}",
        "game-resource",
    )
    node = ensure_semantic_node(db, node_id, "entity", payload.resource_id, {
        "origin": "game_observation",
        "world_session_id": payload.world_session_id,
        "tile": {"x": payload.tile_x, "y": payload.tile_y},
        "resource_id": payload.resource_id,
    }, timestamp)
    source = build_provenance(
        channel="game_observation", source_id=payload.event_id,
        author="game-runtime", recorded_at=timestamp,
        method="tile-world-mining-observation", record_type="observation",
        type="game-observation", world_session_id=payload.world_session_id,
        tile_x=payload.tile_x, tile_y=payload.tile_y,
        resource_id=payload.resource_id, event_id=payload.event_id,
    )
    fact = GraphFact(
        logical_key=logical_key, subject_id=node.id,
        predicate="resource.hit_points",
        value_json=dump_json({
            "value": payload.hit_points_remaining,
            "max": payload.max_hit_points,
            "damage_dealt": payload.damage_dealt,
            "depleted": payload.depleted,
        }),
        status="unknown", confidence=0.0,
        source_json=dump_json(source),
        context_json=dump_json({
            "scope": "single-game-session",
            "world_session_id": payload.world_session_id,
            "tile": {"x": payload.tile_x, "y": payload.tile_y},
            "resource_id": payload.resource_id,
        }),
        recorded_at=timestamp,
    )
    db.add(fact)
    db.flush()
    record_revision(db, "fact", logical_key, "record_game_observation", {
        "fact_id": fact.id, "resource_id": payload.resource_id,
        "world_session_id": payload.world_session_id,
        "tile": {"x": payload.tile_x, "y": payload.tile_y},
        "hit_points_remaining": payload.hit_points_remaining,
        "max_hit_points": payload.max_hit_points,
        "damage_dealt": payload.damage_dealt,
        "depleted": payload.depleted,
    }, "game-runtime")
    db.commit()
    db.refresh(fact)
    return {"duplicate": False, "observation": serialize_fact(fact, node)}


@router.post("/facts/{fact_id}/evidence", status_code=201)
def add_fact_evidence(fact_id: str, payload: EvidenceCreate, db: Session = Depends(get_db)):
    """Record evidence without silently accepting or verifying it."""
    fact = db.get(GraphFact, fact_id)
    if fact is None:
        raise HTTPException(status_code=404, detail="Факт не найден.")
    timestamp = now_iso()
    raw_source = dict(payload.source or {})
    raw_channel = raw_source.get("channel")
    channel = canonical_provenance_channel(raw_channel)
    if raw_channel is not None and channel is None:
        raise HTTPException(status_code=422, detail="Неизвестный канал происхождения evidence.")
    if channel:
        reserved = {
            "channel", "source_id", "source_message_id", "message_id", "turn_id",
            "entry_id", "author", "speaker", "actor", "recorded_at",
            "source_recorded_at", "method", "record_type",
        }
        try:
            evidence_source = build_provenance(
                channel=channel,
                source_id=(raw_source.get("source_id") or raw_source.get("source_message_id")
                           or raw_source.get("message_id") or raw_source.get("turn_id")
                           or raw_source.get("entry_id")),
                author=raw_source.get("author") or raw_source.get("speaker") or raw_source.get("actor"),
                recorded_at=timestamp,
                method=raw_source.get("method"),
                record_type=raw_source.get("record_type"),
                source_recorded_at=raw_source.get("source_recorded_at") or raw_source.get("recorded_at"),
                **{key: value for key, value in raw_source.items() if key not in reserved},
            )
        except ValueError as error:
            raise HTTPException(status_code=422, detail=str(error)) from error
    else:
        evidence_source = {**raw_source, "channel": None}
    evidence = GraphEvidence(
        fact_id=fact_id, assertion_id=fact_id, stance=payload.stance, strength=payload.strength,
        independence_group=payload.independence_group.strip(),
        assessment_status="pending", source_json=dump_json(evidence_source),
        details_json=dump_json(payload.details), observed_at=payload.observed_at,
        valid_from=payload.valid_from, valid_to=payload.valid_to,
        review_after=payload.review_after, recorded_at=timestamp,
    )
    db.add(evidence)
    db.flush()
    record_revision(db, "evidence", evidence.id, "submit_pending", {
        "fact_id": fact_id, "stance": payload.stance,
        "independence_group": payload.independence_group,
        "assessment_status": "pending", "source": evidence_source,
        "details": payload.details, "observed_at": payload.observed_at,
        "valid_from": payload.valid_from, "valid_to": payload.valid_to,
        "review_after": payload.review_after,
    }, "evidence_submission")
    db.commit()
    db.refresh(evidence)
    return {
        "id": evidence.id, "fact_id": evidence.fact_id, "stance": evidence.stance,
        "strength": evidence.strength, "independence_group": evidence.independence_group,
        "assessment_status": evidence.assessment_status,
        "source": load_json(evidence.source_json, {}),
        "details": load_json(evidence.details_json, {}),
        "observed_at": evidence.observed_at, "valid_from": evidence.valid_from,
        "valid_to": evidence.valid_to, "review_after": evidence.review_after,
        "recorded_at": evidence.recorded_at,
        "quality_profile": assess_evidence_quality({
            "source": evidence_source,
            "details": payload.details,
            "observed_at": payload.observed_at,
            "valid_from": payload.valid_from,
            "valid_to": payload.valid_to,
            "review_after": payload.review_after,
        }),
    }


def _assess_logic_tree_reliability(
    db: Session,
    expression: Any,
    visiting: set[str],
    time_sensitive: bool = False,
) -> dict[str, Any]:
    """Evaluate reliability through the actual AND/OR/NOT structure."""
    if not isinstance(expression, dict):
        return {"score": None, "truth_state": "unknown", "reason": "invalid-expression"}
    node_type = expression.get("type")
    if node_type == "atom":
        fact_id = expression.get("fact_id")
        if not isinstance(fact_id, str):
            return {"score": None, "truth_state": "unknown", "reason": "unresolved-atom"}
        return _assess_fact_reliability_recursive(
            db, fact_id, visiting.copy(), time_sensitive
        )
    if node_type == "not":
        child = _assess_logic_tree_reliability(
            db, expression.get("child"), visiting, time_sensitive
        )
        truth = child.get("truth_state", "unknown")
        inverted = {"supported": "refuted", "refuted": "supported"}.get(truth, truth)
        return {**child, "truth_state": inverted, "combination": "not_same_reliability"}
    if node_type not in {"and", "or"}:
        return {"score": None, "truth_state": "unknown", "reason": "unsupported-operator"}
    children = [
        _assess_logic_tree_reliability(db, child, visiting.copy(), time_sensitive)
        for child in expression.get("children", [])
    ]
    if not children:
        return {"score": None, "truth_state": "unknown", "reason": "empty-expression"}
    supported = [item for item in children if item.get("truth_state") == "supported"
                 and item.get("score") is not None]
    refuted = [item for item in children if item.get("truth_state") == "refuted"
               and item.get("score") is not None]
    conflicts = [item for item in children if item.get("truth_state") == "conflict"]
    if node_type == "and":
        if refuted:
            truth, score = "refuted", max(item["score"] for item in refuted)
        elif conflicts:
            truth, score = "conflict", None
        elif len(supported) == len(children):
            truth, score = "supported", min(item["score"] for item in supported)
        else:
            truth, score = "unknown", None
        combination = "and_minimum"
    else:
        if supported:
            truth, score = "supported", max(item["score"] for item in supported)
        elif conflicts:
            truth, score = "conflict", None
        elif len(refuted) == len(children):
            truth, score = "refuted", min(item["score"] for item in refuted)
        else:
            truth, score = "unknown", None
        combination = "or_maximum"
    return {
        "truth_state": truth,
        "score": score,
        "combination": combination,
        "children": children,
    }


def _assess_fact_reliability_recursive(db: Session, fact_id: str,
                                      visiting: set[str] | None = None,
                                      time_sensitive: bool = False) -> dict[str, Any]:
    """Assess direct evidence and propagate reliability through proof alternatives.

    Premises within one derivation form a conservative AND (minimum reliability).
    Alternative derivations are alternative proofs (maximum reliability).
    This never changes the fact's truth/status.
    """
    visiting = set(visiting or ())
    if fact_id in visiting:
        return {"truth_state": "unknown", "reliability_level": 0,
                "reliability_label": "unknown", "score": None,
                "reason": "cyclic-derivation"}
    fact = db.get(GraphFact, fact_id)
    if fact is None or fact.valid_to is not None:
        return {"truth_state": "unknown", "reliability_level": 0,
                "reliability_label": "unknown", "score": None,
                "reason": "missing-or-retired-fact"}
    visiting.add(fact_id)
    records = db.scalars(select(GraphEvidence).where(
        GraphEvidence.fact_id == fact_id
    ).order_by(GraphEvidence.recorded_at.asc())).all()
    evidence = [{
        "id": item.id, "stance": item.stance, "strength": item.strength,
        "independence_group": item.independence_group,
        "assessment_status": item.assessment_status,
        "source": load_json(item.source_json, {}),
        "details": load_json(item.details_json, {}),
        "observed_at": item.observed_at, "valid_from": item.valid_from,
        "valid_to": item.valid_to, "review_after": item.review_after,
    } for item in records]
    human_records = db.scalars(select(GraphHumanEvidence).where(
        GraphHumanEvidence.target_fact_id == fact_id
    ).order_by(GraphHumanEvidence.recorded_at.asc())).all()
    evidence.extend({
        "id": item.id, "stance": item.stance, "strength": 0.0,
        "independence_group": item.respondent_key or ("verification-prompt:" + item.prompt_id),
        "assessment_status": "pending", "source": load_json(item.source_json, {}),
        "details": {"response_text": item.response_text, "prompt_id": item.prompt_id},
        "observed_at": item.recorded_at,
    } for item in human_records)
    fact_context = load_json(fact.context_json, {})
    time_sensitive = time_sensitive or bool(
        isinstance(fact_context, dict) and fact_context.get("time_sensitive")
    )
    direct = assess_evidence(evidence, time_sensitive=time_sensitive)
    direct_score = direct["reliability_level"] / 6.0 if direct["reliability_level"] else None

    derivations = db.scalars(select(GraphDerivation).where(
        GraphDerivation.derived_fact_id == fact_id,
        GraphDerivation.active.is_(True),
    )).all()
    alternatives = []
    for derivation in derivations:
        dependency_ids = ([derivation.rule_fact_id] if derivation.rule_fact_id else [])
        dependency_ids.extend(load_json(derivation.premise_fact_ids_json, []))
        dependency_ids = list(dict.fromkeys(dependency_ids))
        if not dependency_ids:
            continue
        rule_fact = db.get(GraphFact, derivation.rule_fact_id) if derivation.rule_fact_id else None
        rule_assessment = (
            _assess_fact_reliability_recursive(db, rule_fact.id, visiting.copy(), time_sensitive)
            if rule_fact else None
        )
        proof_metadata = load_json(derivation.proof_json, {})
        if proof_metadata.get("kind") == "relational-rule":
            dependencies = [
                _assess_fact_reliability_recursive(db, dependency_id, visiting.copy(), time_sensitive)
                for dependency_id in dependency_ids
            ]
            scores = [item.get("score") for item in dependencies]
            supported = all(item.get("truth_state") == "supported" for item in dependencies)
            proof_score = min(scores) if scores and all(value is not None for value in scores) and supported else None
            proof_truth = "supported" if proof_score is not None else "unknown"
            combination = "and_minimum"
        else:
            rule_value = load_json(rule_fact.value_json, {}) if rule_fact else {}
            rule_expression = rule_value.get("expression") if isinstance(rule_value, dict) else None
            premise_expression = (
                _assess_logic_tree_reliability(db, rule_expression, visiting.copy(), time_sensitive)
                if isinstance(rule_expression, dict) else None
            )
            components = [item for item in (rule_assessment, premise_expression) if item is not None]
            scores = [item.get("score") for item in components]
            proof_score = (
                min(scores)
                if components and all(value is not None for value in scores)
                    and all(item.get("truth_state") == "supported" for item in components)
                else None
            )
            proof_truth = (
                "supported" if proof_score is not None
                else next((item.get("truth_state") for item in components
                           if item.get("truth_state") in {"refuted", "conflict"}), "unknown")
            )
            combination = "and_rule_with_formula"
            dependencies = components
        alternatives.append({
            "derivation_id": derivation.id,
            "rule_fact_id": derivation.rule_fact_id,
            "premise_fact_ids": load_json(derivation.premise_fact_ids_json, []),
            "score": proof_score,
            "truth_state": proof_truth,
            "combination": combination,
            "dependencies": dependencies,
        })

    proof_scores = [item["score"] for item in alternatives if item["score"] is not None]
    derived_score = max(proof_scores) if proof_scores else None
    dependency_review_due = any(
        dependency.get("review_due") or dependency.get("freshness") == "review_due"
        for alternative in alternatives
        for dependency in alternative.get("dependencies", [])
    )
    freshness = (
        "review_due" if direct.get("review_due") or dependency_review_due
        else direct.get("freshness", "not_time_sensitive")
    )
    available = [value for value in (direct_score, derived_score) if value is not None]
    score = max(available) if available else None
    level = 0 if score is None else min(6, max(1, round(score * 6)))
    labels = ("unknown", "minimal", "low", "moderate", "high", "very_high", "exceptional")
    if direct_score is not None and derived_score is not None:
        truth_state = (
            "conflict" if direct["truth_state"] in {"refuted", "conflict"}
            else direct["truth_state"]
        )
    elif direct_score is not None:
        truth_state = direct["truth_state"]
    elif derived_score is not None and fact.status == "verified":
        truth_state = "supported"
    else:
        truth_state = "unknown"
    return {
        "truth_state": truth_state,
        "reliability_level": level,
        "reliability_label": labels[level],
        "score": round(score, 6) if score is not None else None,
        "reason": ("direct_evidence_and_proof_alternatives" if direct_score is not None and derived_score is not None
                   else "direct_evidence" if direct_score is not None
                   else "best_alternative_derivation" if derived_score is not None
                   else "no_assessed_evidence"),
        "freshness": freshness,
        "review_due": freshness == "review_due",
        "direct_assessment": direct,
        "proof_alternatives": alternatives,
        "alternative_proof_combination": "maximum_of_independent_proof_paths",
        "fact_status": fact.status,
    }


@router.post("/evidence/{evidence_id}/review")
def review_fact_evidence(
    evidence_id: str,
    payload: EvidenceReview,
    db: Session = Depends(get_db),
):
    """Explicitly accept, reject, or return submitted evidence to pending review."""
    evidence = db.get(GraphEvidence, evidence_id)
    if evidence is None:
        raise HTTPException(status_code=404, detail="Свидетельство не найдено.")
    previous = {
        "assessment_status": evidence.assessment_status,
        "strength": evidence.strength,
    }
    evidence.assessment_status = payload.assessment_status
    if payload.strength is not None:
        evidence.strength = payload.strength
    record_revision(db, "evidence", evidence.id, "review", {
        "fact_id": evidence.fact_id,
        "previous": previous,
        "assessment_status": evidence.assessment_status,
        "strength": evidence.strength,
        "rationale": payload.rationale,
        "reviewer": payload.reviewer,
    }, payload.reviewer)
    db.commit()
    db.refresh(evidence)
    return {
        "id": evidence.id,
        "fact_id": evidence.fact_id,
        "stance": evidence.stance,
        "strength": evidence.strength,
        "independence_group": evidence.independence_group,
        "assessment_status": evidence.assessment_status,
        "reviewed_by": payload.reviewer,
    }


@router.get("/facts/{fact_id}/reliability")
def get_fact_reliability(
    fact_id: str,
    time_sensitive: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    """Return evidence reliability, including recursively assessed proof paths."""
    fact = db.get(GraphFact, fact_id)
    if fact is None:
        raise HTTPException(status_code=404, detail="Факт не найден.")
    try:
        assessment = _assess_fact_reliability_recursive(
            db, fact_id, time_sensitive=time_sensitive
        )
    except EvidenceValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    direct = assessment.get("direct_assessment", {})
    evidence = (
        direct.get("support", {}).get("evidence", [])
        + direct.get("refutation", {}).get("evidence", [])
    )
    source = load_json(fact.source_json, {})
    source_assessment = None
    if isinstance(source, dict) and source:
        # Provenance identifies where a statement came from; it is not proof.
        # Source reliability stays separate from the claim's evidence assessment.
        source_assessment = {
            "status": "unassessed",
            "reliability": None,
            "source_type": source.get("type"),
            "origin": source.get("origin"),
            "speaker": source.get("speaker"),
            "source_message_id": source.get("source_message_id"),
            "recorded_at": source.get("recorded_at"),
            "note": "Происхождение сохранено; надёжность источника отдельно не оценивалась.",
        }
    evidence_records = db.scalars(
        select(GraphEvidence).where(GraphEvidence.fact_id == fact_id)
        .order_by(GraphEvidence.recorded_at.asc(), GraphEvidence.id.asc())
    ).all()
    evidence_records = [{
        "id": item.id,
        "stance": item.stance,
        "strength": item.strength,
        "independence_group": item.independence_group,
        "assessment_status": item.assessment_status,
        "source": load_json(item.source_json, {}),
        "details": load_json(item.details_json, {}),
        "observed_at": item.observed_at,
        "valid_from": item.valid_from,
        "valid_to": item.valid_to,
        "review_after": item.review_after,
        "recorded_at": item.recorded_at,
        "quality_profile": assess_evidence_quality({
            "source": load_json(item.source_json, {}),
            "details": load_json(item.details_json, {}),
            "observed_at": item.observed_at,
            "valid_from": item.valid_from,
            "valid_to": item.valid_to,
            "review_after": item.review_after,
        }),
    } for item in evidence_records]
    human_quality_records = db.scalars(
        select(GraphHumanEvidence).where(GraphHumanEvidence.target_fact_id == fact_id)
        .order_by(GraphHumanEvidence.recorded_at.asc(), GraphHumanEvidence.id.asc())
    ).all()
    human_evidence_records = [{
        "id": item.id,
        "kind": "human_verification_reply",
        "stance": item.stance,
        "assessment_status": "pending",
        "source": load_json(item.source_json, {}),
        "details": {"response_text": item.response_text, "prompt_id": item.prompt_id},
        "observed_at": item.recorded_at,
        "quality_profile": assess_evidence_quality({
            "source": load_json(item.source_json, {}),
            "details": {"response_text": item.response_text},
            "observed_at": item.recorded_at,
        }),
    } for item in human_quality_records]
    return {
        "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
        "assessment": assessment,
        "source_assessment": source_assessment,
        "evidence": evidence,
        "evidence_records": evidence_records + human_evidence_records,
        "evidence_quality": {
            "assessed_records": len(evidence_records) + len(human_evidence_records),
            "profiled_records": sum(
                1 for item in evidence_records + human_evidence_records
                if item["quality_profile"]["overall"] == "profiled_not_validated"
            ),
            "incomplete_records": sum(
                1 for item in evidence_records + human_evidence_records
                if item["quality_profile"]["overall"] == "insufficient_metadata"
            ),
            "note": "Профили качества не являются подтверждением достоверности и не изменяют оценку факта.",
        },
    }


@router.post("/facts/{fact_id}/verify")
def verify_fact_after_evidence_review(
    fact_id: str,
    payload: FactVerificationReview,
    db: Session = Depends(get_db),
):
    """Promote a claim only after an explicit review of independent accepted evidence.

    The endpoint does not accept a caller-supplied verified status or confidence.
    A reviewer must first assess the evidence records; the server recomputes the
    direct evidence assessment and enforces its minimum support requirements.
    """
    fact = db.get(GraphFact, fact_id)
    if fact is None or fact.valid_to is not None:
        raise HTTPException(status_code=404, detail="Актуальный факт не найден.")
    if fact.status == "verified":
        return {
            "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
            "already_verified": True,
            "assessment": _assess_fact_reliability_recursive(db, fact_id),
        }
    if fact.status != "unverified":
        raise HTTPException(
            status_code=409,
            detail="Подтвердить можно только неподтверждённое утверждение; сначала разреши его текущий статус.",
        )
    try:
        assessment = _assess_fact_reliability_recursive(db, fact_id)
    except EvidenceValidationError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    direct = assessment.get("direct_assessment") or {}
    support = direct.get("support") or {}
    independent_groups = int(support.get("independent_groups") or 0)
    reliability_level = int(direct.get("reliability_level") or 0)
    if (
        direct.get("truth_state") != "supported"
        or independent_groups < 2
        or reliability_level < 3
        or direct.get("review_due")
    ):
        raise HTTPException(status_code=409, detail={
            "message": "Недостаточно независимо подтверждённых свидетельств.",
            "requirements": {
                "truth_state": "supported",
                "independent_support_groups": 2,
                "minimum_reliability_level": 3,
                "review_due": False,
            },
            "current": {
                "truth_state": direct.get("truth_state", "unknown"),
                "independent_support_groups": independent_groups,
                "reliability_level": reliability_level,
                "review_due": bool(direct.get("review_due")),
            },
        })
    previous = {"status": fact.status, "confidence": fact.confidence}
    fact.status = "verified"
    fact.confidence = reliability_level / 6.0
    fact.recorded_at = now_iso()
    record_revision(db, "fact", fact.logical_key, "explicit_evidence_verification", {
        "fact_id": fact.id,
        "previous": previous,
        "status": fact.status,
        "confidence": fact.confidence,
        "reviewer": payload.reviewer,
        "rationale": payload.rationale,
        "evidence_ids": [
            item.get("id") for item in support.get("evidence", [])
            if item.get("id")
        ],
        "independent_support_groups": independent_groups,
        "reliability_level": reliability_level,
    }, payload.reviewer)
    db.commit()
    db.refresh(fact)
    return {
        "fact": serialize_fact(fact, db.get(GraphNode, fact.subject_id)),
        "already_verified": False,
        "assessment": _assess_fact_reliability_recursive(db, fact_id),
        "review": {
            "reviewer": payload.reviewer,
            "rationale": payload.rationale,
            "independent_support_groups": independent_groups,
            "reliability_level": reliability_level,
        },
    }


def _fact_intervals_overlap(left: GraphFact, right: GraphFact) -> bool:
    """Return whether two facts can describe the same point in time."""
    def parse(value: str | None) -> datetime | None:
        if value is None:
            return None
        try:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed.astimezone(timezone.utc)

    left_start, right_start = parse(left.valid_from), parse(right.valid_from)
    left_end, right_end = parse(left.valid_to), parse(right.valid_to)
    if (left.valid_from and left_start is None) or (right.valid_from and right_start is None):
        return False
    if (left.valid_to and left_end is None) or (right.valid_to and right_end is None):
        return False
    starts = [item for item in (left_start, right_start) if item is not None]
    ends = [item for item in (left_end, right_end) if item is not None]
    return not starts or not ends or max(starts) < min(ends)


def detect_fact_conflicts(facts: list[GraphFact], db: Session) -> dict[str, Any]:
    """Find opposite boolean claims for the same subject/predicate and overlapping time."""
    grouped: dict[tuple[str, str], dict[str, list[GraphFact]]] = {}
    for fact in facts:
        value = load_json(fact.value_json)
        if not isinstance(value, bool) or fact.status not in {"verified", "unverified"}:
            continue
        bucket = grouped.setdefault((fact.subject_id, fact.predicate), {
            "verified_true": [], "verified_false": [],
            "unverified_true": [], "unverified_false": [],
        })
        bucket[f"{fact.status}_{str(value).lower()}"].append(fact)

    confirmed_conflicts: list[dict[str, Any]] = []
    pending_review: list[dict[str, Any]] = []
    for (subject_id, predicate), bucket in grouped.items():
        serialize_many = lambda items: [
            serialize_fact(item, db.get(GraphNode, item.subject_id)) for item in items
        ]
        verified_pairs = [
            (yes, no) for yes in bucket["verified_true"] for no in bucket["verified_false"]
            if _fact_intervals_overlap(yes, no)
        ]
        if verified_pairs:
            for yes, no in verified_pairs:
                confirmed_conflicts.append({
                    "subject_id": subject_id, "predicate": predicate,
                    "state": "verified_conflict",
                    "asserts": serialize_many([yes]), "refutes": serialize_many([no]),
                })
            continue

        pending_pairs = [
            (verified, claim)
            for verified_group, claim_group in (
                (bucket["verified_true"], bucket["unverified_false"]),
                (bucket["verified_false"], bucket["unverified_true"]),
            )
            for verified in verified_group for claim in claim_group
            if _fact_intervals_overlap(verified, claim)
        ]
        for verified, claim in pending_pairs:
            pending_review.append({
                "subject_id": subject_id, "predicate": predicate,
                "state": "unverified_claim_conflicts_with_verified_knowledge",
                "verified_value": load_json(verified.value_json),
                "verified_evidence": serialize_many([verified]),
                "unverified_claims": serialize_many([claim]),
            })

    return {
        "confirmed_count": len(confirmed_conflicts),
        "pending_review_count": len(pending_review),
        "confirmed_conflicts": confirmed_conflicts,
        "pending_review": pending_review,
    }


@router.get("/conflicts")
def list_fact_conflicts(db: Session = Depends(get_db)):
    """Separate confirmed contradictions from unverified claims needing review."""
    facts = db.scalars(select(GraphFact).where(
        GraphFact.status.in_({"verified", "unverified"}),
    ).order_by(GraphFact.recorded_at.asc())).all()
    return detect_fact_conflicts(facts, db)


@router.post("/relations")
def create_relation(payload: RelationCreate, db: Session = Depends(get_db)):
    if payload.status not in ALLOWED_STATUSES:
        raise HTTPException(status_code=422, detail="Неизвестный статус достоверности.")
    if db.get(GraphNode, payload.source_node_id) is None or db.get(GraphNode, payload.target_node_id) is None:
        raise HTTPException(status_code=404, detail="Один из связанных узлов не найден.")
    timestamp = now_iso()
    # RelationCreate is a dialogue submission. Its assertion is authoritative;
    # GraphRelation is only a materialized traversal projection.
    if payload.status == "verified":
        raise HTTPException(status_code=403, detail="Пользовательское отношение нельзя подтвердить при создании.")
    fact = db.scalar(select(GraphFact).where(
        GraphFact.logical_key == payload.logical_key, GraphFact.valid_to.is_(None)
    ).order_by(GraphFact.recorded_at.desc()))
    if fact is None:
        fact = GraphFact(
            logical_key=payload.logical_key, subject_id=payload.source_node_id,
            predicate=payload.relation_type,
            value_json=dump_json({"object_node_id": payload.target_node_id}),
            status="unverified", confidence=0.0,
            source_json=dump_json(build_provenance(
                channel="dialogue", source_id=uuid.uuid4().hex, author="user",
                recorded_at=timestamp, method="knowledge-graph-relations-api",
                record_type="assertion", type="user-claim",
                submitted_source=payload.source,
            )),
            context_json="{}", recorded_at=timestamp,
        )
        db.add(fact)
        db.flush()
        operation = "create"
    else:
        fact.subject_id = payload.source_node_id
        fact.predicate = payload.relation_type
        fact.value_json = dump_json({"object_node_id": payload.target_node_id})
        fact.status = "unverified"
        fact.confidence = 0.0
        fact.source_json = dump_json(build_provenance(
            channel="dialogue", source_id=uuid.uuid4().hex, author="user",
            recorded_at=timestamp, method="knowledge-graph-relations-api",
            record_type="assertion", type="user-claim",
            submitted_source=payload.source,
        ))
        fact.recorded_at = timestamp
        operation = "update"
    relation = db.scalar(select(GraphRelation).where(
        GraphRelation.logical_key == payload.logical_key, GraphRelation.valid_to.is_(None)
    ).order_by(GraphRelation.recorded_at.desc()))
    if relation is None:
        relation = GraphRelation(
            logical_key=payload.logical_key, source_node_id=payload.source_node_id,
            target_node_id=payload.target_node_id, relation_type=payload.relation_type,
            assertion_id=fact.id, status=fact.status, confidence=fact.confidence,
            source_json=fact.source_json, recorded_at=timestamp,
        )
        db.add(relation)
    else:
        relation.source_node_id = fact.subject_id
        relation.target_node_id = payload.target_node_id
        relation.relation_type = fact.predicate
        relation.assertion_id = fact.id
        relation.status = fact.status
        relation.confidence = fact.confidence
        relation.source_json = fact.source_json
        relation.recorded_at = timestamp
    record_revision(db, "assertion", payload.logical_key, operation, {
        "assertion_id": fact.id, "subject_id": fact.subject_id,
        "predicate": fact.predicate, "object_node_id": payload.target_node_id,
        "status": fact.status,
    }, "user_submission")
    db.commit()
    db.refresh(relation)
    return {"id": relation.id, "assertion_id": fact.id, "logical_key": relation.logical_key,
            "source_node_id": relation.source_node_id, "target_node_id": relation.target_node_id,
            "relation_type": relation.relation_type, "status": fact.status,
            "confidence": fact.confidence, "recorded_at": relation.recorded_at}


@router.post("/argumentation/revisions")
def save_argumentation_revision(payload: ArgumentationRevisionCreate, db: Session = Depends(get_db)):
    snapshot_json = dump_json(payload.snapshot)
    if len(snapshot_json.encode("utf-8")) > 750_000:
        raise HTTPException(status_code=413, detail="Снимок аргументации превышает допустимый размер.")
    previous = db.scalar(select(GraphArgumentationRevision).where(
        GraphArgumentationRevision.thread_id == payload.thread_id
    ).order_by(GraphArgumentationRevision.revision_number.desc()).limit(1))
    revision_number = (previous.revision_number if previous else 0) + 1
    revision = GraphArgumentationRevision(
        thread_id=payload.thread_id, revision_number=revision_number,
        question=payload.question, snapshot_json=snapshot_json, recorded_at=now_iso(),
    )
    db.add(revision)
    record_revision(db, "argumentation", payload.thread_id, "snapshot", {
        "revision_number": revision_number, "question": payload.question,
        "snapshot_bytes": len(snapshot_json.encode("utf-8")),
    }, "assistant")
    db.commit()
    db.refresh(revision)
    return {
        "thread_id": revision.thread_id, "revision_number": revision.revision_number,
        "question": revision.question, "snapshot": load_json(revision.snapshot_json, {}),
        "recorded_at": revision.recorded_at,
    }


@router.get("/argumentation/history/{thread_id}")
def load_argumentation_history(
    thread_id: str, limit: int = Query(default=12, ge=1, le=50),
    db: Session = Depends(get_db),
):
    if not re.fullmatch(r"[a-f0-9]{16,64}", thread_id):
        raise HTTPException(status_code=422, detail="Некорректный идентификатор исследовательской темы.")
    revisions = db.scalars(select(GraphArgumentationRevision).where(
        GraphArgumentationRevision.thread_id == thread_id
    ).order_by(GraphArgumentationRevision.revision_number.desc()).limit(limit)).all()
    revisions.reverse()
    return {
        "thread_id": thread_id,
        "revisions": [{
            "revision_number": item.revision_number, "question": item.question,
            "snapshot": load_json(item.snapshot_json, {}), "recorded_at": item.recorded_at,
        } for item in revisions],
    }


GRAPH_QUERY_STOP_WORDS = {
    "а", "без", "бы", "в", "во", "для", "до", "же", "за", "и", "из", "или",
    "к", "ко", "ли", "на", "над", "не", "но", "о", "об", "обо", "от", "по",
    "под", "при", "про", "с", "со", "у", "через", "что", "чем", "как", "где",
    "когда", "кто", "какой", "какая", "какое", "какие", "почему", "зачем",
    "ты", "вы", "мне", "нам", "тебе", "вас", "есть", "знаешь", "знаю", "знает",
    "знаете", "знают", "расскажи", "рассказать", "рассказывать", "скажи",
}


def normalize_graph_query_terms(value: str) -> list[str]:
    """Extract meaningful label tokens from a natural-language question."""
    normalized = str(value or "").casefold().replace("ё", "е")
    tokens = re.findall(r"[a-zа-я0-9]+", normalized, flags=re.IGNORECASE)
    return [token for token in tokens if len(token) > 1 and token not in GRAPH_QUERY_STOP_WORDS]


@router.post("/query")
def query_graph(payload: GraphQuery, db: Session = Depends(get_db)):
    terms = normalize_graph_query_terms(payload.query)
    if not terms:
        return {"query": payload.query, "facts": [], "relations": [], "matched_nodes": []}
    nodes = db.scalars(select(GraphNode)).all()
    matched_nodes = []
    for node in nodes:
        searchable = " ".join([node.name, *load_json(node.aliases_json, [])]).casefold()
        score = sum(1 for term in terms if term in searchable)
        if score:
            matched_nodes.append((score / len(terms), node))
    matched_nodes.sort(key=lambda item: (-item[0], item[1].name))
    seeds = [node for _, node in matched_nodes[:payload.limit]]
    visited = {node.id for node in seeds}
    frontier = set(visited)
    traversed_relations = []
    for _ in range(payload.depth):
        if not frontier:
            break
        relations = db.scalars(select(GraphRelation).join(
            GraphFact, GraphFact.id == GraphRelation.assertion_id
        ).where(
            GraphFact.valid_to.is_(None),
            GraphFact.status == "verified" if not payload.include_unverified else GraphFact.status.in_(ALLOWED_STATUSES),
        )).all()
        next_frontier = set()
        for relation in relations:
            if relation.source_node_id in frontier or relation.target_node_id in frontier:
                traversed_relations.append(relation)
                other = relation.target_node_id if relation.source_node_id in frontier else relation.source_node_id
                if other not in visited:
                    visited.add(other)
                    next_frontier.add(other)
        frontier = next_frontier
    fact_query = select(GraphFact).where(
        GraphFact.subject_id.in_(visited), GraphFact.valid_to.is_(None)
    )
    if not payload.include_unverified:
        fact_query = fact_query.where(GraphFact.status == "verified")
    facts = db.scalars(fact_query).all()
    facts.sort(key=lambda fact: fact.recorded_at, reverse=True)
    facts = facts[:payload.limit]
    object_ids = {
        str(value.get("object_node_id"))
        for fact in facts
        for value in [load_json(fact.value_json, {})]
        if isinstance(value, dict) and value.get("object_node_id")
    }
    object_relations = []
    if object_ids:
        object_relations = db.scalars(select(GraphRelation).join(
            GraphFact, GraphFact.id == GraphRelation.assertion_id
        ).where(
            GraphRelation.valid_to.is_(None),
            GraphFact.valid_to.is_(None),
            GraphFact.status == "verified" if not payload.include_unverified else GraphFact.status.in_(ALLOWED_STATUSES),
            GraphRelation.source_node_id.in_(object_ids),
        )).all()
        object_relations = object_relations[:payload.limit * 12]
    related_ids = set(object_ids)
    for relation in object_relations:
        related_ids.add(relation.source_node_id)
        related_ids.add(relation.target_node_id)
    node_map = {node.id: node for node in db.scalars(
        select(GraphNode).where(GraphNode.id.in_(visited | related_ids))
    ).all()}
    def serialize_relation(relation: GraphRelation) -> dict[str, Any]:
        assertion = db.get(GraphFact, relation.assertion_id) if relation.assertion_id else None
        return {
            "id": relation.id, "assertion_id": relation.assertion_id,
            "source_node_id": relation.source_node_id,
            "target_node_id": relation.target_node_id, "type": relation.relation_type,
            "status": assertion.status if assertion else "unknown",
            "confidence": assertion.confidence if assertion else 0.0,
            "source": load_json(assertion.source_json, {}) if assertion else {},
            "recorded_at": assertion.recorded_at if assertion else relation.recorded_at,
        }
    serialized_facts = []
    for fact in facts:
        item = serialize_fact(fact, node_map.get(fact.subject_id))
        value = load_json(fact.value_json, {})
        object_id = value.get("object_node_id") if isinstance(value, dict) else None
        item["object"] = serialize_node(node_map[object_id]) if object_id in node_map else None
        serialized_facts.append(item)
    all_relations = {relation.id: relation for relation in [*traversed_relations, *object_relations]}
    return {
        "query": payload.query,
        "matched_nodes": [{"id": node.id, "name": node.name, "score": round(score, 3)}
                          for score, node in matched_nodes[:payload.limit]],
        "nodes": [serialize_node(node) for node in node_map.values()],
        "facts": serialized_facts,
        "relations": [serialize_relation(relation) for relation in list(all_relations.values())[:payload.limit * 12]],
    }


@router.get("/history/{logical_key:path}")
def graph_history(logical_key: str, db: Session = Depends(get_db)):
    revisions = db.scalars(select(GraphRevision).where(
        GraphRevision.entity_key == logical_key
    ).order_by(GraphRevision.recorded_at.asc())).all()
    facts = db.scalars(select(GraphFact).where(
        GraphFact.logical_key == logical_key
    ).order_by(GraphFact.recorded_at.asc())).all()
    relations = db.scalars(select(GraphRelation).where(
        GraphRelation.logical_key == logical_key
    ).order_by(GraphRelation.recorded_at.asc())).all()
    return {
        "logical_key": logical_key,
        "revisions": [{
            "entity_type": item.entity_type, "operation": item.operation,
            "payload": load_json(item.payload_json, {}), "actor": item.actor,
            "recorded_at": item.recorded_at,
        } for item in revisions],
        "facts": [serialize_fact(item, db.get(GraphNode, item.subject_id)) for item in facts],
        "relations": [{
            "id": item.id, "assertion_id": item.assertion_id,
            "source_node_id": item.source_node_id,
            "target_node_id": item.target_node_id, "relation_type": item.relation_type,
            "status": (db.get(GraphFact, item.assertion_id).status
                       if item.assertion_id and db.get(GraphFact, item.assertion_id) else "unknown"),
            "recorded_at": item.recorded_at,
            "valid_from": item.valid_from, "valid_to": item.valid_to,
            "supersedes_id": item.supersedes_id,
        } for item in relations],
    }
