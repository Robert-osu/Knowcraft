"""Evidence-based, revisable reliability assessment for knowledge claims.

This module deliberately does not trust a source by name or origin. Each evidence
record must carry an explicit assessment of its evidential strength and an
independence group. The result is a structured assessment, not a truth oracle.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any


LEVELS = (
    "unknown",
    "minimal",
    "low",
    "moderate",
    "high",
    "very_high",
    "exceptional",
)


class EvidenceValidationError(ValueError):
    pass


def _parse_time(value: Any, field: str) -> datetime | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise EvidenceValidationError(f"{field} must be an ISO-8601 string.")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise EvidenceValidationError(f"{field} must be a valid ISO-8601 timestamp.") from error
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def assess_evidence_quality(
    evidence: dict[str, Any],
    *,
    assessed_at: str | None = None,
) -> dict[str, Any]:
    """Describe evidence quality dimensions without inventing a trust score.

    Source identity, directness, method, reproducibility and temporal currency
    are reported independently. Missing or unreviewed metadata stays unknown.
    """
    if not isinstance(evidence, dict):
        evidence = {}
    source = evidence.get("source") if isinstance(evidence.get("source"), dict) else {}
    details = evidence.get("details") if isinstance(evidence.get("details"), dict) else {}
    now = _parse_time(assessed_at, "assessed_at") or datetime.now(timezone.utc)

    source_type = source.get("type")
    origin = source.get("origin")
    trace_reference = any(
        isinstance(source.get(key), str) and source.get(key).strip()
        for key in ("source_message_id", "source_id", "url", "document_ref", "archive_ref")
    )
    identified = any(
        isinstance(source.get(key), str) and source.get(key).strip()
        for key in ("name", "publisher", "author", "speaker", "origin", "type")
    )
    provenance = {
        "status": "traceable" if identified and trace_reference
                  else "identified_untraceable" if identified
                  else "incomplete",
        "source_type": source_type if isinstance(source_type, str) else None,
        "origin": origin if isinstance(origin, str) else None,
        "trace_reference_present": trace_reference,
        "note": "Идентификация и прослеживаемость источника; это не оценка его честности или компетентности.",
    }

    directness_value = details.get("directness", source.get("directness"))
    directness_labels = {
        "direct_observation": "direct",
        "measurement": "direct",
        "experiment": "direct",
        "firsthand_report": "firsthand_report",
        "secondhand_report": "secondhand_report",
        "inference": "inference",
        "hearsay": "hearsay",
    }
    directness = {
        "status": directness_labels.get(directness_value, "unknown"),
        "declared_type": directness_value if isinstance(directness_value, str) else None,
    }

    method_value = details.get("method", source.get("method"))
    method_status = "specified" if isinstance(method_value, str) and method_value.strip() else "unknown"
    reproducibility_value = details.get("reproducibility", source.get("reproducibility"))
    reproducibility_status = (
        "described" if isinstance(reproducibility_value, str) and reproducibility_value.strip()
        else "unknown"
    )
    method = {
        "status": method_status,
        "description": method_value if method_status == "specified" else None,
        "reproducibility": reproducibility_status,
        "reproducibility_description": (
            reproducibility_value if reproducibility_status == "described" else None
        ),
    }

    credibility = {
        "expertise_basis": (
            "declared" if isinstance(source.get("expertise_basis"), str)
            and source.get("expertise_basis").strip() else "unknown"
        ),
        "editorial_review": (
            "declared" if isinstance(source.get("editorial_review"), str)
            and source.get("editorial_review").strip() else "unknown"
        ),
        "track_record": (
            "described" if isinstance(source.get("track_record"), str)
            and source.get("track_record").strip() else "unknown"
        ),
        "conflict_of_interest": (
            "disclosed" if "conflict_of_interest" in source else "unknown"
        ),
        "note": "Компетентность, редакционная проверка и конфликт интересов учитываются только при явном описании; название источника не служит оценкой.",
    }

    observed = _parse_time(evidence.get("observed_at"), "observed_at")
    review_after = _parse_time(evidence.get("review_after"), "review_after")
    valid_from = _parse_time(evidence.get("valid_from"), "valid_from")
    valid_to = _parse_time(evidence.get("valid_to"), "valid_to")
    if valid_from and now < valid_from:
        temporal_status = "not_yet_valid"
    elif valid_to and now >= valid_to:
        temporal_status = "expired"
    elif review_after and now >= review_after:
        temporal_status = "review_due"
    elif observed:
        temporal_status = "dated_no_explicit_expiry"
    else:
        temporal_status = "undated"
    temporal = {
        "status": temporal_status,
        "observed_at": observed.isoformat() if observed else None,
        "valid_from": valid_from.isoformat() if valid_from else None,
        "valid_to": valid_to.isoformat() if valid_to else None,
        "review_after": review_after.isoformat() if review_after else None,
        "age_days": max(0, (now - observed).days) if observed else None,
    }

    return {
        "provenance": provenance,
        "directness": directness,
        "method": method,
        "source_credibility_context": credibility,
        "temporal_currency": temporal,
        "overall": "insufficient_metadata" if (
            provenance["status"] == "incomplete"
            or directness["status"] == "unknown"
            or method["status"] == "unknown"
        ) else "profiled_not_validated",
        "limitations": [
            "Эти характеристики описывают заявленные свойства свидетельства, но не подтверждают их истинность.",
            "Имя источника, тип публикации и заявленный метод сами по себе не повышают надёжность.",
            "Отсутствующие сведения остаются неизвестными; общий числовой балл не вычисляется.",
        ],
    }


def assess_evidence(
    evidence: list[dict[str, Any]],
    *,
    assessed_at: str | None = None,
    time_sensitive: bool = False,
) -> dict[str, Any]:
    """Aggregate supporting and refuting evidence without source-name trust.

    Required evidence fields:
      stance: supports | refutes | unclear
      strength: float in [0, 1], assigned by an explicit evaluation process
      independence_group: stable key shared by evidence with a common origin
      assessment_status: accepted | pending | rejected

    Only accepted evidence contributes. Within one independence group and
    stance, only the strongest item contributes, preventing repeated copies of
    one claim from masquerading as independent corroboration.
    """
    now = _parse_time(assessed_at, "assessed_at") or datetime.now(timezone.utc)
    if not isinstance(evidence, list):
        raise EvidenceValidationError("evidence must be a list.")

    accepted: list[dict[str, Any]] = []
    pending_count = rejected_count = 0
    for index, item in enumerate(evidence):
        if not isinstance(item, dict):
            raise EvidenceValidationError(f"evidence[{index}] must be an object.")
        stance = item.get("stance")
        if stance not in {"supports", "refutes", "unclear"}:
            raise EvidenceValidationError(f"evidence[{index}].stance is invalid.")
        status = item.get("assessment_status", "pending")
        if status not in {"accepted", "pending", "rejected"}:
            raise EvidenceValidationError(f"evidence[{index}].assessment_status is invalid.")
        strength = item.get("strength", 0.0)
        if isinstance(strength, bool) or not isinstance(strength, (int, float)) or not 0 <= strength <= 1:
            raise EvidenceValidationError(f"evidence[{index}].strength must be between 0 and 1.")
        group = item.get("independence_group")
        if not isinstance(group, str) or not group.strip():
            raise EvidenceValidationError(f"evidence[{index}].independence_group is required.")
        observed = _parse_time(item.get("observed_at"), f"evidence[{index}].observed_at")
        valid_from = _parse_time(item.get("valid_from"), f"evidence[{index}].valid_from")
        valid_to = _parse_time(item.get("valid_to"), f"evidence[{index}].valid_to")
        review_after = _parse_time(item.get("review_after"), f"evidence[{index}].review_after")
        if valid_from and valid_to and valid_to <= valid_from:
            raise EvidenceValidationError(f"evidence[{index}] has an invalid validity interval.")
        normalized = {
            **item,
            "stance": stance,
            "strength": float(strength),
            "independence_group": group.strip(),
            "observed_at": observed.isoformat() if observed else None,
            "valid_from": valid_from.isoformat() if valid_from else None,
            "valid_to": valid_to.isoformat() if valid_to else None,
            "review_after": review_after.isoformat() if review_after else None,
            "_observed": observed,
            "_valid_from": valid_from,
            "_valid_to": valid_to,
            "_review_after": review_after,
        }
        if status == "pending":
            pending_count += 1
        elif status == "rejected":
            rejected_count += 1
        elif stance != "unclear":
            accepted.append(normalized)

    active: list[dict[str, Any]] = []
    expired_count = not_yet_valid_count = 0
    for item in accepted:
        if item["_valid_from"] and now < item["_valid_from"]:
            not_yet_valid_count += 1
            continue
        if item["_valid_to"] and now >= item["_valid_to"]:
            expired_count += 1
            continue
        active.append(item)

    # Count only the strongest accepted item per independent origin and stance.
    independent: dict[tuple[str, str], dict[str, Any]] = {}
    for item in active:
        key = (item["independence_group"], item["stance"])
        previous = independent.get(key)
        if previous is None or item["strength"] > previous["strength"]:
            independent[key] = item

    support_items = [item for (group, stance), item in independent.items() if stance == "supports"]
    refute_items = [item for (group, stance), item in independent.items() if stance == "refutes"]
    support = sum(item["strength"] for item in support_items)
    refute = sum(item["strength"] for item in refute_items)
    total = support + refute

    if total == 0:
        truth_state = "unknown"
        balance = 0.0
        level = 0
    else:
        balance = abs(support - refute) / total
        if support > 0 and refute > 0 and min(support, refute) >= 0.5:
            truth_state = "conflict"
        elif support > refute:
            truth_state = "supported"
        elif refute > support:
            truth_state = "refuted"
        else:
            truth_state = "conflict"
        dominant = max(support, refute)
        independent_count = len(support_items if support > refute else refute_items)
        # Level requires both accumulated independent evidence and dominance.
        if dominant < 0.5:
            level = 1
        elif independent_count >= 7 and balance >= 0.9:
            level = 6
        elif independent_count >= 5 and balance >= 0.8:
            level = 5
        elif independent_count >= 3 and balance >= 0.65:
            level = 4
        elif independent_count == 2 and balance >= 0.5:
            level = 3
        elif independent_count == 1:
            level = 2
        else:
            level = 1

    review_due = any(item["_review_after"] and now >= item["_review_after"] for item in active)
    if not time_sensitive:
        freshness = "not_time_sensitive"
    elif review_due:
        freshness = "review_due"
    elif not active and (expired_count or not_yet_valid_count):
        freshness = "no_current_evidence"
    else:
        freshness = "current"

    def public(item: dict[str, Any]) -> dict[str, Any]:
        return {key: value for key, value in item.items() if not key.startswith("_")}

    return {
        "truth_state": truth_state,
        "reliability_level": level,
        "reliability_label": LEVELS[level],
        "support": {
            "independent_groups": len(support_items),
            "weighted_strength": round(support, 6),
            "evidence": [public(item) for item in support_items],
        },
        "refutation": {
            "independent_groups": len(refute_items),
            "weighted_strength": round(refute, 6),
            "evidence": [public(item) for item in refute_items],
        },
        "balance": round(balance, 6),
        "freshness": freshness,
        "review_due": review_due,
        "counts": {
            "accepted_active": len(active),
            "pending": pending_count,
            "rejected": rejected_count,
            "expired": expired_count,
            "not_yet_valid": not_yet_valid_count,
            "independent_support_groups": len(support_items),
            "independent_refutation_groups": len(refute_items),
        },
        "assessed_at": now.isoformat(),
        "limitations": [
            "A reliability level summarizes assessed evidence; it does not guarantee objective truth.",
            "Evidence from the same independence group is not counted repeatedly.",
            "Time only changes freshness when an explicit review_after or validity interval is supplied.",
            "Pending and rejected evidence is retained in counts but does not affect the assessment.",
        ],
    }
