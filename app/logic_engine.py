"""Pure evaluator for nested three-valued logical formulas.

This module deliberately has no database, web-framework, or ORM dependencies.
Atoms are resolved from their attached evidence or through an injected fact resolver.
"""
from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any


logger = logging.getLogger(__name__)
_NEMO_FALLBACK_REPORTED = False

TruthValue = bool | None
FactResolver = Callable[[str], TruthValue]

ALLOWED_EVIDENCE_STATUSES = {
    "verified",
    "unverified",
    "planned",
    "unknown",
    "disputed",
}
MAX_FORMULA_DEPTH = 16
MAX_FORMULA_NODES = 256


class FormulaValidationError(ValueError):
    """Raised when a formula is not a valid canonical expression."""


def validate_formula(
    expression: Any,
    *,
    max_depth: int = MAX_FORMULA_DEPTH,
    max_nodes: int = MAX_FORMULA_NODES,
) -> None:
    """Validate the canonical AST without accessing external state."""
    counter = 0

    def visit(node: Any, depth: int) -> None:
        nonlocal counter
        counter += 1
        if counter > max_nodes:
            raise FormulaValidationError("Formula exceeds the maximum node count.")
        if depth > max_depth:
            raise FormulaValidationError("Formula exceeds the maximum nesting depth.")
        if not isinstance(node, dict):
            raise FormulaValidationError("Every formula node must be an object.")

        kind = node.get("type")
        if kind in {"and", "or"}:
            if set(node) != {"type", "children"}:
                raise FormulaValidationError(f"{kind.upper()} must contain only children.")
            children = node["children"]
            if not isinstance(children, list) or len(children) < 2:
                raise FormulaValidationError(f"{kind.upper()} requires at least two children.")
            for child in children:
                visit(child, depth + 1)
            return

        if kind == "not":
            if set(node) != {"type", "child"}:
                raise FormulaValidationError("NOT must contain exactly one child.")
            visit(node["child"], depth + 1)
            return

        if kind == "atom":
            if set(node) == {"type", "fact_id"}:
                if not isinstance(node["fact_id"], str) or not node["fact_id"].strip():
                    raise FormulaValidationError("fact_id must be a non-empty string.")
                return
            if set(node) != {"type", "claim", "evidence"}:
                raise FormulaValidationError(
                    "An atom must contain claim and evidence; truth belongs to logical operators."
                )
            if not isinstance(node["claim"], dict) or not node["claim"]:
                raise FormulaValidationError("Atom claim must be a non-empty object.")
            evidence = node["evidence"]
            if not isinstance(evidence, dict) or not {"status", "source"}.issubset(evidence):
                raise FormulaValidationError("Atom evidence requires status and source.")
            if not set(evidence).issubset({"status", "source", "confidence"}):
                raise FormulaValidationError("Atom evidence contains unsupported fields.")
            if evidence["status"] not in ALLOWED_EVIDENCE_STATUSES:
                raise FormulaValidationError("Atom evidence has an unsupported status.")
            if not isinstance(evidence["source"], dict) or not evidence["source"]:
                raise FormulaValidationError("Atom evidence requires a non-empty source.")
            confidence = evidence.get("confidence", 0.0)
            if (
                isinstance(confidence, bool)
                or not isinstance(confidence, (int, float))
                or not 0 <= confidence <= 1
            ):
                raise FormulaValidationError("Evidence confidence must be between 0 and 1.")
            return

        raise FormulaValidationError(f"Unsupported formula node type: {kind!r}.")

    visit(expression, 0)


def evaluate_formula(
    expression: dict[str, Any],
    *,
    resolve_fact: FactResolver | None = None,
) -> TruthValue:
    """Evaluate AND/OR/NOT using strong Kleene three-valued logic.

    Missing or unverified evidence resolves to None (unknown), never False.
    A fact reference without a resolver also resolves to unknown.
    """
    validate_formula(expression)

    def visit(node: dict[str, Any]) -> TruthValue:
        kind = node["type"]
        if kind == "atom":
            if "fact_id" in node:
                if resolve_fact is None:
                    return None
                result = resolve_fact(node["fact_id"])
                if result is not True and result is not False and result is not None:
                    raise TypeError("Fact resolver must return True, False, or None.")
                return result
            return True if node["evidence"]["status"] == "verified" else None

        if kind == "not":
            value = visit(node["child"])
            return None if value is None else not value

        values = [visit(child) for child in node["children"]]
        if kind == "and":
            if any(value is False for value in values):
                return False
            return None if any(value is None for value in values) else True

        if any(value is True for value in values):
            return True
        return None if any(value is None for value in values) else False

    return visit(expression)


