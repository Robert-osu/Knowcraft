import unittest

from app.nemo_reasoner import _render_program


class NemoProgramRenderingTests(unittest.TestCase):
    def test_multi_premise_rule_keeps_shared_variables_and_fact_provenance(self):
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
                    "value": {"var": "function"},
                },
            ],
            "conclusion": {
                "subject_id": {"var": "entity"},
                "predicate": "has_purpose",
                "value": {"var": "function"},
            },
        }
        facts = [
            {
                "id": "fact-a",
                "subject_id": "complex",
                "predicate": "is_a",
                "value": {"object_node_id": "assistant"},
                "status": "verified",
                "valid_to": None,
            },
            {
                "id": "fact-b",
                "subject_id": "assistant",
                "predicate": "defines_function",
                "value": {"object_node_id": "helping"},
                "status": "verified",
                "valid_to": None,
            },
        ]

        source, variables, premise_ids = _render_program(rule, facts)

        self.assertEqual(variables, ["entity", "category_value", "category", "function"])
        self.assertEqual(premise_ids, ["?f0", "?f1"])
        self.assertIn("match(?v0,?v1,?v2,?v3,?f0,?f1)", source)
        self.assertIn("fact(?v0", source)
        self.assertIn("?v2,?f0)", source)
        self.assertIn("?f0 != ?f1", source)
        self.assertIn("defines_function", source)
        self.assertIn('resource="matches.csv"', source)


if __name__ == "__main__":
    unittest.main()
