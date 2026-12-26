(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  root.createRussianGrammarVerbPhrases = function createRussianGrammarVerbPhrases({
    node, mergeFeatures, interpretAdverbialClause
  }) {
      function mkVP(verb, complements = [], options = {}) {
        if (!verb || !["V", "V2", "V3", "VV", "VS", "VQ", "VA", "V2V", "V2S", "V2Q", "V2A"].includes(verb.category)) return null;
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
    
    
    
    
    function mkAgentName(objectPhrase, namePhrase, marker = "как") {
      if (objectPhrase != null && objectPhrase.category !== "NP") return null;
      if (namePhrase?.category !== "NP" || marker !== "как") return null;
      return node("AgentName", {
        objectPhrase: objectPhrase || null,
        namePhrase,
        marker
      });
    }

    function mkAgentVP(verb, complement = null, role = null) {
      if (verb?.category !== "V") return null;
      const allowed = new Set(["destination", "location", "name"]);
      if (complement != null && !["CoordinatePair", "NP", "PP", "Adv", "AgentName"].includes(complement.category)) return null;
      if (role != null && !allowed.has(role)) return null;
      if ((complement == null) !== (role == null)) return null;
      const features = mergeFeatures(verb.features || {}, {
        tense: "present", mood: "imperative", polarity: "positive", voice: "active"
      });
      if (!features) return null;
      return node("VP", {
        verb,
        complements: Object.freeze(complement ? [complement] : []),
        adverbials: Object.freeze([]),
        postModifiers: Object.freeze([]),
        features,
        mood: "imperative",
        agentAction: true,
        agentArgumentRole: role
      });
    }

    return Object.freeze({ mkVP, mkAgentVP, mkAgentName });
  };
})();
