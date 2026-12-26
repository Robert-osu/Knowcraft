"""Import explicitly reviewed logical rules into the persistent knowledge graph.

Rules are version-controlled data. A rule is trusted only when its review metadata is
complete and every referenced premise is currently verified. User-submitted facts are
never promoted by this importer.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import SessionLocal
from .logic_engine import FormulaValidationError, match_relation_rule
from .knowledge_graph import (
    GraphFact, GraphNode, ALLOWED_STATUSES, build_provenance, dump_json, load_json, now_iso,
    normalize_formula_expression, validate_formula_expression, record_revision,
)

RULES_PATH = Path(__file__).resolve().parent / "static" / "assistant" / "knowledge" / "logical-rules.json"
RULES_NODE_ID = "system:logical-rules"


def _fact_references(expression: dict[str, Any]) -> list[str]:
    found: list[str] = []

    def visit(node: dict[str, Any]) -> None:
        if node.get("type") == "atom":
            fact_id = node.get("fact_id")
            if fact_id:
                found.append(fact_id)
        elif node.get("type") == "not":
            visit(node["child"])
        else:
            for child in node.get("children", []):
                visit(child)

    visit(expression)
    return list(dict.fromkeys(found))


def _resolve_stable_fact_keys(expression: dict[str, Any], db: Session) -> dict[str, Any]:
    """Resolve registry references by stable GraphFact.logical_key, never by volatile UUID."""
    if not isinstance(expression, dict):
        raise ValueError("Rule expression must be an object.")
    kind = expression.get("type")
    if kind == "atom" and "fact_key" in expression:
        if set(expression) != {"type", "fact_key"}:
            raise ValueError("A fact_key atom cannot contain additional fields.")
        logical_key = str(expression.get("fact_key") or "").strip()
        if not logical_key:
            raise ValueError("fact_key must be a non-empty logical key.")
        fact = db.scalar(select(GraphFact).where(
            GraphFact.logical_key == logical_key,
            GraphFact.valid_to.is_(None),
        ).order_by(GraphFact.recorded_at.desc()))
        if fact is None:
            raise ValueError(f"Referenced fact_key does not exist: {logical_key}")
        return {"type": "atom", "fact_id": fact.id}
    if kind == "not":
        return {"type": "not", "child": _resolve_stable_fact_keys(expression.get("child"), db)}
    if kind in {"and", "or"}:
        children = expression.get("children")
        if not isinstance(children, list):
            raise ValueError(f"{kind.upper()} requires a children list.")
        return {
            "type": kind,
            "children": [_resolve_stable_fact_keys(child, db) for child in children],
        }
    return expression


def import_curated_logical_rules() -> dict[str, int]:
    """Idempotently synchronize reviewed rules; never trust incomplete review records."""
    if not RULES_PATH.is_file():
        return {"imported": 0, "updated": 0, "unverified": 0, "skipped": 0}
    try:
        payload = json.loads(RULES_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {"imported": 0, "updated": 0, "unverified": 0, "skipped": 1}
    if not isinstance(payload, dict) or payload.get("schema_version") != 1 or not isinstance(payload.get("rules"), list):
        return {"imported": 0, "updated": 0, "unverified": 0, "skipped": 1}

    counts = {"imported": 0, "updated": 0, "unverified": 0, "skipped": 0}
    with SessionLocal() as db:
        timestamp = now_iso()
        system_node = db.get(GraphNode, RULES_NODE_ID)
        if system_node is None:
            system_node = GraphNode(
                id=RULES_NODE_ID, node_type="system", name="Реестр логических правил",
                aliases_json="[]", metadata_json=dump_json({"managed_by": "logical-rules.json"}),
                created_at=timestamp, updated_at=timestamp,
            )
            db.add(system_node)
            db.flush()

        seen: set[str] = set()
        for item in payload["rules"]:
            if not isinstance(item, dict):
                counts["skipped"] += 1
                continue
            rule_id = str(item.get("id") or "").strip()
            expression_raw = item.get("expression")
            pattern_raw = item.get("pattern")
            conclusion_raw = item.get("conclusion")
            review = item.get("review") if isinstance(item.get("review"), dict) else {}
            relational = isinstance(pattern_raw, dict)
            if (
                not rule_id or len(rule_id) > 160 or rule_id in seen
                or not isinstance(conclusion_raw, dict)
                or (relational and set(pattern_raw) != {"premises"})
                or (relational and expression_raw is not None)
                or (not relational and not isinstance(expression_raw, dict))
            ):
                counts["skipped"] += 1
                continue
            try:
                if relational:
                    match_relation_rule({
                        "premises": pattern_raw.get("premises"),
                        "conclusion": conclusion_raw,
                    }, [], max_matches=1)
                    expression = None
                    conclusion = conclusion_raw
                    references = []
                else:
                    resolved_expression = _resolve_stable_fact_keys(expression_raw, db)
                    expression = normalize_formula_expression(resolved_expression)
                    validate_formula_expression(expression, db)
                    subject_id = str(conclusion_raw.get("subject_id") or "").strip()
                    predicate = str(conclusion_raw.get("predicate") or "").strip()
                    if not subject_id or not predicate or len(subject_id) > 180 or len(predicate) > 160:
                        raise ValueError("Rule conclusion requires subject_id and predicate.")
                    if "value" not in conclusion_raw:
                        raise ValueError("Rule conclusion requires an explicit value.")
                    conclusion_value = conclusion_raw["value"]
                    claim = {"subject_id": subject_id, "predicate": predicate}
                    if not isinstance(conclusion_value, bool):
                        claim["value"] = conclusion_value

                    def contains_claim(node: dict[str, Any]) -> bool:
                        if node.get("type") == "atom":
                            return node.get("claim") == claim
                        if node.get("type") == "not":
                            return contains_claim(node["child"])
                        return any(contains_claim(child) for child in node.get("children", []))

                    if not contains_claim(expression):
                        raise ValueError("Rule expression must explicitly contain its declared conclusion.")
                    conclusion = {
                        "subject_id": subject_id,
                        "predicate": predicate,
                        "value": conclusion_value,
                    }
                    references = _fact_references(expression)
            except (Exception, FormulaValidationError):
                counts["skipped"] += 1
                continue
            seen.add(rule_id)

            referenced_facts = [db.get(GraphFact, fact_id) for fact_id in references]
            references_verified = (
                all(fact is not None and fact.status == "verified" and fact.valid_to is None
                    for fact in referenced_facts)
                if relational else bool(references) and all(
                    fact is not None and fact.status == "verified" and fact.valid_to is None
                    for fact in referenced_facts
                )
            )
            review_complete = (
                review.get("status") == "verified"
                and bool(str(review.get("reviewer") or "").strip())
                and bool(str(review.get("rationale") or "").strip())
                and isinstance(review.get("sources"), list)
                and len(review["sources"]) > 0
                and all(isinstance(source, dict) and str(source.get("reference") or "").strip()
                        for source in review["sources"])
            )
            try:
                confidence = float(review.get("confidence", 0.0))
            except (TypeError, ValueError):
                confidence = 0.0
            if not 0.0 <= confidence <= 1.0:
                confidence = 0.0
            status = "verified" if review_complete and references_verified else "unverified"
            logical_key = "curated-rule:" + rule_id
            existing = db.scalar(select(GraphFact).where(
                GraphFact.logical_key == logical_key,
                GraphFact.valid_to.is_(None),
            ).order_by(GraphFact.recorded_at.desc()))
            value = {
                "rule_id": rule_id,
                "expression": expression,
                "pattern": ({
                    "premises": pattern_raw["premises"],
                    "conclusion": conclusion,
                } if relational else None),
                "conclusion": conclusion,
                "schema_version": 3 if relational else 2,
            }
            source = build_provenance(
                channel="preloaded_knowledge", source_id="curated-rule:" + rule_id,
                author=review.get("reviewer"), recorded_at=timestamp,
                method="curated-logical-rule-registry-import", record_type="rule",
                type="curated-logical-rule",
                registry="app/static/assistant/knowledge/logical-rules.json",
                registry_schema_version=payload.get("schema_version"),
                review=review,
                referenced_fact_ids=references,
                rule_type="relational" if relational else "propositional",
            )
            if existing is None:
                existing = GraphFact(
                    logical_key=logical_key, subject_id=RULES_NODE_ID,
                    predicate="logical_rule", value_json=dump_json(value),
                    status=status, confidence=confidence if status == "verified" else 0.0,
                    source_json=dump_json(source), context_json="{}", recorded_at=timestamp,
                )
                db.add(existing)
                db.flush()
                record_revision(db, "fact", logical_key, "import_rule", {
                    "rule_id": rule_id, "status": status, "referenced_fact_ids": references,
                }, "logical_rule_registry")
                counts["imported"] += 1
            else:
                changed = (
                    existing.value_json != dump_json(value)
                    or existing.status != status
                    or existing.confidence != (confidence if status == "verified" else 0.0)
                    or existing.source_json != dump_json(source)
                )
                if changed:
                    previous = {"status": existing.status, "confidence": existing.confidence}
                    existing.value_json = dump_json(value)
                    existing.status = status
                    existing.confidence = confidence if status == "verified" else 0.0
                    existing.source_json = dump_json(source)
                    existing.recorded_at = timestamp
                    record_revision(db, "fact", logical_key, "sync_rule", {
                        "rule_id": rule_id, "previous": previous, "status": status,
                        "referenced_fact_ids": references,
                    }, "logical_rule_registry")
                    counts["updated"] += 1
            if status != "verified":
                counts["unverified"] += 1

        # Rules removed from the version-controlled registry must no longer be trusted.
        current_rules = db.scalars(select(GraphFact).where(
            GraphFact.predicate == "logical_rule",
            GraphFact.logical_key.like("curated-rule:%"),
            GraphFact.valid_to.is_(None),
        )).all()
        for current in current_rules:
            current_rule_id = load_json(current.value_json, {}).get("rule_id")
            if current_rule_id not in seen and current.status != "unverified":
                previous_status = current.status
                current.status = "unverified"
                current.confidence = 0.0
                current.recorded_at = timestamp
                record_revision(db, "fact", current.logical_key, "retire_rule_trust", {
                    "rule_id": current_rule_id, "previous_status": previous_status,
                    "status": "unverified", "reason": "removed-from-curated-registry",
                }, "logical_rule_registry")
                counts["updated"] += 1
        db.commit()
    return counts
