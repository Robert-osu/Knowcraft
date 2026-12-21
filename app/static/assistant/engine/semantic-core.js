(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const VERSION = 1;

  function buildLexicalNode(reading, lexical) {
    const grammar = root.russianGrammar;
    const adapter = root.gfRglAdapter;
    if (!grammar || !adapter || !lexical) return null;

    switch (reading.partOfSpeech) {
      case "noun": {
        const head = grammar.mkN(reading.lemma, lexical);
        const phrase = head && adapter.construct("UseN", head);
        return phrase?.ok ? { gfCategory: "CN", value: phrase.value } : null;
      }
      case "adjective": {
        const adjective = grammar.mkA(reading.lemma);
        const phrase = adjective && adapter.construct("PositA", adjective);
        return phrase?.ok ? { gfCategory: "AP", value: phrase.value } : null;
      }
      case "verb": {
        const verb = grammar.mkV(reading.lemma, {
          aspect: lexical.aspect || "unknown",
          reflexive: Boolean(lexical.reflexive)
        });
        const phrase = verb && adapter.construct("UseV", verb);
        return phrase?.ok ? { gfCategory: "VP", value: phrase.value } : null;
      }
      case "pronoun": {
        const pronoun = grammar.mkPron(reading.lemma);
        const phrase = pronoun && adapter.construct("UsePron", pronoun);
        return phrase?.ok ? { gfCategory: "NP", value: phrase.value } : null;
      }
      case "interjection": {
        const interjection = grammar.mkInterj(reading.lemma);
        const utterance = interjection && adapter.construct("UttInterj", interjection);
        return utterance?.ok ? { gfCategory: "Utt", value: utterance.value } : null;
      }
      default:
        return null;
    }
  }

  async function analyze(correctedText, options = {}) {
    const text = String(correctedText ?? "");
    if (!text.trim()) throw new TypeError("SemanticCore requires corrected text.");

    await root.gfRglAdapterReady;
    if (!root.morphologyEngine || !root.russianGrammar || !root.gfRglAdapter) {
      throw new Error("SemanticCore grammar dependencies are unavailable.");
    }

    await root.morphologyEngine.loadLexicon();
    const lexicalAnalysis = await root.morphologyEngine.analyzeSentence(text, { parse: false });
    const tokens = [];

    for (const token of lexicalAnalysis.tokens) {
      const candidates = [];
      for (const reading of token.readings) {
        const lexical = await root.morphologyEngine.getLexicalEntry(reading.lemma, reading.partOfSpeech);
        const grammarNode = buildLexicalNode(reading, lexical);
        candidates.push({
          lemma: reading.lemma,
          partOfSpeech: reading.partOfSpeech,
          features: { ...reading.features },
          gf: grammarNode
            ? { category: grammarNode.gfCategory, value: grammarNode.value }
            : null,
          gfStatus: grammarNode ? "constructed" : "lexical-only"
        });
      }
      tokens.push({
        index: token.index,
        surface: token.surface,
        normalized: token.normalized,
        span: { start: token.start, end: token.end },
        unknown: token.unknown,
        ambiguous: token.ambiguous,
        candidates
      });
    }

    const isStandaloneGreeting = tokens.length === 1
      && tokens[0].candidates.some(candidate => candidate.partOfSpeech === "interjection");

    const result = {
      schema: "knowcraft.semantic-analysis",
      version: VERSION,
      source: { text, origin: "corrected-message" },
      grammar: {
        source: root.gfRglAdapter.source,
        adapterVersion: root.gfRglAdapter.version,
        coverageLoaded: Boolean(root.gfRglCoverage)
      },
      lexical: {
        status: lexicalAnalysis.status,
        tokenCount: tokens.length,
        unknownTokenCount: tokens.filter(token => token.unknown).length,
        ambiguousTokenCount: tokens.filter(token => token.ambiguous).length,
        tokens
      },
      syntax: {
        status: "not-built",
        reason: "No sentence-level parser is connected to the semantic core yet."
      },
      discourse: isStandaloneGreeting
        ? { speechAct: "Greeting", status: "resolved", source: "single-token-interjection" }
        : { speechAct: null, status: "not-resolved", reason: "Sentence-level context is required." }
    };

    if (options.includeLattice !== false) result.lexical.lattice = lexicalAnalysis.lattice;
    return result;
  }

  root.semanticCore = Object.freeze({
    schema: "knowcraft.semantic-core",
    version: VERSION,
    analyze,
    buildLexicalNode
  });

  window.addEventListener("knowcraft:assistant-corrected-message", async event => {
    const detail = event.detail || {};
    try {
      const analysis = await analyze(detail.text);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-semantic-analysis", {
        detail: {
          requestId: detail.requestId ?? null,
          receivedAt: detail.receivedAt ?? null,
          corrections: Array.isArray(detail.corrections) ? detail.corrections : [],
          analysis
        }
      }));
    } catch (error) {
      console.error("[Knowcraft semantic core] Analysis failed:", error);
      window.dispatchEvent(new CustomEvent("knowcraft:assistant-semantic-analysis-error", {
        detail: {
          requestId: detail.requestId ?? null,
          message: String(error?.message || error)
        }
      }));
    }
  });
})();
