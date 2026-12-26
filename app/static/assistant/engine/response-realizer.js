(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  async function realizeLogicalProof(proofTree, realizeAtom, options = {}) {
    if (!proofTree || typeof proofTree !== "object" || typeof realizeAtom !== "function") return null;

    async function realizeNode(node) {
      if (!node || typeof node !== "object") return null;
      if (node.type === "atom") {
        const realized = await realizeAtom(node);
        const text = typeof realized === "string" ? realized : realized?.text;
        if (!String(text || "").trim()) return null;
        return {
          type: "atom",
          truth: node.truth || "unknown",
          text: String(text).trim(),
          reliability: realized?.reliability || null,
          factProvenance: Array.isArray(realized?.factProvenance)
            ? realized.factProvenance
            : [node.fact_id].filter(Boolean)
        };
      }

      if (node.type === "not") {
        const child = await realizeNode(node.child);
        if (!child) return null;
        const childTruth = child.reliability?.truth_state || "unknown";
        const invertedTruth = childTruth === "supported" ? "refuted"
          : childTruth === "refuted" ? "supported" : childTruth;
        return {
          type: "not",
          truth: node.truth || "unknown",
          text: "не (" + child.text + ")",
          reliability: child.reliability
            ? { ...child.reliability, truth_state: invertedTruth, combination: "not_same_reliability" }
            : null,
          factProvenance: child.factProvenance
        };
      }

      if (node.type !== "and" && node.type !== "or") return null;
      const children = Array.isArray(node.children) ? node.children : [];
      if (!children.length) return null;
      // AND requires every child. OR may use a selected sufficient branch.
      const selectedIndexes = node.type === "and"
        ? children.map((_, index) => index)
        : (Array.isArray(node.relevant_children)
          ? node.relevant_children : children.map((_, index) => index));
      if (!selectedIndexes.length || new Set(selectedIndexes).size !== selectedIndexes.length
        || selectedIndexes.some(index => !Number.isInteger(index) || index < 0 || index >= children.length)) {
        return null;
      }
      const realizedChildren = [];
      for (const index of selectedIndexes) {
        const child = await realizeNode(children[index]);
        // Never silently drop a required conjunct or selected proof branch.
        if (!child) return null;
        realizedChildren.push(child);
      }
      if (!realizedChildren.length) return null;
      const separator = node.type === "and" ? " и " : " или ";
      const scoredChildren = realizedChildren.filter(item =>
        typeof item.reliability?.score === "number" && Number.isFinite(item.reliability.score)
      );
      const supportedChildren = scoredChildren.filter(item => item.reliability.truth_state === "supported");
      const refutedChildren = scoredChildren.filter(item => item.reliability.truth_state === "refuted");
      let reliabilityScore = null;
      let reliabilityTruth = "unknown";
      if (node.type === "and") {
        if (refutedChildren.length) {
          reliabilityScore = Math.max(...refutedChildren.map(item => item.reliability.score));
          reliabilityTruth = "refuted";
        } else if (supportedChildren.length === realizedChildren.length) {
          reliabilityScore = Math.min(...supportedChildren.map(item => item.reliability.score));
          reliabilityTruth = "supported";
        }
      } else if (supportedChildren.length) {
        reliabilityScore = Math.max(...supportedChildren.map(item => item.reliability.score));
        reliabilityTruth = "supported";
      } else if (refutedChildren.length === realizedChildren.length) {
        reliabilityScore = Math.min(...refutedChildren.map(item => item.reliability.score));
        reliabilityTruth = "refuted";
      }
      const reliabilityLevel = reliabilityScore === null
        ? 0 : Math.min(6, Math.max(1, Math.round(reliabilityScore * 6)));
      return {
        type: node.type,
        truth: node.truth || "unknown",
        text: realizedChildren.map(item => item.text).join(separator),
        reliability: reliabilityScore === null ? null : {
          score: reliabilityScore,
          reliability_level: reliabilityLevel,
          reliability_label: ["unknown", "minimal", "low", "moderate", "high", "very_high", "exceptional"][reliabilityLevel],
          truth_state: reliabilityTruth,
          combination: node.type === "and" ? "and_minimum" : "or_maximum"
        },
        factProvenance: [...new Set(realizedChildren.flatMap(item => item.factProvenance))]
      };
    }

    const realized = await realizeNode(proofTree);
    if (!realized) return null;
    const truthLabels = {
      true: "Логический вывод подтверждается",
      false: "Логический вывод опровергается",
      unknown: "Логический вывод пока нельзя подтвердить"
    };
    const factComposition = options.mode === "fact-composition";
    const prefix = factComposition
      ? "По имеющимся сведениям"
      : (truthLabels[realized.truth] || truthLabels.unknown);
    return {
      text: prefix + ": " + realized.text + ".",
      generated: true,
      generationMethod: "response-realizer-logical-proof",
      questionType: "logical-explanation",
      knownParts: realized.factProvenance.length,
      unknownParts: !factComposition && realized.truth === "unknown" ? 1 : 0,
      partial: !factComposition && realized.truth === "unknown",
      reliability: realized.reliability || null,
      answerPlan: {
        truth: realized.truth,
        reliability: realized.reliability || null,
        proofTree,
        realizedTree: realized
      },
      factProvenance: realized.factProvenance,
      validation: {
        status: "proof-tree-grounded",
        reason: "atomic-claims-realized-through-existing-fact-generator"
      }
    };
  }


  root.responseRealizer = Object.freeze({ realizeLogicalProof });
})();
