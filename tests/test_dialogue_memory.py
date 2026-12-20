import unittest
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import GraphFact, get_fact_reliability
from app.dialogue_scheduler import (
    DialogueClaim,
    DialogueSubmission,
    DialogueInbox,
    enqueue_claims,
    process_one_claim_batch,
    DialogueTurn,
    DialogueTurnPayload,
    restore_dialogue_memory,
    store_dialogue_turn,
)


class DialogueMemoryPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.Session()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_turns_survive_restore_and_keep_dialogue_order(self):
        session_id = "browser-session-123456"
        store_dialogue_turn(DialogueTurnPayload(
            session_id=session_id, turn_id="turn-user-0001",
            role="user", text="Я перенёс сервер на другой компьютер.",
        ), self.db)
        store_dialogue_turn(DialogueTurnPayload(
            session_id=session_id, turn_id="turn-assistant-001",
            role="assistant", text="Поняла. Это может повлиять на окружение.",
        ), self.db)

        result = restore_dialogue_memory(session_id, self.db)

        self.assertEqual([turn["role"] for turn in result["turns"]], ["user", "assistant"])
        self.assertEqual(result["turns"][0]["text"], "Я перенёс сервер на другой компьютер.")

    def test_same_turn_id_is_idempotent(self):
        payload = DialogueTurnPayload(
            session_id="browser-session-123456", turn_id="turn-duplicate-001",
            role="user", text="Первоначальная реплика.",
        )
        store_dialogue_turn(payload, self.db)
        duplicate = store_dialogue_turn(payload, self.db)

        self.assertTrue(duplicate["duplicate"])
        self.assertEqual(self.db.query(DialogueTurn).count(), 1)


    def test_semantic_claim_submission_preserves_provenance_in_inbox(self):
        payload = DialogueSubmission(
            submission_id="browser-session:semantic:turn-123456",
            claims=[DialogueClaim(
                text="Knowcraft создан Majin",
                kind="claim",
                subject="Knowcraft",
                predicate="created_by",
                value="Majin",
                semanticClaimId="message-claim:0",
                speechAct="assertion",
                subjectConceptId="knowcraft",
                objectConceptId="majin",
                sourceMessageId="turn-123456",
                sourceSpeaker="user",
                sourceOrigin="conversation",
                sourceRecordedAt="2026-12-20T12:00:00+00:00",
                originalText="Knowcraft создан Majin",
                correctedText="Knowcraft создан Majin",
            )],
        )

        result = enqueue_claims(payload, self.db)
        stored = self.db.get(DialogueInbox, result["id"])
        stored_payload = __import__("json").loads(stored.payload_json)
        claim = stored_payload["claims"][0]

        self.assertEqual(claim["sourceMessageId"], "turn-123456")
        self.assertEqual(claim["originalText"], "Knowcraft создан Majin")
        self.assertEqual(claim["speechAct"], "assertion")
        self.assertEqual(claim["subjectConceptId"], "knowcraft")

        with patch("app.dialogue_scheduler.SessionLocal", self.Session):
            self.assertFalse(process_one_claim_batch())
        self.db.expire_all()
        fact = self.db.query(GraphFact).one()
        source = __import__("json").loads(fact.source_json)
        context = __import__("json").loads(fact.context_json)

        self.assertEqual(fact.status, "unverified")
        self.assertEqual(fact.confidence, 0.0)
        self.assertEqual(source["source_message_id"], "turn-123456")
        self.assertEqual(source["original_text"], "Knowcraft создан Majin")
        self.assertEqual(source["corrected_text"], "Knowcraft создан Majin")
        self.assertEqual(context["speech_act"], "assertion")
        self.assertEqual(context["semantic_claim_id"], "message-claim:0")

        reliability = get_fact_reliability(fact.id, db=self.db)
        self.assertEqual(reliability["assessment"]["truth_state"], "unknown")
        self.assertIsNone(reliability["assessment"]["score"])
        self.assertEqual(reliability["source_assessment"]["status"], "unassessed")
        self.assertIsNone(reliability["source_assessment"]["reliability"])
        self.assertEqual(reliability["source_assessment"]["speaker"], "user")

    def test_sessions_are_isolated(self):
        store_dialogue_turn(DialogueTurnPayload(
            session_id="browser-session-aaaaaa", turn_id="turn-session-a",
            role="user", text="Сообщение первого сеанса.",
        ), self.db)
        store_dialogue_turn(DialogueTurnPayload(
            session_id="browser-session-bbbbbb", turn_id="turn-session-b",
            role="user", text="Сообщение второго сеанса.",
        ), self.db)

        first = restore_dialogue_memory("browser-session-aaaaaa", self.db)
        second = restore_dialogue_memory("browser-session-bbbbbb", self.db)

        self.assertEqual([turn["text"] for turn in first["turns"]], ["Сообщение первого сеанса."])
        self.assertEqual([turn["text"] for turn in second["turns"]], ["Сообщение второго сеанса."])


if __name__ == "__main__":
    unittest.main()
