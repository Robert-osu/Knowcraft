/*
 * Семантическая классификация специальных диалоговых запросов.
 * Работает только с каноническим исправленным текстом и уже построенной
 * морфологической разметкой; не запускает параллельный анализатор.
 */
(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9]+/giu, " ").trim().replace(/\s+/gu, " ");
  }

  function isConversationSummaryRequest(value) {
    const text = normalize(value);
    return /(?:о чем я говорил|о чем мы говорили|что я обсуждал|что мы обсуждали|что обсуждали|напомни (?:мне )?(?:разговор|обсуждение|к чему пришли)|к чему мы пришли|что мы решили|что я спрашивал|что я спрашивала|напомни контекст|кратко перескажи (?:разговор|обсуждение))/.test(text);
  }

  function isSubstantiveConversationMessage(value) {
    const text = normalize(value);
    if (!text || isConversationSummaryRequest(text)) return false;
    return !/^(?:о чем|про что|почему|зачем|как|подробнее|а подробнее|что дальше|а дальше|и что|а если)$/.test(text);
  }

  function isAssistantCapabilitiesRequest(value) {
    const phrase = normalize(value);
    return /^(а )?(что ты можешь рассказать|что можешь рассказать|о чем ты можешь рассказать|что ты знаешь|что ты умеешь|что ты можешь|чем ты можешь помочь|чем можешь помочь|какой помощи ты можешь оказать|какой помощи|какая помощь|какую помощь ты можешь оказать|какую помощь|в чем ты можешь помочь|в чем можешь помочь|с чем ты можешь помочь|с чем можешь помочь|чем именно ты можешь помочь|чем именно можешь помочь|какие у тебя возможности|какие темы ты знаешь)$/.test(phrase);
  }
  function isAssistantActivityRequest(tokens = [], discourse = null) {
    if (discourse?.speechAct !== "Question" || discourse?.questionWord !== "что") return false;
    return (Array.isArray(tokens) ? tokens : []).some(token =>
      (token.candidates || []).some(candidate => {
        if (candidate.partOfSpeech !== "verb" || candidate.lemma !== "делать") return false;
        const features = candidate.features || {};
        const variants = Array.isArray(features.variants) && features.variants.length ? features.variants : [features];
        return variants.some(item => item.person === 2 && item.number === "singular" && item.tense === "present");
      })
    );
  }

  function matchesAssistantCapabilitiesRequest(value, tokens = []) {
    if (isAssistantCapabilitiesRequest(value)) return true;
    const text = normalize(value);
    const lemmas = new Set((Array.isArray(tokens) ? tokens : []).flatMap(token =>
      (token.candidates || []).map(candidate => normalize(candidate.lemma)).filter(Boolean)));
    const hasHelpNoun = lemmas.has("помощь");
    const hasHelpVerb = lemmas.has("помочь") || lemmas.has("помогать");
    const startsWithInterrogative = /^(?:а )?(?:как|чем|в чем|с чем|какую|какая|какой)(?: |$)/u.test(text);
    return (hasHelpNoun && startsWithInterrogative)
      || (hasHelpVerb && /^(?:а )?(?:чем|с чем|в чем)(?: .*)?$/u.test(text));
  }

  function classifyLiveViewCountQuestion(text, discourse) {
    if (discourse?.speechAct !== "Question" || discourse?.questionWord !== "сколько") return false;
    const phrase = normalize(text);
    return /(?:^| )сколько(?: |$)/u.test(phrase)
      && /(?:^| )(?:видишь|видно|перед тобой|перед собой|в поле зрения|в кадре|в моем обзоре|в моем поле зрения)(?: |$)/u.test(phrase);
  }

  function classifyUnverifiedDisclosureConsent(value, discourse) {
    const phrase = normalize(value);
    const approvals = new Set([
      "да", "давай", "конечно", "ага", "угу", "расскажи",
      "расскажи мне", "да расскажи", "да можешь", "хочу", "можно"
    ]);
    const declines = new Set([
      "нет", "не", "не надо", "не нужно", "не хочу", "не рассказывай",
      "отмена", "нет не надо", "нет не нужно", "не нужно рассказывать"
    ]);
    if (approvals.has(phrase) || discourse?.speechAct === "Agreement") return "approve";
    if (declines.has(phrase) || discourse?.speechAct === "Objection") return "decline";
    return null;
  }

  function resolve({ text, tokens = [], discourse = null } = {}) {
    const summaryRequest = isConversationSummaryRequest(text);
    const capabilitiesRequest = !summaryRequest && matchesAssistantCapabilitiesRequest(text, tokens);
    const activityRequest = !summaryRequest && !capabilitiesRequest && isAssistantActivityRequest(tokens, discourse);
    const normalized = normalize(text);
    const verificationSkip = /^(?:пропустить|не хочу отвечать|позже|отмена)$/.test(normalized);
    const verificationUnclear = /(?:^| )(?:по моему опыту|на практике|я видел|я наблюдал|я проверял|я пробовал|кажется|вроде|не уверен|не знаю)(?:$| )/.test(normalized);
    const verificationReply = verificationSkip ? "verification_prompt_skip"
      : discourse?.speechAct === "Agreement" ? "verification_prompt_supports"
      : discourse?.speechAct === "Objection" ? "verification_prompt_refutes"
      : verificationUnclear ? "verification_prompt_unclear" : null;
    return Object.freeze({
      type: summaryRequest ? "conversation_summary_request"
        : capabilitiesRequest ? "assistant_capabilities_request"
          : activityRequest ? "assistant_activity_request" : null,
      verificationReply,
      liveViewCountQuestion: classifyLiveViewCountQuestion(text, discourse),
      unverifiedDisclosureConsent: classifyUnverifiedDisclosureConsent(text, discourse),
      substantive: isSubstantiveConversationMessage(text)
    });
  }

  root.SemanticDialogueIntents = Object.freeze({
    resolve,
    isConversationSummaryRequest,
    isSubstantiveConversationMessage,
    isAssistantCapabilitiesRequest,
    isAssistantActivityRequest,
    matchesAssistantCapabilitiesRequest,
    classifyLiveViewCountQuestion,
    classifyUnverifiedDisclosureConsent
  });
})();
