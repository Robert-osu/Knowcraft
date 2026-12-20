import unittest

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import GraphFact, GraphNode, detect_fact_conflicts


class IndependentFactConflictTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine)
        self.db = self.Session()
        self.node = GraphNode(
            id="person:alice", node_type="entity", name="Alice",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-01-01T00:00:00+00:00",
            updated_at="2026-01-01T00:00:00+00:00",
        )
        self.db.add(self.node)
        self.db.flush()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def fact(self, key, value, status="verified", valid_from=None, valid_to=None,
             predicate="is_employed"):
        return GraphFact(
            logical_key=key, subject_id=self.node.id, predicate=predicate,
            value_json="true" if value else "false",
            status=status, confidence=1.0 if status == "verified" else 0.0,
            source_json="{}", context_json="{}",
            recorded_at="2026-01-01T00:00:00+00:00",
            valid_from=valid_from, valid_to=valid_to,
        )

    def detect(self, facts):
        self.db.add_all(facts)
        self.db.flush()
        return detect_fact_conflicts(facts, self.db)

    def test_detects_opposite_independent_facts_with_different_logical_keys(self):
        result = self.detect([
            self.fact("dialogue:turn-1", True),
            self.fact("dialogue:turn-2", False),
        ])
        self.assertEqual(result["confirmed_count"], 1)
        self.assertEqual(result["confirmed_conflicts"][0]["subject_id"], self.node.id)
        self.assertEqual(result["confirmed_conflicts"][0]["predicate"], "is_employed")

    def test_unverified_opposition_is_pending_not_confirmed(self):
        result = self.detect([
            self.fact("verified:1", True),
            self.fact("dialogue:2", False, status="unverified"),
        ])
        self.assertEqual(result["confirmed_count"], 0)
        self.assertEqual(result["pending_review_count"], 1)

    def test_non_overlapping_validity_intervals_do_not_conflict(self):
        result = self.detect([
            self.fact("past:true", True, valid_from="2020-01-01T00:00:00+00:00",
                      valid_to="2021-01-01T00:00:00+00:00"),
            self.fact("later:false", False, valid_from="2022-01-01T00:00:00+00:00"),
        ])
        self.assertEqual(result["confirmed_count"], 0)
        self.assertEqual(result["pending_review_count"], 0)

    def test_different_predicates_do_not_conflict(self):
        result = self.detect([
            self.fact("employed", True, predicate="is_employed"),
            self.fact("married", False, predicate="is_married"),
        ])
        self.assertEqual(result["confirmed_count"], 0)

    def test_non_boolean_multivalued_facts_are_not_compared_as_exclusive(self):
        first = self.fact("language:python", True, predicate="speaks_python")
        second = self.fact("language:rust", True, predicate="speaks_rust")
        first.value_json = '"Python"'
        second.value_json = '"Rust"'
        result = self.detect([first, second])
        self.assertEqual(result["confirmed_count"], 0)
        self.assertEqual(result["pending_review_count"], 0)


if __name__ == "__main__":
    unittest.main()
