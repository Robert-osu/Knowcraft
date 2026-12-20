import os
import unittest

os.environ["NEMO_AUTO_INSTALL"] = "0"

from app.logic_engine import (
    FormulaValidationError,
    check_entailment,
    propagate_dependency_reliability,
    evaluate_formula,
    explain_formula,
    truth_label,
    validate_formula,
)


def atom(status="verified"):
    return {
        "type": "atom",
        "claim": {"subject": "robot", "predicate": "can_fly"},
        "evidence": {
            "status": status,
            "source": {"type": "test"},
            "confidence": 1.0,
        },
    }


def formula(kind, left, right):
    return {"type": kind, "children": [left, right]}


class ThreeValuedLogicTests(unittest.TestCase):
    def test_and_truth_table(self):
        cases = [
            (True, True, True),
            (True, False, False),
            (True, None, None),
            (False, True, False),
            (False, False, False),
            (False, None, False),
            (None, True, None),
            (None, False, False),
            (None, None, None),
        ]
        for left, right, expected in cases:
            with self.subTest(left=left, right=right):
                expression = formula("and", {"type": "atom", "fact_id": "a"},
                                     {"type": "atom", "fact_id": "b"})
                values = {"a": left, "b": right}
                self.assertIs(evaluate_formula(expression, resolve_fact=values.get), expected)

    def test_or_truth_table(self):
        cases = [
            (True, True, True),
            (True, False, True),
            (True, None, True),
            (False, True, True),
            (False, False, False),
            (False, None, None),
            (None, True, True),
            (None, False, None),
            (None, None, None),
        ]
        for left, right, expected in cases:
            with self.subTest(left=left, right=right):
                expression = formula("or", {"type": "atom", "fact_id": "a"},
                                     {"type": "atom", "fact_id": "b"})
                values = {"a": left, "b": right}
                self.assertIs(evaluate_formula(expression, resolve_fact=values.get), expected)

    def test_not_preserves_unknown(self):
        expression = {"type": "not", "child": {"type": "atom", "fact_id": "missing"}}
        self.assertIsNone(evaluate_formula(expression, resolve_fact=lambda _: None))
        self.assertIs(evaluate_formula(expression, resolve_fact=lambda _: True), False)
        self.assertIs(evaluate_formula(expression, resolve_fact=lambda _: False), True)

    def test_unverified_atom_is_unknown(self):
        self.assertIsNone(evaluate_formula(atom("unverified")))

    def test_nested_expression(self):
        expression = formula(
            "and",
            formula("or", atom(), atom("unverified")),
            {"type": "not", "child": atom("unverified")},
        )
        self.assertIsNone(evaluate_formula(expression))

    def test_fact_without_resolver_is_unknown(self):
        self.assertIsNone(evaluate_formula({"type": "atom", "fact_id": "not-loaded"}))

    def test_rejects_ambiguous_atom_truth_field(self):
        expression = atom()
        expression["truth"] = False
        with self.assertRaises(FormulaValidationError):
            validate_formula(expression)

    def test_rejects_single_child_and(self):
        with self.assertRaises(FormulaValidationError):
            validate_formula({"type": "and", "children": [atom()]})


    def test_explanation_tree_keeps_atom_provenance(self):
        expression = formula("and", atom(), atom("unverified"))
        result = explain_formula(expression)
        self.assertEqual(result["truth"], "unknown")
        self.assertEqual(result["tree"]["type"], "and")
        self.assertEqual(result["tree"]["reason"], "no-false-condition-but-some-are-unknown")
        self.assertEqual(result["tree"]["relevant_children"], [1])
        verified_leaf = result["tree"]["children"][0]
        self.assertEqual(verified_leaf["truth"], "true")
        self.assertEqual(verified_leaf["evidence"]["source"], {"type": "test"})

    def test_explanation_tree_describes_fact_reference(self):
        expression = {"type": "not", "child": {"type": "atom", "fact_id": "fact-1"}}
        result = explain_formula(
            expression,
            resolve_fact=lambda _: False,
            describe_fact=lambda _: {
                "fact_id": "fact-1",
                "status": "verified",
                "source": {"type": "user"},
                "confidence": 0.9,
            },
        )
        self.assertEqual(result["truth"], "true")
        self.assertEqual(result["tree"]["reason"], "negates-child-truth-value")
        leaf = result["tree"]["child"]
        self.assertEqual(leaf["truth"], "false")
        self.assertEqual(leaf["evidence"]["source"], {"type": "user"})

    def test_explanation_tree_or_selects_true_alternatives(self):
        expression = formula(
            "or",
            {"type": "atom", "fact_id": "a"},
            {"type": "atom", "fact_id": "b"},
        )
        result = explain_formula(expression, resolve_fact={"a": True, "b": None}.get)
        self.assertEqual(result["truth"], "true")
        self.assertEqual(result["tree"]["relevant_children"], [0])
        self.assertEqual(result["tree"]["reason"], "at-least-one-alternative-is-true")

    def test_unknown_not_remains_unknown_in_explanation(self):
        expression = {"type": "not", "child": {"type": "atom", "fact_id": "missing"}}
        result = explain_formula(expression, resolve_fact=lambda _: None)
        self.assertEqual(result["truth"], "unknown")
        self.assertEqual(result["tree"]["reason"], "unknown-remains-unknown")



    def test_entailment_uses_implication_and_verified_premise(self):
        premise_a = {"type": "atom", "fact_id": "a"}
        conclusion_b = {"type": "atom", "fact_id": "b"}
        implication = formula(
            "or",
            {"type": "not", "child": premise_a},
            conclusion_b,
        )
        result = check_entailment(
            [implication, premise_a],
            conclusion_b,
            resolve_fact=lambda fact_id: True if fact_id == "a" else None,
        )
        self.assertEqual(result["status"], "entailed")
        self.assertTrue(result["entailed"])

    def test_entailment_distinguishes_undetermined(self):
        premise_a = {"type": "atom", "fact_id": "a"}
        conclusion_b = {"type": "atom", "fact_id": "b"}
        result = check_entailment(
            [premise_a],
            conclusion_b,
            resolve_fact=lambda fact_id: True if fact_id == "a" else None,
        )
        self.assertEqual(result["status"], "undetermined")
        self.assertFalse(result["entailed"])

    def test_entailment_reports_refuted_conclusion(self):
        premise_a = {"type": "atom", "fact_id": "a"}
        conclusion_not_a = {"type": "not", "child": premise_a}
        result = check_entailment(
            [premise_a],
            conclusion_not_a,
            resolve_fact=lambda _: True,
        )
        self.assertEqual(result["status"], "refuted")

    def test_entailment_never_uses_inconsistent_premises_as_proof(self):
        premise_a = {"type": "atom", "fact_id": "a"}
        premise_not_a = {"type": "not", "child": premise_a}
        result = check_entailment(
            [premise_a, premise_not_a],
            premise_a,
            resolve_fact=lambda _: None,
        )
        self.assertEqual(result["status"], "inconsistent-premises")
        self.assertFalse(result["entailed"])


    def test_dependency_reliability_propagates_through_entire_chain(self):
        result = propagate_dependency_reliability(
            {
                "source": {"status": "verified", "confidence": 0.92},
                "middle": {"status": "unverified", "confidence": 0.3},
            },
            {
                "derived-1": ["source"],
                "derived-2": ["derived-1", "middle"],
            },
        )
        self.assertEqual(result["facts"]["derived-1"]["status"], "verified")
        self.assertEqual(result["facts"]["derived-2"]["status"], "unverified")
        self.assertEqual(result["facts"]["derived-2"]["confidence"], 0.3)
        self.assertEqual(result["recalculation_order"], ["derived-1", "derived-2"])

    def test_dependency_reliability_downgrades_all_descendants_after_source_change(self):
        result = propagate_dependency_reliability(
            {"source": {"status": "disputed", "confidence": 0.8}},
            {"derived-1": ["source"], "derived-2": ["derived-1"]},
        )
        self.assertEqual(result["facts"]["derived-1"]["status"], "disputed")
        self.assertEqual(result["facts"]["derived-2"]["status"], "disputed")
        self.assertEqual(result["affected"], ["derived-1", "derived-2"])

    def test_dependency_reliability_rejects_cycles(self):
        with self.assertRaises(FormulaValidationError):
            propagate_dependency_reliability(
                {},
                {"a": ["b"], "b": ["a"]},
            )

    def test_dependency_reliability_rejects_missing_premise_as_unknown(self):
        result = propagate_dependency_reliability(
            {},
            {"derived": ["missing-source"]},
        )
        self.assertEqual(result["facts"]["derived"]["status"], "unknown")
        self.assertEqual(result["facts"]["derived"]["confidence"], 0.0)


    def test_or_derivation_can_depend_only_on_selected_proof_branch(self):
        result = propagate_dependency_reliability(
            {
                "verified-source": {"status": "verified", "confidence": 0.74},
                "unused-claim": {"status": "unverified", "confidence": 0.0},
            },
            {"derived": ["verified-source"]},
        )
        self.assertEqual(result["facts"]["derived"]["status"], "verified")
        self.assertEqual(result["facts"]["derived"]["confidence"], 0.74)

    def test_entailment_resolves_each_fact_once(self):
        calls = []
        expression = formula(
            "and",
            {"type": "atom", "fact_id": "a"},
            {"type": "atom", "fact_id": "a"},
        )
        result = check_entailment(
            [expression],
            {"type": "atom", "fact_id": "a"},
            resolve_fact=lambda fact_id: calls.append(fact_id) or True,
        )
        self.assertEqual(result["status"], "entailed")
        self.assertEqual(calls, ["a"])

    def test_truth_labels(self):
        self.assertEqual(truth_label(True), "true")
        self.assertEqual(truth_label(False), "false")
        self.assertEqual(truth_label(None), "unknown")


