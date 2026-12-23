"""Conservative maintenance tools for the persistent knowledge graph.

The scanner reports candidates; it never treats similarity as proof of identity.
Only whitespace cleanup and exact duplicate aliases are auto-applied, with revisions.
"""
from __future__ import annotations

import unicodedata
from collections import defaultdict
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .database import get_db
from .knowledge_graph import (
    GraphDependency, GraphDerivation, GraphEvidence, GraphFact, GraphNode,
    GraphRelation, dump_json, load_json, now_iso, record_revision,
)

router = APIRouter(prefix="/api/knowledge-graph/curation", tags=["knowledge-graph-curation"])


class SafeApplyRequest(BaseModel):
    max_nodes: int = Field(default=500, ge=1, le=2000)


def _label_key(value: Any) -> str:
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).casefold().split())


def _clean_label(value: Any) -> str:
    return " ".join(unicodedata.normalize("NFKC", str(value or "")).split())


def _group_records(records: list[dict[str, Any]], key_builder) -> list[dict[str, Any]]:
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for item in records:
        key = key_builder(item)
        if key:
            groups[key].append(item)
    return [
        {"count": len(items), "items": items[:8]}
        for items in groups.values() if len(items) > 1
    ]


def build_curation_report(db: Session, limit: int = 1000) -> dict[str, Any]:
    nodes = db.scalars(select(GraphNode).order_by(GraphNode.id).limit(limit + 1)).all()
    facts = db.scalars(select(GraphFact).where(GraphFact.valid_to.is_(None))
                       .order_by(GraphFact.id).limit(limit + 1)).all()
    relations = db.scalars(select(GraphRelation).where(GraphRelation.valid_to.is_(None))
                           .order_by(GraphRelation.id).limit(limit + 1)).all()
    derivations = db.scalars(select(GraphDerivation).where(GraphDerivation.active.is_(True))
                             .order_by(GraphDerivation.id).limit(limit + 1)).all()
    truncated = any(len(items) > limit for items in (nodes, facts, relations, derivations))
    nodes, facts, relations, derivations = (
        items[:limit] for items in (nodes, facts, relations, derivations)
    )

    node_ids = {item.id for item in nodes}
    fact_ids = {item.id for item in facts}
    incident_nodes: set[str] = set()
    for fact in facts:
        incident_nodes.add(fact.subject_id)
        value = load_json(fact.value_json, {})
        if isinstance(value, dict) and isinstance(value.get("object_node_id"), str):
            incident_nodes.add(value["object_node_id"])
    for relation in relations:
        incident_nodes.update((relation.source_node_id, relation.target_node_id))

    duplicate_node_groups = _group_records(
        [{"id": n.id, "name": n.name, "type": n.node_type} for n in nodes],
        lambda n: (n["type"] + "|" + _label_key(n["name"])) if _label_key(n["name"]) else "",
    )
    duplicate_fact_groups = _group_records(
        [{"id": f.id, "logical_key": f.logical_key, "subject_id": f.subject_id,
          "predicate": f.predicate, "value": load_json(f.value_json),
          "status": f.status, "source": load_json(f.source_json, {})} for f in facts],
        lambda f: f["subject_id"] + "|" + f["predicate"] + "|" + dump_json(f["value"]) + "|" + f["status"],
    )
    duplicate_relation_groups = _group_records(
        [{"id": r.id, "logical_key": r.logical_key, "source_node_id": r.source_node_id,
          "target_node_id": r.target_node_id, "relation_type": r.relation_type,
          "status": r.status, "source": load_json(r.source_json, {})} for r in relations],
        lambda r: r["source_node_id"] + "|" + r["target_node_id"] + "|" + r["relation_type"] + "|" + r["status"],
    )

    isolated_nodes = []
    for node in nodes:
        if node.id in incident_nodes:
            continue
        metadata = load_json(node.metadata_json, {})
        isolated_nodes.append({
            "id": node.id, "name": node.name, "type": node.node_type,
            "protected": bool(metadata.get("system_concept") or metadata.get("knowledge_graph_import")),
            "reason": "no_current_fact_or_relation",
        })

    dangling_objects = []
    for fact in facts:
        value = load_json(fact.value_json, {})
        object_id = value.get("object_node_id") if isinstance(value, dict) else None
        if object_id and db.get(GraphNode, object_id) is None:
            dangling_objects.append({"fact_id": fact.id, "object_node_id": object_id})

    source_gaps = [
        {"fact_id": fact.id, "logical_key": fact.logical_key, "status": fact.status}
        for fact in facts if not load_json(fact.source_json, {})
    ]
    evidence_fact_ids = set(db.scalars(select(GraphEvidence.fact_id).where(
        GraphEvidence.fact_id.in_(fact_ids)
    )).all()) if fact_ids else set()
    facts_without_evidence = [
        {"fact_id": fact.id, "logical_key": fact.logical_key, "status": fact.status}
        for fact in facts if fact.id not in evidence_fact_ids
    ]

    derivation_issues = []
    for derivation in derivations:
        dependencies = db.scalars(select(GraphDependency).where(
            GraphDependency.derivation_id == derivation.id
        )).all()
        missing = [item.premise_fact_id for item in dependencies
                   if item.premise_fact_id not in fact_ids]
        if derivation.derived_fact_id not in fact_ids or missing:
            derivation_issues.append({
                "derivation_id": derivation.id,
                "derived_fact_id": derivation.derived_fact_id,
                "missing_or_inactive_premises": missing,
                "derived_fact_missing_or_inactive": derivation.derived_fact_id not in fact_ids,
            })

    alias_cleanup = []
    for node in nodes:
        aliases = load_json(node.aliases_json, [])
        if not isinstance(aliases, list):
            alias_cleanup.append({"node_id": node.id, "issue": "aliases_not_array"})
            continue
        cleaned = []
        seen = set()
        for alias in aliases:
            value = _clean_label(alias)
            key = _label_key(value)
            if not value or key in seen:
                continue
            seen.add(key)
            cleaned.append(value)
        if cleaned != aliases or node.name != _clean_label(node.name):
            alias_cleanup.append({
                "node_id": node.id, "name_changed": node.name != _clean_label(node.name),
                "aliases_changed": cleaned != aliases,
            })

    return {
        "schema": "knowcraft.graph-curation-report.v1",
        "scope": {"nodes": len(nodes), "active_facts": len(facts),
                  "active_relations": len(relations), "active_derivations": len(derivations),
                  "truncated": truncated, "limit_per_collection": limit},
        "summary": {
            "duplicate_node_groups": len(duplicate_node_groups),
            "duplicate_fact_groups": len(duplicate_fact_groups),
            "duplicate_relation_groups": len(duplicate_relation_groups),
            "isolated_nodes": len(isolated_nodes),
            "dangling_object_references": len(dangling_objects),
            "facts_without_source": len(source_gaps),
            "facts_without_graph_evidence": len(facts_without_evidence),
            "derivation_integrity_issues": len(derivation_issues),
            "safe_normalizations_available": len(alias_cleanup),
        },
        "candidates": {
            "duplicate_nodes": duplicate_node_groups[:100],
            "duplicate_facts": duplicate_fact_groups[:100],
            "duplicate_relations": duplicate_relation_groups[:100],
            "isolated_nodes": isolated_nodes[:200],
            "dangling_object_references": dangling_objects[:200],
            "facts_without_source": source_gaps[:200],
            "facts_without_graph_evidence": facts_without_evidence[:200],
            "derivation_integrity_issues": derivation_issues[:200],
            "safe_normalizations": alias_cleanup[:200],
        },
        "policy": {
            "automatic_deletion": False,
            "automatic_node_merge": False,
            "automatic_fact_merge": False,
            "automatic_relation_merge": False,
            "status_promotion": False,
            "only_safe_action": "trim_node_labels_and_deduplicate_exact_aliases",
        },
    }


