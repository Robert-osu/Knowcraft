(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const MAX_RULES = 100;
  const MAX_CONDITIONS = 12;
  const MAX_ROUNDS = 5;

  function isVerified(item) {
    return item?.verification?.status === "verified";
  }

  function isScalar(value) {
    return value === null || ["string", "number", "boolean"].includes(typeof value);
  }

  function sameValue(left, right) {
    return Object.is(left, right);
  }

  function compare(actual, operator, expected) {
    switch (operator) {
      case "eq": return sameValue(actual, expected);
      case "neq": return !sameValue(actual, expected);
      case "gt": return typeof actual === "number" && typeof expected === "number" && actual > expected;
      case "gte": return typeof actual === "number" && typeof expected === "number" && actual >= expected;
      case "lt": return typeof actual === "number" && typeof expected === "number" && actual < expected;
      case "lte": return typeof actual === "number" && typeof expected === "number" && actual <= expected;
      case "is_true": return actual === true;
      case "is_false": return actual === false;
      default: return null;
    }
  }

  function collectFacts(facts) {
    const byKey = new Map();
    const conflicts = [];
    for (const fact of Array.isArray(facts) ? facts : []) {
      if (!isVerified(fact) || typeof fact.key !== "string" || !fact.key || !isScalar(fact.value)) continue;
      const previous = byKey.get(fact.key);
      if (previous && !sameValue(previous.value, fact.value)) {
        conflicts.push({
          key: fact.key,
          values: [previous.value, fact.value],
          sources: [previous.id || previous.source || fact.key, fact.id || fact.source || fact.key]
        });
        byKey.delete(fact.key);
        continue;
      }
      if (!byKey.has(fact.key) && !conflicts.some(conflict => conflict.key === fact.key)) {
        byKey.set(fact.key, {
          key: fact.key,
          value: fact.value,
          label: fact.label || fact.key,
          id: fact.id || fact.key,
          provenance: [fact.id || fact.key],
          derived: false
        });
      }
    }
    return { byKey, conflicts };
  }

  function evaluateCondition(condition, facts) {
    if (!condition || typeof condition.fact !== "string") return null;
    const fact = facts.get(condition.fact);
    if (!fact) return null;
    const result = compare(fact.value, condition.operator, condition.value);
    if (result !== true) return result;
    return { fact };
  }

  function evaluate(factRecords, rules) {
    const state = collectFacts(factRecords);
    const appliedRules = [];
    const rejectedRules = [];
    const ruleList = (Array.isArray(rules) ? rules : []).slice(0, MAX_RULES)
      .filter(rule => isVerified(rule) && Array.isArray(rule.conditions)
        && rule.conditions.length > 0 && rule.conditions.length <= MAX_CONDITIONS
        && rule.conclusion && typeof rule.conclusion.key === "string"
        && rule.conclusion.key && isScalar(rule.conclusion.value));

    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      let changed = false;
      for (const rule of ruleList) {
        const conclusionKey = rule.conclusion.key;
        if (state.conflicts.some(conflict => conflict.key === conclusionKey)) continue;
        const existing = state.byKey.get(conclusionKey);
        if (existing) {
          if (!sameValue(existing.value, rule.conclusion.value)) {
            state.conflicts.push({
              key: conclusionKey,
              values: [existing.value, rule.conclusion.value],
              sources: [existing.id, rule.id || "unnamed-rule"]
            });
            state.byKey.delete(conclusionKey);
            changed = true;
          }
          continue;
        }

        const evaluated = rule.conditions.map(condition => evaluateCondition(condition, state.byKey));
        if (evaluated.some(result => result === null)) {
          rejectedRules.push({ ruleId: rule.id || null, reason: "missing-premise-or-unsupported-condition" });
          continue;
        }
        if (evaluated.some(result => result === false)) continue;

        const premises = [...new Set(evaluated.flatMap(result => result.fact.provenance))];
        const derived = {
          key: conclusionKey,
          value: rule.conclusion.value,
          label: rule.conclusion.label || conclusionKey,
          id: "derived:" + (rule.id || conclusionKey),
          provenance: [...premises, "rule:" + (rule.id || conclusionKey)],
          derived: true,
          ruleId: rule.id || null
        };
        state.byKey.set(conclusionKey, derived);
        appliedRules.push({
          ruleId: rule.id || null,
          conclusion: { key: derived.key, value: derived.value, label: derived.label },
          premises
        });
        changed = true;
      }
      if (!changed) break;
    }

    return {
      facts: Array.from(state.byKey.values()),
      conclusions: Array.from(state.byKey.values()).filter(fact => fact.derived),
      conflicts: state.conflicts,
      appliedRules,
      rejectedRules,
      complete: state.conflicts.length === 0
    };
  }

  root.logicEngine = Object.freeze({ evaluate });
})();
