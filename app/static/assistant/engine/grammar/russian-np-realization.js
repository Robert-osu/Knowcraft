(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function createRussianNPRealization({
    node, validCase, formatCoordination, getPersonalPronounForm, mkNP,
    realizeNumeralCN, realizePP, renderRussianCardinal,
    renderRussianCardinalInflected, selfAdjectiveForm,
    inflectPronounAfterPreposition
  }) {
    async function realizeDeterminer(determiner, agreement, grammaticalCase, animate) {
    if (Array.isArray(determiner?.members)) {
      const parts = [];
      for (const member of determiner.members) {
        const base = member?.category === "DAP" ? member.determiner : member;
        let phrase = await realizeDeterminer(base, agreement, grammaticalCase, animate);
        if (!phrase) return null;
        if (member?.adjectivePhrase) {
          const adjective = await root.syntaxGenerator?.realizeAP?.(member.adjectivePhrase, agreement, grammaticalCase);
          if (!adjective) return null;
          phrase += " " + adjective;
        }
        parts.push(phrase);
      }
      return formatCoordination(parts,determiner.conjunction||"и");
    }
    const number = agreement.number || determiner?.agreement?.number || "singular";
    const gender = agreement.gender || "masculine";
    if (determiner?.quant) {
      const quant = determiner.quant;
      const numeral = determiner.numeral;
      const ordinal = determiner.ordinal;
      const pieces = [];
      if (quant.kind !== "definite-article" && quant.kind !== "indefinite-article") {
        const form = quant.forms?.[number === "plural" ? "plural" : gender]
          || quant.forms?.[gender] || quant.forms?.default;
        const inflected = form || (quant.lemma === "этот" || quant.lemma === "мой"
          ? await realizeDeterminer({ lemma: quant.lemma }, agreement, grammaticalCase, animate)
          : quant.lemma ? await root.morphologyEngine?.inflect?.(quant.lemma, {
            partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate
          }) : null);
        if (!inflected) return null;
        pieces.push(inflected);
      }
      if (numeral?.value != null) {
        const value=Number(numeral.value),generated=renderRussianCardinal(value,gender),masculineGenerated=renderRussianCardinal(value,"masculine");
        const custom=numeral.surface&&numeral.surface!==generated&&numeral.surface!==masculineGenerated?numeral.surface:null;
        const form=numeral.forms?.[grammaticalCase]||(custom&&/^\d+(?:[.,]\d+)?$/u.test(custom)?custom:custom&&["nominative","accusative"].includes(grammaticalCase)?custom:custom?null:renderRussianCardinalInflected(value,gender,grammaticalCase,animate&&grammaticalCase==="accusative"));
        if(!form)return null;
        pieces.push(form);
      } else if (numeral?.surface) pieces.push(numeral.surface);
      if (ordinal) {
        if (ordinal.surface) pieces.push(ordinal.surface);
        else if (ordinal.kind === "superlative" && ordinal.value) {
          const most = await root.morphologyEngine?.inflect?.("самый", {
            partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate
          });
          const adjective = await root.morphologyEngine?.inflect?.(String(ordinal.value), {
            partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate
          });
          if (!most || !adjective) return null;
          pieces.push(most, adjective);
        } else if (ordinal.kind === "numeral-superlative" && ordinal.value) {
          const parts = ordinal.numeral?.ordinalParts;
          const forms = ordinal.numeral?.ordinalForms;
          const ordinalForm = parts?.lemma
            ? await root.morphologyEngine?.inflect?.(parts.lemma, { partOfSpeech:"adjective", case:grammaticalCase, number, gender, animate })
            : forms?.[number === "plural" ? "plural" : gender]?.[grammaticalCase] || forms?.[grammaticalCase] || null;
          const most = await root.morphologyEngine?.inflect?.("самый", { partOfSpeech:"adjective", case:grammaticalCase, number, gender, animate });
          const adjective = await root.morphologyEngine?.inflect?.(String(ordinal.value), { partOfSpeech:"adjective", case:grammaticalCase, number, gender, animate });
          if (!ordinalForm || !most || !adjective) return null;
          pieces.push(...[parts?.prefix, ordinalForm, most, adjective].filter(Boolean));
        } else return null;
      }
      return pieces.join(" ");
    }
    const tables = {
      "этот": { singular: { masculine: { nominative: "этот", genitive: "этого", dative: "этому", accusative: animate ? "этого" : "этот", instrumental: "этим", prepositional: "этом" }, feminine: { nominative: "эта", genitive: "этой", dative: "этой", accusative: "эту", instrumental: "этой", prepositional: "этой" }, neuter: { nominative: "это", genitive: "этого", dative: "этому", accusative: "это", instrumental: "этим", prepositional: "этом" } }, plural: { all: { nominative: "эти", genitive: "этих", dative: "этим", accusative: animate ? "этих" : "эти", instrumental: "этими", prepositional: "этих" } } },
      "тот": { singular: { masculine: { nominative: "тот", genitive: "того", dative: "тому", accusative: animate ? "того" : "тот", instrumental: "тем", prepositional: "том" }, feminine: { nominative: "та", genitive: "той", dative: "той", accusative: "ту", instrumental: "той", prepositional: "той" }, neuter: { nominative: "то", genitive: "того", dative: "тому", accusative: "то", instrumental: "тем", prepositional: "том" } }, plural: { all: { nominative: "те", genitive: "тех", dative: "тем", accusative: animate ? "тех" : "те", instrumental: "теми", prepositional: "тех" } } },
      "мой": { singular: { masculine: { nominative: "мой", genitive: "моего", dative: "моему", accusative: animate ? "моего" : "мой", instrumental: "моим", prepositional: "моём" }, feminine: { nominative: "моя", genitive: "моей", dative: "моей", accusative: "мою", instrumental: "моей", prepositional: "моей" }, neuter: { nominative: "моё", genitive: "моего", dative: "моему", accusative: "моё", instrumental: "моим", prepositional: "моём" } }, plural: { all: { nominative: "мои", genitive: "моих", dative: "моим", accusative: animate ? "моих" : "мои", instrumental: "моими", prepositional: "моих" } } }
    };
    const fixed = tables[determiner?.lemma]?.[number]?.[number === "plural" ? "all" : gender]?.[grammaticalCase];
    if (fixed) return fixed;
    const supplied = determiner?.forms?.[number === "plural" ? "plural" : gender]?.[grammaticalCase] || determiner?.forms?.[grammaticalCase];
    if (supplied) return supplied;
    return determiner?.lemma ? await root.morphologyEngine?.inflect?.(determiner.lemma, { partOfSpeech: "adjective", case: grammaticalCase, number, gender, animate }) : null;
  }

    async function realizeNP(np, grammaticalCase = null) {
    if (np?.category !== "NP") return null;
    const targetCase = validCase(grammaticalCase || np.grammaticalCase || "nominative");
    const finishNP = async value => {
      if (!value) return null;
      let result = value;
      if (np.selfEmphasis) {
        const self = selfAdjectiveForm(np.agreement, targetCase, np.animate);
        if (!self) return null;
        result = self + " " + result;
      }
      for (const predeterminer of np.predeterminers || []) {
        const number = np.agreement.number || "singular";
        const gender = number === "plural" ? "all" : np.agreement.gender || "masculine";
        const suppliedForm = predeterminer.forms?.[number]?.[gender]?.[targetCase]
          || predeterminer.forms?.[gender]?.[targetCase]
          || predeterminer.forms?.[number === "plural" ? "plural" : np.agreement.gender]?.[targetCase];
        const form = predeterminer.fixed ? predeterminer.lemma
          : suppliedForm && typeof suppliedForm === "object"
            ? suppliedForm[np.animate ? "animate" : "inanimate"]
            : suppliedForm
          || predeterminer.forms?.default
          || await root.morphologyEngine?.inflect?.(predeterminer.lemma, {
            partOfSpeech: "adjective", case: targetCase,
            number: np.agreement.number || "singular", gender: np.agreement.gender || "masculine"
          });
        if (!form) return null;
        result = form + " " + result;
      }
      for (const modifier of np.postModifiers || []) {
        const text = modifier.category === "PP" ? await realizePP(modifier)
          : modifier.category === "Participle" ? await root.syntaxGenerator?.realizeParticiple(modifier, np.agreement, targetCase)
          : modifier.category === "RelativeClauseModifier"
            ? await root.syntaxGenerator?.realizeRelativeClause(modifier.clause, {
              ...(np.agreement || {}), animacy: np.animate ? "animate" : "inanimate", case: targetCase
            })
            : modifier.category === "Adv" ? modifier.text : null;
        if (!text) return null;
        result += (modifier.extended ? ", " : " ") + text;
      }
      for (const relativeClause of np.relativeClauses || []) {
        const text = await root.syntaxGenerator?.realizeRelativeClause(relativeClause, { ...(np.agreement || {}), animacy: np.animate ? "animate" : "inanimate", case: targetCase });
        if (!text) return null;
        result += ", " + text;
      }
      return result;
    };
    if (np.countedBy) {
      const base = await realizeNP({ ...np, countedBy: null, grammaticalCase: "genitive", caseExplicit: false }, "genitive");
      const governed = base ? inflectPronounAfterPreposition(np, base, "genitive") : null;
      const count = await realizeDeterminer(np.countedBy, np.countedBy.agreement || {}, targetCase, false);
      return finishNP(governed && count != null ? [count, np.partitiveMarker || "из", governed].filter(Boolean).join(" ") : null);
    }
    if (np.detOnly) {
      return finishNP(await realizeDeterminer(np.detOnly, np.agreement, targetCase, np.animate));
    }
    if (np.properName) {
      const form = np.properName.forms?.[targetCase];
      const base = form || (targetCase === "nominative" ? np.properName.text : null);
      if (!base) return null;
      if (np.properName.adjectivePhrase) {
        const adjective = await root.syntaxGenerator?.realizeAP?.(np.properName.adjectivePhrase, np.agreement, targetCase);
        if (!adjective) return null;
        return finishNP(adjective + " " + base);
      }
      return finishNP(base);
    }
    if (np.lexicalForms) return finishNP(np.lexicalForms[targetCase] || null);
    if (typeof np.text === "string" && np.text.trim()) return finishNP(targetCase === "nominative" || (np.caseExplicit && np.grammaticalCase === targetCase) ? np.text.trim() : null);
    if (np.quantity) {
      const value = np.quantity.surface || String(np.quantity.value ?? "");
      const unit = np.unit.text || np.unit.lemma || "";
      return finishNP(value && unit ? value + " " + unit : null);
    }
    if(np.relativePronoun){
      const number=np.agreement?.number||"singular",gender=number==="plural"?"plural":np.agreement?.gender||"masculine",animate=Boolean(np.animate);
      const forms={
        masculine:{nominative:"который",genitive:"которого",dative:"которому",accusative:animate?"которого":"который",instrumental:"которым",prepositional:"котором"},
        feminine:{nominative:"которая",genitive:"которой",dative:"которой",accusative:"которую",instrumental:"которой",prepositional:"которой"},
        neuter:{nominative:"которое",genitive:"которого",dative:"которому",accusative:"которое",instrumental:"которым",prepositional:"котором"},
        plural:{nominative:"которые",genitive:"которых",dative:"которым",accusative:animate?"которых":"которые",instrumental:"которыми",prepositional:"которых"}
      };
      return finishNP(forms[gender]?.[targetCase]||null);
    }
    if (np.reflexivePronoun) {
      return finishNP(({ nominative: "себя", genitive: "себя", dative: "себе", accusative: "себя", instrumental: "собой", prepositional: "себе" })[targetCase] || null);
    }
    if (np.pronoun) {
      return finishNP(getPersonalPronounForm(np.pronoun.lemma, targetCase));
    }
    if (np.members) {
      const members = [];
      for (const member of np.members) {
        const inflectable = member.cn || member.parts || member.members;
        const phrase = await realizeNP(inflectable ? mkNP(member, { grammaticalCase: targetCase }) : member, targetCase);
        if (!phrase) return null;
        members.push(phrase);
      }
      return finishNP(formatCoordination(members, np.conjunction));
    }
    if (np.cn?.members) {
      const members=[];
      for(const member of np.cn.members){const phrase=await realizeNP(mkNP(member,{grammaticalCase:targetCase}),targetCase);if(!phrase)return null;members.push(phrase);}
      return finishNP(formatCoordination(members,np.cn.conjunction||"и"));
    }
    if (np.collectiveQuantifier && np.cn) {
      const collective = await root.morphologyEngine?.inflect?.(np.collectiveQuantifier.lemma, {
        partOfSpeech: "noun", case: targetCase, number: "singular", gender: "neuter"
      });
      const headAgreement = { person: 3, number: "plural", gender: np.cn.head?.gender || "masculine" };
      const headNP = node("NP", {
        ...np, collectiveQuantifier: null, cn: node("CN", { ...np.cn }),
        agreement: headAgreement, grammaticalCase: "genitive", caseExplicit: true,
        predeterminers: Object.freeze([]), postModifiers: Object.freeze([]),
        relativeClauses: Object.freeze([]), selfEmphasis: false
      });
      const head = await realizeNP(headNP, "genitive");
      return collective && head ? finishNP(collective + " " + head) : null;
    }
    if (np.cn?.determiner?.lemma === "много") {
      const number = np.cn.head?.numberRestriction === "singular" || np.cn.head?.countability === "mass" ? "singular" : "plural";
      const headAgreement = { person: 3, number, gender: np.cn.head?.gender || "masculine" };
      const headNP = node("NP", {
        ...np, cn: node("CN", { ...np.cn, determiner: null }),
        agreement: headAgreement, grammaticalCase: "genitive", caseExplicit: true,
        predeterminers: Object.freeze([]), postModifiers: Object.freeze([]),
        relativeClauses: Object.freeze([]), selfEmphasis: false
      });
      const head = await realizeNP(headNP, "genitive");
      return head ? finishNP("много " + head) : null;
    }
    if (np.cn?.numeral) {
      const phrase = await realizeNumeralCN(np.cn, np.agreement, targetCase, np.animate);
      if (!phrase) return null;
      if (np.cn.determiner?.quant) {
        const det = { ...np.cn.determiner, numeral: null };
        const quant = await realizeDeterminer(det, np.agreement, targetCase, np.animate);
        if (quant) return phrase.split(" ").length > 1
          ? phrase.replace(/^\S+/u, first => first + " " + quant) : quant + " " + phrase;
      }
      return phrase;
    }
    const morphology = root.morphologyEngine;
    if (typeof morphology?.realizePhrase !== "function") return null;
    let parts = [];
    if (np.cn) {
      const headIndex = np.cn.modifiers.length;
      parts = np.cn.modifiers.map(modifier => ({
        lemma: modifier.lemma,
        partOfSpeech: "adjective",
        agreeWith: headIndex,
        features: {
          case: targetCase,
          number: np.agreement.number,
          gender: np.agreement.gender,
          animate: np.animate
        }
      }));
      parts.push({
        lemma: np.cn.head.lemma,
        partOfSpeech: "noun",
        features: {
          case: targetCase,
          number: np.agreement.number,
          animate: np.animate
        }
      });
    } else if (np.parts) {
      let headIndex = np.parts.findIndex(part => part?.partOfSpeech === "noun");
      if (headIndex < 0) return null;
      parts = np.parts.map((part, index) => {
        const features = { ...(part.features || {}) };
        if (index === headIndex) {
          features.case = targetCase;
          features.number = np.agreement.number;
          features.animate = np.animate;
        } else if (part.partOfSpeech === "adjective") {
          features.case = targetCase;
          features.number = np.agreement.number;
          features.gender = np.agreement.gender;
        }
        return { ...part, features };
      });
    } else {
      return null;
    }
    for (const part of parts) {
      if (!["noun", "adjective"].includes(part.partOfSpeech)) continue;
      const features = {
        ...(part.features || {}),
        partOfSpeech: part.partOfSpeech
      };
      const form = await morphology.inflect?.(part.lemma, features);
      if (!form) return null;
    }
    let realized = String(await morphology.realizePhrase(parts) || "").trim();
    if (!realized) return null;
    if (np.cn?.determiner) {
      const determiner = await realizeDeterminer(np.cn.determiner, np.agreement, targetCase, np.animate);
      if (determiner == null) return null;
      if (determiner) realized = determiner + " " + realized;
    }
    for (const item of np.cn?.relationalComplements || []) {
      const complement = await realizeNP(item.phrase, item.frame.case);
      if (!complement) return null;
      realized += " " + [item.frame.preposition, complement].filter(Boolean).join(" ");
    }
    for (const modifier of np.cn?.postModifiers || []) {
      const text = modifier.category === "PP"
        ? await realizePP(modifier)
        : modifier.category === "Participle"
          ? await root.syntaxGenerator?.realizeParticiple(modifier, np.agreement, targetCase)
          : modifier.category === "RelativeClauseModifier"
            ? await root.syntaxGenerator?.realizeRelativeClause(modifier.clause, {
              ...(np.agreement || {}), animacy: np.animate ? "animate" : "inanimate", case: targetCase
            })
            : modifier.category === "Adv" ? modifier.text
              : await root.syntaxGenerator?.realizeAP(modifier, np.agreement, targetCase);
      if (!text) return null;
      realized += (modifier.extended ? ", " : " ") + text;
    }
    for (const apposition of np.cn?.appositions || []) {
      const text = await realizeNP(apposition, targetCase);
      if (!text) return null;
      realized += " " + text;
    }
    for (const sentence of np.cn?.sententialComplements || []) {
      const text = await root.syntaxGenerator?.realizeStructure?.(sentence, true);
      if (!text) return null;
      realized += ", " + text;
    }
    for (const relativeClause of np.cn?.relativeClauses || []) {
      const text = await root.syntaxGenerator?.realizeRelativeClause(relativeClause, { ...(np.agreement || {}), animacy: np.animate ? "animate" : "inanimate", case: targetCase });
      if (!text) return null;
      realized += ", " + text;
    }
    return finishNP(realized);
  }

    return Object.freeze({ realizeDeterminer, realizeNP });
  }

  root.createRussianNPRealization = createRussianNPRealization;
})();
