/*
 * Обход и построение типизированных proof trees.
 * Сохраняет связь каждого proposition с fact IDs, source evidence
 * и логической структурой AND/OR/NOT/causal.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

    function selectedProofChildren(node) {
      const children = Array.isArray(node?.children) ? node.children : [];
      if (!children.length || (node?.type !== "and" && node?.type !== "or")) return [];
      // Every conjunct is mandatory. Relevance filtering may select a sufficient
      // OR branch, but must never weaken an AND expression.
      if (node.type === "and") return children.slice();
      const indexes = Array.isArray(node.relevant_children)
        ? node.relevant_children : children.map((_, index) => index);
      if (!indexes.length || new Set(indexes).size !== indexes.length
        || indexes.some(index => !Number.isInteger(index) || index < 0 || index >= children.length)) return [];
      return indexes.map(index => children[index]);
    }
  
    function collectProofClaims(node, output = []) {
      if (!node || typeof node !== "object") return output;
      if (node.type === "atom") {
        const evidence = node.evidence || {};
        const factId = node.fact_id || evidence.fact_id || null;
        if (factId) output.push({
          factId,
          predicate: evidence.predicate || null,
          subject: evidence.subject || null,
          object: evidence.object || null,
          value: evidence.value ?? null,
          epistemicStatus: evidence.status || (node.truth === "true" ? "verified" : "unknown"),
          source: evidence.source || null
        });
        return output;
      }
      if (node.type === "not") return collectProofClaims(node.child, output);
      if (node.type === "causal") {
        const evidence = node.fact_evidence || {};
        if (node.fact_id) output.push({
          factId: node.fact_id,
          predicate: evidence.predicate || "causes",
          subject: evidence.subject || null,
          object: evidence.object || null,
          epistemicStatus: evidence.status || (node.truth === "true" ? "verified" : "unknown"),
          source: evidence.source || null,
          causalLink: true
        });
        collectProofClaims(node.cause, output);
        collectProofClaims(node.effect, output);
        return output;
      }
      for (const child of selectedProofChildren(node)) collectProofClaims(child, output);
      return output;
    }
  
    function buildTypedProofTree(node, claimsById) {
      if (!node || typeof node !== "object") return null;
      if (node.type === "atom") {
        const factId = node.fact_id || node.evidence?.fact_id || null;
        const claim = factId ? claimsById.get(factId) : null;
        if (!claim || claim.epistemicStatus !== "verified"
          || !claim.subject?.id || !claim.subject?.name
          || !claim.object?.id || !claim.object?.name
          || typeof claim.predicate !== "string" || !claim.predicate) return null;
        const preserveConcept = value => ({
          id: value.id,
          name: value.name,
          ...(value.grammar && typeof value.grammar === "object" ? { grammar: value.grammar } : {}),
          ...(value.metadata && typeof value.metadata === "object"
            && value.metadata.grammar && typeof value.metadata.grammar === "object"
            ? { metadata: { grammar: value.metadata.grammar } } : {}),
          ...(value.agreement && typeof value.agreement === "object" ? { agreement: value.agreement } : {}),
          ...(value.number ? { number: value.number } : {}),
          ...(value.gender ? { gender: value.gender } : {})
        });
        return {
          kind: "relation-proposition",
          predicate: claim.predicate,
          subject: preserveConcept(claim.subject),
          object: preserveConcept(claim.object),
          polarity: "positive",
          factId
        };
      }
      if (node.type === "not") {
        const child = buildTypedProofTree(node.child, claimsById);
        return child ? { kind: "negation-proposition", child } : null;
      }
      if (node.type === "causal") {
        const relationFactId = node.fact_id || null;
        const relationClaim = relationFactId ? claimsById.get(relationFactId) : null;
        const cause = buildTypedProofTree(node.cause, claimsById);
        const effect = buildTypedProofTree(node.effect, claimsById);
        return cause && effect && relationClaim?.causalLink === true
          && relationClaim.epistemicStatus === "verified"
          ? { kind: "causal-proposition", cause, effect, marker: "потому что", relationFactId }
          : null;
      }
      if (node.type !== "and" && node.type !== "or") return null;
      const children = selectedProofChildren(node);
      if (!children.length) return null;
      const realizedChildren = children.map(child => buildTypedProofTree(child, claimsById));
      if (realizedChildren.some(child => !child)) return null;
      if (realizedChildren.length === 1) return realizedChildren[0];
      return {
        kind: "coordination-proposition",
        operator: node.type,
        children: realizedChildren
      };
    }
  
  function collectTypedTreeFactIds(node, output = []) {
        if (!node || typeof node !== "object") return [...new Set(output)];
        if (node.kind === "relation-proposition" && node.factId) output.push(node.factId);
        if (node.kind === "causal-proposition" && node.relationFactId) output.push(node.relationFactId);
        if (node.kind === "negation-proposition") collectTypedTreeFactIds(node.child, output);
        if (Array.isArray(node.children)) node.children.forEach(child => collectTypedTreeFactIds(child, output));
        if (node.kind === "causal-proposition") {
          collectTypedTreeFactIds(node.cause, output);
          collectTypedTreeFactIds(node.effect, output);
        }
        return [...new Set(output)];
      }
  
  function collectTypedRelations(node, output = []) {
        if (!node || typeof node !== "object") return output;
        if (node.kind === "causal-proposition") {
          output.push({
            kind: "cause-effect",
            factIds: collectTypedTreeFactIds(node)
          });
          collectTypedRelations(node.cause, output);
          collectTypedRelations(node.effect, output);
        } else if (node.kind === "coordination-proposition") {
          output.push({
            kind: node.operator === "or" ? "alternative" : "conjunction",
            factIds: collectTypedTreeFactIds(node)
          });
          (node.children || []).forEach(child => collectTypedRelations(child, output));
        } else if (node.kind === "negation-proposition") {
          output.push({
            kind: "negation",
            factIds: collectTypedTreeFactIds(node)
          });
          collectTypedRelations(node.child, output);
        }
        return output;
      }

  root.CommunicativeProofTree = Object.freeze({
    selectedProofChildren,collectProofClaims,buildTypedProofTree,
    collectTypedTreeFactIds,collectTypedRelations
  });
})();
