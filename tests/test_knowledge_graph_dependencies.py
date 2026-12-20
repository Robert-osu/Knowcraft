import json
import os
import unittest

os.environ["NEMO_AUTO_INSTALL"] = "0"

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import (
    GraphDependency,
    GraphDerivation,
    GraphFact,
    GraphNode,
    _proof_dependency_ids,
    recalculate_derived_facts,
    run_relational_inference,
)


def fact(fact_id, logical_key, value=True, status="verified", confidence=0.9):
    return GraphFact(
        id=fact_id,
        logical_key=logical_key,
        subject_id="subject",
        predicate="asserts",
        value_json="true" if value is True else "false" if value is False else '"value"',
        status=status,
        confidence=confidence,
        source_json='{"type":"test"}',
        context_json="{}",
        recorded_at="2026-01-01T00:00:00+00:00",
    )


def atom(fact_id):
    return {"type": "atom", "fact_id": fact_id}


def derivation(derived_id, expression, premise_ids, derivation_id=None):
    return (
        GraphDerivation(
            id=derivation_id or f"proof-{derived_id}",
            derived_fact_id=derived_id,
            expression_json=__import__("json").dumps(expression),
            proof_json="{}",
            active=True,
            recorded_at="2026-01-01T00:00:00+00:00",
        ),
        [
            GraphDependency(
                derivation_id=derivation_id or f"proof-{derived_id}",
                premise_fact_id=premise_id,
            )
            for premise_id in premise_ids
        ],
    )


class DerivedEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.Session()
        self.db.add(GraphNode(
            id="subject", node_type="concept", name="Subject",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-01-01T00:00:00+00:00",
            updated_at="2026-01-01T00:00:00+00:00",
        ))
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def add_fact(self, item):
        self.db.add(item)

    def add_derivation(self, derived_id, expression, premise_ids, derivation_id=None):
        proof, dependencies = derivation(derived_id, expression, premise_ids, derivation_id)
        self.db.add(proof)
        self.db.add_all(dependencies)


    def test_automatic_relational_inference_persists_a_multi_premise_proof(self):
        self.db.add(GraphNode(
            id="assistant-category", node_type="concept", name="Assistant category",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-01-01T00:00:00+00:00",
            updated_at="2026-01-01T00:00:00+00:00",
        ))
        first = fact("auto-first", "auto-first")
        first.predicate = "is_a"
        first.value_json = json.dumps({"object_node_id": "assistant-category"})
        second = fact("auto-second", "auto-second")
        second.subject_id = "assistant-category"
        second.predicate = "defines_function"
        second.value_json = json.dumps({"object_node_id": "helping"})
        rule = GraphFact(
            id="auto-rule",
            logical_key="auto-rule",
            subject_id="subject",
            predicate="logical_rule",
            value_json=json.dumps({
                "rule_id": "automatic-category-purpose",
                "pattern": {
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
                },
            }),
            status="verified",
            confidence=0.9,
            source_json='{"type":"reviewed-rule"}',
            context_json="{}",
            recorded_at="2026-01-01T00:00:00+00:00",
        )
        self.db.add_all([first, second, rule])
        self.db.commit()

        result = run_relational_inference(self.db, max_rounds=2, max_new_derivations=5)

        self.assertEqual(result["new_derivations"], 1)
        derived = self.db.query(GraphFact).filter(
            GraphFact.predicate == "has_purpose",
            GraphFact.source_json.contains("logical-derivation"),
        ).one()
        self.assertEqual(json.loads(derived.value_json), {"object_node_id": "helping"})
        proof = self.db.query(GraphDerivation).filter(
            GraphDerivation.derived_fact_id == derived.id
        ).one()
        self.assertEqual(json.loads(proof.premise_fact_ids_json), ["auto-first", "auto-second"])
        self.assertEqual(
            {item.premise_fact_id for item in self.db.query(GraphDependency).filter(
                GraphDependency.derivation_id == proof.id
            ).all()},
            {"auto-rule", "auto-first", "auto-second"},
        )


    def test_source_status_downgrade_propagates_through_entire_chain(self):
        self.add_fact(fact("source", "source"))
        self.add_fact(fact("derived-1", "derived-1"))
        self.add_fact(fact("derived-2", "derived-2"))
        self.add_derivation("derived-1", atom("source"), ["source"])
        self.add_derivation("derived-2", atom("derived-1"), ["derived-1"])
        self.db.commit()

        self.db.get(GraphFact, "source").status = "unverified"
        changed = recalculate_derived_facts(self.db, {"source"})

        self.assertEqual(changed, ["derived-1", "derived-2"])
        self.assertEqual(self.db.get(GraphFact, "derived-1").status, "unverified")
        self.assertEqual(self.db.get(GraphFact, "derived-2").status, "unverified")

    def test_fact_change_automatically_recalculates_dependents_on_commit(self):
        self.add_fact(fact("source", "source"))
        self.add_fact(fact("derived", "derived"))
        self.add_derivation("derived", atom("source"), ["source"])
        self.db.commit()

        self.db.get(GraphFact, "source").status = "unverified"
        self.db.commit()

        self.assertEqual(self.db.get(GraphFact, "derived").status, "unverified")

    def test_or_alternative_keeps_conclusion_supported(self):
        self.add_fact(fact("source-a", "source-a", confidence=0.6))
        self.add_fact(fact("source-b", "source-b", confidence=0.8))
        self.add_fact(fact("derived", "derived", confidence=0.6))
        expression = {"type": "or", "children": [atom("source-a"), atom("source-b")]}
        self.add_derivation("derived", expression, ["source-a", "source-b"])
        self.db.commit()

        self.db.get(GraphFact, "source-a").status = "unverified"
        recalculate_derived_facts(self.db, {"source-a"})

        derived = self.db.get(GraphFact, "derived")
        self.assertEqual(derived.status, "verified")
        self.assertEqual(derived.confidence, 0.8)

        self.db.get(GraphFact, "source-b").status = "unverified"
        recalculate_derived_facts(self.db, {"source-b"})
        self.assertEqual(derived.status, "unverified")

    def test_value_change_can_invalidate_a_previously_true_proof(self):
        self.add_fact(fact("source", "source", value=True))
        self.add_fact(fact("derived", "derived"))
        self.add_derivation("derived", atom("source"), ["source"])
        self.db.commit()

        self.db.get(GraphFact, "source").value_json = "false"
        recalculate_derived_facts(self.db, {"source"})
        self.assertEqual(self.db.get(GraphFact, "derived").status, "disputed")

    def test_retired_fact_no_longer_supports_a_derivation(self):
        self.add_fact(fact("source", "source"))
        self.add_fact(fact("derived", "derived"))
        self.add_derivation("derived", atom("source"), ["source"])
        self.db.commit()

        self.db.get(GraphFact, "source").valid_to = "2026-01-02T00:00:00+00:00"
        recalculate_derived_facts(self.db, {"source"})
        self.assertEqual(self.db.get(GraphFact, "derived").status, "unknown")

    def _add_rule_backed_derivation(self):
        source = fact("source", "source", confidence=0.72)
        rule_expression = {
            "type": "or",
            "children": [
                {"type": "not", "child": atom("source")},
                {
                    "type": "atom",
                    "claim": {"subject": "system", "predicate": "is_ready"},
                    "evidence": {"status": "unknown", "source": {"type": "rule"}},
                },
            ],
        }
        rule = GraphFact(
            id="rule", logical_key="rule", subject_id="subject",
            predicate="logical_rule",
            value_json=json.dumps({"expression": rule_expression}),
            status="verified", confidence=0.95,
            source_json='{"type":"reviewed-rule"}', context_json="{}",
            recorded_at="2026-01-01T00:00:00+00:00",
        )
        conclusion = {
            "type": "atom",
            "claim": {"subject": "system", "predicate": "is_ready"},
            "evidence": {"status": "unknown", "source": {"type": "derived-conclusion"}},
        }
        derived = fact("derived", "derived", confidence=0.5)
        proof = GraphDerivation(
            id="proof-derived", derived_fact_id="derived",
            expression_json=json.dumps(conclusion), rule_fact_id="rule",
            premise_fact_ids_json='["source"]', proof_json="{}",
            active=True, recorded_at="2026-01-01T00:00:00+00:00",
        )
        self.db.add_all([source, rule, derived, proof])
        self.db.add_all([
            GraphDependency(derivation_id="proof-derived", premise_fact_id="source"),
            GraphDependency(derivation_id="proof-derived", premise_fact_id="rule"),
        ])
        self.db.commit()

    def test_verified_rule_and_premise_support_derived_conclusion(self):
        self._add_rule_backed_derivation()
        recalculate_derived_facts(self.db, {"source"})
        derived = self.db.get(GraphFact, "derived")
        self.assertEqual(derived.status, "verified")
        self.assertEqual(derived.confidence, 0.72)

    def test_rule_reliability_change_invalidates_derived_conclusion(self):
        self._add_rule_backed_derivation()
        self.db.get(GraphFact, "rule").status = "unverified"
        recalculate_derived_facts(self.db, {"rule"})
        self.assertEqual(self.db.get(GraphFact, "derived").status, "unverified")

    def test_premise_change_invalidates_rule_based_conclusion(self):
        self._add_rule_backed_derivation()
        self.db.get(GraphFact, "source").status = "unverified"
        recalculate_derived_facts(self.db, {"source"})
        self.assertEqual(self.db.get(GraphFact, "derived").status, "unverified")

    def test_not_of_verified_false_fact_keeps_its_provenance(self):
        tree = {
            "type": "not",
            "truth": "true",
            "child": {"type": "atom", "fact_id": "source", "truth": "false"},
        }
        self.assertEqual(_proof_dependency_ids(tree), ["source"])


    def _add_relational_derivation(self):
        first = fact("rel-first", "rel-first", confidence=0.82)
        first.predicate = "is_a"
        first.value_json = '"living_thing"'
        second = fact("rel-second", "rel-second", confidence=0.76)
        second.predicate = "has_property"
        second.value_json = '"mortal"'
        rule = GraphFact(
            id="rel-rule", logical_key="rel-rule", subject_id="subject",
            predicate="logical_rule",
            value_json=json.dumps({
                "rule_id": "sample-relational-rule",
                "pattern": {
                    "premises": [
                        {"subject_id": {"var": "x"}, "predicate": "is_a", "value": "living_thing"},
                        {"subject_id": {"var": "x"}, "predicate": "has_property", "value": "mortal"},
                    ],
                    "conclusion": {
                        "subject_id": {"var": "x"}, "predicate": "is_a", "value": "mortal"
                    },
                },
            }),
            status="verified", confidence=0.9,
            source_json='{"type":"reviewed-rule"}', context_json="{}",
            recorded_at="2026-01-01T00:00:00+00:00",
        )
        derived = GraphFact(
            id="rel-derived", logical_key="rel-derived", subject_id="subject",
            predicate="is_a", value_json='"mortal"', status="verified",
            confidence=0.76, source_json='{"type":"logical-derivation"}',
            context_json="{}", recorded_at="2026-01-01T00:00:00+00:00",
        )
        proof = GraphDerivation(
            id="rel-proof", derived_fact_id="rel-derived",
            expression_json=json.dumps({
                "subject_id": "subject", "predicate": "is_a", "value": "mortal"
            }),
            rule_fact_id="rel-rule",
            premise_fact_ids_json='["rel-first", "rel-second"]',
            proof_json=json.dumps({
                "kind": "relational-rule", "status": "entailed",
                "rule_fact_id": "rel-rule",
                "pattern": rule.value_json and json.loads(rule.value_json)["pattern"],
                "bindings": {"x": "subject"},
                "premise_fact_ids": ["rel-first", "rel-second"],
                "conclusion": {
                    "subject_id": "subject", "predicate": "is_a", "value": "mortal"
                },
            }),
            active=True, recorded_at="2026-01-01T00:00:00+00:00",
        )
        self.db.add_all([first, second, rule, derived, proof])
        self.db.add_all([
            GraphDependency(derivation_id="rel-proof", premise_fact_id="rel-rule"),
            GraphDependency(derivation_id="rel-proof", premise_fact_id="rel-first"),
            GraphDependency(derivation_id="rel-proof", premise_fact_id="rel-second"),
        ])
        self.db.commit()

    def test_relational_derivation_rechecks_saved_binding(self):
        self._add_relational_derivation()
        changed = recalculate_derived_facts(self.db, {"rel-first"})
        self.assertEqual(changed, [])
        derived = self.db.get(GraphFact, "rel-derived")
        self.assertEqual(derived.status, "verified")
        self.assertEqual(derived.confidence, 0.76)

    def test_relational_derivation_is_disputed_when_premise_no_longer_matches(self):
        self._add_relational_derivation()
        self.db.get(GraphFact, "rel-second").value_json = '"immortal"'
        changed = recalculate_derived_facts(self.db, {"rel-second"})
        self.assertEqual(changed, ["rel-derived"])
        self.assertEqual(self.db.get(GraphFact, "rel-derived").status, "disputed")

    def test_relational_derivation_downgrades_when_premise_is_unverified(self):
        self._add_relational_derivation()
        self.db.get(GraphFact, "rel-first").status = "unverified"
        changed = recalculate_derived_facts(self.db, {"rel-first"})
        self.assertEqual(changed, ["rel-derived"])
        self.assertEqual(self.db.get(GraphFact, "rel-derived").status, "unverified")

if __name__ == "__main__":
    unittest.main()
