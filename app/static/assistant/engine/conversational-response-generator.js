// TODO(audit 2026-12-21): Для неподдержанных конструкций без явных пропусков
// нужен предметный fallback; не подменять отсутствие реализации просьбой переформулировать.
// Отделить пробел реализации от непонимания; не выдавать внутренний анализ за реплику.
// Длинные фиксированные фрагменты заменить планированием содержания и GF/RGL-реализацией.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // TRANSITIONAL LEGACY GENERATOR.
  // Do not add new canned replies, phrase tables, or question-pattern -> fixed-text
  // branches here. Replace this implementation with semantic response planning:
  // consume the corrected message's semantic representation, use graph-backed facts
  // when the utterance needs knowledge, construct an utterance plan, and realize it
  // through utterance-planner.js + syntax-generator.js (GF/RGL).
  // See docs/assistant-response-generation.md. Existing branches remain only until
  // that pipeline is implemented; they are not the target architecture.
  // Compatibility entry point. Fixed conversational replies are disabled;
  // the semantic and communicative planners own response generation.
  function generate() {
    return null;
  }

  const knowledgeGapAnalysis=root.KnowledgeGapAnalysis?.create({getUtterancePlanner:()=>root.utterancePlanner,getRelationSemantics:()=>root.loadRelationSemantics});
  if(!knowledgeGapAnalysis)throw new Error("Knowledge gap analysis module is unavailable.");
  const {generateKnowledgeGap}=knowledgeGapAnalysis;
  root.conversationalResponseGenerator = Object.freeze({ generate, generateKnowledgeGap });
})();
