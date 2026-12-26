import unittest
from unittest.mock import patch

from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import GraphEvidence, GraphFact, get_fact_reliability
from app.dialogue_scheduler import (
    DialogueClaim,
    DialogueSubmission,
    DialogueEvidenceSubmission,
    DialogueEvidenceMatchSubmission,
    enqueue_dialogue_evidence,
    match_and_enqueue_dialogue_evidence,
    DialogueInbox,
    enqueue_claims,
    process_one_claim_batch,
    DialogueTurn,
    DialogueTurnPayload,
    restore_dialogue_memory,
    store_dialogue_turn,
    DialogueBehaviorRule,
    DialogueBehaviorRulePayload,
    store_dialogue_behavior_rule,
    restore_dialogue_behavior_rules,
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

    def test_assistant_turn_accepts_full_response_length(self):
        payload = DialogueTurnPayload(
            session_id="browser-session-123456",
            turn_id="turn-assistant-long-001",
            role="assistant",
            text="Маяк помогает судам ориентироваться. " * 35,
        )
        result = store_dialogue_turn(payload, self.db)
        self.assertTrue(result["stored"])
        self.assertGreater(len(self.db.get(DialogueTurn, payload.turn_id).text), 420)

    def test_user_turn_keeps_short_message_limit(self):
        with self.assertRaises(Exception):
            DialogueTurnPayload(
                session_id="browser-session-123456",
                turn_id="turn-user-too-long-001",
                role="user",
                text="x" * 421,
            )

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
        self.assertEqual(reliability["source_assessment"]["source_type"], "dialogue-user-claim")

    def test_dialogue_evidence_without_claim_entities_is_marked_insufficient(self):
        from app.knowledge_graph import GraphNode

        subject = GraphNode(
            id="evidence-subject", node_type="concept", name="Knowcraft",
            aliases_json='["Кноукрафт"]', metadata_json="{}",
            created_at="2026-12-20T10:00:00+00:00",
            updated_at="2026-12-20T10:00:00+00:00",
        )
        target = GraphNode(
            id="evidence-target", node_type="person", name="Majin",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-12-20T10:00:00+00:00",
            updated_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add_all([subject, target])
        fact = GraphFact(
            id="evidence-fact-0001", logical_key="knowcraft:created_by",
            subject_id=subject.id, predicate="created_by",
            value_json='{"value":"Majin"}', status="unverified", confidence=0.0,
            source_json="{}", context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add(fact)
        self.db.commit()

        result = enqueue_dialogue_evidence(DialogueEvidenceSubmission(
            fact_id=fact.id, stance="supports",
            evidence_text="Я проверил это по документации.",
            source_key="browser-session-user-3", source_message_id="message-013",
            source_speaker="user",
        ), self.db)
        self.assertEqual(result["assessment_status"], "pending")
        self.assertEqual(result["content_assessment"], "insufficient_content")
        evidence = self.db.query(GraphEvidence).one()
        details = __import__("json").loads(evidence.details_json)
        self.assertFalse(details["content_check"]["subject_present"])
        self.assertFalse(details["content_check"]["object_present"])
        self.assertEqual(evidence.strength, 0.0)

        reliability = get_fact_reliability(fact.id, db=self.db)
        self.assertEqual(reliability["assessment"]["truth_state"], "unknown")
        self.assertEqual(reliability["evidence"], [])
        self.assertEqual(len(reliability["evidence_records"]), 1)
        pending_record = reliability["evidence_records"][0]
        self.assertEqual(pending_record["assessment_status"], "pending")
        self.assertEqual(pending_record["source"]["source_message_id"], "message-013")
        self.assertEqual(pending_record["details"]["content_assessment"], "insufficient_content")

    def test_semantic_evidence_requires_one_exact_graph_fact(self):
        from app.knowledge_graph import GraphNode

        subject = GraphNode(
            id="semantic-subject", node_type="concept", name="Knowcraft",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-12-20T10:00:00+00:00",
            updated_at="2026-12-20T10:00:00+00:00",
        )
        target = GraphNode(
            id="semantic-target", node_type="person", name="Majin",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-12-20T10:00:00+00:00",
            updated_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add_all([subject, target])
        fact = GraphFact(
            id="semantic-fact-0001", logical_key="knowcraft:created_by",
            subject_id=subject.id, predicate="created_by",
            value_json='{"value":"Majin"}', status="unverified", confidence=0.0,
            source_json="{}", context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add(fact)
        self.db.commit()

        missing = match_and_enqueue_dialogue_evidence(DialogueEvidenceMatchSubmission(
            subject_concept_id=subject.id, object_concept_id="missing-target",
            predicate="created_by", stance="supports",
            evidence_text="Я проверил это по документации.",
            source_key="browser-session-user-1", source_message_id="message-010",
            source_speaker="user",
        ), self.db)
        self.assertFalse(missing["stored"])
        self.assertEqual(missing["reason"], "concept_not_in_graph")
        self.assertEqual(self.db.query(GraphEvidence).count(), 0)

        result = match_and_enqueue_dialogue_evidence(DialogueEvidenceMatchSubmission(
            subject_concept_id=subject.id, object_concept_id=target.id,
            predicate="created_by", stance="refutes",
            evidence_text="По документации Knowcraft создан Majin; я проверил это, утверждение неверно.",
            source_key="browser-session-user-1", source_message_id="message-011",
            source_speaker="user",
        ), self.db)
        self.assertTrue(result["stored"])
        self.assertEqual(result["stance"], "refutes")
        self.assertEqual(result["assessment_status"], "pending")
        self.assertEqual(result["content_assessment"], "entity_mentions_present")
        evidence = self.db.query(GraphEvidence).one()
        self.assertEqual(evidence.stance, "refutes")
        details = __import__("json").loads(evidence.details_json)
        self.assertEqual(details["collection_method"], "same_clause_semantic_relation")
        self.assertEqual(details["content_assessment"], "entity_mentions_present")
        self.assertTrue(details["content_check"]["subject_present"])
        self.assertTrue(details["content_check"]["object_present"])
        self.assertIn("claim_truth_not_established", details["assessment_limits"])
        self.assertIn("source_authenticity_not_assessed", details["assessment_limits"])
        self.assertEqual(evidence.strength, 0.0)

        unclear = enqueue_dialogue_evidence(DialogueEvidenceSubmission(
            fact_id=fact.id, stance="unclear",
            evidence_text="Проверка не позволяет однозначно установить направление.",
            source_key="browser-session-user-2", source_message_id="message-012",
            source_speaker="user",
        ), self.db)
        self.assertEqual(unclear["assessment_status"], "pending")
        self.db.expire_all()
        unclear_record = self.db.query(GraphEvidence).filter(
            GraphEvidence.id == unclear["id"]
        ).one()
        unclear_details = __import__("json").loads(unclear_record.details_json)
        self.assertEqual(unclear_record.stance, "unclear")
        self.assertEqual(unclear_details["content_assessment"], "insufficient_content")
        self.assertEqual(unclear_record.strength, 0.0)

    def test_dialogue_evidence_is_pending_and_same_source_is_grouped(self):
        from app.knowledge_graph import GraphNode
        from app.knowledge_reliability import assess_evidence

        node = GraphNode(
            id="evidence-subject", node_type="concept", name="Knowcraft",
            aliases_json="[]", metadata_json="{}",
            created_at="2026-12-20T10:00:00+00:00",
            updated_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add(node)
        fact = GraphFact(
            id="evidence-fact-0001", logical_key="knowcraft:created_by",
            subject_id=node.id, predicate="created_by",
            value_json='{"value":"Majin"}', status="unverified", confidence=0.0,
            source_json="{}", context_json="{}",
            recorded_at="2026-12-20T10:00:00+00:00",
        )
        self.db.add(fact)
        self.db.commit()

        first = DialogueEvidenceSubmission(
            fact_id=fact.id, stance="supports",
            evidence_text="Я видел историю создания проекта.",
            source_key="browser-session-user-1", source_message_id="message-001",
            source_speaker="user",
        )
        first_result = enqueue_dialogue_evidence(first, self.db)
        duplicate = enqueue_dialogue_evidence(first, self.db)
        repeated = enqueue_dialogue_evidence(DialogueEvidenceSubmission(
            fact_id=fact.id, stance="supports",
            evidence_text="Я уже говорил об этом ранее.",
            source_key="browser-session-user-1", source_message_id="message-002",
            source_speaker="user",
        ), self.db)
        counter = enqueue_dialogue_evidence(DialogueEvidenceSubmission(
            fact_id=fact.id, stance="refutes",
            evidence_text="Есть сведения, противоречащие этому.",
            source_key="browser-session-user-2", source_message_id="message-003",
            source_speaker="user",
        ), self.db)

        self.assertFalse(first_result["duplicate"])
        self.assertTrue(duplicate["duplicate"])
        self.assertFalse(repeated["duplicate"])
        self.assertNotEqual(first_result["independence_group"], counter["independence_group"])

        records = self.db.query(GraphEvidence).filter(GraphEvidence.fact_id == fact.id).all()
        self.assertEqual(len(records), 3)
        self.assertTrue(all(item.assessment_status == "pending" for item in records))
        self.assertTrue(all(item.strength == 0.0 for item in records))
        self.assertEqual(records[0].independence_group, records[1].independence_group)

        assessment = assess_evidence([{
            "stance": item.stance,
            "strength": item.strength,
            "independence_group": item.independence_group,
            "assessment_status": item.assessment_status,
        } for item in records], assessed_at="2026-12-20T12:00:00Z")
        self.assertEqual(assessment["truth_state"], "unknown")
        self.assertEqual(assessment["reliability_level"], 0)
        self.assertEqual(assessment["counts"]["pending"], 3)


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


class DialogueBehaviorRulePersistenceTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False)
        self.db = self.Session()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_direct_behavior_instruction_is_persisted_and_restored(self):
        session_id = "browser-session-behavior-001"
        payload = DialogueBehaviorRulePayload(
            session_id=session_id,
            turn_id="behavior-turn-0001",
            rule={
                "schema": "knowcraft.behavior-rule",
                "schemaVersion": 1,
                "kind": "assistant-behavior-directive",
                "instruction": "Не перебивай меня.",
                "scope": {"type": "assistant-behavior", "domain": "general"},
                "effect": {"type": "follow-directive"},
                "semantic": {"speechAct": "Directive", "function": "command"},
            },
        )

        stored = store_dialogue_behavior_rule(payload, self.db)
        restored = restore_dialogue_behavior_rules(session_id, self.db)

        self.assertTrue(stored["stored"])
        self.assertFalse(stored["duplicate"])
        self.assertEqual(len(restored["rules"]), 1)
        rule = restored["rules"][0]
        self.assertEqual(rule["instruction"], "Не перебивай меня.")
        self.assertEqual(rule["provenance"]["channel"], "dialogue")
        self.assertEqual(rule["provenance"]["author"], "user")
        self.assertEqual(rule["provenance"]["turn_id"], "behavior-turn-0001")
        self.assertEqual(self.db.query(DialogueBehaviorRule).count(), 1)

    def test_behavior_rule_submission_is_idempotent(self):
        payload = DialogueBehaviorRulePayload(
            session_id="browser-session-behavior-002",
            turn_id="behavior-turn-0002",
            rule={
                "schema": "knowcraft.behavior-rule",
                "schemaVersion": 1,
                "kind": "assistant-behavior-directive",
                "instruction": "Сначала изучай существующую реализацию.",
            },
        )

        first = store_dialogue_behavior_rule(payload, self.db)
        second = store_dialogue_behavior_rule(payload, self.db)

        self.assertTrue(first["stored"])
        self.assertTrue(second["stored"])
        self.assertTrue(second["duplicate"])
        self.assertEqual(self.db.query(DialogueBehaviorRule).count(), 1)


if __name__ == "__main__":
    unittest.main()
