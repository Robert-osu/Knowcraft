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


def truth_label(value: TruthValue) -> str:
    """Return the stable API label for a three-valued result."""
    if value is True:
        return "true"
    if value is False:
        return "false"
    if value is None:
        return "unknown"
    raise TypeError("Truth value must be True, False, or None.")
