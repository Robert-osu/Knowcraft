(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const history = new Map();
  const cursors = new Map();

  // Phrase-level alternatives are deliberately conservative: no free-form
  // rewriting, no changes to controls, coordinates, quantities or game terms.
  const alternatives = [
    ["Можешь спросить меня о механиках Knowcraft или просто поболтать.", [
      "Можешь задать вопрос о подтверждённых механиках Knowcraft или просто поговорить со мной.",
      "Спрашивай о проверенных механиках Knowcraft — или давай просто поболтаем."
    ]],
    ["Отвечаю по проверенным игровым механикам и могу поддержать беседу.", [
      "Могу объяснить только те игровые механики, которые подтверждены, и поддержать разговор.",
      "Помогаю с проверенными сведениями об игре и могу просто поговорить."
    ]],
    ["Всегда пожалуйста! Если появятся вопросы, я рядом.", [
      "Не за что! Если что-нибудь понадобится, обращайся.",
      "Рада помочь. Если возникнут вопросы, я здесь."
    ]],
    ["Я здесь и готова помочь с вопросами о подтверждённых механиках Knowcraft. А ещё могу поддержать беседу!", [
      "Я на связи: могу ответить по проверенным механикам Knowcraft или просто поболтать.",
      "Готова обсудить подтверждённые игровые механики или поговорить на другую тему."
    ]]
  ];;

  function nextVariant(key, original, choices) {
    const signature = key + "|" + original;
    const previous = (history.get(signature) || []).slice(-2);
    const cursor = cursors.get(signature) || 0;
    for (let offset = 0; offset < choices.length; offset += 1) {
      const index = (cursor + offset) % choices.length;
      const candidate = choices[index];
      if (!previous.includes(candidate)) {
        cursors.set(signature, (index + 1) % choices.length);
        history.set(signature, [...previous, candidate].slice(-2));
        return candidate;
      }
    }
    return original;
  }

  function varyResponse(value, key) {
    const source = String(value || "");
    if (!source || source.length > 4000) return source;
    // Knowledge-base answers are source-controlled facts: never rewrite them
    // through the legacy phrase catalogue, which may contain stale mechanics.
    if (String(key || "").startsWith("knowledge:")) return source;
    let output = source;

    for (const [phrase, choices] of alternatives) {
      if (!output.includes(phrase)) continue;
      const replacement = nextVariant(key || "default", phrase, [phrase, ...choices]);
      output = output.replace(phrase, replacement);
    }

    const recent = history.get("response|" + (key || "default")) || [];
    if (recent.includes(output)) return source;
    history.set("response|" + (key || "default"), [...recent, output].slice(-2));
    return output;
  }

  root.varyResponse = varyResponse;
})();
