"""Pure evaluator for nested three-valued logical formulas.

This module deliberately has no database, web-framework, or ORM dependencies.
Atoms are resolved from their attached evidence or through an injected fact resolver.
"""
from __future__ import annotations

from collections.abc import Callable
from typing import Any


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

    variables: dict[str, None] = {}
    fixed: dict[str, bool] = {}

    def collect(node: dict[str, Any]) -> None:
        kind = node["type"]
        if kind == "atom":
            if "fact_id" in node:
                key = "fact:" + node["fact_id"]
                value = resolve_fact(node["fact_id"]) if resolve_fact else None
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
                known = resolve_fact(node["fact_id"]) if resolve_fact else None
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
