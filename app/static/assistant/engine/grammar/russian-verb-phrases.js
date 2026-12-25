(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarVerbPhrases = function createRussianGrammarVerbPhrases({
    node, mergeFeatures, interpretAdverbialClause
  }) {
      function mkVP(verb, complements = [], options = {}) {
        if (!verb || !["V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A", "VPP"].includes(verb.category)) return null;
        const frames = verb.category === "V" ? [] : verb.complements;
        if (!Array.isArray(complements) || complements.length !== frames.length) return null;
        if (complements.some((item, index) => {
          const frame = frames[index], expected = frame.category || "NP";
          if (item?.category !== expected && !(["IP", "RP"].includes(item?.category) && expected === "NP")) return true;
          if (expected === "NP" && frame.case && item?.caseExplicit && item.grammaticalCase !== frame.case) return true;
          return false;
        })) return null;
        const lexicalVerb = verb.category === "V" ? verb : verb.verb;
        const features = mergeFeatures(
          { tense: "present", mood: "indicative", polarity: "positive", voice: lexicalVerb?.voice || "active" },
          lexicalVerb?.features,
          options.features,
          { tense: options.tense, mood: options.mood, polarity: options.polarity }
        );
        if (!features) return null;
        const adverbials = (options.adverbials || [])
          .filter(item => ["Adv", "PP", "AdvCl", "Gerund"].includes(item?.category))
          .map(item => item?.category === "AdvCl" ? interpretAdverbialClause(item, features) : item);
        return node("VP", {
          verb,
          complements: Object.freeze(complements.slice()),
          adverbials: Object.freeze(adverbials),
          postModifiers: Object.freeze((options.postModifiers || []).slice()),
          tense: features.tense,
          mood: features.mood,
          polarity: features.polarity,
          voice: features.voice,
          features
        });
      }
    
    
    
    
    return Object.freeze({ mkVP });
  };
})();
