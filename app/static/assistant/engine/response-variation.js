(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const history = new Map();
  const cursors = new Map();

  // Phrase-level alternatives are deliberately conservative: no free-form
  // rewriting, no changes to controls, coordinates, quantities or game terms.
  const alternatives = [
    ["Можешь спросить меня о механиках Knowcraft или просто поболтать.", [
      "Можешь задать вопрос о механиках Knowcraft или просто поговорить со мной.",
      "Спрашивай о механиках Knowcraft — или давай просто поболтаем."
    ]],
    ["Помогаю разбираться в игровых механиках и могу поддержать беседу.", [
      "Помогаю освоить игровые механики и поддерживаю разговор.",
      "Могу объяснить игровые механики или просто поговорить с тобой."
    ]],
    ["Всегда пожалуйста! Если появятся вопросы, я рядом.", [
      "Не за что! Если что-нибудь понадобится, обращайся.",
      "Рада помочь. Если возникнут вопросы, я здесь."
    ]],
    ["Я здесь и готова помочь тебе разобраться с Knowcraft. А ещё могу поддержать беседу!", [
      "Я рядом: помогу освоиться в Knowcraft или просто поддержу разговор.",
      "Могу помочь с Knowcraft, а могу и просто поболтать."
    ]],
    ["Сейчас основа игры — исследование мира и постепенное развитие робота.", [
      "На данном этапе главное в игре — исследовать мир и постепенно развивать робота.",
      "Сейчас игровой процесс сосредоточен на исследовании мира и развитии робота."
    ]],
    ["Сканирование помогает изучать окружающую область.", [
      "С помощью сканирования можно изучать территорию вокруг робота.",
      "Сканер позволяет исследовать ближайшую область."
    ]],
    ["Робот получает опыт за действия в мире.", [
      "За действия в игровом мире робот зарабатывает опыт.",
      "Выполняя действия в мире, робот накапливает опыт."
    ]],
    ["По мере повышения уровня открываются возможности эволюции и выбора дальнейшего направления развития.", [
      "Повышение уровня открывает доступ к эволюции и новым направлениям развития.",
      "С ростом уровня появляются новые возможности эволюции и выбора специализации."
    ]]
  ];

  function nextVariant(key, original, choices) {
    const signature = key + "|" + original;
    const previous = history.get(signature) || [];
    const cursor = cursors.get(signature) || 0;
    for (let offset = 0; offset < choices.length; offset += 1) {
      const index = (cursor + offset) % choices.length;
      const candidate = choices[index];
      if (!previous.includes(candidate)) {
        cursors.set(signature, (index + 1) % choices.length);
        history.set(signature, [...previous, candidate].slice(-3));
        return candidate;
      }
    }
    return original;
  }

  function varyResponse(value, key) {
    const source = String(value || "");
    if (!source || source.length > 4000) return source;
    let output = source;

    for (const [phrase, choices] of alternatives) {
      if (!output.includes(phrase)) continue;
      const replacement = nextVariant(key || "default", phrase, choices);
      output = output.replace(phrase, replacement);
    }

    const recent = history.get("response|" + (key || "default")) || [];
    if (recent.includes(output)) return source;
    history.set("response|" + (key || "default"), [...recent, output].slice(-3));
    return output;
  }

  root.varyResponse = varyResponse;
})();
