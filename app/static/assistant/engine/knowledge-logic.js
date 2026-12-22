(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  root.createKnowledgeLogic = function createKnowledgeLogic({
    selectFactsForQuestion,
    realizeRelation,
    loadVerifiedLogicalRules,
    reportDegraded,
    realizeGraphObject,
    matchRelationalRule
  }) {
      function parseQuestionLogic(question) {
        const source = String(question || "").replace(/[?!.;]+/gu, " ").replace(/\s+/gu, " ").trim();
        if (!source) return null;
        const tokens = source.match(/\(|\)|[а-яёa-z0-9_-]+|[^\s]/giu) || [];
        const operators = new Set(["и", "или", "либо", "не"]);
        const normalized = tokens.map(token => token.toLocaleLowerCase("ru").replace(/ё/g, "е"));
        const output = [];
        let depth = 0;
        let expectingOperand = true;
        for (let i = 0; i < tokens.length; i++) {
          const token = normalized[i];
          if (token === "(") {
            depth++;
            output.push({ type: "open" });
            expectingOperand = true;
            continue;
          }
          if (token === ")") {
            if (!depth || expectingOperand) return null;
            depth--;
            output.push({ type: "close" });
            expectingOperand = false;
            continue;
          }
          if (token === "не") {
            if (!expectingOperand) return null;
            output.push({ type: "not" });
            continue;
          }
          if (token === "и" || token === "или" || token === "либо") {
            if (expectingOperand) return null;
            output.push({ type: token === "и" ? "and" : "or" });
            expectingOperand = true;
            continue;
          }
          if (operators.has(token)) return null;
          output.push({ type: "word", value: tokens[i] });
          expectingOperand = false;
        }
        if (depth || expectingOperand) return null;
    
        const groups = [];
        let current = [];
        for (const token of output) {
          if (token.type === "open" || token.type === "close" || token.type === "and" || token.type === "or" || token.type === "not") {
            if (current.length) groups.push({ type: "atom", text: current.join(" ") });
            current = [];
            groups.push(token);
          } else {
            current.push(token.value);
          }
        }
        if (current.length) groups.push({ type: "atom", text: current.join(" ") });
    
        let position = 0;
        function parsePrimary() {
          const token = groups[position++];
          if (!token) throw new Error("missing-operand");
          if (token.type === "not") return { type: "not", child: parsePrimary() };
          if (token.type === "open") {
            const expression = parseOr();
            if (groups[position++]?.type !== "close") throw new Error("unclosed-group");
            return expression;
          }
          if (token.type !== "atom" || !token.text.trim()) throw new Error("invalid-atom");
          return { type: "atom", text: token.text.trim() };
        }
        function parseAnd() {
          let expression = parsePrimary();
          while (groups[position]?.type === "and") {
            position++;
            const right = parsePrimary();
            expression = { type: "and", children: [expression, right] };
          }
          return expression;
        }
        function parseOr() {
          let expression = parseAnd();
          while (groups[position]?.type === "or") {
            position++;
            const right = parseAnd();
            expression = { type: "or", children: [expression, right] };
          }
          return expression;
        }
        try {
          const expression = parseOr();
          return position === groups.length ? expression : null;
        } catch (_) {
          return null;
        }
      }
    
      function countLogicAtoms(expression) {
        if (!expression) return 0;
        if (expression.type === "atom") return 1;
        if (expression.type === "not") return countLogicAtoms(expression.child);
        return (expression.children || []).reduce((sum, child) => sum + countLogicAtoms(child), 0);
      }
    
      async function resolveQuestionLogic(expression, facts, relationRegistry, context) {
        if (!expression) return null;
        if (expression.type === "atom") {
          const selection = await selectFactsForQuestion(
            expression.text, facts, relationRegistry, context?.dialogueContext || ""
          );
          const selected = selection.facts || [];
          if (!selected.length) return { type: "atom", truth: "unknown", reason: "no-matching-verified-fact", claim: { text: expression.text } };
          if (selected.length === 1) {
            const fact = selected[0];
            return {
              type: "atom", fact_id: fact.id, truth: "true", reason: "matched-verified-graph-fact",
              evidence: {
                fact_id: fact.id, subject: fact.subject, predicate: fact.predicate,
                object: fact.object, value: fact.value, status: fact.status,
                confidence: fact.confidence, source: fact.source
              }
            };
          }
          return {
            type: "and", truth: "true", reason: "all-selected-facts-support-question-clause",
            relevant_children: selected.map((_, index) => index),
            children: selected.map(fact => ({
              type: "atom", fact_id: fact.id, truth: "true", reason: "matched-verified-graph-fact",
              evidence: {
                fact_id: fact.id, subject: fact.subject, predicate: fact.predicate,
                object: fact.object, value: fact.value, status: fact.status,
                confidence: fact.confidence, source: fact.source
              }
            }))
          };
        }
        if (expression.type === "not") {
          const child = await resolveQuestionLogic(expression.child, facts, relationRegistry, context);
          return { type: "not", truth: child.truth === "true" ? "false" : child.truth === "false" ? "true" : "unknown", child };
        }
        const children = [];
        for (const child of expression.children || []) {
          children.push(await resolveQuestionLogic(child, facts, relationRegistry, context));
        }
        const truths = children.map(child => child.truth || "unknown");
        const truth = expression.type === "and"
          ? (truths.includes("false") ? "false" : truths.every(value => value === "true") ? "true" : "unknown")
          : (truths.includes("true") ? "true" : truths.every(value => value === "false") ? "false" : "unknown");
        const relevant = expression.type === "and"
          ? (truth === "false" ? children.map((child, index) => child.truth === "false" ? index : -1).filter(index => index >= 0)
            : truth === "unknown" ? children.map((child, index) => child.truth === "unknown" ? index : -1).filter(index => index >= 0)
              : children.map((_, index) => index))
          : (truth === "true" ? children.map((child, index) => child.truth === "true" ? index : -1).filter(index => index >= 0)
            : truth === "unknown" ? children.map((child, index) => child.truth === "unknown" ? index : -1).filter(index => index >= 0)
              : children.map((_, index) => index));
        return { type: expression.type, truth, children, relevant_children: relevant };
      }
    
      function collectProofFactIds(node, output = []) {
        if (!node || typeof node !== "object") return [...new Set(output)];
        if (node.type === "atom") {
          const id = node.fact_id || node.evidence?.fact_id || null;
          if (id) output.push(id);
          return [...new Set(output)];
        }
        if (node.type === "not") return collectProofFactIds(node.child, output);
        for (const child of Array.isArray(node.children) ? node.children : []) {
          collectProofFactIds(child, output);
        }
        return [...new Set(output)];
      }
    
      async function retrieveFormulaCandidates(question) {
        if (typeof fetch !== "function") return [];
        try {
          const response = await fetch("/api/knowledge-graph/formulas/query", {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ query: String(question || ""), limit: 5 })
          });
          if (!response.ok) throw new Error("Logical formula retrieval failed: " + response.status);
          const payload = await response.json();
          return Array.isArray(payload.formulas) ? payload.formulas : [];
        } catch (error) {
          console.warn("[Knowcraft assistant] Logical formula retrieval unavailable:", error);
          reportDegraded(error, "logical-formula-retrieval");
          return [];
        }
      }
    
      const factReliabilityCache = new Map();
    
      function clearFactReliabilityCache() { factReliabilityCache.clear(); }

      async function loadFactReliability(factId) {
        if (!factId) return null;
        if (factReliabilityCache.has(factId)) return factReliabilityCache.get(factId);
        const request = fetch("/api/knowledge-graph/facts/" + encodeURIComponent(factId) + "/reliability", {
          credentials: "same-origin"
        }).then(async response => {
          if (!response.ok) throw new Error("Fact reliability unavailable: " + response.status);
          const payload = await response.json();
          return payload.assessment || null;
        }).catch(error => {
          console.warn("[Knowcraft assistant] Fact reliability unavailable:", error);
          return null;
        });
        factReliabilityCache.set(factId, request);
        return request;
      }
    
      async function realizeLogicAtom(node) {
        if (node?.type !== "atom") return null;
        const fact = node.evidence || {};
        if (node.fact_id && !fact.fact_id) return null;
    
        if (fact.subject && fact.predicate) {
          const subjectName = String(fact.subject.name || fact.subject.id || "Сущность");
          const firstPerson = fact.subject.id === "semantic:assistant"
            || fact.subject.metadata?.perspective === "first_person";
          let objectText = "";
          if (fact.object) {
            objectText = String(fact.object.metadata?.lemma || fact.object.name || fact.object.id || "");
          } else if (typeof fact.value === "string" || typeof fact.value === "number") {
            objectText = String(fact.value);
          } else if (typeof fact.value === "boolean") {
            objectText = fact.value ? "да" : "нет";
          } else if (fact.value && typeof fact.value === "object") {
            objectText = String(fact.value.label || fact.value.name || fact.value.value || "");
          }
          if (!objectText) return null;
          const realized = await realizeRelation(String(fact.predicate), subjectName, fact.object || objectText, firstPerson);
          if (!realized?.text) return null;
          const factId = fact.fact_id || node.fact_id;
          const assessment = await loadFactReliability(factId);
          const framedText = assessment
            ? (root.factRealizer?.frameEpistemicClaim?.(realized.text, assessment) || realized.text)
            : realized.text;
          return {
            text: framedText,
            reliability: assessment,
            factProvenance: [factId].filter(Boolean)
          };
        }
    
        const claim = node.claim;
        if (claim && typeof claim === "object") {
          const textValue = claim.text || claim.label || claim.description;
          if (typeof textValue === "string" && textValue.trim()) {
            return { text: textValue.trim(), factProvenance: [] };
          }
          const subject = claim.subject?.name || claim.subject || claim.entity;
          const predicate = claim.predicate || claim.relation;
          const object = claim.object?.name || claim.object || claim.value;
          if (subject && predicate && object != null) {
            const realized = await realizeRelation(String(predicate), String(subject), object, false);
            return realized?.text ? { text: realized.text, factProvenance: [] } : null;
          }
        }
        return null;
      }
    
      const appliedRuleAttempts = new Set();
    
      function collectRuleFactReferences(expression, output = []) {
        if (!expression || typeof expression !== "object") return output;
        if (expression.type === "atom" && typeof expression.fact_id === "string") {
          output.push(expression.fact_id);
        } else if (expression.type === "not") {
          collectRuleFactReferences(expression.child, output);
        } else if (Array.isArray(expression.children)) {
          expression.children.forEach(child => collectRuleFactReferences(child, output));
        }
        return [...new Set(output)];
      }
    
      function buildRuleConclusionExpression(conclusion) {
        if (!conclusion || typeof conclusion.subject_id !== "string"
          || typeof conclusion.predicate !== "string" || !Object.prototype.hasOwnProperty.call(conclusion, "value")) {
          return null;
        }
        const claim = { subject_id: conclusion.subject_id, predicate: conclusion.predicate };
        if (typeof conclusion.value !== "boolean") claim.value = conclusion.value;
        const atom = {
          type: "atom",
          claim,
          evidence: {
            status: "unknown",
            source: { type: "logical-rule-conclusion" },
            confidence: 0
          }
        };
        return conclusion.value === false ? { type: "not", child: atom } : atom;
      }
    
      async function applyVerifiedRulesToRetrievedFacts(retrieval) {
        const graph = retrieval?.graph;
        if (!graph || !Array.isArray(graph.facts) || !graph.facts.length) return [];
        let rules = [];
        try {
          rules = await loadVerifiedLogicalRules();
        } catch (error) {
          console.warn("[Knowcraft assistant] Verified logical rules unavailable:", error);
          reportDegraded(error, "verified-logical-rules-load");
          return [];
        }
        const currentFacts = graph.facts.filter(fact => fact.status === "verified");
        const currentIds = new Set(currentFacts.map(fact => fact.id));
        const derived = [];
        retrieval.hypotheses = Array.isArray(retrieval.hypotheses) ? retrieval.hypotheses : [];
        function buildRuleVerificationQuestion(rule) {
          if (typeof rule?.verification_question === "string" && rule.verification_question.trim()) {
            return rule.verification_question.trim().slice(0, 600);
          }
          const requirements = Array.isArray(rule?.verification_requirements)
            ? [...new Set(rule.verification_requirements.filter(item =>
              typeof item === "string" && item.trim()
            ).map(item => item.trim()))].slice(0, 2)
            : [];
          return requirements.length
            ? ("Чтобы проверить этот вывод, уточни, пожалуйста: "
              + requirements.join("; ") + ". Есть ли такие сведения?").slice(0, 600)
            : undefined;
        }
    
        function buildRuleVerificationRationale(rule, fallback) {
          return JSON.stringify({
            rationale: String(rule?.verification_rationale || fallback || "").slice(0, 300),
            requirements: Array.isArray(rule?.verification_requirements)
              ? [...new Set(rule.verification_requirements.filter(item =>
                typeof item === "string" && item.trim()
               ).map(item => item.trim().slice(0, 100)))].slice(0, 4)
              : []
          });
        }
    
        async function retainUnverifiedRuleHypothesis(result, rule, premiseIds, ruleFactId) {
          const fact = result?.fact;
          const independentPremiseIds = [...new Set(premiseIds || [])];
          if (fact?.status !== "unverified" || !fact.id || independentPremiseIds.length < 2) return;
          const value = fact.value && typeof fact.value === "object" ? fact.value : {};
          const subjectId = fact.subject_id || fact.subject?.id;
          const objectId = value.object_node_id || fact.object?.id;
          const subjectNode = (graph.nodes || []).find(node => node.id === subjectId);
          const objectNode = (graph.nodes || []).find(node => node.id === objectId);
          if (!subjectNode || !objectNode || !fact.predicate) return;
          const objectText = await realizeGraphObject(objectNode, graph);
          if (!objectText) return;
          const basisFactIds = [...new Set([...independentPremiseIds, ruleFactId])];
          if (!basisFactIds.length || !basisFactIds.every(id => currentIds.has(id) || id === ruleFactId)) return;
          const ruleText = value => typeof value === "string" && value.trim()
            ? value.trim().slice(0, 700) : null;
          const ruleList = value => Array.isArray(value)
            ? [...new Set(value.filter(item => typeof item === "string" && item.trim())
              .map(item => item.trim().slice(0, 300)))].slice(0, 6)
            : [];
          retrieval.hypotheses.push({
            subjectNodeId: subjectId,
            predicate: String(fact.predicate),
            objectNodeId: objectId,
            proposition: {
              kind: "relation-proposition",
              predicate: String(fact.predicate),
              subject: {
                id: subjectNode.id,
                name: subjectNode.id === "semantic:assistant"
                  || subjectNode.metadata?.perspective === "first_person"
                  ? "Я" : subjectNode.name || "Сущность",
                agreement: {
                  person: subjectNode.id === "semantic:assistant"
                    || subjectNode.metadata?.perspective === "first_person" ? 1 : 3,
                  number: "singular"
                },
                grammar: subjectNode.grammar || subjectNode.metadata?.grammar || {},
                number: subjectNode.number || subjectNode.metadata?.number
              },
              object: {
                id: objectNode.id,
                name: objectText,
                grammar: objectNode.grammar || objectNode.metadata?.grammar || {},
                agreement: objectNode.agreement || objectNode.metadata?.agreement || {},
                number: objectNode.number || objectNode.metadata?.number
              },
              polarity: fact.polarity || "positive",
              factId: fact.id
            },
            inferenceType: "verified-rule-with-unverified-conclusion",
            basisFactIds,
            ruleFactId,
            derivedFactId: fact.id,
            derivationId: result?.derivation_id || null,
            verificationPromptId: result?.verification_prompt_id || null,
            ruleFactVerified: true,
            ruleFactSource: {
              channel: "preloaded-knowledge",
              kind: "verified-rule",
              id: ruleFactId
            },
            mechanism: ruleText(rule.mechanism || rule.explanation),
            scope: ruleText(rule.scope),
            conditions: ruleList(rule.conditions),
            exceptions: ruleList(rule.exceptions),
            verificationQuestion: ruleText(rule.verification_question),
            verificationRequirements: ruleList(rule.verification_requirements),
            limitations: [
              "Вывод получен применением правила, но его заключение ещё не подтверждено отдельно.",
              ...ruleList(rule.limitations)
            ]
          });
        }
        for (const record of rules) {
          const rule = record?.rule;
          const ruleFactId = record?.id;
          if (!ruleFactId || !rule) continue;
          if (rule.pattern && Array.isArray(rule.pattern.premises) && rule.pattern.conclusion) {
            try {
              const matchResult = await matchRelationalRule({
                premises: rule.pattern.premises,
                conclusion: rule.pattern.conclusion
              }, 100);
              for (const match of (matchResult.matches || [])) {
                const premiseIds = match.premise_fact_ids || [];
                if (!premiseIds.length || !premiseIds.every(id => currentIds.has(id))) continue;
                const conclusion = match.conclusion;
                if (!conclusion || typeof conclusion.subject_id !== "string"
                  || typeof conclusion.predicate !== "string") continue;
                const value = conclusion.value;
                if (!value || typeof value !== "object"
                  || typeof value.object_node_id !== "string") continue;
                const objectNode = (graph.nodes || []).find(node => node.id === value.object_node_id);
                if (!objectNode) continue;
                const alreadyPresent = currentFacts.some(fact =>
                  fact.subject_id === conclusion.subject_id
                  && fact.predicate === conclusion.predicate
                  && JSON.stringify(fact.value) === JSON.stringify(value)
                );
                if (alreadyPresent) continue;
                const attemptKey = ruleFactId + ":" + premiseIds.join(",") + ":" + JSON.stringify(match.bindings);
                if (appliedRuleAttempts.has(attemptKey)) continue;
                appliedRuleAttempts.add(attemptKey);
                const response = await fetch("/api/knowledge-graph/derivations/relational", {
                  method: "POST", credentials: "same-origin",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    rule_fact_id: ruleFactId,
                    premise_fact_ids: premiseIds,
                    bindings: match.bindings,
                    source: {
                      type: "assistant-relational-rule-inference",
                      rule_id: rule.rule_id || null,
                      question_context: "current-graph-retrieval"
                    },
                    verification_question: buildRuleVerificationQuestion(rule),
                    verification_rationale: buildRuleVerificationRationale(
                      rule, "Проверка вывода, полученного сопоставлением отношений графа."
                    )
                  })
                });
                if (!response.ok) {
                  const detail = await response.json().catch(() => ({}));
                  if (response.status !== 409) console.warn(
                    "[Knowcraft assistant] Relational rule application rejected:",
                    detail.detail || response.status
                  );
                  continue;
                }
                const result = await response.json();
                if (result.fact?.status === "unverified") {
                  await retainUnverifiedRuleHypothesis(result, rule, premiseIds, ruleFactId);
                }
                if (result.fact?.status === "verified") {
                  const graphFact = { ...result.fact, object: objectNode };
                  derived.push(graphFact);
                  currentFacts.push(graphFact);
                  currentIds.add(result.fact.id);
                }
              }
            } catch (error) {
              console.warn("[Knowcraft assistant] Relational rule application failed:", error);
          reportDegraded(error, "relational-rule-application");
            }
            continue;
          }
          if (!rule.expression || !rule.conclusion) continue;
          const premiseIds = collectRuleFactReferences(rule.expression);
          if (!premiseIds.length || !premiseIds.every(id => currentIds.has(id))) continue;
          const conclusion = rule.conclusion;
          if (!conclusion.value || typeof conclusion.value !== "object"
            || typeof conclusion.value.object_node_id !== "string"
            || !(graph.nodes || []).some(node => node.id === conclusion.value.object_node_id)) continue;
          const alreadyPresent = currentFacts.some(fact =>
            fact.subject_id === conclusion.subject_id
            && fact.predicate === conclusion.predicate
            && JSON.stringify(fact.value) === JSON.stringify(conclusion.value)
          );
          if (alreadyPresent) continue;
          const attemptKey = ruleFactId + ":" + [...premiseIds].sort().join(",");
          if (appliedRuleAttempts.has(attemptKey)) continue;
          appliedRuleAttempts.add(attemptKey);
          const expression = buildRuleConclusionExpression(conclusion);
          if (!expression) continue;
          try {
            const response = await fetch("/api/knowledge-graph/derivations", {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                logical_key: "derived:" + String(rule.rule_id || ruleFactId) + ":" + conclusion.subject_id + ":" + conclusion.predicate,
                subject_id: conclusion.subject_id,
                predicate: conclusion.predicate,
                value: conclusion.value,
                rule_fact_id: ruleFactId,
                premise_fact_ids: premiseIds,
                expression,
                source: {
                  type: "assistant-rule-inference",
                  rule_id: rule.rule_id || null,
                  question_context: "current-graph-retrieval"
                },
                verification_question: buildRuleVerificationQuestion(rule),
                verification_rationale: buildRuleVerificationRationale(
                  rule, "Проверка наблюдением одной из предпосылок логического вывода."
                )
              })
            });
            if (!response.ok) {
              const detail = await response.json().catch(() => ({}));
              if (response.status !== 409) {
                console.warn("[Knowcraft assistant] Rule application rejected:", detail.detail || response.status);
              }
              continue;
            }
            const result = await response.json();
            if (result.fact?.status === "unverified") {
              await retainUnverifiedRuleHypothesis(result, rule, premiseIds, ruleFactId);
            }
            if (result.fact?.status === "verified") {
              const objectId = result.fact.value && typeof result.fact.value === "object"
                ? result.fact.value.object_node_id : null;
              const objectNode = objectId
                ? (graph.nodes || []).find(node => node.id === objectId) : null;
              if (objectNode) {
                const graphFact = { ...result.fact, object: objectNode };
                derived.push(graphFact);
                currentFacts.push(graphFact);
                currentIds.add(result.fact.id);
              }
            }
          } catch (error) {
            appliedRuleAttempts.delete(attemptKey);
            console.warn("[Knowcraft assistant] Rule application failed:", error);
          reportDegraded(error, "logical-rule-application");
          }
        }
        if (derived.length) graph.facts.push(...derived);
        return derived;
      }
    
    
    return Object.freeze({
      parseQuestionLogic,
      countLogicAtoms,
      resolveQuestionLogic,
      collectProofFactIds,
      retrieveFormulaCandidates,
      loadFactReliability,
      clearFactReliabilityCache,
      realizeLogicAtom,
      collectRuleFactReferences,
      buildRuleConclusionExpression,
      applyVerifiedRulesToRetrievedFacts
    });
  };
})();
