(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalize(value) {
    return String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е").trim();
  }

  // TRANSITIONAL LEGACY GENERATOR.
  // Do not add new canned replies, phrase tables, or question-pattern -> fixed-text
  // branches here. Replace this implementation with semantic response planning:
  // consume the corrected message's semantic representation, use graph-backed facts
  // when the utterance needs knowledge, construct an utterance plan, and realize it
  // through utterance-planner.js + syntax-generator.js (GF/RGL).
  // See docs/assistant-response-generation.md. Existing branches remain only until
  // that pipeline is implemented; they are not the target architecture.
  function generate(_question, _knowledge, _intent, _dialogueContext = null) {
    // Disabled compatibility API: canned conversational replies are not allowed.
    // Ordinary messages are handled by semantic-core -> knowledge-service ->
    // response-planner -> utterance/syntax realization.
    const legacyGenerator = () => {
    const q = normalize(question).replace(/[^а-яa-z0-9 ]/giu, " ").replace(/\s+/gu, " ").trim();
    let text = "";
    let questionType = "";
    let sourceEntryIds = [];
    if (intent === "ambiguous_action") {
      text = "Я поняла это как вопрос о возможности, а не как команду. Если хочешь поручить действие, сформулируй его прямо.";
      questionType = "capability-clarification";
    } else if (/^(?:привет|здравствуй|здравствуйте|хай|доброе утро|добрый день|добрый вечер)(?: комплекс)?$/u.test(q)) {
      text = "Привет! Я на связи. Что хочешь узнать?";
      questionType = "greeting";
    } else if (/^(?:спасибо|спс|благодарю|спасибо большое|очень помогла|очень помог)$/u.test(q)) {
      text = "Пожалуйста! Если понадобится, продолжим.";
      questionType = "thanks";
    } else if (/^(?:(?:что|че|чо) (?:ты )?)?(?:делаешь|делаеш|делешь|далешь)(?: сейчас)?(?: комплекс)?$/.test(q)
      || /^(?:чем (?:ты )?)?занимаешься(?: сейчас)?(?: комплекс)?$/.test(q)) {
      text = "Сейчас я обрабатываю твой вопрос и готова помочь с Knowcraft.";
      questionType = "current-activity";
    } else if (/^(?:как дела|как ты|как жизнь|как поживаешь|ты тут|ты здесь|ты работаешь|че дела|чо дела|че как|чё как)$/u.test(q)) {
      text = "Я на связи и готова продолжить разговор. Что обсудим?";
      questionType = "small-talk";
    } else if (/^(?:о чем поболтать|о чем поговорить|о чем можем поговорить|о чем можем поболтать|предложи темы|предложи тему|какие темы обсудим|какие темы ты знаешь)$/u.test(q)) {
      const labels = {
        project: "идее и назначении Knowcraft",
        "assistant-role": "роли Комплекса",
        gameplay: "игровом мире и его механиках",
        mining: "добыче ресурсов",
        controls: "управлении роботом",
        scan: "сканировании территории",
        "world-concepts": "объектах игрового мира",
        player: "твоём игровом персонаже"
      };
      const seen = new Set();
      const topics = [];
      for (const entry of knowledge?.entries || []) {
        const label = labels[entry?.topic];
        const example = (entry?.questions || []).find(value => String(value || "").trim());
        if (entry?.verification?.status !== "verified" || !label || !example || seen.has(entry.topic)) continue;
        seen.add(entry.topic);
        topics.push({ label, example: String(example).trim(), id: entry.id });
      }
      if (topics.length) {
        text = "Можем обсудить:\n" + topics.slice(0, 6).map(item => "• " + item.label + " — например: «" + item.example + "»").join("\n");
        sourceEntryIds = topics.slice(0, 6).map(item => item.id);
      } else {
        text = "Пока в подтверждённой базе нет тем, которые я могу предложить.";
      }
      questionType = "topic-suggestions";
    } else if (/^(?:можешь ли ты|ты можешь|сможешь ли ты|умеешь ли ты)\b/u.test(q) && /\?$/u.test(String(question || "").trim())) {
      text = "Я поняла это как вопрос о возможности, а не как команду. Уточни, что именно ты хочешь узнать или поручить.";
      questionType = "capability-clarification";
    }
    if (!text && dialogueContext && (intent === "continuation" || intent === "feedback")) {
      const recent = Array.isArray(dialogueContext.recent) ? dialogueContext.recent : [];
      const previousAssistant = [...recent].reverse().find(turn => turn?.role === "assistant" && String(turn.text || "").trim());
      const previousUser = [...recent].reverse().find(turn => turn?.role === "user" && String(turn.text || "").trim());
      const topic = String(dialogueContext.topic || "").trim();
      if (previousAssistant || previousUser || topic) {
        const followUp = /^(?:а )?(?:подробнее|расскажи подробнее|почему|зачем|как|что дальше|а дальше|и что|что еще|а еще|а если)$/u.test(q);
        const refersToPrevious = /^(?:а )?(?:он|она|оно|они|это|этот|эта|эти|так|там|туда|его|ее|их)\b/u.test(q);
        if (followUp || refersToPrevious) {
          const subject = topic ? "теме «" + topic + "»" : "нашему предыдущему разговору";
          text = "Мы продолжаем разговор о " + subject + ". Я учту предыдущие реплики, но не буду додумывать недостающие факты. Уточни, какую часть разобрать дальше?";
          questionType = "contextual-follow-up";
        }
      }
    }
    if (!text) return null;
    return {
      text,
      generated: true,
      generationMethod: "conversational-response-generator",
      questionType,
      knownParts: sourceEntryIds.length,
      unknownParts: 0,
      partial: false,
      sourceEntryIds,
      factProvenance: sourceEntryIds,
      validation: { status: "conversational", reason: questionType === "contextual-follow-up"
        ? "recent-dialogue-context"
        : "dialogue-intent-and-verified-topic-index" }
    };
    };
    return null;
  }



  async function generateKnowledgeGap(analysis, dialogueContext = {}, result = null, knowledge = null) {
    const correctedText = String(analysis?.source?.text || "").trim();
    if (!correctedText) return null;
    const tokens = Array.isArray(analysis?.lexical?.tokens) ? analysis.lexical.tokens : [];
    const normalizedQuestion = correctedText.toLocaleLowerCase("ru").replace(/ё/g, "е")
      .replace(/[^а-яa-z0-9 ]/giu, " ").replace(/\s+/gu, " ").trim();
    if (/^(?:как дела|как ты|как жизнь|как поживаешь|ты тут|ты здесь|что делаешь(?: сейчас)?|чем занимаешься(?: сейчас)?)$/u.test(normalizedQuestion)) {
      return {
        text: "Я на связи и готова продолжить разговор. А у тебя как? Что сейчас обсудим?",
        strategy: "phatic-conversation",
        focus: []
      };
    }
    const unknownWords = [...new Set(tokens.filter(token => token?.unknown)
      .map(token => String(token.surface || "").trim()).filter(Boolean))].slice(0, 3);
    const ambiguousWords = [...new Set(tokens.filter(token => !token?.unknown
      && Array.isArray(token.candidates) && token.candidates.length > 1)
      .map(token => String(token.surface || "").trim()).filter(Boolean))].slice(0, 2);
    const syntax = analysis?.syntax || {};
    const topic = String(dialogueContext.topic || "").trim();
    const meaningfulTopic = topic && !/^(knowcraft|общая тема|unknown)$/iu.test(topic) ? topic : "";
    const recent = Array.isArray(dialogueContext.recent) ? dialogueContext.recent : [];
    const previousAssistant = [...recent].reverse().find(turn =>
      turn?.role === "assistant" && String(turn.text || "").trim());

    if (unknownWords.length) {
      const terms = unknownWords.map(word => "«" + word + "»").join(", ");
      return {
        text: "Я хочу правильно тебя понять, но пока не распознаю "
          + (unknownWords.length === 1 ? "слово " : "слова ") + terms
          + ". Что ты имеешь в виду под " + (unknownWords.length === 1 ? "этим словом" : "этими словами")
          + " в данном контексте?",
        strategy: "unknown-lexical-item", focus: unknownWords
      };
    }
    if (ambiguousWords.length) {
      const terms = ambiguousWords.map(word => "«" + word + "»").join(", ");
      return {
        text: "Я вижу, что " + terms + " можно разобрать по-разному. Какое значение ты вкладываешь "
          + (ambiguousWords.length === 1 ? "в это слово" : "в эти слова") + " здесь?",
        strategy: "ambiguous-lexical-item", focus: ambiguousWords
      };
    }
    if (syntax.status && !["complete", "supported", "success"].includes(String(syntax.status).toLowerCase())) {
      const recognized = [syntax.predicate?.lemma, syntax.subject?.lemma, syntax.object?.lemma]
        .filter(Boolean).slice(0, 2);
      return {
        text: recognized.length
          ? "Я распознала в сообщении " + recognized.map(value => "«" + value + "»").join(" и ")
            + ", но пока не могу надёжно связать эти части в единый смысл. Можешь переформулировать мысль?"
          : "Я пока не могу надёжно разобрать, как связаны части твоего сообщения. Можешь выразить ту же мысль немного иначе?",
        strategy: "incomplete-semantic-structure", focus: recognized
      };
    }
    if (meaningfulTopic && recent.length > 1 && previousAssistant) {
      return {
        text: "Я пока не могу дать обоснованный ответ. Мы говорим о теме «" + meaningfulTopic
          + "» — ты хочешь уточнить какой-то её аспект или задать вопрос в другом направлении?",
        strategy: "contextual-topic-clarification", focus: [meaningfulTopic]
      };
    }

    const verifiedEntries = (Array.isArray(knowledge?.entries) ? knowledge.entries : [])
      .filter(entry => entry?.verification?.status === "verified");
    const ignoredTerms = new Set([
      "какой", "какая", "какие", "какое", "когда", "почему", "зачем",
      "можно", "нужно", "есть", "быть", "этот", "эта", "это", "эти",
      "мне", "меня", "тебя", "твой", "твоя", "твое", "такой", "такая",
      "такое", "расскажи", "объясни", "покажи", "скажи", "сделай"
    ]);
    const contentTokens = new Set(tokens
      .filter(token => !token?.unknown)
      .flatMap(token => [
        token.surface,
        token.lemma,
        ...(Array.isArray(token.candidates) ? token.candidates.map(candidate => candidate.lemma) : [])
      ])
      .map(normalize)
      .filter(value => value.length >= 4 && !ignoredTerms.has(value)));
    const normalizedTopic = normalize(meaningfulTopic);
    const adjacent = verifiedEntries.map(entry => {
      const factText = [];
      const collectFactText = (value, depth = 0) => {
        if (depth > 5 || value == null) return;
        if (typeof value === "string" || typeof value === "number") {
          factText.push(String(value));
          return;
        }
        if (Array.isArray(value)) {
          value.slice(0, 80).forEach(item => collectFactText(item, depth + 1));
          return;
        }
        if (typeof value === "object") {
          Object.entries(value).slice(0, 80).forEach(([key, item]) => {
            if (key === "id" || key === "source" || key === "verification") return;
            collectFactText(item, depth + 1);
          });
        }
      };
      collectFactText(entry.facts);
      collectFactText(entry.atomicFacts);
      const searchable = [
        ...(Array.isArray(entry.questions) ? entry.questions : []),
        entry.searchText,
        ...factText,
        entry.topic
      ].map(normalize).filter(Boolean);
      const matchedTerms = [...contentTokens].filter(term =>
        searchable.some(value => value.includes(term))
      );
      const topicMatch = normalizedTopic && searchable.some(value =>
        value === normalizedTopic || value.includes(normalizedTopic) || normalizedTopic.includes(value)
      );
      return { entry, matchedTerms, score: matchedTerms.length + (topicMatch ? 2 : 0) };
    }).filter(item => item.score > 0)
      .sort((left, right) => right.score - left.score || String(left.entry.id).localeCompare(String(right.entry.id)))
      .slice(0, 2);
    if (adjacent.length) {
      const continuations = [];
      for (const { entry, matchedTerms } of adjacent) {
        const atomicFacts = Array.isArray(entry.atomicFacts) ? entry.atomicFacts : [];
        const realizedFacts = [];
        for (const fact of atomicFacts) {
          if (realizedFacts.length >= 3) break;
          if (!fact?.id || !fact.subject || !fact.object || !fact.predicate) continue;
          if (typeof root.utterancePlanner?.realizeRelation !== "function") break;
          let sentence = null;
          try {
            sentence = await root.utterancePlanner.realizeRelation({
              predicate: fact.predicate,
              subject: fact.subject,
              object: fact.object,
              punctuation: "."
            });
          } catch (error) {
            console.warn("[Knowcraft assistant] Adjacent fact realization unavailable:", error);
            continue;
          }
          const text = String(sentence || "").trim();
          if (!text) continue;
          realizedFacts.push({ id: fact.id, text: text.replace(/[.!?]+$/u, "") });
        }
        if (realizedFacts.length) {
          continuations.push({
            entryId: entry.id,
            topic: String(entry.facts?.name || entry.facts?.subject || entry.topic || "").trim(),
            factIds: realizedFacts.map(item => item.id),
            text: realizedFacts.map(item => item.text).join(". ") + ".",
            matchedTerms
          });
        }
      }
      if (continuations.length) {
        const selected = continuations[0];
        return {
          text: "Точного ответа на твой вопрос у меня пока нет. Но я могу поделиться тем, что знаю по близкой теме. "
            + selected.text + " Если хочешь, можем подробнее разобрать эту тему.",
          strategy: "adjacent-verified-fact-chain",
          focus: [selected.entryId],
          sourceEntryIds: [selected.entryId],
          sourceFactIds: selected.factIds,
          epistemicStatus: "verified-adjacent-context"
        };
      }
      const suggestions = adjacent.map(({ entry }) => {
        const subject = String(entry.facts?.name || entry.facts?.subject || entry.topic || "этой темы").trim();
        const example = (entry.questions || []).find(value => String(value || "").trim());
        return example
          ? "«" + subject + "» (например, «" + String(example).trim() + "»)"
          : "«" + subject + "»";
      });
      return {
        text: "Точного ответа на этот вопрос у меня пока нет. Но у меня есть подтверждённые сведения по близкой теме: "
          + suggestions.join("; ") + ". Могу рассказать об этом, если тебе интересно.",
        strategy: "adjacent-verified-knowledge",
        focus: adjacent.map(item => item.entry.id),
        sourceEntryIds: adjacent.map(item => item.entry.id),
        epistemicStatus: "verified-adjacent-context"
      };
    }
    const questionType = String(result?.knowledgeAnswer?.questionType || "");
    if (/why|causal|reason/i.test(questionType)) {
      return {
        text: "Я пока не могу установить причину по имеющимся сведениям. Ты спрашиваешь о непосредственной причине или хочешь разобрать возможные объяснения?",
        strategy: "causal-scope-clarification", focus: ["causal-explanation"]
      };
    }
    return {
      text: "Я понимаю, о чём ты спрашиваешь, но у меня пока недостаточно оснований для точного ответа. Какую сторону вопроса лучше разобрать сначала: смысл, принцип работы или практический пример?",
      strategy: "insufficient-grounding-follow-up", focus: []
    };
  }

  root.conversationalResponseGenerator = Object.freeze({ generate, generateKnowledgeGap });
})();
