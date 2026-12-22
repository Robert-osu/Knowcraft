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
    buildPropositionStructure,buildPropositionTreeStructure,realizePropositionTree,realizeProposition
  } = utterancePropositionRealizer;
  async function realizeCommunicativePlan(plan) {
    if (plan?.schema !== "knowcraft.communicative-content-plan") return null;
    const dialogueResolution = plan.context?.dialogue || null;
    if (plan.content?.propositionTree?.kind) {
      const realized = await realizePropositionTree(plan.content.propositionTree, plan);
      return realized ? { ...realized, dialogueResolution } : null;
    }
    if (plan.content?.proposition?.kind) {
      const realized = await realizeProposition(plan.content.proposition, plan);
      return realized ? { ...realized, dialogueResolution } : null;
    }
    const thought = plan.content?.thought;
    const discourse = plan.content?.discoursePlan;
    const inferences = Array.isArray(thought?.inferences) ? thought.inferences : [];
    const epistemicSegments = Array.isArray(discourse?.epistemicSegments)
      ? discourse.epistemicSegments : [];
    if (thought?.status === "epistemic-grounded"
      && thought.parts?.length === 0
      && inferences.length > 0
      && epistemicSegments.length === inferences.length
      && epistemicSegments.every(segment => segment.kind === "hypothesis")
      && plan.grounding?.status === "hypothesis-grounded"
      && plan.contextPolicy?.requiresUncertaintyFraming === true) {
      const realizedHypotheses = [];
      for (const segment of epistemicSegments) {
        const inference = inferences.find(item => item.id === segment.inferenceId);
        const basisFactIds = Array.isArray(inference?.basisFactIds) ? inference.basisFactIds : [];
        if (!inference || inference.status !== "hypothesis"
          || !inference.proposition
          || inference.proposition.factId !== inference.derivedFactId
          || !inference.derivedFactId
          || plan.grounding.factIds.includes(inference.derivedFactId)
          || !basisFactIds.length
          || !basisFactIds.every(id => plan.grounding.factIds.includes(id))
          || (inference.ruleFactId && !basisFactIds.includes(inference.ruleFactId))
          || !Array.isArray(segment.factIds)
          || segment.factIds.length !== basisFactIds.length
          || !segment.factIds.every(id => basisFactIds.includes(id))) return null;
        const item = await realizeProposition(inference.proposition, plan);
        if (!item?.text) return null;
        realizedHypotheses.push({
          id: inference.id,
          text: item.text,
          basisFactIds,
          derivedFactId: inference.derivedFactId
        });
      }
      const alternativeGroups = new Set(inferences
        .map(item => item.alternativeGroup).filter(Boolean));
      const areAlternatives = realizedHypotheses.length > 1
        && alternativeGroups.size === 1
        && inferences.every(item => item.alternativeGroup === [...alternativeGroups][0]);
      const intro = realizedHypotheses.length > 1
        ? areAlternatives ? "Есть несколько альтернативных гипотез: " : "Есть несколько гипотез: "
        : "Возможно, ";
      const statements = realizedHypotheses.map(item =>
        item.text.charAt(0).toLocaleLowerCase("ru") + item.text.slice(1)
      );
      const factIds = [...new Set(realizedHypotheses.flatMap(item => item.basisFactIds))];
      const verificationQuestion = (discourse?.followUpSegments || [])
        .find(item => item.kind === "verification-question"
          && typeof item.text === "string" && item.text.trim())?.text || null;
      const verificationPrompt = verificationQuestion
        ? " Для проверки нужно уточнить: " + verificationQuestion : "";
      return {
        text: intro + statements.join(" ") + verificationPrompt,
        generated: true,
        generationMethod: "gf-rgl-grounded-hypothesis-realization",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "hypothesis",
          factIds,
          inferenceIds: realizedHypotheses.map(item => item.id),
          derivedFactIds: realizedHypotheses.map(item => item.derivedFactId),
          verificationQuestion
        }
      };
    }
    const conflicts = Array.isArray(thought?.conflicts) ? thought.conflicts : [];
    if (thought?.status === "epistemic-grounded"
      && thought.parts?.length === 0
      && inferences.length === 0
      && conflicts.length > 0
      && epistemicSegments.length === conflicts.length
      && epistemicSegments.every(segment => segment.kind === "conflicting-evidence")
      && plan.grounding?.status === "conflicted"
      && plan.contextPolicy?.requiresUncertaintyFraming === true
      && plan.contextPolicy?.mayPresentAsFact === false) {
      const realizedConflicts = [];
      for (const segment of epistemicSegments) {
        const conflict = conflicts.find(item => item.id === segment.conflictId);
        const claims = Array.isArray(conflict?.claims) ? conflict.claims : [];
        const conflictFactIds = Array.isArray(conflict?.factIds) ? conflict.factIds : [];
        const claimFactIds = claims.map(item => item.factId);
        const subjectIds = new Set(claims.map(item => item.proposition?.subject?.id));
        const predicates = new Set(claims.map(item => item.proposition?.predicate));
        const objectIds = new Set(claims.map(item => item.proposition?.object?.id));
        if (!conflict || claims.length < 2
          || conflictFactIds.length !== claims.length
          || claimFactIds.some(id => !conflictFactIds.includes(id))
          || conflictFactIds.some(id => !claimFactIds.includes(id))
          || subjectIds.size !== 1 || !subjectIds.has(conflict.subjectNodeId)
          || predicates.size !== 1 || !predicates.has(conflict.predicate)
          || objectIds.size < 2
          || !conflictFactIds.every(id => plan.grounding.factIds.includes(id))
          || !Array.isArray(segment.factIds)
          || segment.factIds.length !== conflictFactIds.length
          || !segment.factIds.every(id => conflictFactIds.includes(id))) return null;
        const statements = [];
        for (const claim of claims) {
          if (claim.proposition?.factId !== claim.factId) return null;
          const item = await realizeProposition(claim.proposition, plan);
          if (!item?.text) return null;
          statements.push(item.text);
        }
        realizedConflicts.push({
          id: conflict.id,
          factIds: conflictFactIds,
          statements
        });
      }
      const factIds = [...new Set(realizedConflicts.flatMap(item => item.factIds))];
      return {
        text: "Есть противоречивые сведения: "
          + realizedConflicts.flatMap(item => item.statements).join(" "),
        generated: true,
        generationMethod: "gf-rgl-grounded-conflict-realization",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "conflicting",
          factIds,
          conflictIds: realizedConflicts.map(item => item.id)
        }
      };
    }
    // Follow the discourse ordering, but only for parts whose fact references
    // are present in the grounded plan. Never silently drop a segment.
    if (thought?.parts?.length && discourse?.segments?.length) {
      // Do not realize only the factual subset when the discourse plan also
      // contains hypotheses or conflicts that this surface path cannot yet
      // express. A partial utterance would silently change the epistemic claim.
      if (Array.isArray(discourse.epistemicSegments) && discourse.epistemicSegments.length) return null;
      const parts = new Map(thought.parts.map(part => [part.id, part]));
      const realized = [];
      for (const segment of discourse.segments) {
        const part = parts.get(segment.partId);
        if (!part || !part.factIds?.length
          || !part.factIds.every(id => plan.grounding?.factIds?.includes(id))
          || !segment.factIds?.every(id => part.factIds.includes(id))) return null;
        const item = await realizeProposition(part.proposition, plan);
        if (!item?.text) return null;
        realized.push(item.text);
      }
      const sourceTextOnly = thought.parts.every(part =>
        part.proposition?.kind === "source-text-proposition"
      );
      return {
        text: realized.join(" "),
        generated: !sourceTextOnly,
        generationMethod: sourceTextOnly
          ? "preloaded-source-text-preservation" : "gf-rgl-grounded-discourse-segments",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: sourceTextOnly ? "source-text-preserved" : "typed-syntax-realized",
          segmentCount: realized.length,
          factIds: [...new Set(thought.parts.flatMap(part => part.factIds))]
        }
      };
    }
    if (Array.isArray(plan.content?.propositions) && plan.content.propositions.length) {
      const realized = [];
      for (const proposition of plan.content.propositions) {
        const item = await realizeProposition(proposition, plan);
        if (!item?.text) return null;
        realized.push(item.text);
      }
      return {
        text: realized.join(" "),
        generated: true,
        generationMethod: "gf-rgl-typed-proposition-set",
        communicativePlan: plan,
        dialogueResolution,
        validation: {
          status: "typed-syntax-realized",
          propositionCount: realized.length,
          factIds: plan.content.propositions.map(item => item.factId).filter(Boolean)
        }
      };
    }
    if (plan.content?.category !== "interjection") return null;

    const morphology = root.morphologyEngine;
    const grammar = root.russianGrammar;
    const adapter = root.gfRglAdapter;
    if (!morphology || !grammar || !adapter) return null;
    const lexical = await morphology.getLexicalEntry(plan.content.lemma, "interjection");
    if (!lexical) return null;
    const forms = lexical.paradigm?.interjection?.forms || [lexical.lemma];
    const surface = forms.find(form => normalize(form) === normalize(plan.content.surface));
    if (!surface) return null;

    const interjection = grammar.mkInterj(surface);
    const utterance = interjection && adapter.construct("UttInterj", interjection);
    if (!utterance?.ok) return null;
    const realized = await root.syntaxGenerator?.realizeStructure?.(utterance.value);
    if (!realized) return null;
    const text = String(realized).trim();
    if (!text) return null;
    return {
      text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + "!",
      generated: true,
      generationMethod: "gf-rgl-communicative-content-selection",
      communicativePlan: plan,
      dialogueResolution
    };
  }

  root.utterancePlanner = Object.freeze({
    buildSentencePlan,
    realizeRelation,
    realizeMeaning,
    realizeConcept,
    realizeCommunicativePlan,
    realizeProposition,
    realizePropositionTree,
    realizeConceptComparison
  });
})();