(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function plan(result, options = {}) {
    const evidence = result?.knowledgeEvidence || {};
    const answer = result?.knowledgeAnswer || {};
    const answerText = String(answer.text || "").trim();
    const unverifiedEntry = result?.entry?.verification?.status !== "verified" && Boolean(result?.entry);
    const unverifiedAnswer = answer.unverified === true
      || answer.epistemicStatus === "unverified-dialogue-claim";
    const candidateText = unverifiedAnswer
      ? answerText
      : String(options.unverifiedCandidate || "").trim();

    if ((unverifiedEntry || unverifiedAnswer) && candidateText) {
      return {
        decision: "request_unverified_consent",
        answerText: candidateText,
        topic: result?.entry?.topic || "Knowcraft",
        reason: unverifiedAnswer ? "unverified-knowledge-needs-user-consent" : "unverified-entry-needs-user-consent",
        epistemicStatus: "unverified"
      };
    }

    if (evidence.decision === "answer" && answerText) {
      return {
        decision: "answer",
        answerText,
        reason: evidence.reason || "knowledge-evidence-accepted",
        epistemicStatus: answer.epistemicStatus || "supported",
        confidence: Number.isFinite(evidence.confidence) ? evidence.confidence : null,
        provenance: Array.isArray(answer.factProvenance) ? answer.factProvenance : []
      };
    }

    return {
      decision: "knowledge_gap",
      answerText: "",
      reason: evidence.reason || (result ? "insufficient-knowledge-evidence" : "no-knowledge-result"),
      epistemicStatus: "unknown"
    };
  }

  root.responsePlanner = Object.freeze({ plan });
})();