def explain_formula(
    expression: dict[str, Any],
    *,
    resolve_fact: FactResolver | None = None,
    describe_fact: Callable[[str], dict[str, Any] | None] | None = None,
) -> dict[str, Any]:
    """Return a machine-readable proof tree for the existing fact generator.

    The tree records logical relevance and leaf provenance; it deliberately does
    not produce natural-language explanations.
    """
    validate_formula(expression)

    def visit(node: dict[str, Any]) -> dict[str, Any]:
        kind = node["type"]
        if kind == "atom":
            if "fact_id" in node:
                fact_id = node["fact_id"]
                value = resolve_fact(fact_id) if resolve_fact else None
                if value is not True and value is not False and value is not None:
                    raise TypeError("Fact resolver must return True, False, or None.")
                details = describe_fact(fact_id) if describe_fact else None
                return {
                    "type": "atom",
                    "fact_id": fact_id,
                    "truth": truth_label(value),
                    "reason": (
                        "verified-fact-asserts-proposition" if value is True
                        else "verified-fact-refutes-proposition" if value is False
                        else "fact-missing-or-not-verified"
                    ),
                    "evidence": details or {},
                }

            evidence = node["evidence"]
            value = True if evidence["status"] == "verified" else None
            return {
                "type": "atom",
                "claim": node["claim"],
                "truth": truth_label(value),
                "reason": (
                    "evidence-is-verified" if value is True
                    else "evidence-status-does-not-establish-truth"
                ),
                "evidence": {
                    "status": evidence["status"],
                    "source": evidence["source"],
                    "confidence": evidence.get("confidence", 0.0),
                },
            }

        if kind == "not":
            child = visit(node["child"])
            child_value = {"true": True, "false": False, "unknown": None}[child["truth"]]
            value = None if child_value is None else not child_value
            return {
                "type": "not",
                "truth": truth_label(value),
                "reason": (
                    "unknown-remains-unknown" if value is None
                    else "negates-child-truth-value"
                ),
                "child": child,
            }

        children = [visit(child) for child in node["children"]]
        values = [ {"true": True, "false": False, "unknown": None}[child["truth"]]
                   for child in children ]
        if kind == "and":
            value = False if False in values else None if None in values else True
            if value is False:
                relevant = [i for i, item in enumerate(values) if item is False]
                reason = "at-least-one-condition-is-false"
            elif value is None:
                relevant = [i for i, item in enumerate(values) if item is None]
                reason = "no-false-condition-but-some-are-unknown"
            else:
                relevant = list(range(len(children)))
                reason = "all-conditions-are-true"
        else:
            value = True if True in values else None if None in values else False
            if value is True:
                relevant = [i for i, item in enumerate(values) if item is True]
                reason = "at-least-one-alternative-is-true"
            elif value is None:
                relevant = [i for i, item in enumerate(values) if item is None]
                reason = "no-true-alternative-but-some-are-unknown"
            else:
                relevant = list(range(len(children)))
                reason = "all-alternatives-are-false"

        return {
            "type": kind,
            "truth": truth_label(value),
            "reason": reason,
            "relevant_children": relevant,
            "children": children,
        }

    tree = visit(expression)
    return {"truth": tree["truth"], "tree": tree}


def truth_label(value: TruthValue) -> str:
    """Return the stable API label for a three-valued result."""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if value is None:
        return "unknown"
    raise TypeError("Truth value must be True, False, or None.")


