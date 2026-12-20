import unittest

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.knowledge_graph import (
    GraphFact,
    GraphHumanEvidence,
    GraphNode,
    GraphDerivation,
    VerificationPromptCreate,
    VerificationResponseCreate,
    VerificationPromptClaim,
    create_verification_prompt,
    claim_next_verification_prompt,
    record_verification_response,
)


class HumanVerificationDialogueTests(unittest.TestCase):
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
        self.db.add(GraphFact(
            id="derived", logical_key="derived", subject_id="subject",
            predicate="is_ready", value_json="true", status="verified",
            confidence=0.8, source_json='{"type":"logical-derivation"}',
            context_json="{}", recorded_at="2026-01-01T00:00:00+00:00",
        ))
        self.db.add(GraphDerivation(
            id="proof", derived_fact_id="derived", expression_json='{"type":"atom","fact_id":"premise"}',
            rule_fact_id="rule", premise_fact_ids_json='["premise"]',
            proof_json="{}", active=True, recorded_at="2026-01-01T00:00:00+00:00",
        ))
        self.db.commit()

    def tearDown(self):
        self.db.close()
        self.engine.dispose()

    def test_human_response_is_separate_unverified_evidence(self):
        created = create_verification_prompt(VerificationPromptCreate(
            derivation_id="proof",
            question="Соответствует ли это твоему опыту?",
            rationale="Проверка логического вывода по независимому наблюдению.",
        ), self.db)
        claimed = claim_next_verification_prompt(VerificationPromptClaim(relevant_fact_ids=["derived"]), self.db)
        self.assertEqual(claimed["prompt"]["id"], created["id"])

        response = record_verification_response(created["id"], VerificationResponseCreate(
            response_text="Да, я наблюдал такое поведение.",
            stance="supports",
            respondent_key="participant-a",
        ), self.db)

        self.assertEqual(response["status"], "unverified")
        self.assertEqual(self.db.get(GraphFact, "derived").status, "verified")
        evidence = self.db.query(GraphHumanEvidence).one()
        self.assertEqual(evidence.stance, "supports")
        self.assertEqual(evidence.status, "unverified")

    def test_same_respondent_cannot_submit_twice_to_one_prompt(self):
        created = create_verification_prompt(VerificationPromptCreate(
            derivation_id="proof", question="Так ли это на практике?"
        ), self.db)
        claim_next_verification_prompt(self.db)
        payload = VerificationResponseCreate(
            response_text="Да.", stance="supports", respondent_key="participant-a"
        )
        record_verification_response(created["id"], payload, self.db)
        with self.assertRaises(HTTPException) as error:
            # Prompt is closed after its first response; it cannot be replayed.
            record_verification_response(created["id"], payload, self.db)
        self.assertEqual(error.exception.status_code, 409)


if __name__ == "__main__":
    unittest.main()