class RelationalRuleUnificationTests(unittest.TestCase):
    def setUp(self):
        self.rule = {
            "premises": [
                {"subject_id": {"var": "x"}, "predicate": "is_a", "value": "living_thing"},
                {"subject_id": {"var": "x"}, "predicate": "has_property", "value": "mortal"},
            ],
            "conclusion": {
                "subject_id": {"var": "x"}, "predicate": "is_a", "value": "mortal"
            },
        }
        self.facts = [
            {"id": "f1", "subject_id": "socrates", "predicate": "is_a", "value": "living_thing", "status": "verified", "valid_to": None},
            {"id": "f2", "subject_id": "socrates", "predicate": "has_property", "value": "mortal", "status": "verified", "valid_to": None},
            {"id": "f3", "subject_id": "plato", "predicate": "is_a", "value": "living_thing", "status": "unverified", "valid_to": None},
            {"id": "f4", "subject_id": "socrates", "predicate": "has_property", "value": "mortal", "status": "verified", "valid_to": "retired"},
        ]

    def test_joins_patterns_using_shared_variable(self):
        from app.logic_engine import match_relation_rule
        matches = match_relation_rule(self.rule, self.facts)
        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["bindings"], {"x": "socrates"})
        self.assertEqual(matches[0]["premise_fact_ids"], ["f1", "f2"])
        self.assertEqual(matches[0]["conclusion"], {
            "subject_id": "socrates", "predicate": "is_a", "value": "mortal"
        })

    def test_same_variable_must_match_across_all_patterns(self):
        from app.logic_engine import match_relation_rule
        facts = self.facts[:2] + [
            {"id": "f5", "subject_id": "someone_else", "predicate": "has_property",
             "value": "mortal", "status": "verified", "valid_to": None}
        ]
        matches = match_relation_rule(self.rule, facts)
        self.assertEqual([item["bindings"]["x"] for item in matches], ["socrates"])

    def test_unverified_and_retired_facts_never_support_a_match(self):
        from app.logic_engine import match_relation_rule
        self.assertEqual(match_relation_rule(self.rule, self.facts[2:]), [])

    def test_rejects_unbound_conclusion_variable(self):
        from app.logic_engine import match_relation_rule
        rule = {
            "premises": self.rule["premises"],
            "conclusion": {"subject_id": {"var": "missing"}, "predicate": "p", "value": True},
        }
        with self.assertRaises(FormulaValidationError):
            match_relation_rule(rule, self.facts)

    def test_match_limit_is_enforced(self):
        from app.logic_engine import match_relation_rule
        with self.assertRaises(FormulaValidationError):
            match_relation_rule(self.rule, self.facts, max_matches=101)


    def test_returns_multiple_independent_variable_bindings(self):
        from app.logic_engine import match_relation_rule
        facts = [
            {"id": "a1", "subject_id": "socrates", "predicate": "is_a", "value": "human", "status": "verified", "valid_to": None},
            {"id": "a2", "subject_id": "plato", "predicate": "is_a", "value": "human", "status": "verified", "valid_to": None},
        ]
        rule = {
            "premises": [
                {"subject_id": {"var": "person"}, "predicate": "is_a", "value": "human"}
            ],
            "conclusion": {
                "subject_id": {"var": "person"}, "predicate": "is_a", "value": "mortal"
            },
        }
        matches = match_relation_rule(rule, facts)
        self.assertEqual(
            [item["bindings"]["person"] for item in matches],
            ["socrates", "plato"],
        )
        self.assertEqual(
            [item["premise_fact_ids"] for item in matches],
            [["a1"], ["a2"]],
        )


    def test_object_id_connects_entity_to_category_definition(self):
        from app.logic_engine import match_relation_rule

        rule = {
            "premises": [
                {
                    "subject_id": {"var": "entity"},
                    "predicate": "is_a",
                    "value": {"var": "category_value"},
                    "object_id": {"var": "category"},
                },
                {
                    "subject_id": {"var": "category"},
                    "predicate": "defines_function",
                    "value": {"var": "function_value"},
                },
            ],
            "conclusion": {
                "subject_id": {"var": "entity"},
                "predicate": "has_purpose",
                "value": {"var": "function_value"},
            },
        }
        facts = [
            {
                "id": "complex-category",
                "subject_id": "complex",
                "predicate": "is_a",
                "value": {"object_node_id": "assistant"},
                "status": "verified",
                "valid_to": None,
            },
            {
                "id": "assistant-function",
                "subject_id": "assistant",
                "predicate": "defines_function",
                "value": {"object_node_id": "helping"},
                "status": "verified",
                "valid_to": None,
            },
        ]

        matches = match_relation_rule(rule, facts)

        self.assertEqual(len(matches), 1)
        self.assertEqual(matches[0]["bindings"]["category"], "assistant")
        self.assertEqual(matches[0]["conclusion"], {
            "subject_id": "complex",
            "predicate": "has_purpose",
            "value": {"object_node_id": "helping"},
        })
        self.assertEqual(
            matches[0]["premise_fact_ids"],
            ["complex-category", "assistant-function"],
        )


if __name__ == "__main__":
    unittest.main()