def check_entailment(
    premises: list[dict[str, Any]],
    conclusion: dict[str, Any],
    *,
    resolve_fact: FactResolver | None = None,
    max_atoms: int = 16,
) -> dict[str, Any]:
    """Check propositional entailment by exhaustive model enumeration.

    A conclusion is entailed only when every model satisfying all premises
    and every verified fact assignment also makes the conclusion true.
    Unknown facts remain free variables. Inconsistent premises are reported
    separately and never treated as proof.
    """
    if not isinstance(premises, list) or not premises:
        raise FormulaValidationError("At least one premise is required.")
    for premise in premises:
        validate_formula(premise)
    validate_formula(conclusion)

    if isinstance(max_atoms, bool) or not isinstance(max_atoms, int) or max_atoms < 1:
        raise FormulaValidationError("max_atoms must be a positive integer.")

    variables: dict[str, None] = {}
    fixed: dict[str, bool] = {}
    resolved_facts: dict[str, TruthValue] = {}

    def cached_resolve_fact(fact_id: str) -> TruthValue:
        if fact_id not in resolved_facts:
            value = resolve_fact(fact_id) if resolve_fact else None
            if value is not True and value is not False and value is not None:
                raise TypeError("Fact resolver must return True, False, or None.")
            resolved_facts[fact_id] = value
        return resolved_facts[fact_id]

    def collect(node: dict[str, Any]) -> None:
        kind = node["type"]
        if kind == "atom":
            if "fact_id" in node:
                key = "fact:" + node["fact_id"]
                value = cached_resolve_fact(node["fact_id"])
            else:
                import json
                key = "claim:" + json.dumps(node["claim"], ensure_ascii=False, sort_keys=True)
                value = True if node["evidence"]["status"] == "verified" else None
            if value is not None:
                if key in fixed and fixed[key] is not value:
                    fixed[key] = None
                else:
                    fixed[key] = value
            variables[key] = None
            return
        if kind == "not":
            collect(node["child"])
            return
        for child in node["children"]:
            collect(child)

    for premise in premises:
        collect(premise)
    collect(conclusion)

    # Conflicting resolver assignments cannot be silently collapsed.
    if any(value is None for value in fixed.values()):
        return {
            "status": "inconsistent-premises",
            "entailed": False,
            "models_checked": 0,
            "variables": sorted(variables),
            "reason": "conflicting-verified-assignments",
        }

    free_keys = [key for key in variables if key not in fixed]
    if len(free_keys) > max_atoms:
        raise FormulaValidationError(
            f"Entailment check exceeds the maximum of {max_atoms} unknown atoms."
        )

    def evaluate(node: dict[str, Any], assignment: dict[str, bool]) -> bool:
        kind = node["type"]
        if kind == "atom":
            if "fact_id" in node:
                key = "fact:" + node["fact_id"]
                known = cached_resolve_fact(node["fact_id"])
            else:
                import json
                key = "claim:" + json.dumps(node["claim"], ensure_ascii=False, sort_keys=True)
                known = True if node["evidence"]["status"] == "verified" else None
            return known if known is not None else assignment[key]
        if kind == "not":
            return not evaluate(node["child"], assignment)
        values = [evaluate(child, assignment) for child in node["children"]]
        return all(values) if kind == "and" else any(values)

    satisfying = 0
    conclusion_true = 0
    conclusion_false = 0
    for mask in range(1 << len(free_keys)):
        assignment = dict(fixed)
        assignment.update({
            key: bool(mask & (1 << index))
            for index, key in enumerate(free_keys)
        })
        if all(evaluate(premise, assignment) for premise in premises):
            satisfying += 1
            if evaluate(conclusion, assignment):
                conclusion_true += 1
            else:
                conclusion_false += 1

    if satisfying == 0:
        status = "inconsistent-premises"
    elif conclusion_false == 0:
        status = "entailed"
    elif conclusion_true == 0:
        status = "refuted"
    else:
        status = "undetermined"

    return {
        "status": status,
        "entailed": status == "entailed",
        "models_checked": satisfying,
        "conclusion_true_models": conclusion_true,
        "conclusion_false_models": conclusion_false,
        "variables": sorted(variables),
    }




MAX_RULE_PATTERN_TERMS = 32
MAX_RULE_MATCHES = 100
MAX_RULE_FACTS = 5000
MAX_RULE_MATCH_STEPS = 100000


def _is_rule_variable(term: Any) -> bool:
    return (
        isinstance(term, dict)
        and set(term) == {"var"}
        and isinstance(term["var"], str)
        and bool(term["var"].strip())
        and len(term["var"]) <= 80
    )


def validate_relation_pattern(pattern: Any) -> None:
    """Validate a graph-fact pattern, optionally matching its object_node_id."""
    required = {"subject_id", "predicate", "value"}
    if (not isinstance(pattern, dict) or not required.issubset(pattern)
            or not set(pattern).issubset(required | {"object_id"})):
        raise FormulaValidationError(
            "A relation pattern must contain subject_id, predicate, value and optionally object_id."
        )
    for field, term in pattern.items():
        if _is_rule_variable(term):
            continue
        if isinstance(term, dict) and "var" in term:
            raise FormulaValidationError("Rule variables must use exactly {'var': name}.")
        if term is None or isinstance(term, (str, int, float, bool, list, dict)):
            continue
        raise FormulaValidationError(f"Unsupported term in {field}.")


