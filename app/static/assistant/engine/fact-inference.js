(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  function matchesQuestion(question, fact, key) {
    const labels = [key, fact?.label, ...(Array.isArray(fact?.aliases) ? fact.aliases : [])]
      .map(normalize)
      .filter(value => value.length >= 3);
    return labels.some(label => normalize(question).includes(label));
  }

  function numericValue(fact) {
    return fact && typeof fact.value === "number" && Number.isFinite(fact.value)
      ? fact.value
      : null;
  }

  function calculate(rule, inputs) {
    const values = inputs.map(numericValue);
    if (values.some(value => value === null)) return null;

    let result;
    switch (rule.formula) {
      case "sum":
        result = values.reduce((total, value) => total + value, 0);
        break;
      case "multiply":
        result = values.reduce((total, value) => total * value, 1);
        break;
      case "divide":
        if (values.length !== 2 || values[1] === 0) return null;
        result = values[0] / values[1];
        break;
      case "percent_increase":
        if (values.length !== 2) return null;
        result = values[0] * (1 + values[1] / 100);
        break;
      default:
        return null;
    }

    return Number.isFinite(result) ? result : null;
  }

  function resolve(question, facts) {
    if (!facts || typeof facts !== "object") return null;
    const sources = facts.numericProperties || {};
    const derived = facts.derivedProperties || {};

    for (const [key, fact] of Object.entries(sources)) {
      const value = numericValue(fact);
      if (value === null || !matchesQuestion(question, fact, key)) continue;
      return {
        ...fact,
        value,
        key,
        origin: "stored",
        provenance: [key]
      };
    }

    for (const [key, rule] of Object.entries(derived)) {
      if (!rule || !matchesQuestion(question, rule, key)) continue;
      if (!Array.isArray(rule.inputs) || !rule.inputs.length) continue;
      const inputs = rule.inputs.map(inputKey => sources[inputKey]);
      if (inputs.some(input => numericValue(input) === null)) continue;
      const value = calculate(rule, inputs);
      if (value === null) continue;
      return {
        label: rule.label || key,
        aliases: rule.aliases || [],
        unit: rule.unit || "",
        value,
        key,
        origin: "derived",
        formula: rule.formula,
        provenance: rule.inputs.slice()
      };
    }

    return null;
  }

  root.factInference = Object.freeze({ resolve });
})();
