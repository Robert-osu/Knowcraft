import os
import unittest

os.environ["NEMO_AUTO_INSTALL"] = "0"

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import (
    GraphFact,
    GraphNode,
    GraphQuery,
    normalize_graph_query_terms,
    query_graph,
)


class KnowledgeGraphNaturalLanguageQueryTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.Session()
        self.node = GraphNode(
            id="lighthouse-north",
            node_type="place",
            name="Маяк Север",
            aliases_json='["Северный маяк"]',
            metadata_json="{}",
            created_at="2026-12-24T00:00:00+00:00",
            updated_at="2026-12-24T00:00:00+00:00",
        )
        self.fact = GraphFact(
            id="lighthouse-height-fact",
            logical_key="lighthouse-height",
            subject_id=self.node.id,
            predicate="height",
            value_json='{"value":18,"unit":"метров"}',
            status="unverified",
            confidence=0.0,
            source_json='{"type":"user-claim"}',
            context_json="{}",
            recorded_at="2026-12-24T00:00:00+00:00",
        )
        self.db.add_all([self.node, self.fact])
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_question_words_and_punctuation_do_not_hide_entity(self):
        self.assertEqual(normalize_graph_query_terms("Знаешь про маяк?"), ["маяк"])
        result = query_graph(
            GraphQuery(query="Знаешь про маяк?", limit=20, depth=0, include_unverified=True),
            self.db,
        )
        self.assertEqual(result["matched_nodes"][0]["id"], "lighthouse-north")
        self.assertEqual(result["facts"][0]["id"], "lighthouse-height-fact")

    def test_yo_and_punctuation_are_normalized(self):
        self.assertEqual(normalize_graph_query_terms("Расскажи о ёлке, пожалуйста!"), ["елке"])
        self.assertEqual(normalize_graph_query_terms("Где?"), [])

    def test_unverified_facts_remain_hidden_by_default(self):
        result = query_graph(
            GraphQuery(query="маяк", limit=20, depth=0, include_unverified=False),
            self.db,
        )
        self.assertEqual(len(result["matched_nodes"]), 1)
        self.assertEqual(result["facts"], [])


if __name__ == "__main__":
    unittest.main()
