/*
 * УСТАРЕЛО: LEGACY COMMAND ROUTER.
 * Не загружать и не вызывать root.parseGameCommand() или root.commandRouter.
 * Извлечение намерения и параметров команды должно выполняться семантическим
 * ядром из исправленного текста; исполнителю передаётся уже разобранная
 * структура. Файл сохранён для справки при переносе нужных возможностей.
 */
(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};

  function normalizeText(value) {
    const source = String(value || "").toLocaleLowerCase("ru").replace(/ё/g, "е");
    const signed = source.replace(/-/g, (match, index, text) =>
      /\d/.test(text[index + 1] || "") ? "-" : " "
    );
    return signed.replace(/[^a-zа-я0-9-]+/gi, " ").trim().replace(/\s+/g, " ");
  }

  function dot(a, b) {
    let score = 0;
    for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
      score += a[index] * b[index];
    }
    return score;
  }

  function parseSaveLocationCommand(value) {
    const text = normalizeText(value);
    const patterns = [
      /^(?:запомни|сохрани|отметь) (?:текущие? )?(?:координаты|место|позицию) (?:и )?(?:назови|обозначь|подпиши) (?:его )?(?:как )?(.+)$/,
      /^(?:запомни|сохрани|отметь) (?:это )?(?:место|здесь|тут) (?:как|под именем) (.+)$/,
      /^(?:запомни|сохрани|отметь) как (.+)$/
    ];
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (!match) continue;
      const name = String(match[1] || "").trim().replace(/^(?:как|под именем) /, "").trim();
      if (!name || name.length > 40) return null;
      return { action: "save_location", args: { name } };
    }
    return null;
  }


  function parseMovementCommand(value) {
    const text = normalizeText(value);
    const coordinateMatch = text.match(/^(?:приди|приходи|иди|подойди|перейди|доберись)(?: (?:к|в|на))? (-?\d+) (-?\d+)$/);
    if (coordinateMatch) {
      return {
        action: "move_to",
        args: { x: Number(coordinateMatch[1]), y: Number(coordinateMatch[2]) }
      };
    }
    const homeMatch = text.match(/^(?:иди|приди|вернись|возвращайся)(?: к)? (?:домой|дому|базе)$/);
    if (homeMatch) return { action: "go_to_location", args: { name: "дом" } };

    const namedMatch = text.match(/^(?:иди|приди|подойди|перейди|доберись)(?: (?:к|в|на)) (.+)$/);
    if (namedMatch) {
      const name = namedMatch[1].trim().replace(/^(?:точке|месту) /, "").trim();
      if (name && name.length <= 40) return { action: "go_to_location", args: { name } };
    }
    return null;
  }

  function parseAmbiguousActionRequest(value) {
    const text = normalizeText(value);
    const modal = text.match(/^(?:(?:а )?(?:можешь ли ты|можешь|сможешь ли ты|сможешь|могла бы ты|не могла бы ты|мог бы ты|не мог бы ты|не мог бы|можно тебя попросить) )(.+)$/);
    if (!modal) return null;
    const requestText = modal[1].replace(/^(?:пожалуйста )/, "");
    return parseMovementCommand(requestText)
      || parseSaveLocationCommand(requestText)
      || parseGameCommand(requestText);
  }

  function conceptMatches(text, concept) {
    const aliases = Array.isArray(concept.aliases) ? concept.aliases : [];
    return aliases.some(alias => {
      const normalized = normalizeText(alias);
      return normalized && (" " + text + " ").includes(" " + normalized + " ");
    });
  }

  async function resolveOntologyMiningRequest(value) {
    const originalText = normalizeText(value);
    if (!originalText) return null;

    const modalMatch = originalText.match(/^(?:(?:а )?(?:можешь ли ты|можешь|сможешь ли ты|сможешь|могла бы ты|не могла бы ты|мог бы ты|не мог бы ты|не мог бы|можно тебя попросить) )(.+)$/);
    const explicitRequestMatch = originalText.match(/^(?:я прошу тебя|прошу тебя|мне нужно чтобы ты|хочу чтобы ты) (.+)$/);
    const isModal = Boolean(modalMatch);
    const commandText = normalizeText(modalMatch?.[1] || explicitRequestMatch?.[1] || originalText);
    if (isModal && !commandText) return null;

    const ontology = await root.loadGameOntology();
    if (!ontology) return null;
    const mining = ontology.concepts.find(concept => concept.id === "mining");
    if (!mining?.command_action || !Array.isArray(mining.command_forms)) return null;

    const words = commandText.split(" ").filter(Boolean);
    const verbIndex = words.findIndex(word => mining.command_forms.includes(word));
    const hasExplicitRequest = Boolean(explicitRequestMatch);
    const hasImperative = verbIndex === 0 || (verbIndex === 1 && words[0] === "пожалуйста");
    if (isModal && verbIndex < 0) return null;
    if (!isModal && !hasExplicitRequest && !hasImperative) return null;
    if (words.includes("не")) return null;

    const targetConcepts = ontology.concepts.filter(concept =>
      (mining.target_concepts || []).includes(concept.id)
    );
    const matchedTargets = targetConcepts.filter(concept => conceptMatches(commandText, concept));
    const targets = matchedTargets.length ? matchedTargets : (mining.default_targets || []);
    const types = targets.map(id => {
      const concept = ontology.concepts.find(item => item.id === id);
      return concept?.id === "crystal-cluster" ? "crystal"
        : concept?.id === "stone-cliff" ? "rock" : null;
    }).filter(Boolean);
    if (!types.length) return null;

    const command = { action: mining.command_action, args: { types }, conceptId: mining.id, capabilityId: mining.capability };
    if (isModal) {
      return { intent: "ambiguous_action", suggestedCommand: command, score: 1, margin: 1, method: "ontology-modal-action" };
    }
    return { intent: "command", mode: "action", command, score: 1, margin: 1, method: "ontology-concept" };
  }

  let professionProfilePromise = null;
  let professionVectorPromise = null;

  async function loadActiveProfession() {
    if (!professionProfilePromise) {
      professionProfilePromise = fetch("/static/worlds/2d/evolution/shared/skills.json", {
        credentials: "same-origin"
      }).then(response => {
        if (!response.ok) throw new Error("Не удалось загрузить профессию робота.");
        return response.json();
      }).then(data => data.active_profession || null).catch(error => {
        professionProfilePromise = null;
        throw error;
      });
    }
    return professionProfilePromise;
  }

  function isImperativeRequest(value) {
    const text = normalizeText(value).replace(/^(?:пожалуйста )/, "");
    const first = text.split(" ")[0] || "";
    // Questions and noun/adjective forms must never be interpreted as orders.
    if (/^(?:что|кто|кого|кому|кем|чем|какой|какая|какое|какие|какими|где|куда|откуда|когда|почему|зачем|сколько|видишь|слышишь)\b/.test(text)) {
      return false;
    }
    // Avoid treating every word ending in -и (for example, "какими") as an order.
    const explicitImperatives = new Set([
      "иди", "приди", "подойди", "перейди", "найди", "помоги",
      "принеси", "скажи", "посмотри", "покажи", "включи", "выключи",
      "сохрани", "запомни", "останови", "вернись"
    ]);
    return /(?:й|ай|яй|уй|ь)$/.test(first)
      || explicitImperatives.has(first)
      || /^(?:добыть|разрушить|сломать|копать)$/.test(first)
      || /^(?:надо|нужно|пора) (?:тебе )?/.test(text)
      || /^(?:хочу чтобы ты|прошу тебя|я прошу тебя) /.test(text);
  }

  async function resolveProfessionAction(value) {
    const text = normalizeText(value);
    if (!text) return null;
    const ontology = await root.loadGameOntology();
    const workPhrases = ontology?.professions?.generic_work_phrases || ["работай"];
    const genericWorkRequest = workPhrases.some(phrase => normalizeText(phrase) === text);
    if (!genericWorkRequest && !isImperativeRequest(text)) return null;
    try {
      const profile = await loadActiveProfession();
      if (!profile?.action || !profile?.description) return null;

      // A generic work request delegates to the robot's active profession.
      if (genericWorkRequest) {
        return {
          action: profile.action,
          args: profile.args || {},
          profession: profile.name,
          score: 1,
          method: "active-profession"
        };
      }

      if (typeof root.embedAssistantTexts !== "function") return null;
      if (!professionVectorPromise) {
        professionVectorPromise = root.embedAssistantTexts([profile.description], "passage: ")
          .then(vectors => vectors[0])
          .catch(error => {
            professionVectorPromise = null;
            throw error;
          });
      }
      const [queryVector, professionVector] = await Promise.all([
        root.embedAssistantTexts([text], "query: ").then(vectors => vectors[0]),
        professionVectorPromise
      ]);
      const score = dot(queryVector, professionVector);
      if (score < 0.48) return null;
      return {
        action: profile.action,
        args: profile.args || {},
        profession: profile.name,
        score,
        method: "profession-semantic"
      };
    } catch (error) {
      console.warn("[Knowcraft assistant] Profession intent resolution unavailable:", error);
      return null;
    }
  }

  function parseGameCommand(value) {
    const text = normalizeText(value);
    const tokens = text.split(" ").filter(Boolean);
    if (!tokens.length) return null;

    // A resource verb anywhere in a sentence is not enough to start an action.
    // Accept only clear imperatives or explicit requests addressed to the assistant.
    const imperativeVerbs = new Set([
      "добудь", "добуди", "добывай", "добыть", "добывать",
      "копай", "копать", "выкопай", "выкопать",
      "разрушь", "разрушить", "сломай", "сломать"
    ]);
    const imperativeIndex = tokens.findIndex(token => imperativeVerbs.has(token));
    const explicitRequest = /^(?:(?:ты )?(?:сможешь|можешь)|пожалуйста (?:сможешь|можешь)) (?:мне )?(?:пожалуйста )?(?:добыть|найти и добыть|добудь|добуди|добывай|копать|копай|выкопать|выкопай|разрушить|разрушь|сломать|сломай)\b/.test(text)
      || /^(?:я прошу тебя|прошу тебя|мне нужно чтобы ты|хочу чтобы ты) (?:пожалуйста )?(?:добыл[аи]?|добыть|добудь|добуди|добывал[аи]?|копал[аи]?|копать|выкопал[аи]?|выкопать|разрушил[аи]?|разрушить|сломал[аи]?|сломать)\b/.test(text);
    const startsWithImperative = imperativeIndex === 0
      || (imperativeIndex === 1 && tokens[0] === "пожалуйста");
    if (!startsWithImperative && !explicitRequest) return null;
    if (tokens.includes("не")) return null;

    const mentionsCrystal = tokens.some(token => token.startsWith("кристалл"));
    const mentionsRock = tokens.some(token =>
      ["скал", "камн", "горн", "руд"].some(prefix => token.startsWith(prefix))
    );
    const mentionsAnyResource = tokens.some(token =>
      ["ресурс", "все", "всё", "что-нибудь", "нибудь"].some(prefix => token.startsWith(prefix))
    );

    const types = mentionsAnyResource || (!mentionsCrystal && !mentionsRock)
      ? ["crystal", "rock"]
      : [
          ...(mentionsCrystal ? ["crystal"] : []),
          ...(mentionsRock ? ["rock"] : [])
        ];

    return { action: "mine", args: { types } };
  }



  root.parseGameCommand = parseGameCommand;
  root.commandRouter = Object.freeze({
    parseSaveLocationCommand,
    parseMovementCommand,
    parseAmbiguousActionRequest,
    resolveOntologyMiningRequest,
    resolveProfessionAction,
    parseGameCommand
  });
})();