def _match_relation_rule_python(
    rule: dict[str, Any],
    facts: list[dict[str, Any]],
    *,
    max_matches: int = MAX_RULE_MATCHES,
) -> list[dict[str, Any]]:
    """Unify a conjunction of relation patterns against verified graph facts.

    Variables use {"var": "name"} terms. Matching is a relational join:
    bindings are shared across patterns, constants must match exactly, and
    every returned match carries the exact source fact IDs used as premises.
    Unverified, disputed, retired, malformed and identifier-less facts are ignored.
    """
    if not isinstance(rule, dict) or set(rule) != {"premises", "conclusion"}:
        raise FormulaValidationError("A relational rule requires premises and conclusion.")
    patterns = rule["premises"]
    if not isinstance(patterns, list) or not patterns or len(patterns) > MAX_RULE_PATTERN_TERMS:
        raise FormulaValidationError("A relational rule requires 1..32 premise patterns.")
    for pattern in patterns:
        validate_relation_pattern(pattern)
    validate_relation_pattern(rule["conclusion"])
    premise_variables = {
        term["var"]
        for pattern in patterns
        for term in pattern.values()
        if _is_rule_variable(term)
    }
    conclusion_variables = {
        term["var"] for term in rule["conclusion"].values() if _is_rule_variable(term)
    }
    if not conclusion_variables.issubset(premise_variables):
        raise FormulaValidationError("Every conclusion variable must be bound by a premise.")
    if isinstance(max_matches, bool) or not isinstance(max_matches, int) or not 1 <= max_matches <= MAX_RULE_MATCHES:
        raise FormulaValidationError(f"max_matches must be between 1 and {MAX_RULE_MATCHES}.")
    if not isinstance(facts, list):
        raise FormulaValidationError("facts must be a list.")

    if len(facts) > MAX_RULE_FACTS:
        raise FormulaValidationError(f"Rule matching is limited to {MAX_RULE_FACTS} candidate facts.")
    eligible = []
    for fact in facts:
        if not isinstance(fact, dict) or fact.get("status") != "verified":
            continue
        fact_id = fact.get("id")
        if not isinstance(fact_id, str) or not fact_id.strip() or fact.get("valid_to") is not None:
            continue
        if not all(key in fact for key in ("subject_id", "predicate", "value")):
            continue
        eligible.append(fact)

    def unify(pattern: dict[str, Any], fact: dict[str, Any], bindings: dict[str, Any]) -> dict[str, Any] | None:
        updated = dict(bindings)
        for field, expected in pattern.items():
            if field == "object_id":
                value = fact.get("value")
                actual = value.get("object_node_id") if isinstance(value, dict) else None
            else:
                actual = fact[field]
            if _is_rule_variable(expected):
                name = expected["var"]
                if name in updated and updated[name] != actual:
                    return None
                updated[name] = actual
            elif expected != actual:
                return None
        return updated

    matches: list[dict[str, Any]] = []
    match_steps = 0

    def join(index: int, bindings: dict[str, Any], premise_ids: list[str]) -> None:
        nonlocal match_steps
        if len(matches) >= max_matches:
            return
        if index == len(patterns):
            conclusion = {}
            for field, term in rule["conclusion"].items():
                conclusion[field] = bindings[term["var"]] if _is_rule_variable(term) else term
            matches.append({
                "bindings": dict(bindings),
                "premise_fact_ids": list(premise_ids),
                "conclusion": conclusion,
            })
            return
        pattern = patterns[index]
        for fact in eligible:
            match_steps += 1
            if match_steps > MAX_RULE_MATCH_STEPS:
                raise FormulaValidationError(
                    f"Rule matching exceeded the {MAX_RULE_MATCH_STEPS} candidate-step budget."
                )
            if fact["id"] in premise_ids:
                continue
            next_bindings = unify(pattern, fact, bindings)
            if next_bindings is not None:
                join(index + 1, next_bindings, premise_ids + [fact["id"]])
                if len(matches) >= max_matches:
                    break

    join(0, {}, [])
    return matches


