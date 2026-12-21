(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function verifiedProperty(knowledge, key) {
    const facts = knowledge?.registry?.facts || [];
    return facts.find(fact =>
      fact.key === "properties." + key
      && fact.verification?.status === "verified"
    ) || null;
  }

  async function plan(analysis, context = {}, knowledge = null) {
    if (analysis?.discourse?.speechAct !== "Greeting") return null;
    const tokens = analysis?.lexical?.tokens || [];
    if (tokens.length !== 1) return null;
    const incoming = tokens[0].candidates?.find(candidate =>
      candidate.partOfSpeech === "interjection");
    if (!incoming) return null;

    const morphology = root.morphologyEngine;
    if (typeof morphology?.getLexicalEntries !== "function"
      || typeof morphology?.getLexicalEntry !== "function") return null;

    const incomingLexical = await morphology.getLexicalEntry(incoming.lemma, "interjection");
    const register = incomingLexical?.communicative?.register || "informal";
    const candidates = await morphology.getLexicalEntries({
      partOfSpeech: "interjection",
      responseAct: "reciprocal-greeting",
      register
    });
    if (!candidates.length) return null;

    // Response content is selected independently from the incoming lexical item.
    const alternatives = candidates.filter(candidate => candidate.lemma !== incoming.lemma);
    const selected = (alternatives.length ? alternatives : candidates)
      .slice()
      .sort((left, right) => left.lemma.localeCompare(right.lemma, "ru"))[0];
    const surface = selected.paradigm?.interjection?.forms?.[0] || selected.lemma;

    const greetingCapability = verifiedProperty(knowledge, "responds_to_greetings");
    const conversationCapability = verifiedProperty(knowledge, "supports_general_conversation");
    const greetingTone = verifiedProperty(knowledge, "greeting_tone");
    const evidence = [greetingCapability, conversationCapability, greetingTone]
      .filter(Boolean)
      .map(fact => ({
        factId: fact.id,
        key: fact.key,
        value: fact.value,
        sourceEntryId: fact.source?.entryId || null
      }));

    return {
      schema: "knowcraft.communicative-content-plan",
      version: 1,
      communicativeGoal: "maintain-social-contact",
      responseAct: "reciprocal-greeting",
      sourceSpeechAct: analysis.discourse.speechAct,
      context: {
        hasDialogueHistory: Boolean(context?.lastAssistant
          || context?.recent?.some(turn => turn.role === "assistant")),
        topic: context?.topic || null,
        previousAssistantAct: context?.lastAssistant?.act || null
      },
      content: {
        kind: "lexical-discourse-act",
        category: "interjection",
        lemma: selected.lemma,
        surface,
        register,
        source: "communicative-lexicon",
        independentOfInput: selected.lemma !== incoming.lemma
      },
      interactionPolicy: {
        greetingTone: greetingTone?.value || null,
        generalConversationSupported: conversationCapability?.value === true
      },
      grounding: {
        status: greetingCapability?.value === true ? "verified" : "not-available",
        evidence
      }
    };
  }

  root.communicativeContentPlanner = Object.freeze({ plan });
})();