@router.get("/preview")
def preview_graph_curation(
    limit: int = Query(default=1000, ge=100, le=5000),
    db: Session = Depends(get_db),
):
    return build_curation_report(db, limit)


@router.post("/apply-safe")
def apply_safe_graph_curation(
    payload: SafeApplyRequest,
    db: Session = Depends(get_db),
):
    nodes = db.scalars(select(GraphNode).order_by(GraphNode.id).limit(payload.max_nodes)).all()
    changed = []
    timestamp = now_iso()
    for node in nodes:
        previous_name = node.name
        previous_aliases = load_json(node.aliases_json, [])
        if not isinstance(previous_aliases, list):
            continue
        next_name = _clean_label(previous_name)
        next_aliases = []
        seen = set()
        for alias in previous_aliases:
            value = _clean_label(alias)
            key = _label_key(value)
            if not value or key in seen:
                continue
            seen.add(key)
            next_aliases.append(value)
        if next_name == previous_name and next_aliases == previous_aliases:
            continue
        node.name = next_name
        node.aliases_json = dump_json(next_aliases)
        node.updated_at = timestamp
        record_revision(db, "node", node.id, "curation_safe_normalization", {
            "previous": {"name": previous_name, "aliases": previous_aliases},
            "current": {"name": next_name, "aliases": next_aliases},
            "policy": "whitespace_and_exact_alias_deduplication_only",
        }, "knowledge_graph_curation")
        changed.append(node.id)
    db.commit()
    return {
        "changed_nodes": changed,
        "changed_count": len(changed),
        "limit": payload.max_nodes,
        "semantic_merges": 0,
        "deleted_nodes": 0,
        "deleted_facts": 0,
        "history_preserved": True,
    }
