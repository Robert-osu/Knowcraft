import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import (
    GraphDependency,
    GraphDerivation,
    GraphFact,
    GraphNode,
)


class DerivedReasoningIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.Session()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_source_fact_change_revises_derived_fact_and_its_descendants(self):
        node = GraphNode(
            id="reasoning-subject",
            node_type="concept",
            name="Socrates",
            aliases_json="[]",
            metadata_json="{}",
            created_at="2026-12-20T10:00:00+00:00",
            updated_at="2026-12-20T10:00:00+00:00",
        )
        rule = GraphFact(
            id="reasoning-rule",
            logical_key="rule:human-mortal",
            subject_id=node.id,
            predicate="logical_rule",
            value_json=(
                '{"pattern":{"premises":[{"subject_id":{"var":"x"},'
                '"predicate":"is_a","value":"human"}],"conclusion":'
                '{"subject_id":{"var":"x"},"predicate":"is_a","value":"mortal"}}}'
            ),
            status="verified",
            confidence=1.0,
            source_json='{"type":"test"}',
            context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        premise = GraphFact(
            id="reasoning-premise",
            logical_key="socrates:is_a:human",
            subject_id=node.id,
            predicate="is_a",
            value_json='"human"',
            status="verified",
            confidence=0.9,
            source_json='{"type":"test"}',
            context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        alternate_premise = GraphFact(
            id="reasoning-premise-alternate",
            logical_key="socrates:is_a:human:alternate",
            subject_id=node.id,
            predicate="is_a",
            value_json='"human"',
            status="verified",
            confidence=0.8,
            source_json='{"type":"test"}',
            context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        derived = GraphFact(
            id="reasoning-derived",
            logical_key="socrates:is_a:mortal",
            subject_id=node.id,
            predicate="is_a",
            value_json='"mortal"',
            status="verified",
            confidence=0.9,
            source_json='{"type":"logical-derivation"}',
            context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        derivation = GraphDerivation(
            id="reasoning-derivation",
            derived_fact_id=derived.id,
            expression_json="{}",
            rule_fact_id=rule.id,
            premise_fact_ids_json='["reasoning-premise"]',
            proof_json=(
                '{"kind":"relational-rule","pattern":{"premises":'
                '[{"subject_id":{"var":"x"},"predicate":"is_a","value":"human"}],'
                '"conclusion":{"subject_id":{"var":"x"},"predicate":"is_a","value":"mortal"}},'
                '"bindings":{"x":"reasoning-subject"},"conclusion":'
                '{"subject_id":"reasoning-subject","predicate":"is_a","value":"mortal"}}'
            ),
            active=True,
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        alternate_derivation = GraphDerivation(
            id="reasoning-derivation-alternate",
            derived_fact_id=derived.id,
            expression_json="{}",
            rule_fact_id=rule.id,
            premise_fact_ids_json='["reasoning-premise-alternate"]',
            proof_json=derivation.proof_json,
            active=True,
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add_all([
            node, rule, premise, alternate_premise, derived,
            derivation, alternate_derivation,
        ])
        self.db.flush()
        self.db.add_all([
            GraphDependency(derivation_id=derivation.id, premise_fact_id=rule.id),
            GraphDependency(derivation_id=derivation.id, premise_fact_id=premise.id),
            GraphDependency(derivation_id=alternate_derivation.id, premise_fact_id=rule.id),
            GraphDependency(derivation_id=alternate_derivation.id, premise_fact_id=alternate_premise.id),
        ])
        self.db.commit()

        self.assertEqual(self.db.get(GraphFact, derived.id).status, "verified")

        premise = self.db.get(GraphFact, premise.id)
        alternate_premise = self.db.get(GraphFact, alternate_premise.id)
        premise.status = "disputed"
        alternate_premise.status = "unverified"
        self.db.commit()
        self.db.expire_all()

        revised = self.db.get(GraphFact, derived.id)
        self.assertEqual(revised.status, "unverified")
        self.assertEqual(revised.confidence, 0.0)

        alternate_premise.status = "disputed"
        self.db.commit()
        self.db.expire_all()

        disputed = self.db.get(GraphFact, derived.id)
        self.assertEqual(disputed.status, "disputed")
        self.assertEqual(disputed.confidence, 0.0)

        premise.status = "verified"
        premise.confidence = 0.75
        self.db.commit()
        self.db.expire_all()

        restored = self.db.get(GraphFact, derived.id)
        self.assertEqual(restored.status, "verified")
        self.assertEqual(restored.confidence, 0.75)


if __name__ == "__main__":
    unittest.main()
