import unittest

from app.knowledge_reliability import EvidenceValidationError, assess_evidence


class EvidenceAssessmentTests(unittest.TestCase):
    def test_repeated_copies_from_same_origin_do_not_increase_level(self):
        evidence = [
            {"stance": "supports", "strength": 0.8, "independence_group": "same", "assessment_status": "accepted"},
            {"stance": "supports", "strength": 0.7, "independence_group": "same", "assessment_status": "accepted"},
        ]
        result = assess_evidence(evidence, assessed_at="2026-12-20T10:00:00Z")
        self.assertEqual(result["truth_state"], "supported")
        self.assertEqual(result["support"]["independent_groups"], 1)
        self.assertEqual(result["reliability_level"], 2)

    def test_independent_counterevidence_creates_conflict(self):
        evidence = [
            {"stance": "supports", "strength": 0.9, "independence_group": "a", "assessment_status": "accepted"},
            {"stance": "refutes", "strength": 0.8, "independence_group": "b", "assessment_status": "accepted"},
        ]
        result = assess_evidence(evidence, assessed_at="2026-12-20T10:00:00Z")
        self.assertEqual(result["truth_state"], "conflict")

    def test_pending_evidence_does_not_raise_reliability(self):
        result = assess_evidence([{
            "stance": "supports", "strength": 1.0, "independence_group": "a",
            "assessment_status": "pending",
        }], assessed_at="2026-12-20T10:00:00Z")
        self.assertEqual(result["truth_state"], "unknown")
        self.assertEqual(result["reliability_level"], 0)
        self.assertEqual(result["counts"]["pending"], 1)

    def test_expired_evidence_does_not_support_current_claim(self):
        result = assess_evidence([{
            "stance": "supports", "strength": 1.0, "independence_group": "a",
            "assessment_status": "accepted", "valid_to": "2026-01-01T00:00:00Z",
        }], assessed_at="2026-12-20T10:00:00Z")
        self.assertEqual(result["truth_state"], "unknown")
        self.assertEqual(result["counts"]["expired"], 1)

    def test_review_after_marks_time_sensitive_evidence_stale(self):
        result = assess_evidence([{
            "stance": "supports", "strength": 0.8, "independence_group": "a",
            "assessment_status": "accepted", "review_after": "2026-12-01T00:00:00Z",
        }], assessed_at="2026-12-20T10:00:00Z", time_sensitive=True)
        self.assertEqual(result["freshness"], "review_due")
        self.assertTrue(result["review_due"])

    def test_rejects_missing_independence_group(self):
        with self.assertRaises(EvidenceValidationError):
            assess_evidence([{
                "stance": "supports", "strength": 0.8, "assessment_status": "accepted",
            }], assessed_at="2026-12-20T10:00:00Z")


if __name__ == "__main__":
    unittest.main()
