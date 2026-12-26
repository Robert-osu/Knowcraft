// TODO(audit 2026-12-21): Согласовать сквозной контракт речевого акта и реализации:
// не переносить диагностику в реплику; расширять GF/RGL-реализацию вместо длинных шаблонов.

(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  const utteranceConceptRealizer = root.UtteranceConceptRealizer?.create({
    morphologyEngine: root.morphologyEngine,
    russianGrammar: root.russianGrammar
  });
  if (!utteranceConceptRealizer) throw new Error("Utterance concept realizer module is unavailable.");
  const { normalize, resolveLexeme, fallbackNP, realizeConcept, toNP } = utteranceConceptRealizer;
  const utteranceRelationRealizer = root.UtteranceRelationRealizer?.create({
    russianGrammar: root.russianGrammar,
    morphologyEngine: root.morphologyEngine,
    syntaxGenerator: root.syntaxGenerator,
    loadRelationSemantics: (...args) => root.loadRelationSemantics?.(...args),
    loadGameOntology: (...args) => root.loadGameOntology?.(...args),
    toNP, normalize
  });
  if (!utteranceRelationRealizer) throw new Error("Utterance relation realizer module is unavailable.");
  const { buildSentencePlan,realizeRelation,realizeMeaning,realizeConceptComparison } = utteranceRelationRealizer;
  const utterancePropositionRealizer = root.UtterancePropositionRealizer?.create({
    russianGrammar: root.russianGrammar,
    syntaxGenerator: root.syntaxGenerator,
    morphologyEngine: root.morphologyEngine,
    realizeConcept, fallbackNP,
    loadRelationSemantics: (...args) => root.loadRelationSemantics?.(...args),
    buildSentencePlan, realizeRelation,
    getFactRealizer: () => root.factRealizer
  });
  if (!utterancePropositionRealizer) throw new Error("Utterance proposition realizer module is unavailable.");
  const {
    buildPropositionStructure,buildPropositionTreeStructure,realizePropositionTree,realizePropositionTreeDetailed,realizeProposition
  } = utterancePropositionRealizer;
  const utteranceCommunicativeRealizer = root.UtteranceCommunicativeRealizer?.create({
    morphologyEngine: root.morphologyEngine,russianGrammar: root.russianGrammar,
    gfRglAdapter: root.gfRglAdapter,syntaxGenerator: root.syntaxGenerator,
    normalize,realizeProposition,realizePropositionTree,
    buildPropositionStructure,buildPropositionTreeStructure
  });
  if (!utteranceCommunicativeRealizer) throw new Error("Utterance communicative realizer module is unavailable.");
  const { realizeCommunicativePlan } = utteranceCommunicativeRealizer;

  async function realizeResponseContract(contract) {
    const contractApi = root.communicativeResponsePlan;
    const validation = contractApi?.validate?.(contract);
    if (!validation?.valid) {
      return {
        text: "", unsupported: true,
        diagnostics: validation?.errors || ["communicative-response-contract-unavailable"]
      };
    }
    const semanticPlan = contract.content?.semantic;
    if (!semanticPlan || typeof semanticPlan !== "object") {
      const failed = { text: "", unsupported: true, diagnostics: ["response-contract-has-no-semantic-content"] };
      return { ...failed, responseContract: contractApi.recordRealization(contract, failed) };
    }
    const policy = contract.epistemic || {};
    const semanticWithContractPolicy = {
      ...semanticPlan,
      contextPolicy: {
        ...(semanticPlan.contextPolicy || {}),
        mayPresentAsFact: semanticPlan.contextPolicy?.mayPresentAsFact !== false
          && policy.mayAssertAsFact === true,
        mayPresentUserClaimsAsFact: semanticPlan.contextPolicy?.mayPresentUserClaimsAsFact !== false
          && policy.mayPresentUserClaimsAsFact !== false,
        requiresAttribution: semanticPlan.contextPolicy?.requiresAttribution === true
          || policy.requiresAttribution === true,
        requiresUncertaintyFraming: semanticPlan.contextPolicy?.requiresUncertaintyFraming === true
          || policy.requiresUncertaintyFraming === true
      }
    };
    const realized = await realizeCommunicativePlan(semanticWithContractPolicy);
    return {
      ...realized,
      responseContract: contractApi.recordRealization(contract, realized)
    };
  }

  root.utterancePlanner = Object.freeze({
    buildSentencePlan,
    realizeRelation,
    realizeMeaning,
    realizeConcept,
    realizeCommunicativePlan,
    realizeResponseContract,
    realizeProposition,
    realizePropositionTree,
    realizePropositionTreeDetailed,
    realizeConceptComparison
  });
})();