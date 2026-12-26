/*
 * Реализация полного communicative plan в поверхностную реплику.
 * Проверяет grounding, proposition lineage, discourse segments,
 * epistemic limits и затем использует proposition/syntax realizers.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createUtteranceCommunicativeRealizer({morphologyEngine,russianGrammar,gfRglAdapter,syntaxGenerator,normalize,realizeProposition,realizePropositionTree,buildPropositionStructure,buildPropositionTreeStructure}={}) {
    if(!morphologyEngine||typeof morphologyEngine.getLexicalEntry!=="function"
      ||!russianGrammar||typeof russianGrammar.mkInterj!=="function"
      ||!gfRglAdapter||typeof gfRglAdapter.construct!=="function"
      ||!syntaxGenerator||typeof syntaxGenerator.realizeStructure!=="function"
      ||typeof normalize!=="function"||typeof realizeProposition!=="function"
      ||typeof realizePropositionTree!=="function"
      ||typeof buildPropositionStructure!=="function"
      ||typeof buildPropositionTreeStructure!=="function") throw new Error("Utterance communicative realizer dependencies are incomplete.");

      function hasEpistemicSurfacePolicy(plan) {
        const policy = plan?.contextPolicy || {};
        return policy.requiresAttribution === true
          || policy.requiresUncertaintyFraming === true
          || policy.mayPresentAsFact === false
          || policy.mayPresentUserClaimsAsFact === false;
      }

      async function realizeStructureWithPolicy(structure, plan, metadata = {}) {
        if (!structure || structure.category !== "S") return null;
        const policy = plan?.contextPolicy || {};
        const mustAttribute = policy.requiresAttribution === true
          || policy.mayPresentUserClaimsAsFact === false;
        const mustQualify = policy.requiresUncertaintyFraming === true
          || (policy.mayPresentAsFact === false
            && plan?.content?.kind !== "typed-social-response");
        let sentence = structure;
        // These are grammatical sentence adjuncts, not text prefixes. The
        // Russian grammar owns their placement and punctuation.
        if (mustQualify) {
          const marker = plan?.grounding?.status === "conflicted"
            ? "по имеющимся сведениям" : "возможно";
          const adverb = russianGrammar.mkAdv(marker);
          sentence = adverb && russianGrammar.mkAdvS(adverb, sentence, { extended: true });
          if (!sentence) return null;
        }
        if (mustAttribute) {
          const adverb = russianGrammar.mkAdv("по словам пользователя");
          sentence = adverb && russianGrammar.mkAdvS(adverb, sentence, { extended: true });
          if (!sentence) return null;
        }
        const realized = String(await syntaxGenerator.realizeStructure(sentence) || "").trim();
        if (!realized) return null;
        return {
          text: realized.charAt(0).toLocaleUpperCase("ru") + realized.slice(1),
          generated: true,
          generationMethod: "gf-rgl-typed-epistemic-sentence",
          communicativePlan: plan,
          validation: {
            status: "typed-syntax-realized",
            factIds: Array.isArray(metadata.factIds) ? metadata.factIds : [],
            epistemicPolicy: {
              requiresAttribution: mustAttribute,
              requiresUncertaintyFraming: mustQualify,
              mayPresentAsFact: policy.mayPresentAsFact !== false,
              mayPresentUserClaimsAsFact: policy.mayPresentUserClaimsAsFact !== false
            }
          }
        };
      }

      async function realizePropositionWithPolicy(proposition, plan) {
        if (!hasEpistemicSurfacePolicy(plan)
          || ["verbal-proposition", "attribute-proposition", "measurement-proposition"]
            .includes(proposition?.kind)) {
          return realizeProposition(proposition, plan);
        }
        const structure = await buildPropositionStructure(proposition);
        return realizeStructureWithPolicy(structure, plan, {
          factIds: proposition?.factId ? [proposition.factId] : []
        });
      }

      async function realizePropositionTreeWithPolicy(tree, plan) {
        if (!hasEpistemicSurfacePolicy(plan)) return realizePropositionTree(tree, plan);
        const structure = await buildPropositionTreeStructure(tree);
        return realizeStructureWithPolicy(structure, plan, {
          factIds: collectTreeFactIds(tree)
        });
      }

      function collectTreeFactIds(tree, result = []) {
        if (!tree || typeof tree !== "object") return result;
        if (typeof tree.factId === "string" && tree.factId) result.push(tree.factId);
        if (tree.child) collectTreeFactIds(tree.child, result);
        if (tree.cause) collectTreeFactIds(tree.cause, result);
        if (tree.effect) collectTreeFactIds(tree.effect, result);
        if (Array.isArray(tree.children)) {
          for (const child of tree.children) collectTreeFactIds(child, result);
        }
        return [...new Set(result)];
      }

      async function realizeCommunicativePlan(plan) {
        if (plan?.schema !== "knowcraft.communicative-content-plan") return null;
        const dialogueResolution = plan.context?.dialogue || null;
        if (plan.content?.propositionTree?.kind) {
          const realized = await realizePropositionTreeWithPolicy(plan.content.propositionTree, plan);
          return realized ? { ...realized, dialogueResolution } : null;
        }
        if (plan.content?.proposition?.kind) {
          const realized = await realizePropositionWithPolicy(plan.content.proposition, plan);
          return realized ? { ...realized, dialogueResolution } : null;
        }
        const thought = plan.content?.thought;
        const discourse = plan.content?.discoursePlan;
        const inferences = Array.isArray(thought?.inferences) ? thought.inferences : [];
        const epistemicSegments = Array.isArray(discourse?.epistemicSegments)
          ? discourse.epistemicSegments : [];
        if (thought?.parts?.length > 0
          && discourse?.segments?.length === thought.parts.length
          && inferences.length > 0
          && epistemicSegments.length === inferences.length
          && epistemicSegments.every(segment => segment.kind === "hypothesis")
          && inferences.every(item => item.status === "hypothesis")
          && plan.grounding?.status === "hypothesis-grounded"
          && plan.contextPolicy?.mayPresentAsFact === false
          && plan.contextPolicy?.requiresUncertaintyFraming === true) {
          const parts = new Map(thought.parts.map(part => [part.id, part]));
          const orderedSegments = [
            ...discourse.segments.map(segment => ({ ...segment, segmentType: "fact" })),
            ...epistemicSegments.map(segment => ({ ...segment, segmentType: "hypothesis" }))
          ].sort((left, right) => left.order - right.order);
          const expectedFactIds = [...new Set(thought.parts.flatMap(part =>
            Array.isArray(part.factIds) ? part.factIds : []
          ))];
          if (!expectedFactIds.length
            || !expectedFactIds.every(id => plan.grounding.factIds.includes(id))
            || orderedSegments.length !== thought.parts.length + inferences.length) return null;
          const realizedSegments = [];
          const realizedPartIds = new Set();
          const realizedInferenceIds = [];
          const realizedDerivedFactIds = [];
          for (const segment of orderedSegments) {
            if (segment.segmentType === "fact") {
              const part = parts.get(segment.partId);
              if (!part || realizedPartIds.has(part.id) || !part.factIds?.length
                || !part.factIds.every(id => plan.grounding.factIds.includes(id))
                || !Array.isArray(segment.factIds)
                || !segment.factIds.length
                || !segment.factIds.every(id => part.factIds.includes(id))) return null;
              const item = await realizePropositionWithPolicy(part.proposition, plan);
              if (!item?.text) return null;
              realizedPartIds.add(part.id);
              realizedSegments.push(item.text);
              continue;
            }
            const inference = inferences.find(item => item.id === segment.inferenceId);
            const basisFactIds = [...new Set(inference?.basisFactIds || [])];
            if (!inference || realizedInferenceIds.includes(inference.id)
              || inference.status !== "hypothesis"
              || !inference.proposition
              || inference.proposition.factId !== inference.derivedFactId
              || !inference.derivedFactId
              || plan.grounding.factIds.includes(inference.derivedFactId)
              || !basisFactIds.length
              || !basisFactIds.every(id => plan.grounding.factIds.includes(id))
              || !Array.isArray(segment.factIds)
              || segment.factIds.length !== basisFactIds.length
              || !segment.factIds.every(id => basisFactIds.includes(id))) return null;
            const item = await realizePropositionWithPolicy(inference.proposition, plan);
            if (!item?.text) return null;
            realizedSegments.push(item.text);
            realizedInferenceIds.push(inference.id);
            realizedDerivedFactIds.push(inference.derivedFactId);
          }
          if (realizedPartIds.size !== thought.parts.length
            || realizedInferenceIds.length !== inferences.length
            || new Set(realizedInferenceIds).size !== inferences.length) return null;
          const verificationQuestion = (discourse?.followUpSegments || [])
            .find(item => item.kind === "verification-question"
              && typeof item.text === "string" && item.text.trim())?.text || null;
          const verificationPrompt = verificationQuestion
            ? " Для проверки нужно уточнить: " + verificationQuestion : "";
          return {
            text: realizedSegments.join(" ") + verificationPrompt,
            generated: true,
            generationMethod: "gf-rgl-mixed-grounded-hypothesis-realization",
            communicativePlan: plan,
            dialogueResolution,
            validation: {
              status: "hypothesis",
              factIds: expectedFactIds,
              inferenceIds: realizedInferenceIds,
              derivedFactIds: realizedDerivedFactIds,
              verificationQuestion
            }
          };
        }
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
            const item = await realizePropositionWithPolicy(inference.proposition, plan);
            if (!item?.text) return null;
            realizedHypotheses.push({
              id: inference.id,
              text: item.text,
              basisFactIds,
              derivedFactId: inference.derivedFactId
            });
          }
          const statements = realizedHypotheses.map(item => item.text);
          const factIds = [...new Set(realizedHypotheses.flatMap(item => item.basisFactIds))];
          const verificationQuestion = (discourse?.followUpSegments || [])
            .find(item => item.kind === "verification-question"
              && typeof item.text === "string" && item.text.trim())?.text || null;
          const verificationPrompt = verificationQuestion
            ? " Для проверки нужно уточнить: " + verificationQuestion : "";
          return {
            text: statements.join(" ") + verificationPrompt,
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
              const item = await realizePropositionWithPolicy(claim.proposition, plan);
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
            text: realizedConflicts.flatMap(item => item.statements).join(" "),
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
            const item = await realizePropositionWithPolicy(part.proposition, plan);
            if (!item?.text) return null;
            realized.push(item.text);
          }
          return {
            text: realized.join(" "),
            generated: true,
            generationMethod: "gf-rgl-grounded-discourse-segments",
            communicativePlan: plan,
            dialogueResolution,
            validation: {
              status: "typed-syntax-realized",
              segmentCount: realized.length,
              factIds: [...new Set(thought.parts.flatMap(part => part.factIds))]
            }
          };
        }
        if (Array.isArray(plan.content?.propositions) && plan.content.propositions.length) {
          const realized = [];
          for (const proposition of plan.content.propositions) {
            const item = await realizePropositionWithPolicy(proposition, plan);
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
    
        const morphology = morphologyEngine;
        const grammar = russianGrammar;
        const adapter = gfRglAdapter;
        if (!morphology || !grammar || !adapter) return null;
        const lexical = await morphology.getLexicalEntry(plan.content.lemma, "interjection");
        if (!lexical) return null;
        const forms = lexical.paradigm?.interjection?.forms || [lexical.lemma];
        const surface = forms.find(form => normalize(form) === normalize(plan.content.surface));
        if (!surface) return null;
    
        const interjection = grammar.mkInterj(surface);
        const utterance = interjection && adapter.construct("UttInterj", interjection);
        if (!utterance?.ok) return null;
        const realized = await syntaxGenerator?.realizeStructure?.(utterance.value);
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

    return Object.freeze({realizeCommunicativePlan});
  }
  root.UtteranceCommunicativeRealizer=Object.freeze({create:createUtteranceCommunicativeRealizer});
})();
