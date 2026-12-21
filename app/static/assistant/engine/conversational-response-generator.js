// TODO(audit 2026-12-21): Для неподдержанных конструкций без явных пропусков
// нужен предметный fallback; не подменять отсутствие реализации просьбой переформулировать.
// Отделить пробел реализации от непонимания; не выдавать внутренний анализ за реплику.
// Длинные фиксированные фрагменты заменить планированием содержания и GF/RGL-реализацией.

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
    // Multiple morphological readings are not necessarily different meanings.
    // Ask only about alternatives explicitly marked as semantically unresolved.
    const semanticAmbiguities = Array.isArray(analysis?.semanticAmbiguities)
      ? analysis.semanticAmbiguities : [];
    const ambiguousWords = [...new Set(semanticAmbiguities
      .map(item => String(item.surface || "").trim()).filter(Boolean))].slice(0, 2);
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
    const missingArguments = Array.isArray(analysis?.intent?.missingArguments)
      ? analysis.intent.missingArguments.filter(item => item && item.required !== false)
      : [];
    if (analysis?.intent?.status === "incomplete" && missingArguments.length) {
      const roleQuestions = {
        object: "Кого или что именно?",
        patient: "На кого или на что должно быть направлено действие?",
        recipient: "Кому предназначено действие?",
        destination: "Куда нужно направиться?",
        source: "Откуда начать?",
        location: "Где именно?",
        instrument: "С помощью чего выполнить действие?",
        cause: "По какой причине?"
      };
      const questions = [...new Set(missingArguments.map(item =>
        roleQuestions[item.role] || ("Какое значение у аргумента «" + String(item.role || "argument") + "»?")
      ))];
      const predicate = String(analysis?.intent?.predicate?.lemma || "").toLocaleLowerCase("ru");
      const question = missingArguments.length === 1 && missingArguments[0].role === "object"
        && ["добыть", "добывать", "найти", "искать"].includes(predicate)
        ? "Что именно нужно " + (predicate === "найти" || predicate === "искать" ? "найти" : "добыть") + "?"
        : questions[0];
      return {
        text: "Я поняла основное действие, но не хватает одного уточнения. " + question,
        strategy: "missing-required-semantic-argument",
        focus: missingArguments.map(item => item.role).filter(Boolean)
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
      const searchableTerms = new Set(searchable.flatMap(value =>
        value.split(/[^а-яa-z0-9]+/giu).filter(Boolean)
      ));
      const matchedTerms = [...contentTokens].filter(term => searchableTerms.has(term));
      const topicMatch = normalizedTopic && searchable.some(value =>
        value === normalizedTopic || value.includes(normalizedTopic) || normalizedTopic.includes(value)
      );
      return { entry, matchedTerms, score: matchedTerms.length + (topicMatch ? 2 : 0) };
    }).filter(item => item.score > 0)
      .sort((left, right) => right.score - left.score || String(left.entry.id).localeCompare(String(right.entry.id)))
      .slice(0, 2);
    if (adjacent.length) {
      let relationSemantics = null;
      try {
        relationSemantics = await root.loadRelationSemantics?.() || null;
      } catch (error) {
        console.warn("[Knowcraft assistant] Relation semantics unavailable for dialogue linking:", error);
      }
      const relationDefinitions = relationSemantics?.relations || {};
      const functionalPredicates = new Set(Array.isArray(relationSemantics?.functionalPredicates)
        ? relationSemantics.functionalPredicates : []);
      const meaningLabels = {
        classification: "классификация",
        membership_or_ownership: "принадлежность",
        authorship_or_creation: "авторство или создание",
        assistance: "помощь",
        measurement_method: "способ измерения",
        instrumental_purpose: "назначение или использование",
        causal_relation: "причинная связь"
      };
      const relationMeaning = predicate => {
        const meaning = relationDefinitions[predicate]?.meaning || "";
        return {
          predicate,
          meaning: meaning || "unspecified",
          label: meaningLabels[meaning] || predicate,
          causal: meaning === "causal_relation" && predicate === "causes"
        };
      };
      const classifyFactLink = (left, right, sharedConceptId) => {
        const leftSubject = left.fact.subject.id;
        const leftObject = left.fact.object.id;
        const rightSubject = right.fact.subject.id;
        const rightObject = right.fact.object.id;
        let topology = "shared-concept";
        if (leftObject === sharedConceptId && rightSubject === sharedConceptId) topology = "object-to-subject";
        else if (leftSubject === sharedConceptId && rightObject === sharedConceptId) topology = "subject-to-object";
        else if (leftSubject === sharedConceptId && rightSubject === sharedConceptId) topology = "shared-subject";
        else if (leftObject === sharedConceptId && rightObject === sharedConceptId) topology = "shared-object";
        const leftRelation = relationMeaning(left.fact.predicate);
        const rightRelation = relationMeaning(right.fact.predicate);
        return {
          topology,
          leftRelation,
          rightRelation,
          explicitCausal: leftRelation.causal || rightRelation.causal,
          interpretation: topology === "object-to-subject"
            ? "объект первого утверждения становится субъектом второго"
            : topology === "subject-to-object"
              ? "субъект первого утверждения совпадает с объектом второго"
              : topology === "shared-subject"
                ? "оба утверждения описывают один субъект"
                : topology === "shared-object"
                  ? "оба утверждения указывают на один объект"
                  : "утверждения имеют общее понятие"
        };
      };
      const factRecords = verifiedEntries.flatMap(entry =>
        (Array.isArray(entry.atomicFacts) ? entry.atomicFacts : [])
          .filter(fact => fact?.id && fact.subject?.id && fact.object?.id && fact.predicate)
          .map(fact => ({ entry, fact }))
      );
      const competingValues = [];
      for (let i = 0; i < factRecords.length; i++) {
        for (let j = i + 1; j < factRecords.length; j++) {
          const left = factRecords[i], right = factRecords[j];
          if (left.fact.subject.id !== right.fact.subject.id
            || left.fact.predicate !== right.fact.predicate) continue;
          const sameProposition = left.fact.object.id === right.fact.object.id;
          const explicitOpposition = sameProposition && left.fact.polarity && right.fact.polarity
            && left.fact.polarity !== right.fact.polarity;
          if (!explicitOpposition && sameProposition) continue;
          if (!explicitOpposition && !functionalPredicates.has(left.fact.predicate)) {
            competingValues.push({
              leftFactId: left.fact.id,
              rightFactId: right.fact.id,
              subjectId: left.fact.subject.id,
              predicate: left.fact.predicate,
              values: [left.fact.object.id, right.fact.object.id],
              status: "different-values-not-classified-as-conflict"
            });
            continue;
          }
          competingValues.push({
            leftFactId: left.fact.id,
            rightFactId: right.fact.id,
            subjectId: left.fact.subject.id,
            predicate: left.fact.predicate,
            values: [left.fact.object.id, right.fact.object.id],
            status: explicitOpposition ? "explicit-polarity-conflict" : "competing-functional-values"
          });
        }
      }
      const factIds = new Set(factRecords.map(record => record.fact.id));
      const explicitEvidenceLinks = factRecords.flatMap(record => {
        const fact = record.fact;
        const links = [];
        const collectTargets = (singular, plural, stance) => {
          const targets = [
            ...(fact[singular] ? [fact[singular]] : []),
            ...(Array.isArray(fact[plural]) ? fact[plural] : [])
          ];
          for (const targetFactId of targets) {
            if (typeof targetFactId !== "string" || !factIds.has(targetFactId)) continue;
            links.push({
              fromFactId: fact.id,
              toFactId: targetFactId,
              stance,
              status: "explicit-knowledge-link"
            });
          }
        };
        collectTargets("supportsFactId", "supportsFactIds", "support");
        collectTargets("refutesFactId", "refutesFactIds", "refutation");
        return links;
      });
      const getConceptLabel = (fact, conceptId) => {
        for (const side of ["subject", "object"]) {
          const concept = fact?.[side];
          if (concept?.id === conceptId) {
            const label = String(concept.name || concept.label || concept.head?.lemma || concept.lemma || "").trim();
            if (label) return label;
          }
        }
        return conceptId;
      };
      const realizedByFactId = new Map();
      const realizeRecord = async record => {
        if (realizedByFactId.has(record.fact.id)) return realizedByFactId.get(record.fact.id);
        if (typeof root.utterancePlanner?.realizeRelation !== "function") return null;
        let sentence = null;
        try {
          sentence = await root.utterancePlanner.realizeRelation({
            predicate: record.fact.predicate,
            subject: record.fact.subject,
            object: record.fact.object,
            punctuation: "."
          });
        } catch (error) {
          console.warn("[Knowcraft assistant] Linked fact realization unavailable:", error);
        }
        const text = String(sentence || "").trim().replace(/[.!?]+$/u, "");
        const realized = text ? { ...record, text } : null;
        realizedByFactId.set(record.fact.id, realized);
        return realized;
      };

      for (const seed of adjacent) {
        const seedFacts = factRecords.filter(record => record.entry.id === seed.entry.id);
        const seedRealized = [];
        for (const record of seedFacts) {
          if (seedRealized.length >= 2) break;
          const realized = await realizeRecord(record);
          if (realized) seedRealized.push(realized);
        }
        if (!seedRealized.length) continue;

        const selected = [...seedRealized];
        const usedFactIds = new Set(selected.map(item => item.fact.id));
        const usedEntryIds = new Set([seed.entry.id]);
        const links = [];
        let frontier = [...seedRealized];
        while (selected.length < 3 && frontier.length) {
          const nextFrontier = [];
          for (const current of frontier) {
            const currentIds = new Set([current.fact.subject.id, current.fact.object.id]);
            const neighbors = factRecords.filter(record =>
              !usedFactIds.has(record.fact.id)
              && !usedEntryIds.has(record.entry.id)
              && [record.fact.subject.id, record.fact.object.id].some(id => currentIds.has(id))
            );
            for (const neighbor of neighbors) {
              if (selected.length >= 3) break;
              const sharedConceptId = [neighbor.fact.subject.id, neighbor.fact.object.id]
                .find(id => currentIds.has(id));
              const realized = await realizeRecord(neighbor);
              if (!realized) continue;
              usedFactIds.add(neighbor.fact.id);
              usedEntryIds.add(neighbor.entry.id);
              selected.push(realized);
              nextFrontier.push(realized);
              links.push({
                fromFactId: current.fact.id,
                toFactId: neighbor.fact.id,
                sharedConceptId,
                sharedConcept: getConceptLabel(current.fact, sharedConceptId),
                ...classifyFactLink(current, neighbor, sharedConceptId)
              });
              break;
            }
          }
          frontier = nextFrontier;
        }

        const hasCrossEntryLink = links.some(link =>
          selected.some(item => item.entry.id !== seed.entry.id)
        );
        if (!hasCrossEntryLink) continue;
        const selectedFactIds = new Set(selected.map(item => item.fact.id));
        const selectedEntries = new Map(selected.map(item => [item.entry.id, item.entry]));
        const argumentNodes = selected.map(item => ({
          id: "claim:" + item.fact.id,
          type: "claim",
          factId: item.fact.id,
          entryId: item.entry.id,
          label: item.text + ".",
          verification: "verified"
        }));
        const argumentEdges = [];
        const addArgumentEdge = edge => {
          if (!selectedFactIds.has(edge.fromFactId) || !selectedFactIds.has(edge.toFactId)) return;
          if (argumentEdges.some(item => item.fromFactId === edge.fromFactId
            && item.toFactId === edge.toFactId && item.type === edge.type)) return;
          argumentEdges.push(edge);
        };
        for (const link of explicitEvidenceLinks) {
          addArgumentEdge({
            fromFactId: link.fromFactId,
            toFactId: link.toFactId,
            type: link.stance === "support" ? "explicit-support" : "explicit-refutation",
            basis: "explicit-fact-reference"
          });
        }
        for (const item of competingValues) {
          addArgumentEdge({
            fromFactId: item.leftFactId,
            toFactId: item.rightFactId,
            type: item.status === "explicit-polarity-conflict"
              ? "explicit-contradiction"
              : item.status === "competing-functional-values"
                ? "competing-values" : "different-values",
            predicate: item.predicate,
            status: item.status
          });
        }
        for (const link of links) {
          addArgumentEdge({
            fromFactId: link.fromFactId,
            toFactId: link.toFactId,
            type: "shared-concept-context",
            sharedConceptId: link.sharedConceptId,
            topology: link.topology,
            leftPredicate: link.leftRelation.predicate,
            rightPredicate: link.rightRelation.predicate,
            inferentialForce: "none"
          });
        }
        const queryRelevantFacts = selected.map(item => {
          const factTerms = new Set([
            item.fact.subject?.name,
            item.fact.subject?.label,
            item.fact.object?.name,
            item.fact.object?.label,
            item.fact.predicate,
            item.text
          ].filter(Boolean).flatMap(value =>
            normalize(value).split(/[^а-яa-z0-9]+/giu).filter(Boolean)
          ));
          const matchedTerms = [...contentTokens].filter(term => factTerms.has(term));
          return { item, matchedTerms };
        }).filter(item => item.matchedTerms.length > 0);
        const candidateTheses = queryRelevantFacts.map(({ item, matchedTerms }) => {
          const supports = explicitEvidenceLinks.filter(link =>
            link.toFactId === item.fact.id && link.stance === "support"
          );
          const refutations = explicitEvidenceLinks.filter(link =>
            link.toFactId === item.fact.id && link.stance === "refutation"
          );
          const contradictions = competingValues.filter(link =>
            link.status === "explicit-polarity-conflict"
            && [link.leftFactId, link.rightFactId].includes(item.fact.id)
          );
          const competing = competingValues.filter(link =>
            link.status === "competing-functional-values"
            && [link.leftFactId, link.rightFactId].includes(item.fact.id)
          );
          return {
            item,
            matchedTerms,
            supports,
            refutations,
            contradictions,
            competing,
            relevance: matchedTerms.length,
            argumentLinkCount: supports.length + refutations.length + contradictions.length
          };
        }).filter(candidate => candidate.argumentLinkCount > 0)
          .sort((left, right) => right.argumentLinkCount - left.argumentLinkCount
            || right.relevance - left.relevance
            || String(left.item.fact.id).localeCompare(String(right.item.fact.id)));
        const thesisCandidate = candidateTheses[0] || null;
        const thesisAssessment = thesisCandidate ? {
          factId: thesisCandidate.item.fact.id,
          label: thesisCandidate.item.text,
          status: thesisCandidate.refutations.length || thesisCandidate.contradictions.length
            ? thesisCandidate.supports.length ? "contested" : "explicitly-challenged"
            : thesisCandidate.supports.length ? "explicit-support-found"
              : "no-explicit-support-found",
          supportFactIds: thesisCandidate.supports.map(link => link.fromFactId),
          refutationFactIds: thesisCandidate.refutations.map(link => link.fromFactId),
          contradictionFactIds: thesisCandidate.contradictions.map(link =>
            link.leftFactId === thesisCandidate.item.fact.id ? link.rightFactId : link.leftFactId
          ),
          competingValueFactIds: thesisCandidate.competing.map(link =>
            link.leftFactId === thesisCandidate.item.fact.id ? link.rightFactId : link.leftFactId
          ),
          queryMatchedTerms: thesisCandidate.matchedTerms,
          limitations: [
            "Кандидат выбран по совпадению с терминами вопроса и явным связям в ограниченной выборке.",
            "Отсутствие найденного возражения не означает отсутствия контрсвидетельств.",
            "Статус verified и явная ссылка не доказывают независимость источников.",
            "Это тезис-кандидат для обсуждения, а не автоматически подтверждённый ответ на вопрос."
          ]
        } : null;
        if (thesisAssessment) {
          const thesisNode = argumentNodes.find(node => node.factId === thesisAssessment.factId);
          if (thesisNode) thesisNode.argumentRole = "candidate-thesis";
          for (const factId of thesisAssessment.supportFactIds) {
            const node = argumentNodes.find(item => item.factId === factId);
            if (node) node.argumentRole = "supporting-premise";
          }
          for (const factId of thesisAssessment.refutationFactIds) {
            const node = argumentNodes.find(item => item.factId === factId);
            if (node) node.argumentRole = "counterargument";
          }
          for (const factId of thesisAssessment.contradictionFactIds) {
            const node = argumentNodes.find(item => item.factId === factId);
            if (node) node.argumentRole = "contradictory-claim";
          }
        }
        const explicitCausalClaims = selected.filter(item =>
          item.fact.predicate === "causes"
          && relationDefinitions.causes?.meaning === "causal_relation"
        ).map(item => {
          const contract = relationDefinitions.causes?.proofContract || {};
          const causeFactId = item.fact.subject?.[contract.subjectMetadataField];
          const effectFactId = item.fact.object?.[contract.objectMetadataField];
          const causeFact = factRecords.find(record => record.fact.id === causeFactId);
          const effectFact = factRecords.find(record => record.fact.id === effectFactId);
          const eventFactsVerified = contract.requiresVerifiedEventFacts !== true
            || Boolean(causeFact && effectFact
              && (!contract.eventFactSubjectMustMatchEventNode
                || (causeFact.fact.subject?.id === item.fact.subject.id
                  && effectFact.fact.subject?.id === item.fact.object.id)));
          return {
            factId: item.fact.id,
            causeEventId: item.fact.subject.id,
            effectEventId: item.fact.object.id,
            causeEventFactId: causeFactId || null,
            effectEventFactId: effectFactId || null,
            status: eventFactsVerified
              ? "verified-explicit-causal-chain"
              : "causal-relation-recorded-event-proof-incomplete",
            proofContract: contract
          };
        });
        const causalContract = relationDefinitions.causes?.proofContract || {};
        const causalCandidates = [];
        const incompleteCausalCandidates = [];
        if (relationDefinitions.causes?.meaning === "causal_relation") {
          for (const record of factRecords) {
            if (record.fact.predicate !== "causes") continue;
            const causeFactId = record.fact.subject?.[causalContract.subjectMetadataField];
            const effectFactId = record.fact.object?.[causalContract.objectMetadataField];
            const causeFact = factRecords.find(item => item.fact.id === causeFactId);
            const effectFact = factRecords.find(item => item.fact.id === effectFactId);
            const causeSubjectMatches = !causalContract.eventFactSubjectMustMatchEventNode
              || causeFact?.fact.subject?.id === record.fact.subject.id;
            const effectSubjectMatches = !causalContract.eventFactSubjectMustMatchEventNode
              || effectFact?.fact.subject?.id === record.fact.object.id;
            const missingRequirements = [];
            if (causalContract.requiresVerifiedEventFacts === true) {
              if (!causeFact) missingRequirements.push({
                id: "cause-event-proposition",
                expectedFactId: causeFactId || null,
                description: "Проверенное утверждение, описывающее событие-причину."
              });
              else if (!causeSubjectMatches) missingRequirements.push({
                id: "cause-event-identity",
                expectedFactId: causeFactId,
                description: "Подтвердить, что факт-причина описывает именно указанный узел события-причины."
              });
              if (!effectFact) missingRequirements.push({
                id: "effect-event-proposition",
                expectedFactId: effectFactId || null,
                description: "Проверенное утверждение, описывающее событие-следствие."
              });
              else if (!effectSubjectMatches) missingRequirements.push({
                id: "effect-event-identity",
                expectedFactId: effectFactId,
                description: "Подтвердить, что факт-следствие описывает именно указанный узел события-следствия."
              });
            }
            const proofComplete = missingRequirements.length === 0;
            if (!proofComplete) {
              incompleteCausalCandidates.push({
                factId: record.fact.id,
                entryId: record.entry.id,
                causeEventId: record.fact.subject?.id || null,
                effectEventId: record.fact.object?.id || null,
                causeEventLabel: record.fact.subject?.name || record.fact.subject?.label || record.fact.subject?.id || "событие-причина",
                effectEventLabel: record.fact.object?.name || record.fact.object?.label || record.fact.object?.id || "событие-следствие",
                causeEventFactId: causeFactId || null,
                effectEventFactId: effectFactId || null,
                missingRequirements
              });
              continue;
            }
            const realizedCause = causeFact ? await realizeRecord(causeFact) : null;
            const realizedEffect = effectFact ? await realizeRecord(effectFact) : null;
            const realizedClaim = await realizeRecord(record);
            if (!realizedCause || !realizedEffect || !realizedClaim) continue;
            causalCandidates.push({
              factId: record.fact.id,
              entryId: record.entry.id,
              causeEventId: record.fact.subject.id,
              effectEventId: record.fact.object.id,
              causeEventFactId: causeFactId,
              effectEventFactId: effectFactId,
              causeLabel: realizedCause.text,
              effectLabel: realizedEffect.text,
              label: realizedClaim.text,
              proofStatus: "complete-verified-event-proof"
            });
          }
        }
        const causalGroups = new Map();
        for (const candidate of causalCandidates) {
          const group = causalGroups.get(candidate.effectEventId) || [];
          if (!group.some(item => item.causeEventId === candidate.causeEventId)) group.push(candidate);
          causalGroups.set(candidate.effectEventId, group);
        }
        const alternativeExplanations = [];
        for (const [effectEventId, candidates] of causalGroups) {
          if (candidates.length < 2) continue;
          const alternatives = candidates.slice(0, 4).map(candidate => {
            const supports = explicitEvidenceLinks.filter(link =>
              link.toFactId === candidate.factId && link.stance === "support"
            );
            const refutations = explicitEvidenceLinks.filter(link =>
              link.toFactId === candidate.factId && link.stance === "refutation"
            );
            const contradictions = competingValues.filter(item =>
              item.status === "explicit-polarity-conflict"
              && [item.leftFactId, item.rightFactId].includes(candidate.factId)
            );
            return {
              factId: candidate.factId,
              entryId: candidate.entryId,
              causeEventId: candidate.causeEventId,
              effectEventId: candidate.effectEventId,
              causeEventFactId: candidate.causeEventFactId,
              effectEventFactId: candidate.effectEventFactId,
              label: candidate.label,
              causeLabel: candidate.causeLabel,
              effectLabel: candidate.effectLabel,
              proofStatus: candidate.proofStatus,
              supportFactIds: supports.map(link => link.fromFactId),
              refutationFactIds: refutations.map(link => link.fromFactId),
              contradictionFactIds: contradictions.map(item =>
                item.leftFactId === candidate.factId ? item.rightFactId : item.leftFactId
              ),
              assessment: refutations.length || contradictions.length
                ? supports.length ? "supported-and-challenged" : "explicitly-challenged"
                : supports.length ? "explicit-support-found" : "no-explicit-argument-found"
            };
          });
          for (const alternative of alternatives) {
            for (const factId of [alternative.factId, alternative.causeEventFactId, alternative.effectEventFactId]) {
              if (!selectedFactIds.has(factId)) {
                const record = factRecords.find(item => item.fact.id === factId);
                const realized = record ? await realizeRecord(record) : null;
                if (!realized) continue;
                selectedFactIds.add(factId);
                selectedEntries.set(record.entry.id, record.entry);
                argumentNodes.push({
                  id: "claim:" + factId,
                  type: "claim",
                  factId,
                  entryId: record.entry.id,
                  label: realized.text + ".",
                  verification: "verified",
                  argumentRole: factId === alternative.factId
                    ? "alternative-explanation"
                    : "event-premise"
                });
              }
            }
            for (const [factIds, edgeType] of [
              [alternative.supportFactIds, "explicit-support"],
              [alternative.refutationFactIds, "explicit-refutation"]
            ]) {
              for (const factId of factIds) {
                if (!selectedFactIds.has(factId)) {
                  const record = factRecords.find(item => item.fact.id === factId);
                  const realized = record ? await realizeRecord(record) : null;
                  if (!realized) continue;
                  selectedFactIds.add(factId);
                  selectedEntries.set(record.entry.id, record.entry);
                  argumentNodes.push({
                    id: "claim:" + factId,
                    type: "claim",
                    factId,
                    entryId: record.entry.id,
                    label: realized.text + ".",
                    verification: "verified",
                    argumentRole: edgeType === "explicit-support" ? "supporting-premise" : "counterargument"
                  });
                }
                addArgumentEdge({
                  fromFactId: factId,
                  toFactId: alternative.factId,
                  type: edgeType,
                  basis: "explicit-fact-reference"
                });
              }
            }
            addArgumentEdge({
              fromFactId: alternative.causeEventFactId,
              toFactId: alternative.factId,
              type: "cause-event-premise",
              basis: "causal-proof-contract"
            });
            addArgumentEdge({
              fromFactId: alternative.effectEventFactId,
              toFactId: alternative.factId,
              type: "effect-event-premise",
              basis: "causal-proof-contract"
            });
          }
          for (let index = 0; index < alternatives.length; index++) {
            for (let other = index + 1; other < alternatives.length; other++) {
              addArgumentEdge({
                fromFactId: alternatives[index].factId,
                toFactId: alternatives[other].factId,
                type: "alternative-explanation",
                sharedEffectEventId: effectEventId,
                inferentialForce: "competing-recorded-causes-not-mutually-exclusive"
              });
            }
          }
          alternativeExplanations.push({
            effectEventId,
            effectLabel: alternatives[0]?.effectLabel || effectEventId,
            alternatives,
            comparison: {
              candidateCount: alternatives.length,
              supportedCount: alternatives.filter(item =>
                item.assessment === "explicit-support-found"
                || item.assessment === "supported-and-challenged"
              ).length,
              challengedCount: alternatives.filter(item =>
                item.assessment === "explicitly-challenged"
                || item.assessment === "supported-and-challenged"
              ).length,
              withoutExplicitArgumentCount: alternatives.filter(item =>
                item.assessment === "no-explicit-argument-found"
              ).length,
              outcome: alternatives.every(item => item.assessment === "no-explicit-argument-found")
                ? "insufficient-comparative-evidence"
                : alternatives.some(item => item.assessment === "explicitly-challenged"
                  || item.assessment === "supported-and-challenged")
                  ? "mixed-explicit-evidence"
                  : "some-explicit-support-no-exclusive-winner"
            },
            limitations: [
              "Сравниваются только записанные причинные версии одного и того же события.",
              "Подтверждение одной версии не доказывает, что другие причины невозможны.",
              "Отсутствие явной ссылки поддержки или опровержения не является свидетельством за или против.",
              "Сравнение ограничено текущей выборкой базы и не устанавливает полноту перечня причин."
            ]
          });
        }
        const incompleteByEffect = new Map();
        for (const candidate of incompleteCausalCandidates) {
          if (!candidate.effectEventId) continue;
          const group = incompleteByEffect.get(candidate.effectEventId) || [];
          group.push(candidate);
          incompleteByEffect.set(candidate.effectEventId, group);
        }
        const alternativeResearchPlan = [];
        for (const group of alternativeExplanations) {
          const questions = [];
          const searchQueries = [];
          const requirements = [];
          for (const alternative of group.alternatives) {
            if (!alternative.supportFactIds.length) {
              requirements.push({
                alternativeFactId: alternative.factId,
                type: "supporting-observation",
                status: "not-found-in-current-retrieval",
                description: "Найти наблюдение, документ или воспроизводимый результат, прямо поддерживающий эту причинную связь."
              });
              questions.push("Какие наблюдения или документы непосредственно подтверждают версию «" + alternative.causeLabel + "»?");
              searchQueries.push(alternative.causeLabel + " " + alternative.effectLabel + " подтверждающие наблюдения документы");
            }
            if (!alternative.refutationFactIds.length) {
              requirements.push({
                alternativeFactId: alternative.factId,
                type: "counterevidence",
                status: "not-found-in-current-retrieval",
                description: "Проверить контрсвидетельства и наблюдения, несовместимые с этой причинной версией."
              });
              questions.push("Какие наблюдения или данные противоречат версии «" + alternative.causeLabel + "»?");
              searchQueries.push(alternative.causeLabel + " " + alternative.effectLabel + " опровержения контрсвидетельства");
            }
            requirements.push({
              alternativeFactId: alternative.factId,
              type: "method-and-provenance",
              status: "metadata-review-required",
              description: "Уточнить источник, способ получения данных, дату наблюдения и возможность независимого воспроизведения."
            });
            questions.push("Кто, каким методом и когда получил данные в пользу или против версии «" + alternative.causeLabel + "»?");
            searchQueries.push(alternative.causeLabel + " " + alternative.effectLabel + " источник метод дата исследования");
          }
          alternativeResearchPlan.push({
            effectEventId: group.effectEventId,
            scope: "recorded-alternatives",
            requirements,
            questions: [...new Set(questions)].slice(0, 8),
            searchQueries: [...new Set(searchQueries)].slice(0, 8),
            note: "Запросы являются направлениями поиска, а не найденными свидетельствами."
          });
        }
        for (const [effectEventId, candidates] of incompleteByEffect) {
          const requirements = candidates.flatMap(candidate => candidate.missingRequirements.map(item => ({
            alternativeFactId: candidate.factId,
            ...item,
            status: "missing-or-inconsistent-event-proof"
          })));
          const questions = requirements.map(item => item.id === "cause-event-proposition"
            ? "Какое проверенное утверждение описывает событие-причину для связи " + item.alternativeFactId + "?"
            : item.id === "effect-event-proposition"
              ? "Какое проверенное утверждение описывает событие-следствие для связи " + item.alternativeFactId + "?"
              : "Подтверждает ли факт " + item.expectedFactId + " идентичность соответствующего события?");
          alternativeResearchPlan.push({
            effectEventId,
            scope: "incomplete-causal-proof",
            candidateFactIds: candidates.map(item => item.factId),
            requirements,
            questions: [...new Set(questions)].slice(0, 8),
            searchQueries: [...new Set(candidates.flatMap(item => [
              item.causeEventLabel, item.effectEventLabel
            ]).filter(Boolean).map(value => String(value) + " описание события проверенный факт"))].slice(0, 8),
            note: "Причинная версия не включается в сравнение альтернатив, пока не выполнен контракт доказательства событий."
          });
        }
        const verifiedCausalCount = explicitCausalClaims.filter(item =>
          item.status === "verified-explicit-causal-chain"
        ).length;
        const incompleteCausalFactIds = new Set([
          ...incompleteCausalCandidates.map(item => item.factId),
          ...explicitCausalClaims.filter(item => item.status !== "verified-explicit-causal-chain")
            .map(item => item.factId)
        ]);
        const incompleteCausalCount = incompleteCausalFactIds.size;
        const argumentation = {
          schema: "knowcraft.dialogue-argument-structure",
          version: 1,
          scope: thesisAssessment ? "topic-thesis-argument-assessment-not-final-answer"
            : "verified-adjacent-context-not-answer-proof",
          thesis: thesisAssessment,
          nodes: argumentNodes,
          edges: argumentEdges,
          explicitCausalClaims,
          alternativeExplanations,
          researchPlan: alternativeResearchPlan,
          entryBasis: [...selectedEntries.values()].map(entry => ({
            entryId: entry.id,
            verification: entry.verification?.status || "unknown",
            declaredSourceCount: Array.isArray(entry.sources) ? entry.sources.length : 0,
            reviewReferencePresent: Boolean(entry.verification?.review)
          })),
          limitations: [
            thesisAssessment
              ? "Тезис является кандидатом для обсуждения и не считается автоматически ответом на исходный вопрос."
              : "Структура описывает связи между известными утверждениями, но не формирует тезис в ответ на исходный вопрос.",
            "Общее понятие не означает логического следования.",
            "Поддержка и опровержение учитываются только по явным ссылкам между фактами.",
            "Статус verified записи базы не заменяет независимую оценку качества её источников."
          ],
          summary: {
            claimCount: argumentNodes.length,
            supportCount: argumentEdges.filter(edge => edge.type === "explicit-support").length,
            refutationCount: argumentEdges.filter(edge => edge.type === "explicit-refutation").length,
            contradictionCount: argumentEdges.filter(edge => edge.type === "explicit-contradiction").length,
            competingValueCount: argumentEdges.filter(edge => edge.type === "competing-values").length,
            causalCount: verifiedCausalCount,
            incompleteCausalCount,
            contextLinkCount: argumentEdges.filter(edge => edge.type === "shared-concept-context").length,
            thesisAssessmentStatus: thesisAssessment?.status || "no-grounded-thesis-candidate",
            alternativeExplanationGroupCount: alternativeExplanations.length,
            alternativeExplanationCandidateCount: alternativeExplanations.reduce((sum, group) => sum + group.alternatives.length, 0),
            alternativeResearchPlanCount: alternativeResearchPlan.length,
            alternativeResearchQuestionCount: alternativeResearchPlan.reduce((sum, plan) => sum + plan.questions.length, 0)
          }
        };
        const linkedFacts = selected.map(item => item.text + ".");
        const primaryLink = links[0] || null;
        const linkText = primaryLink?.sharedConcept
          ? "Связь между утверждениями здесь структурная: " + primaryLink.interpretation
            + " («" + primaryLink.sharedConcept + "»); это само по себе не доказывает причинность или логическое следование."
          : "";
        const causalCountPhrase = verifiedCausalCount === 1
          ? "одна явно записанная причинная связь"
          : verifiedCausalCount > 1 && verifiedCausalCount < 5
            ? verifiedCausalCount + " явно записанные причинные связи"
            : verifiedCausalCount + " явно записанных причинных связей";
        const causalText = verifiedCausalCount
          ? " В найденных сведениях есть " + causalCountPhrase
            + " с проверенными фактами событий."
          : incompleteCausalCount
            ? " Найдено причинное отношение, но подтверждающие факты самих событий неполны."
            : "";
        const argumentSummary = [];
        if (argumentation.summary.supportCount) argumentSummary.push(
          "есть " + argumentation.summary.supportCount + " явная связь поддержки"
        );
        if (argumentation.summary.refutationCount) argumentSummary.push(
          "есть " + argumentation.summary.refutationCount + " явная связь опровержения"
        );
        if (argumentation.summary.contradictionCount) argumentSummary.push(
          "обнаружено " + argumentation.summary.contradictionCount + " явное противоречие"
        );
        if (argumentation.summary.competingValueCount) argumentSummary.push(
          "есть " + argumentation.summary.competingValueCount + " пары конкурирующих значений"
        );
        const thesisText = thesisAssessment
          ? " Для обсуждения выделен тезис-кандидат: «" + thesisAssessment.label + "». "
            + (thesisAssessment.status === "contested"
              ? "У него есть как явные основания, так и возражения."
              : thesisAssessment.status === "explicitly-challenged"
                ? "Найдены явные возражения, поэтому принимать его без дополнительной проверки нельзя."
                : thesisAssessment.status === "explicit-support-found"
                  ? "Найдены явные ссылки на поддержку, но этого недостаточно для вывода об истинности."
                  : "Явных подтверждающих связей не обнаружено.")
          : "";
        const argumentText = argumentSummary.length
          ? " В структуре оснований: " + argumentSummary.join("; ") + "."
          : " Явных связей поддержки или опровержения между этими фактами не найдено.";
        return {
          text: "Точного ответа на твой вопрос у меня пока нет. Но есть несколько подтверждённых сведений, связанных с близкой темой. "
            + linkedFacts.join(" ") + (linkText ? " " + linkText : "") + causalText + thesisText
            + alternativeResearchPlan.map(plan => {
              const questions = plan.questions.slice(0, 3);
              return " Для дальнейшей проверки нужны: " + questions.join(" ");
            }).join("") + alternativeExplanations.map(group => {
              const rows = group.alternatives.map(item => {
                const status = item.assessment === "explicit-support-found"
                  ? "есть явная поддержка"
                  : item.assessment === "explicitly-challenged"
                    ? "есть явное возражение"
                    : item.assessment === "supported-and-challenged"
                      ? "есть и поддержка, и возражение"
                      : "явных аргументов за или против не найдено";
                return "«" + item.causeLabel + "» (" + status + ")";
              });
              return " Для события «" + group.effectLabel + "» в базе записаны альтернативные причинные версии: "
                + rows.join("; ") + ". " + (group.comparison.outcome === "insufficient-comparative-evidence"
                  ? "Данных для их содержательного сравнения пока недостаточно."
                  : group.comparison.outcome === "mixed-explicit-evidence"
                    ? "Найденные аргументы неоднородны, поэтому выбрать единственное объяснение нельзя."
                    : "Есть отдельные подтверждающие ссылки, но они не позволяют объявить одну причину единственно верной.");
            }).join("") + argumentText
            + " Это карта известных сведений, а не доказательство ответа на исходный вопрос. Можем продолжить и разобрать, каких оснований не хватает.",
          strategy: "cross-entry-verified-fact-chain",
          focus: [...selectedEntries.keys()],
          sourceEntryIds: [...selectedEntries.keys()],
          sourceFactIds: [...new Set([...selected.map(item => item.fact.id),
            ...alternativeExplanations.flatMap(group => group.alternatives.flatMap(item => [
              item.factId, item.causeEventFactId, item.effectEventFactId,
              ...item.supportFactIds, ...item.refutationFactIds, ...item.contradictionFactIds
            ]))])],
          relationLinks: links,
          researchPlan: alternativeResearchPlan,
          relationAnalysis: {
            competingValues,
            conflictCount: competingValues.filter(item => item.status === "explicit-polarity-conflict").length,
            functionalValueDisagreements: competingValues.filter(item => item.status === "competing-functional-values"),
            explicitEvidenceLinks
          },
          argumentation,
          epistemicStatus: "verified-adjacent-context"
        };
      }

      const selected = adjacent[0];
      const atomicFacts = Array.isArray(selected.entry.atomicFacts) ? selected.entry.atomicFacts : [];
      const realizedFacts = [];
      for (const fact of atomicFacts) {
        if (realizedFacts.length >= 3) break;
        if (!fact?.id || !fact.subject || !fact.object || !fact.predicate) continue;
        const realized = await realizeRecord({ entry: selected.entry, fact });
        if (realized) realizedFacts.push(realized);
      }
      if (realizedFacts.length) {
        return {
          text: "Точного ответа на твой вопрос у меня пока нет. Но я могу поделиться тем, что знаю по близкой теме. "
            + realizedFacts.map(item => item.text + ".").join(" ")
            + " Если хочешь, можем подробнее разобрать эту тему.",
          strategy: "adjacent-verified-fact-chain",
          focus: [selected.entry.id],
          sourceEntryIds: [selected.entry.id],
          sourceFactIds: realizedFacts.map(item => item.fact.id),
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
