(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  // Verb frames, valency-driven constructors and slash/complement operations.
  // Shared grammar primitives and the VP constructor are injected by the owner.
  const VALENCY_URL = "/static/assistant/knowledge/russian-verb-valency.json?v=16";

  root.createRussianGrammarVerbs = function createRussianGrammarVerbs({
    node, normalize, normalizeFeatures, validCase, resolveClauseRelation,
    mkVP, CASES, getPrepositionCases, matchesPrepositionForm
  }) {
      let valencyPromise = null;

      async function loadValencyLexicon() {
        if (!valencyPromise) {
          valencyPromise = fetch(VALENCY_URL, { credentials: "same-origin", cache: "force-cache" })
            .then(async response => {
              if (!response.ok) throw new Error("Russian verb valency lexicon unavailable: " + response.status);
              const data = await response.json();
              if (data?.schema !== "knowcraft.russian-verb-valency" || !Array.isArray(data.verbs)) {
                throw new Error("Invalid Russian verb valency lexicon.");
              }
              const verbs = new Map();
              for (const entry of data.verbs) {
                const frameTypes = { V: [], V2: ["NP"], V3: ["NP", "NP"], VV: ["VP"], VS: ["S"], VQ: ["QS"], VA: ["AP"], V2V: ["NP", "VP"], V2S: ["NP", "S"], V2Q: ["NP", "QS"], V2A: ["NP", "AP"] };
                if (!entry?.lemma) continue;
                if (entry.status === "unknown") {
                  if (entry.category != null || entry.complements?.length) continue;
                  const key = normalize(entry.lemma);
                  if (!verbs.has(key)) verbs.set(key, Object.freeze({
                    lemma: key, status: "unknown", aspect: entry.aspect || "unknown",
                    category: null, complements: Object.freeze([]), alternatives: Object.freeze([])
                  }));
                  continue;
                }
                if (!Object.prototype.hasOwnProperty.call(frameTypes, entry.category)
                  || !["imperfective","perfective"].includes(entry.aspect)) continue;
                const validateFrame = (category, complements) => {
                  const expectedTypes = frameTypes[category];
                  if (!expectedTypes || !Array.isArray(complements) || complements.length !== expectedTypes.length) return null;
                  const invalid = complements.some((item, index) => {
                    const expectedType = expectedTypes[index];
                    if (expectedType === "NP") return !CASES.has(item.case)
                      || (item.preposition && typeof item.preposition !== "string");
                    if (item.category !== expectedType) return true;
                    if (item.preposition && typeof item.preposition !== "string") return true;
                    return item.case != null && !CASES.has(item.case);
                  });
                  if (invalid) return null;
                  return Object.freeze(complements.map((item, index) => Object.freeze({
                    ...item, category: item.category || expectedTypes[index]
                  })));
                };
                const complements = validateFrame(entry.category, entry.complements);
                if (!complements) continue;
                const alternatives = [];
                for (const alternative of (Array.isArray(entry.alternatives) ? entry.alternatives : [])) {
                  const frames = validateFrame(alternative?.category, alternative?.complements);
                  if (frames) alternatives.push(Object.freeze({ category: alternative.category, complements: frames }));
                }
                const key = normalize(entry.lemma);
                if (!verbs.has(key)) verbs.set(key, Object.freeze({
                  ...entry, lemma: key, complements,
                  alternatives: Object.freeze(alternatives)
                }));
              }
              return { data, verbs };
            })
            .catch(error => {
              valencyPromise = null;
              throw error;
            });
        }
        return valencyPromise;
      }

      function mkV(lemma, options = {}) {
        if (!lemma) return null;
        const features = normalizeFeatures({
          aspect: options.aspect || "unknown",
          voice: options.voice || "active",
          ...(options.features || {})
        });
        if (!features) return null;
        return node("V", {
          lemma: normalize(lemma),
          aspect: features.aspect,
          voice: features.voice,
          features,
          reflexive: options.reflexive ?? /ся$|сь$/u.test(normalize(lemma)),
          participles: options.participles && typeof options.participles === "object" ? Object.freeze({ ...options.participles }) : null
        });
      }
    
      function mkVV(verb, complement = { category: "VP" }) {
        const base = typeof verb === "string" ? mkV(verb) : verb;
        if (!base || complement?.category !== "VP") return null;
        return node("VV", { verb: base, complements: Object.freeze([{ category: "VP", role: complement.role || "verb-complement" }]) });
      }
    
      function mkVS(verb, complement = { category: "S", conjunction: "что" }) {
        const base = typeof verb === "string" ? mkV(verb) : verb;
        const conjunction = normalize(complement?.conjunction || "что");
        if (!base || complement?.category !== "S" || !["что", "как", "чтобы"].includes(conjunction)) return null;
        return node("VS", { verb: base, complements: Object.freeze([{
          category: "S", role: complement.role || "clause-complement",
          conjunction, clauseRelation: resolveClauseRelation(conjunction, "complement")
        }]) });
      }
    
      function mkVerbComplementType(category, verb, complements) {
        const base = typeof verb === "string" ? mkV(verb) : verb;
        if (!base || !Array.isArray(complements)) return null;
        return node(category, { verb: base, complements: Object.freeze(complements.map(item => Object.freeze({ ...item }))) });
      }
    
      // Impersonal possibility is distinct from personal ability (can_VV).
      // Negation belongs to the modal, not to the embedded action.
      function mkModalVP(modal, complement, options = {}) {
        if (!["можно", "нельзя"].includes(modal) || complement?.category !== "VP") return null;
        if (complement.features?.polarity === "negative") return null;
        return node("VP", {
          impersonalModal: modal,
          complements: Object.freeze([complement]),
          adverbials: Object.freeze([]),
          postModifiers: Object.freeze([]),
          features: Object.freeze({ tense: "present", mood: "indicative", polarity: "positive", ...options.features })
        });
      }
    
    
      function mkComplVV(verb, vp) {
        if (vp?.category !== "VP") return null;
        const phrase = mkVP(verb, [vp]);
        return phrase && verb?.modalLemma ? node("VP", { ...phrase, modalLemma: verb.modalLemma }) : phrase;
      }
      function mkComplVS(verb, sentence) { return mkVP(verb, [sentence]); }
      function mkComplVQ(verb, question) { return mkVP(verb, [question]); }
      function mkComplVA(verb, ap) { return mkVP(verb, [ap]); }
      function mkVQ(verb, complement = { category: "QS" }) {
        return mkVerbComplementType("VQ", verb, [{ category: "QS", role: "question-complement", ...complement }]);
      }
      function mkV2Q(verb, object = { case: "accusative" }, question = { category: "QS" }) {
        return mkVerbComplementType("V2Q", verb, [{ ...object, category: "NP" }, { ...question, category: "QS", role: "question-complement" }]);
      }
      function insertSlashComplement(slash, phrase) {
        if (slash?.category !== "VPSlash" || !phrase) return null;
        const expected = slash.gap?.category || "NP";
        if (expected === "NP" ? !["NP", "IP", "RP"].includes(phrase.category) : phrase.category !== expected) return null;
        const index = Number.isInteger(slash.gapIndex) ? slash.gapIndex : slash.slashKind === "second-object" ? slash.complements.length : 0;
        if (index < 0 || index > slash.complements.length) return null;
        const complements = slash.complements.slice();
        complements.splice(index, 0, phrase);
        return { complements, index };
      }
      function mkSlashV2a(verb) {
        if (verb?.category !== "V2") return null;
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0], category: "NP" }), complements: Object.freeze([]), gapIndex: 0, slashKind: "object" });
      }
      function mkSlash2V3(verb, insertedNP) {
        if (verb?.category !== "V3" || insertedNP?.category !== "NP" || !verb.complements?.[1]) return null;
        // GF Slash2V3 inserts the first object and leaves the second object as the gap.
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[1], category: "NP" }), complements: Object.freeze([insertedNP]), gapIndex: 1, slashKind: "second-object" });
      }
      function mkSlash3V3(verb, insertedNP) {
        if (verb?.category !== "V3" || insertedNP?.category !== "NP" || !verb.complements?.[0]) return null;
        // GF Slash3V3 inserts the second object and leaves the first object as the gap.
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0], category: "NP" }), complements: Object.freeze([insertedNP]), gapIndex: 0, slashKind: "first-object" });
      }
      function mkSlashV2V(verb, vp) {
        if (verb?.category !== "V2V" || vp?.category !== "VP") return null;
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([vp]), gapIndex: 0, slashKind: "object-before-infinitive" });
      }
      function mkSlashV2S(verb, sentence) {
        if (verb?.category !== "V2S" || sentence?.category !== "S") return null;
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([sentence]), gapIndex: 0, slashKind: "object-before-clause" });
      }
      function mkSlashV2Q(verb, question) {
        if (verb?.category !== "V2Q" || question?.category !== "QS") return null;
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([question]), gapIndex: 0, slashKind: "object-before-question" });
      }
      function mkSlashV2A(verb, ap) {
        if (verb?.category !== "V2A" || ap?.category !== "AP") return null;
        return node("VPSlash", { verb, gap: Object.freeze({ ...verb.complements[0] }), complements: Object.freeze([ap]), gapIndex: 0, slashKind: "object-before-predicative" });
      }
      function mkSlashVV(verb, slash) {
        if (verb?.category !== "VV" || slash?.category !== "VPSlash") return null;
        return node("VPSlash", { ...slash, verb, embeddedSlash: slash, complements: Object.freeze([]), slashKind: "modal-" + slash.slashKind });
      }
      function matchesVerbComplementFrame(frame, phrase, prepositionText = null) {
        if ((frame?.category || "NP") !== "NP" || !["NP", "IP", "RP"].includes(phrase?.category)) return false;
        if (frame.case && phrase.caseExplicit && phrase.grammaticalCase !== frame.case) return false;
        if (frame.preposition) {
          if (!prepositionText || !matchesPrepositionForm(frame.preposition, prepositionText)) return false;
          if (!getPrepositionCases(prepositionText)?.includes(frame.case)) return false;
        }
        return true;
      }
      function mkVPSlashPrep(vp, prep) {
        if (vp?.category !== "VP" || prep?.category !== "Prep") return null;
        const gapIndex = (vp.verb.complements || []).findIndex((frame, index) =>
          matchesVerbComplementFrame(frame, vp.complements[index], prep.text)
          && frame.case === prep.grammaticalCase
        );
        if (gapIndex < 0) return null;
        const frame = vp.verb.complements[gapIndex];
        return node("VPSlash", {
          verb: vp.verb,
          gap: Object.freeze({ category: "NP", case: frame.case, preposition: frame.preposition }),
          complements: Object.freeze(vp.complements.filter((_, index) => index !== gapIndex)),
          gapIndex,
          adverbials: vp.adverbials,
          features: vp.features,
          slashKind: "prepositional"
        });
      }
      function mkComplSlash(slash, phrase) {
        if (slash?.category !== "VPSlash" || !phrase) return null;
        const verb = slash.verb;
        if (verb?.category === "V2V" && slash.slashKind === "v2v-embedded-object") {
          const completed = mkComplSlash(slash.embeddedSlash, phrase);
          return completed ? mkVP(verb, [...(slash.complements || []), completed], {
            adverbials: slash.adverbials || [],
            features: slash.features || {}
          }) : null;
        }
        if (verb?.category === "VV") {
          const completed = mkComplSlash(slash.embeddedSlash, phrase);
          return completed ? mkVP(verb, [completed], { adverbials: slash.adverbials || [], features: slash.features || {} }) : null;
        }
        const inserted = insertSlashComplement(slash, phrase);
        return inserted ? mkVP(verb, inserted.complements, {
          adverbials: slash.adverbials || [],
          features: slash.features || {}
        }) : null;
      }
      function mkSlashV2VNP(verb, object, slash) {
        if (verb?.category !== "V2V" || object?.category !== "NP" || slash?.category !== "VPSlash") return null;
        return node("VPSlash", {
          verb, gap: slash.gap,
          complements: Object.freeze([object]),
          gapIndex: 1,
          embeddedSlash: slash,
          slashKind: "v2v-embedded-object",
          adverbials: slash.adverbials || [],
          features: slash.features || {}
        });
      }
      function mkVA(verb) { return mkVerbComplementType("VA", verb, [{ category: "AP", case: "instrumental", role: "predicative" }]); }
      function mkV2V(verb, object = { case: "accusative" }) { return mkVerbComplementType("V2V", verb, [{ ...object, category: "NP" }, { category: "VP", role: "verb-complement" }]); }
      function mkV2S(verb, object = { case: "accusative" }, clause = { conjunction: "что" }) { return mkVerbComplementType("V2S", verb, [{ ...object, category: "NP" }, { ...clause, category: "S", role: "clause-complement" }]); }
      function mkV2A(verb, object = { case: "accusative" }) { return mkVerbComplementType("V2A", verb, [{ ...object, category: "NP" }, { category: "AP", case: "instrumental", role: "predicative" }]); }
      function mkV2(verb, complement = { case: "accusative" }) {
        const base = typeof verb === "string" ? mkV(verb) : verb;
        if (!base || !complement?.case) return null;
        return node("V2", {
          verb: base,
          complements: Object.freeze([{ role: complement.role || "object", case: validCase(complement.case), preposition: complement.preposition || null }])
        });
      }
    
      function mkV3(verb, firstComplement, secondComplement) {
        const base = typeof verb === "string" ? mkV(verb) : verb;
        if (!base || !firstComplement?.case || !secondComplement?.case) return null;
        return node("V3", {
          verb: base,
          complements: Object.freeze([
            { role: firstComplement.role || "first", case: validCase(firstComplement.case), preposition: firstComplement.preposition || null },
            { role: secondComplement.role || "second", case: validCase(secondComplement.case), preposition: secondComplement.preposition || null }
          ])
        });
      }
    
      async function getVerbValency(lemma) {
        const { verbs } = await loadValencyLexicon();
        const entry = verbs.get(normalize(lemma));
        if (!entry) return Object.freeze({ status: "unknown", lemma: normalize(lemma),
          category: null, complements: Object.freeze([]), alternatives: Object.freeze([]) });
        if (entry.status === "unknown") return entry;
        return Object.freeze({ status: "known", ...entry });
      }

      async function getVerb(lemma) {
        const valency = await getVerbValency(lemma);
        if (valency.status !== "known") return null;
        const entry = valency;
        const base = mkV(entry.lemma, entry);
        const createFrameVerb = frame => {
          if (frame.category === "V") return base;
          if (frame.category === "V2") return mkV2(base, frame.complements[0]);
          if (frame.category === "V3") return mkV3(base, frame.complements[0], frame.complements[1]);
          return mkVerbComplementType(frame.category, base, frame.complements);
        };
        const primary = createFrameVerb(entry);
        if (!primary) return null;
        const alternatives = entry.alternatives.map(createFrameVerb).filter(Boolean);
        return alternatives.length ? Object.freeze({ ...primary, alternatives: Object.freeze(alternatives) }) : primary;
      }

    return Object.freeze({
      loadValencyLexicon,
      matchesVerbComplementFrame,
      mkV,
      mkVV,
      mkVS,
      mkVerbComplementType,
      mkModalVP,
      mkComplVV,
      mkComplVS,
      mkComplVQ,
      mkComplVA,
      mkVQ,
      mkV2Q,
      insertSlashComplement,
      mkSlashV2a,
      mkSlash2V3,
      mkSlash3V3,
      mkSlashV2V,
      mkSlashV2S,
      mkSlashV2Q,
      mkSlashV2A,
      mkSlashVV,
      mkVPSlashPrep,
      mkComplSlash,
      mkSlashV2VNP,
      mkVA,
      mkV2V,
      mkV2S,
      mkV2A,
      mkV2,
      mkV3,
      getVerb,
      getVerbValency
    });
  };
})();
