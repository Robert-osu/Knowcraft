// TODO: Add domain-specific realization for unsupported constructions when the
// semantic plan identifies the missing capability. Distinguish an implementation
// gap from genuine ambiguity; never expose internal diagnostics as user-facing text.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // Compatibility entry point only. Fixed conversational replies and legacy
  // question-pattern branches are disabled; semantic planning and GF/RGL realization
  // are owned by the communicative planner and utterance planner.
  function generate() {
    return null;
  }

  const knowledgeGapAnalysis=root.KnowledgeGapAnalysis?.create({getUtterancePlanner:()=>root.utterancePlanner,getRelationSemantics:()=>root.loadRelationSemantics});
  if(!knowledgeGapAnalysis)throw new Error("Knowledge gap analysis module is unavailable.");
  const {generateKnowledgeGap}=knowledgeGapAnalysis;
  root.conversationalResponseGenerator = Object.freeze({ generate, generateKnowledgeGap });
})();
