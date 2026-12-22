(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function clean(value) {
    return String(value ?? "").trim().replace(/[.!?]+$/u, "");
  }

  function capitalize(value) {
    const text = String(value || "");
    return text ? text[0].toLocaleUpperCase("ru") + text.slice(1) : text;
  }

  async function realizePart(part) {
    if (typeof part === "string") return clean(part);
    if (!part || typeof part !== "object") return "";
    if (typeof part.text === "string") return clean(part.text);
    if (part.category === "Adv" || part.category === "AdV" || part.category === "AdN" || part.category === "IAdv") return part.category === "IAdv" ? root.russianGrammar.realizeIAdv(part) : realizeAdverb(part);
    if (part.category === "Participle") return realizeParticiple(part);
    if (part.category === "Gerund") return realizeGerund(part);
    if (Array.isArray(part.parts)) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.realizePhrase !== "function") return "";
      return clean(await morphology.realizePhrase(part.parts));
    }
    if (part.lemma && part.partOfSpeech) {
      const morphology = root.morphologyEngine;
      if (typeof morphology?.realizePhrase !== "function") return clean(part.lemma);
      return clean(await morphology.realizePhrase([part]));
    }
    return "";
  }

  function coordinate(parts, conjunction) {
    if (!parts.length || parts.some(part => !part)) return null;
    if (parts.length === 1) return parts[0];
    if (conjunction && typeof conjunction === "object" && conjunction.correlative) {
      return parts.map((part,index)=>index===0?[conjunction.first,part].filter(Boolean).join(" "):index===parts.length-1?[conjunction.second,part].filter(Boolean).join(" "):part).join(", ");
    }
    const label=typeof conjunction==="string"?conjunction:conjunction?.text||"и";
    return parts.slice(0,-1).join(", ")+" "+label+" "+parts[parts.length-1];
  }

  function appendReflexiveParticle(form) {
    const value = String(form || "");
    const match = value.match(/\S+$/u);
    if (!match) return null;
    const word = match[0];
    const particle = /[аеёиоуыэюя]$/iu.test(word) ? "сь" : "ся";
    return value.slice(0, -word.length) + word + particle;
  }

  function selfAdjectiveForm(agreement = {}, grammaticalCase = "nominative", animate = false) {
    const number = agreement.number || "singular", gender = agreement.gender || "masculine";
    const forms = {
      singular: {
        masculine: { nominative: "сам", genitive: "самого", dative: "самому", accusative: animate ? "самого" : "сам", instrumental: "самим", prepositional: "самом" },
        feminine: { nominative: "сама", genitive: "самой", dative: "самой", accusative: "саму", instrumental: "самой", prepositional: "самой" },
        neuter: { nominative: "само", genitive: "самого", dative: "самому", accusative: "само", instrumental: "самим", prepositional: "самом" }
      },
      plural: { all: { nominative: "сами", genitive: "самих", dative: "самим", accusative: animate ? "самих" : "сами", instrumental: "самими", prepositional: "самих" } }
    };
    return forms[number]?.[number === "plural" ? "all" : gender]?.[grammaticalCase] || null;
  }

  function modalAdjectiveForm(lemma, agreement = {}) {
    if (lemma !== "должный") return null;
    if (agreement.number === "plural") return "должны";
    return ({ masculine: "должен", feminine: "должна", neuter: "должно" })[agreement.gender || "masculine"] || null;
  }

  const phraseServices = {};
  const syntaxVerbRealizer=root.SyntaxVerbRealizer?.create({
    getGrammar:()=>root.russianGrammar,getMorphology:()=>root.morphologyEngine,
    realizePart,coordinate,appendReflexiveParticle,selfAdjectiveForm,modalAdjectiveForm,
    realizeAdverb:(...args)=>phraseServices.realizeAdverb?.(...args),
    realizeAP:(...args)=>phraseServices.realizeAP?.(...args),
    realizeGerund:(...args)=>phraseServices.realizeGerund?.(...args),
    realizeAdverbialClause:(...args)=>phraseServices.realizeAdverbialClause?.(...args),clean
  });
  if(!syntaxVerbRealizer)throw new Error("Syntax verb realizer module is unavailable.");
  const {realizeVerbPhrase,realizeEmbeddedComplement}=syntaxVerbRealizer;
  const syntaxPhraseRealizer=root.SyntaxPhraseRealizer?.create({
    getGrammar:()=>root.russianGrammar,getMorphology:()=>root.morphologyEngine,
    realizeVerbPhrase,coordinate,clean,capitalize
  });
  if(!syntaxPhraseRealizer)throw new Error("Syntax phrase realizer module is unavailable.");
  const {realizeAP,realizeAdAdjective,realizeAdverb,realizeGerund,realizeParticiple,realizeRelativeClause,inheritClauseFeatures,prepareAdverbialClause,realizeAdverbialClause}=syntaxPhraseRealizer;
  Object.assign(phraseServices,syntaxPhraseRealizer);
  const syntaxStructureRealizer=root.SyntaxStructureRealizer?.create({
    getGrammar:()=>root.russianGrammar,getMorphology:()=>root.morphologyEngine,
    clean,capitalize,realizePart,realizeVerbPhrase,realizeAP,realizeAdverb,
    realizeParticiple,realizeGerund,realizeRelativeClause,realizeAdverbialClause
  });
  if(!syntaxStructureRealizer)throw new Error("Syntax structure realizer module is unavailable.");
  const {realizePhr,realizeUtt,realizeText,realizeExistentialCopula,realizeStructure,realizeSentence}=syntaxStructureRealizer;
  root.syntaxGenerator = Object.freeze({ realizeSentence, realizeStructure, realizeVerbPhrase, realizePart, realizeAP, realizeAdverb, realizeParticiple, realizeGerund, realizeRelativeClause, realizePhr, realizeUtt, realizeText });
})();