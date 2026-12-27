/*
 * Построение и реализация typed propositions.
 * Поддерживает relation/negation/coordination/causal trees,
 * measurements, quantities, source-text and verbal propositions.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  function createUtterancePropositionRealizer({
    russianGrammar,syntaxGenerator,morphologyEngine,realizeConcept,fallbackNP,
    loadRelationSemantics,buildSentencePlan,realizeRelation,getFactRealizer
  }={}) {
    if(!russianGrammar||typeof russianGrammar.mkS!=="function"
      ||!syntaxGenerator||typeof syntaxGenerator.realizeStructure!=="function"
      ||!morphologyEngine||typeof morphologyEngine.realizeCountedNoun!=="function"
      ||typeof realizeConcept!=="function"||typeof fallbackNP!=="function"
      ||typeof loadRelationSemantics!=="function"||typeof buildSentencePlan!=="function"
      ||typeof realizeRelation!=="function"||typeof getFactRealizer!=="function") {
      throw new Error("Utterance proposition realizer dependencies are incomplete.");
    }
    async function loadRelationConfig() {
      return typeof loadRelationSemantics==="function" ? loadRelationSemantics() : null;
    }

      async function buildPropositionStructure(proposition, options = {}) {
        if (proposition?.kind !== "relation-proposition"
          || !proposition.predicate || !proposition.subject || !proposition.object) return null;
        const relationConfig = options.relationSemantics || await loadRelationConfig();
        const syntax = relationConfig?.relations?.[proposition.predicate]?.syntax;
        if (!syntax) return null;
        if (proposition.polarity === "negative" && syntax.kind !== "verb") return null;
        return buildSentencePlan({
          predicate: proposition.predicate,
          subject: proposition.subject,
          object: proposition.object,
          polarity: proposition.polarity || "positive",
          punctuation: "."
        }, relationConfig, { diagnostic: options.diagnostic });
      }
    
      async function buildPropositionTreeStructure(tree, options = {}) {
        const grammar = russianGrammar;
        if (!tree || !grammar) return null;
        if (tree.kind === "relation-proposition") {
          return buildPropositionStructure(tree, options);
        }
        if (tree.kind === "negation-proposition") {
          if (tree.child?.kind !== "relation-proposition") return null;
          return buildPropositionStructure({ ...tree.child, polarity: "negative" }, options);
        }
        if (tree.kind === "coordination-proposition") {
          if (!["and", "or"].includes(tree.operator)
            || !Array.isArray(tree.children) || tree.children.length < 2) return null;
          const structures = [];
          for (const child of tree.children) {
            const structure = await buildPropositionTreeStructure(child, options);
            if (!structure) return null;
            structures.push(structure);
          }
          return grammar.mkConjS(structures, tree.operator === "and" ? "и" : "или");
        }
        if (tree.kind === "causal-proposition") {
          if (tree.marker !== "потому что") return null;
          const cause = await buildPropositionTreeStructure(tree.cause, options);
          const effect = await buildPropositionTreeStructure(tree.effect, options);
          if (cause?.category !== "S" || effect?.category !== "S"
            || effect.clause?.predicate?.category !== "VP") return null;
          const causeClause = grammar.mkAdvCl("потому что", cause);
          if (!causeClause) return null;
          const effectVP = effect.clause.predicate;
          const modifiedVP = grammar.mkVP(effectVP.verb, effectVP.complements, {
            tense: effectVP.tense,
            mood: effectVP.mood,
            polarity: effectVP.polarity,
            adverbials: [...(effectVP.adverbials || []), causeClause],
            postModifiers: effectVP.postModifiers || []
          });
          const clause = modifiedVP && grammar.mkCl(effect.clause.subject, modifiedVP, {
            punctuation: "."
          });
          return clause ? grammar.mkS(clause) : null;
        }
        return null;
      }
    
      function applyEpistemicPolicy(structure, plan = null, proposition = null) {
        if (!structure || structure.category !== "S") return null;
        const policy = plan?.contextPolicy || {};
        const mustAttribute = policy.requiresAttribution === true
          || policy.mayPresentUserClaimsAsFact === false;
        const mustQualify = policy.requiresUncertaintyFraming === true
          || (policy.mayPresentAsFact === false
            && plan?.content?.kind !== "typed-social-response")
          || proposition?.epistemicStatus === "inferred";
        let sentence = structure;
        if (mustQualify) {
          const marker = proposition?.epistemicStatus === "inferred"
            ? "по расчёту"
            : plan?.grounding?.status === "conflicted"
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
        return sentence;
      }

      async function realizePropositionTreeDetailed(tree, plan = null) {
        const fail = (stage, reason, details = {}) => ({
          ok: false,
          diagnostic: {
            stage,
            reason,
            propositionTreeKind: tree?.kind || null,
            ...details
          }
        });
        if (!tree || typeof tree !== "object") {
          return fail("proposition-tree", "missing-or-invalid-proposition-tree");
        }
        const structureDiagnostic = {};
        let structure = null;
        try {
          structure = await buildPropositionTreeStructure(tree, { diagnostic: structureDiagnostic });
        } catch (error) {
          return fail("proposition-structure", "structure-builder-threw", {
            error: String(error?.message || error)
          });
        }
        if (!structure) {
          const locateFailure = async node => {
            if (!node || typeof node !== "object") return null;
            if (node.kind === "relation-proposition") {
              const config = await loadRelationConfig();
              const syntax = config?.relations?.[node.predicate]?.syntax;
              if (!syntax) return {
                predicate: node.predicate || null,
                reason: "relation-syntax-not-configured"
              };
              return {
                predicate: node.predicate,
                reason: "relation-sentence-plan-unavailable",
                syntaxKind: syntax.kind,
                subjectId: node.subject?.id || null,
                objectId: node.object?.id || null
              };
            }
            if (node.kind === "negation-proposition") {
              return locateFailure(node.child) || { reason: "unsupported-negation-proposition" };
            }
            if (node.kind === "causal-proposition") {
              return await locateFailure(node.cause) || await locateFailure(node.effect)
                || { reason: "causal-structure-construction-failed" };
            }
            if (Array.isArray(node.children)) {
              for (const child of node.children) {
                const detail = await locateFailure(child);
                if (detail) return detail;
              }
            }
            return { reason: "unsupported-proposition-tree-construction" };
          };
          return fail(structureDiagnostic.stage || "proposition-structure",
            structureDiagnostic.reason || "typed-structure-not-built", {
              failure: Object.keys(structureDiagnostic).length
                ? structureDiagnostic : await locateFailure(tree)
            });
        }
        let realized = null;
        try {
          realized = await syntaxGenerator?.realizeStructure?.(structure);
        } catch (error) {
          return fail("gf-rgl-realization", "syntax-generator-threw", {
            error: String(error?.message || error)
          });
        }
        const text = String(realized || "").trim();
        if (!text) return fail("gf-rgl-realization", "syntax-generator-returned-empty-text");

        const factIds = [];
        const collect = node => {
          if (!node || typeof node !== "object") return;
          if (node.kind === "relation-proposition" && node.factId) factIds.push(node.factId);
          if (node.kind === "causal-proposition" && node.relationFactId) factIds.push(node.relationFactId);
          if (node.kind === "negation-proposition") collect(node.child);
          if (Array.isArray(node.children)) node.children.forEach(collect);
          if (node.kind === "causal-proposition") {
            collect(node.cause);
            collect(node.effect);
          }
        };
        collect(tree);
        return {
          ok: true,
          realization: {
            text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + ".",
            generated: true,
            generationMethod: "gf-rgl-typed-complex-proposition",
            communicativePlan: plan,
            validation: {
              status: "typed-syntax-realized",
              propositionTreeKind: tree.kind,
              factIds: [...new Set(factIds)]
            }
          }
        };
      }

      async function realizePropositionTree(tree, plan = null) {
        const result = await realizePropositionTreeDetailed(tree, plan);
        return result.ok ? result.realization : null;
      }
    
      async function buildTypedVerbPhrase(spec, path = "root") {
        if (!spec?.verb?.lemma) return { ok: false, stage: "verb-lookup", reason: "nested-verb-spec-missing", path };
        const verb = await grammar.getVerb(spec.verb.lemma);
        if (!verb) return { ok: false, stage: "verb-lookup", reason: "verb-not-found-in-grammar", path, lemma: spec.verb.lemma };
        const frames = Array.isArray(verb.complements) ? verb.complements : [];
        const supplied = Array.isArray(spec.complements) ? spec.complements
          : spec.object ? [spec.object] : [];
        if (frames.length !== supplied.length || frames.length > 2) {
          return { ok: false, stage: "valency", reason: "complement-frame-mismatch", path,
            frameCount: frames.length, suppliedCount: supplied.length,
            frames: frames.map(frame => ({ category: frame.category || "NP", role: frame.role || null })) };
        }
        const realizedComplements = [];
        for (let index = 0; index < frames.length; index += 1) {
          const frame = frames[index], item = supplied[index];
          if (!item) return { ok: false, stage: "complement-validation", reason: "required-complement-missing", path, index };
          if (item.role && frame.role && item.role !== frame.role) {
            return { ok: false, stage: "complement-validation", reason: "complement-role-mismatch", path, index, suppliedRole: item.role, expectedRole: frame.role };
          }
          if (frame.category === "VP") {
            const nestedSpec = item.proposition || item.value?.proposition || item.value;
            const nested = await buildTypedVerbPhrase(nestedSpec, path + ".complements[" + index + "]");
            if (!nested.ok) return nested;
            realizedComplements.push(nested.vp);
            continue;
          }
          if (frame.category !== "NP" && frame.category != null) {
            return { ok: false, stage: "complement-validation", reason: "unsupported-complement-category", path, index, category: frame.category };
          }
          const raw = Object.prototype.hasOwnProperty.call(item, "value") ? item.value : item;
          const value = typeof raw === "string" ? { name: raw } : raw;
          const grammaticalCase = frame.case || "accusative";
          root.__lastConceptRealizationTrace = null;
          const np = await realizeConcept(value, grammaticalCase);
          const trace = root.__lastConceptRealizationTrace || null;
          if (!np) return { ok: false, stage: "complement-realization", reason: "complement-concept-not-realized", path, index, role: frame.role || null, grammaticalCase, value, conceptTrace: trace };
          realizedComplements.push(np);
          root.__lastTypedComplementRealizations.push({ path, category: "NP", input: value, grammaticalCase, realization: trace });
        }
        const features = spec.features || {};
        const vp = grammar.mkVP(verb, realizedComplements, {
          tense: features.tense || "present",
          mood: features.mood || "indicative",
          polarity: features.polarity || "positive",
          adverbials: spec.adverbials || []
        });
        if (!vp) return { ok: false, stage: "sentence-structure", reason: "typed-vp-construction-failed", path, lemma: spec.verb.lemma };
        return { ok: true, vp, verb, frames };
      }

      async function realizeProposition(proposition, plan = null) {
        // Source text is evidence/quotation material, not ordinary proposition
        // realization. Explicit quotation must use its separate response route.
        if (proposition?.kind === "attribute-proposition") {
          if (typeof proposition.label !== "string" || !proposition.label.trim()
            || typeof proposition.value !== "string" || !proposition.value.trim()
            || typeof proposition.factId !== "string" || !proposition.factId) return null;
          const label = fallbackNP(proposition.label, "nominative", {
            person: 3, number: "singular", gender: "masculine"
          });
          const value = fallbackNP(proposition.value, "nominative", {
            person: 3, number: "singular", gender: "masculine"
          });
          if (!label || !value) return null;
          const clause = russianGrammar.mkCl(label, russianGrammar.mkComp(value, {
            copula: "dash"
          }), { punctuation: "." });
          const structure = clause && russianGrammar.mkS(clause);
          const responseStructure = applyEpistemicPolicy(structure, plan, proposition);
          if (!responseStructure) return null;
          const realized = String(await syntaxGenerator.realizeStructure(responseStructure) || "").trim();
          if (!realized) return null;
          return {
            text: realized.charAt(0).toLocaleUpperCase("ru")
              + realized.slice(1).replace(/[.!?]+$/u, "") + ".",
            generated: true,
            generationMethod: "gf-rgl-typed-attribute-proposition",
            communicativePlan: plan,
            validation: {
              status: "typed-syntax-realized",
              propositionKind: proposition.kind,
              label: proposition.label,
              factId: proposition.factId
            }
          };
        }
        if (proposition?.kind === "measurement-proposition") {
          if (typeof proposition.label !== "string" || !proposition.label.trim()
            || !Number.isFinite(proposition.value)
            || typeof proposition.factId !== "string" || !proposition.factId) return null;
          const grammar = russianGrammar;
          const syntax = syntaxGenerator;
          if (!grammar || !syntax) return null;
          const subject = fallbackNP(proposition.label, "nominative", {
            person: 3, number: "singular", gender: "masculine"
          });
          const formattedValue = new Intl.NumberFormat("ru-RU", {
            maximumFractionDigits: 3
          }).format(proposition.value);
          const valueText = formattedValue + (proposition.unit ? " " + proposition.unit : "");
          const complement = fallbackNP(valueText, "nominative", {
            person: 3, number: "singular", gender: "masculine"
          });
          if (!subject || !complement) return null;
          const clause = grammar.mkCl(subject, grammar.mkComp(complement, { copula: "dash" }), {
            punctuation: "."
          });
          const structure = clause && grammar.mkS(clause);
          const responseStructure = applyEpistemicPolicy(structure, plan, proposition);
          if (!responseStructure) return null;
          const realized = String(await syntax.realizeStructure(responseStructure) || "").trim();
          if (!realized) return null;
          const surface = realized.charAt(0).toLocaleUpperCase("ru")
            + realized.slice(1).replace(/[.!?]+$/u, "") + ".";
          const text = surface;
          return {
            text,
            generated: true,
            generationMethod: "gf-rgl-typed-measurement-proposition",
            communicativePlan: plan,
            validation: {
              status: "typed-syntax-realized",
              propositionKind: proposition.kind,
              label: proposition.label,
              value: proposition.value,
              unit: proposition.unit || "",
              factId: proposition.factId
            }
          };
        }
        if (proposition?.kind === "quantity-proposition") {
          if (typeof proposition.lemma !== "string" || !proposition.lemma.trim()
            || !Number.isSafeInteger(proposition.value) || proposition.value < 0
            || typeof proposition.factId !== "string" || !proposition.factId) return null;
          const countedPhrase = await morphologyEngine?.realizeCountedNoun?.(
            proposition.lemma,
            proposition.value,
            proposition.adjective ? { adjective: proposition.adjective } : {}
          );
          if (!countedPhrase) return null;
          return {
            text: countedPhrase.charAt(0).toLocaleUpperCase("ru") + countedPhrase.slice(1) + ".",
            generated: true,
            generationMethod: "gf-rgl-typed-quantity-proposition",
            communicativePlan: plan,
            validation: {
              status: "typed-syntax-realized",
              propositionKind: proposition.kind,
              lemma: proposition.lemma,
              value: proposition.value,
              factId: proposition.factId
            }
          };
        }
        if (proposition?.kind === "relation-proposition") {
          if (!proposition.predicate || !proposition.subject || !proposition.object) return null;
          const relationConfig = await loadRelationConfig();
          const syntax = relationConfig?.relations?.[proposition.predicate]?.syntax;
          if (!syntax || (proposition.polarity === "negative" && syntax.kind !== "verb")) return null;
          const text = await realizeRelation({
            predicate: proposition.predicate,
            subject: proposition.subject,
            object: proposition.object,
            polarity: proposition.polarity || "positive",
            punctuation: "."
          }, { relationSemantics: relationConfig });
          if (!text) return null;
          return {
            text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + ".",
            generated: true,
            generationMethod: "gf-rgl-typed-relation-proposition",
            communicativePlan: plan,
            dialogueResolution: plan?.context?.dialogue || null,
            validation: {
              status: "typed-syntax-realized",
              propositionKind: proposition.kind,
              predicate: proposition.predicate,
              factId: proposition.factId || null
            }
          };
        }

        if (proposition?.kind === "interrogative-proposition") {
          if (!russianGrammar || !syntaxGenerator) return null;
          const questionWord = String(proposition.questionWord || "что");
          const focusAdverb = proposition.focusAdverb ? russianGrammar.mkAdv(proposition.focusAdverb) : null;
          let utterance = null;
          let questionCategory = null;
          if (proposition.questionType === "interrogative-adverb") {
            let interrogative = russianGrammar.mkIAdv(questionWord);
            if (interrogative && focusAdverb) {
              interrogative = russianGrammar.mkAdvIAdv(interrogative, focusAdverb);
            }
            utterance = interrogative && russianGrammar.mkUttIAdv(interrogative);
            questionCategory = "IAdv";
          } else {
            const grammaticalCase = proposition.grammaticalCase || "nominative";
            let interrogative = russianGrammar.mkIP(questionWord === "кто" ? "кто" : "что", {
              grammaticalCase
            });
            if (interrogative && focusAdverb) {
              interrogative = russianGrammar.mkAdvIP(interrogative, focusAdverb);
            }
            utterance = interrogative && russianGrammar.mkUttIP(interrogative);
            questionCategory = "IP";
          }
          if (!utterance) return null;
          const realized = String(await syntaxGenerator.realizeStructure(utterance) || "").trim();
          if (!realized) return null;
          const body = realized.replace(/[.!?]+$/u, "");
          return {
            text: body.charAt(0).toLocaleUpperCase("ru") + body.slice(1) + "?",
            generated: true,
            generationMethod: "gf-rgl-role-aware-interrogative",
            communicativePlan: plan,
            validation: {
              status: "typed-syntax-realized",
              propositionKind: proposition.kind,
              questionCategory,
              questionWord,
              grammaticalCase: proposition.grammaticalCase || null,
              missingArgument: proposition.missingArgument || null,
              predicateLemma: proposition.predicateLemma || null,
              focusAdverb: proposition.focusAdverb || null,
              clarificationStrategy: proposition.clarificationStrategy || null,
              sourceMessageId: proposition.sourceMessageId || null
            }
          };
        }
        if (proposition?.kind !== "verbal-proposition") {
          root.__lastPropositionRealizationDiagnostic = {
            stage: "proposition-kind",
            reason: "unsupported-proposition-kind",
            propositionKind: proposition?.kind || null
          };
          return null;
        }
        const fail = (stage, reason, details = {}) => {
          root.__lastPropositionRealizationDiagnostic = {
            stage, reason, propositionKind: proposition.kind,
            predicate: proposition.verb?.lemma || null,
            ...details
          };
          console.warn("[Knowcraft proposition-realization] failed", root.__lastPropositionRealizationDiagnostic);
          return null;
        };
        root.__lastPropositionRealizationDiagnostic = {
          stage: "verbal-proposition",
          status: "started",
          predicate: proposition.verb?.lemma || null
        };
        const grammar = russianGrammar;
        const syntax = syntaxGenerator;
        if (proposition.infinitiveComplement) {
          if (!grammar || !syntax) return null;
          // Resolve lazily because the planner is initialized before every
          // knowledge service has necessarily finished attaching its realizer.
          const factRealizer = getFactRealizer?.() || null;
          const mainVerb = await grammar.getVerb(proposition.verb?.lemma);
          const recipientFrame = mainVerb?.complements?.find(frame => frame.role === "recipient")
            || { case: "dative", role: "recipient" };
          const suppliedRecipient = proposition.complements?.find(item => item.role === "recipient");
          const recipientValue = suppliedRecipient?.value || suppliedRecipient;
          const recipient = recipientValue
            ? await realizeConcept(recipientValue, recipientFrame.case || "dative") : null;
          const actionPhrase = await factRealizer?.realizeAction?.(
            proposition.infinitiveComplement
          );
          const actionAdverb = actionPhrase ? grammar.mkAdv(actionPhrase) : null;
          if (!mainVerb || !recipient || !actionAdverb) return null;
          const subject = await realizeConcept(
            proposition.subject, proposition.subject.grammaticalCase || "nominative"
          );
          const vp = grammar.mkVP(mainVerb, [recipient], {
            tense: "present",
            mood: "indicative",
            polarity: "positive",
            adverbials: [actionAdverb]
          });
          const clause = subject && vp && grammar.mkCl(subject, vp, {
            punctuation: proposition.punctuation || "."
          });
          const structure = clause && grammar.mkS(clause);
          const responseStructure = applyEpistemicPolicy(structure, plan, proposition);
          if (!responseStructure) return fail("sentence-structure", "sentence-or-epistemic-policy-structure-not-built", { subjectBuilt: Boolean(subject), vpBuilt: Boolean(vp), clauseBuilt: Boolean(clause), structureBuilt: Boolean(structure), complementCount: complements.length });
          const realized = String(await syntax.realizeStructure(responseStructure) || "").trim();
          if (!realized) return null;
          return {
            text: realized.charAt(0).toLocaleUpperCase("ru") + realized.slice(1).replace(/[.!?]+$/u, "") + ".",
            generated: true,
            generationMethod: "gf-rgl-typed-action-proposition",
            communicativePlan: plan,
            validation: {
              status: "typed-syntax-realized",
              propositionKind: proposition.kind,
              predicate: proposition.verb.lemma,
              infinitive: proposition.infinitiveComplement.verb.lemma,
              factId: proposition.factId || null
            }
          };
        }
        if (!grammar || !syntax || !proposition.verb?.lemma || !proposition.subject) return fail("dependencies", "missing-grammar-syntax-verb-or-subject", { grammarAvailable: Boolean(grammar), syntaxAvailable: Boolean(syntax), hasVerb: Boolean(proposition.verb?.lemma), hasSubject: Boolean(proposition.subject) });
    
        root.__lastTypedComplementRealizations = [];
        const builtPhrase = await buildTypedVerbPhrase({
          verb: proposition.verb,
          complements: suppliedComplements,
          object: proposition.object,
          features: proposition.features,
          adverbials: proposition.adverbials
        });
        if (!builtPhrase.ok) return fail(builtPhrase.stage, builtPhrase.reason, builtPhrase);
        const verb = builtPhrase.verb;
        const frames = builtPhrase.frames;
        const subjectAgreement = proposition.subject.agreement || {};
        const subject = await realizeConcept(
          proposition.subject,
          proposition.subject.grammaticalCase || "nominative"
        );
        if (!subject) return fail("subject-realization", "subject-concept-not-realized", { subject: proposition.subject });
        const complements = builtPhrase.vp.complements || [];
        const features = proposition.features || {};
        const vp = grammar.mkVP(verb, complements, {
          tense: features.tense || "present",
          mood: features.mood || "indicative",
          polarity: features.polarity || "positive",
          adverbials: proposition.adverbials || []
        });
        const clause = vp && grammar.mkCl(subject, vp, {
          punctuation: proposition.punctuation || "."
        });
        const structure = clause && grammar.mkS(clause);
        const responseStructure = applyEpistemicPolicy(structure, plan, proposition);
        if (!responseStructure) return null;
        const describeVP = value => {
          const lexical = value?.verb?.category === "V" ? value.verb : value?.verb?.verb;
          return value?.category === "VP" ? {
            category: value.category,
            verbCategory: value.verb?.category || null,
            lexicalLemma: lexical?.lemma || null,
            lexicalAspect: lexical?.aspect || null,
            lexicalFeatures: lexical?.features || null,
            features: value.features || null,
            copularComplement: Boolean(value.copularComplement),
            copula: value.copula || null,
            complements: (value.complements || []).map(item => ({
              category: item?.category || null,
              lemma: item?.lemma || item?.head?.lemma || null,
              grammaticalCase: item?.grammaticalCase || item?.case || null
            }))
          } : null;
        };
        const vpDiagnostics = {
          built: describeVP(vp),
          clause: describeVP(clause?.predicate),
          response: describeVP(responseStructure?.clause?.predicate || responseStructure?.predicate)
        };
        root.__lastTypedVPRealization = null;
        let realized = null;
        try {
          realized = await syntax.realizeStructure(responseStructure);
        } catch (error) {
          return fail("gf-rgl-realization", "syntax-generator-threw", { error: String(error?.message || error), syntaxInput: vpDiagnostics });
        }
        const typedVPRealization = root.__lastTypedVPRealization || null;
        const text = String(realized || "").trim();
        if (!text) return fail("gf-rgl-realization", "syntax-generator-returned-empty-text", { syntaxInput: vpDiagnostics, vpRealization: typedVPRealization, complementRealizations: root.__lastTypedComplementRealizations || [] });
    
        root.__lastPropositionRealizationDiagnostic = {
          stage: "complete", status: "success", propositionKind: proposition.kind,
          predicate: proposition.verb.lemma, complementCount: complements.length,
          generationMethod: "gf-rgl-typed-verbal-proposition"
        };
        return {
          text: text.charAt(0).toLocaleUpperCase("ru") + text.slice(1).replace(/[.!?]+$/u, "") + ".",
          generated: true,
          generationMethod: "gf-rgl-typed-verbal-proposition",
          communicativePlan: plan,
          validation: {
            status: "typed-syntax-realized",
            propositionKind: proposition.kind,
            predicate: proposition.verb.lemma,
            tense: features.tense || "present",
            polarity: features.polarity || "positive",
            complementCount: complements.length,
            complementRoles: frames.map(frame => frame.role || null),
            valencyFrames: frames.map(frame => ({
              role: frame.role || null,
              case: frame.case || null,
              category: frame.category || "NP",
              preposition: frame.preposition || null
            })),
            suppliedComplements: suppliedComplements.map(item => ({
              role: item?.role || null,
              value: item?.value?.name || item?.name || null,
              grammaticalCase: item?.value?.grammaticalCase || item?.grammaticalCase || null
            })),
            verbAspect: proposition.verb.aspect || null,
            subject: proposition.subject.name || null,
            subjectAgreement,
            syntaxInput: vpDiagnostics,
            vpRealization: typedVPRealization,
            complementRealizations: root.__lastTypedComplementRealizations || []
          }
        };
      }
    

    return Object.freeze({buildPropositionStructure,buildPropositionTreeStructure,realizePropositionTree,realizePropositionTreeDetailed,realizeProposition});
  }
  root.UtterancePropositionRealizer=Object.freeze({create:createUtterancePropositionRealizer});
})();