def match_relation_rule(
    rule: dict[str, Any],
    facts: list[dict[str, Any]],
    *,
    max_matches: int = MAX_RULE_MATCHES,
) -> list[dict[str, Any]]:
    """Use Nemo for relational joins, preserving the existing result contract.

    The bounded Python implementation remains a fallback when the official
    local Nemo executable is unavailable on the current deployment platform.
    """
    if not isinstance(rule, dict) or set(rule) != {"premises", "conclusion"}:
        raise FormulaValidationError("A relational rule requires premises and conclusion.")
    patterns = rule["premises"]
    if not isinstance(patterns, list) or not patterns or len(patterns) > MAX_RULE_PATTERN_TERMS:
        raise FormulaValidationError("A relational rule requires 1..32 premise patterns.")
    for pattern in patterns:
        validate_relation_pattern(pattern)
    validate_relation_pattern(rule["conclusion"])
    premise_variables = {
        term["var"]
        for pattern in patterns
        for term in pattern.values()
        if _is_rule_variable(term)
    }
    conclusion_variables = {
        term["var"] for term in rule["conclusion"].values() if _is_rule_variable(term)
    }
    if not conclusion_variables.issubset(premise_variables):
        raise FormulaValidationError("Every conclusion variable must be bound by a premise.")
    if isinstance(max_matches, bool) or not isinstance(max_matches, int) or not 1 <= max_matches <= MAX_RULE_MATCHES:
        raise FormulaValidationError(f"max_matches must be between 1 and {MAX_RULE_MATCHES}.")
    if not isinstance(facts, list):
        raise FormulaValidationError("facts must be a list.")
    if len(facts) > MAX_RULE_FACTS:
        raise FormulaValidationError(f"Rule matching is limited to {MAX_RULE_FACTS} candidate facts.")

    try:
        from .nemo_reasoner import NemoUnavailable, match_relation_rule_with_nemo
    except ImportError:
        # Keep the pure logic engine usable in isolated environments.
        return _match_relation_rule_python(rule, facts, max_matches=max_matches)
    try:
        return match_relation_rule_with_nemo(rule, facts, max_matches=max_matches)
    except NemoUnavailable as error:
        global _NEMO_FALLBACK_REPORTED
        if not _NEMO_FALLBACK_REPORTED:
            logger.warning("Nemo unavailable; using bounded Python rule matcher: %s", error)
            _NEMO_FALLBACK_REPORTED = True
        return _match_relation_rule_python(rule, facts, max_matches=max_matches)


DEPENDENCY_STATUSES = {"verified", "unverified", "planned", "unknown", "disputed"}


def propagate_dependency_reliability(
    facts: dict[str, dict[str, Any]],
    derivations: dict[str, list[str]],
) -> dict[str, dict[str, Any]]:
    """Recompute derived evidence from its actual proof dependencies.

    Each derivation maps a derived fact ID to the premise IDs used by its proof.
    For OR formulas, callers must pass only the selected sufficient proof branch;
    for AND formulas, all required premises must be included.
    Derived confidence is bounded by the weakest premise and derived status can
    never be stronger than any required premise.
    """
    for fact_id, evidence in facts.items():
        if not isinstance(fact_id, str) or not isinstance(evidence, dict):
            raise FormulaValidationError("Facts must map IDs to evidence objects.")
        if evidence.get("status") not in DEPENDENCY_STATUSES:
            raise FormulaValidationError(f"Unsupported evidence status for {fact_id}.")
        confidence = evidence.get("confidence", 0.0)
        if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not 0 <= confidence <= 1:
            raise FormulaValidationError(f"Invalid confidence for {fact_id}.")

    for derived_id, premise_ids in derivations.items():
        if not isinstance(derived_id, str) or not derived_id.strip():
            raise FormulaValidationError("Derived fact IDs must be non-empty strings.")
        if not isinstance(premise_ids, list) or not premise_ids:
            raise FormulaValidationError(f"Derivation {derived_id} requires at least one premise.")
        if len(set(premise_ids)) != len(premise_ids):
            raise FormulaValidationError(f"Derivation {derived_id} contains duplicate premises.")

    memo: dict[str, dict[str, Any]] = {}
    visiting: set[str] = set()
    order: list[str] = []

    def resolve(fact_id: str) -> dict[str, Any]:
        if fact_id in memo:
            return memo[fact_id]
        if fact_id in visiting:
            raise FormulaValidationError("Dependency graph contains a cycle.")
        if fact_id not in derivations:
            evidence = facts.get(fact_id)
            if evidence is None:
                return {"status": "unknown", "confidence": 0.0, "missing": True}
            return {
                "status": evidence["status"],
                "confidence": float(evidence.get("confidence", 0.0)),
                "missing": False,
            }

        visiting.add(fact_id)
        premises = [resolve(premise_id) for premise_id in derivations[fact_id]]
        visiting.remove(fact_id)
        statuses = [item["status"] for item in premises]
        if any(item["missing"] for item in premises) or "unknown" in statuses:
            status = "unknown"
        elif "disputed" in statuses:
            status = "disputed"
        elif "unverified" in statuses or "planned" in statuses:
            status = "unverified"
        else:
            status = "verified"
        confidence = min((item["confidence"] for item in premises), default=0.0)
        result = {
            "status": status,
            "confidence": confidence,
            "missing": False,
            "premises": list(derivations[fact_id]),
        }
        memo[fact_id] = result
        order.append(fact_id)
        return result

    for derived_id in derivations:
        resolve(derived_id)

    return {
        "facts": {fact_id: resolve(fact_id) for fact_id in derivations},
        "recalculation_order": order,
        "affected": order,
    }
