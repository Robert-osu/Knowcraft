(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarCore = function createRussianGrammarCore() {
      const CASES = new Set(["nominative", "genitive", "dative", "accusative", "instrumental", "prepositional", "vocative"]);
      const CATEGORIES = new Set(["N", "A", "A2", "Pron", "PN", "GN", "SN", "LN", "Det", "Quant", "Predet", "Num", "Card", "ACard", "Ord", "DAP", "Numeral", "Digits", "Decimal", "Digit", "Sub10", "Sub100", "Sub1000", "Sub1000000", "Sub1000000000", "Sub1000000000000", "Dig", "MU", "SC", "RS", "N2", "N3", "CN", "NP", "Prep", "PP", "Adv", "AdV", "V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A", "VPSlash", "VP", "Comp", "Cl", "ClSlash", "SSlash", "Imp", "S", "IP", "IAdv", "IComp", "IDet", "IQuant", "QVP", "RP", "RCl", "QCl", "QS", "Conj", "DConj", "ConjVP", "ConjS", "ConjRS", "ListS", "ListRS", "ListVP", "ListAdv", "ListAdV", "ListIAdv", "ListNP", "ListAP", "ListCN", "ListDAP", "Tense", "Ant", "Temp", "Pol", "Utt", "PConj", "Voc", "Phr", "Text", "AP", "AdvCl", "Participle", "Gerund", "CoordinatePair", "AgentName", "AdA", "AdN", "CAdv", "Subj", "Interj"]);
      const normalize = value => String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
    
      function node(category, fields = {}) {
        if (!CATEGORIES.has(category)) throw new TypeError("Unknown Russian grammar category: " + category);
        return Object.freeze({ category, ...fields });
      }
    
      function validCase(value, fallback = "nominative") {
        const result = value || fallback;
        if (!CASES.has(result)) throw new TypeError("Unsupported Russian grammatical case: " + result);
        return result;
      }
    
      const FEATURE_VALUES = Object.freeze({
        number: new Set(["singular", "plural"]),
        gender: new Set(["masculine", "feminine", "neuter"]),
        tense: new Set(["present", "past", "future"]),
        aspect: new Set(["perfective", "imperfective", "unknown"]),
        mood: new Set(["indicative", "imperative", "conditional", "infinitive"]),
        polarity: new Set(["positive", "negative"]),
        anteriority: new Set(["anterior", "simultaneous"]),
        voice: new Set(["active", "passive"]),
        animacy: new Set(["animate", "inanimate"])
      });
      const FEATURE_KEYS = new Set([...Object.keys(FEATURE_VALUES), "person", "case"]);
    
      function normalizeFeatures(source = {}, options = {}) {
        if (!source || typeof source !== "object" || Array.isArray(source)) return null;
        const result = {};
        for (const [key, raw] of Object.entries(source)) {
          if (raw == null || !FEATURE_KEYS.has(key)) continue;
          let value = raw;
          if (key === "person") {
            value = Number(raw);
            if (![1, 2, 3].includes(value)) return null;
          } else if (key === "case") {
            if (!CASES.has(value)) return null;
          } else if (FEATURE_VALUES[key] && !FEATURE_VALUES[key].has(value)) {
            return null;
          }
          result[key] = value;
        }
        if (source.animate != null && result.animacy == null) {
          if (typeof source.animate !== "boolean") return null;
          result.animacy = source.animate ? "animate" : "inanimate";
        }
        if (options.freeze === false) return result;
        return Object.freeze(result);
      }
    
      function mergeFeatures(...sources) {
        const merged = {};
        for (const source of sources) {
          if (!source) continue;
          const normalized = normalizeFeatures(source, { freeze: false });
          if (!normalized) return null;
          Object.assign(merged, normalized);
        }
        return Object.freeze(merged);
      }

      // Shared agreement rule for relative-clause parsing, construction and realization.
      // Unknown gender/animacy stays unknown; it is not silently treated as a mismatch.
      function matchesRelativeAgreement(actualAgreement = {}, actualAnimate = null, expected = {}) {
        const actual = actualAgreement && typeof actualAgreement === "object" ? actualAgreement : {};
        if (expected.number && (actual.number || "singular") !== expected.number) return false;
        const genders = Array.isArray(expected.genders)
          ? expected.genders
          : expected.gender ? [expected.gender] : [];
        const number = expected.number || actual.number || "singular";
        if (number !== "plural" && genders.length && actual.gender
          && !genders.includes(actual.gender)) return false;
        if (expected.grammaticalCase === "accusative"
          && typeof expected.animate === "boolean"
          && typeof actualAnimate === "boolean"
          && expected.animate !== actualAnimate) return false;
        return true;
      }
    return Object.freeze({
      CASES, CATEGORIES, normalize, node, validCase,
      FEATURE_VALUES, FEATURE_KEYS, normalizeFeatures, mergeFeatures,
      matchesRelativeAgreement
    });
  };
})();
