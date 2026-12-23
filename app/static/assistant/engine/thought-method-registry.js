(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const normalize = value => String(value || "").replace(/\s+/gu, " ").trim();
  function sourceIndexes(claims) {
    return [...new Set(claims.map(item => Number(item.sentence_index))
      .filter(Number.isInteger).filter(value => value >= 0))].slice(0, 20);
  }
  function artifact(method, kind, status, content, claims, rationale, dependencies = []) {
    const indexes = sourceIndexes(claims);
    const normalized = normalize(content);
    if (!normalized || normalized.length < 12 || !indexes.length) return null;
    const identity = [method, kind, normalized.toLocaleLowerCase("ru"), indexes.join(",")].join("|");
    let hash = 2166136261;
    for (let i = 0; i < identity.length; i++) hash = Math.imul(hash ^ identity.charCodeAt(i), 16777619);
    return {
      id: "thought-" + (hash >>> 0).toString(16).padStart(8, "0"),
      method, kind, status, content: normalized.slice(0, 1200),
      source_indexes: indexes, dependency_ids: dependencies.slice(0, 20),
      rationale: normalize(rationale).slice(0, 500)
    };
  }
  function createMethods() {
    return {
      interpretation({ claims }) {
        return claims.map(claim => artifact("interpretation", "interpretation", "interpretation",
          "В источнике утверждается: " + claim.subject + " — " + claim.predicate + " — " + claim.object,
          [claim], "Структурированная интерпретация однозначно разобранного отношения."));
      },
      decomposition({ claims }) {
        return claims.map(claim => artifact("decomposition", "interpretation", "interpretation",
          "Структура утверждения: субъект — " + claim.subject + "; отношение — " + claim.predicate
            + "; объект — " + claim.object + ".",
          [claim], "Разложение исходного отношения на семантические компоненты."));
      },
      association({ claims }) {
        const output = [];
        for (let i = 0; i < claims.length; i++) for (let j = i + 1; j < claims.length; j++) {
          const left = claims[i], right = claims[j];
          const shared = [left.subject, left.object].find(value =>
            [right.subject, right.object].some(other => normalize(value).toLocaleLowerCase("ru")
              === normalize(other).toLocaleLowerCase("ru")));
          if (!shared) continue;
          output.push(artifact("association", "association", "association",
            "Два утверждения из одного фрагмента связаны общим понятием «" + shared
              + "»: (" + left.subject + " — " + left.predicate + " — " + left.object
              + ") и (" + right.subject + " — " + right.predicate + " — " + right.object + ").",
            [left, right], "Связь основана на повторяющемся понятии; это ассоциация, не доказательство."));
          if (output.length >= 8) return output;
        }
        return output;
      },
      "critical-thinking"({ claims }) {
        const output = [];
        for (let i = 0; i < claims.length; i++) for (let j = i + 1; j < claims.length; j++) {
          const a = claims[i], b = claims[j];
          if (normalize(a.subject).toLocaleLowerCase("ru") !== normalize(b.subject).toLocaleLowerCase("ru")
            || normalize(a.predicate).toLocaleLowerCase("ru") !== normalize(b.predicate).toLocaleLowerCase("ru")
            || normalize(a.object).toLocaleLowerCase("ru") === normalize(b.object).toLocaleLowerCase("ru")) continue;
          output.push(artifact("critical-thinking", "open-question", "open-question",
            "Требует проверки: для понятия «" + a.subject + "» в одном фрагменте указаны разные значения отношения «"
              + a.predicate + "» — «" + a.object + "» и «" + b.object + "». Возможно, различаются контексты.",
            [a, b], "Обнаружено расхождение; оно не объявляется логическим противоречием без контекста."));
          if (output.length >= 8) return output;
        }
        return output;
      },
      "counterfactual-thinking"({ claims }) {
        return claims.slice(0, 4).map(claim => artifact("counterfactual-thinking", "thought-experiment",
          "thought-experiment", "Мысленный эксперимент: что изменилось бы в описанной ситуации, если бы отношение «"
            + claim.predicate + "» между «" + claim.subject + "» и «" + claim.object + "» отсутствовало?",
          [claim], "Контрфактический вопрос для исследования зависимости; не является утверждением о мире."));
      },
      imagination({ claims }) {
        return claims.slice(0, 3).map(claim => artifact("imagination", "hypothesis", "hypothesis",
          "Направление для творческого исследования: какие другие объекты или ситуации могли бы проявлять отношение «"
            + claim.predicate + "», подобное описанному для «" + claim.subject + "»?",
          [claim], "Генерация направления поиска без приписывания новых свойств неизвестным объектам."));
      },
      synthesis({ claims }) {
        const groups = new Map();
        for (const claim of claims) {
          const key = normalize(claim.predicate).toLocaleLowerCase("ru");
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(claim);
        }
        return [...groups.values()].filter(group => group.length >= 2).slice(0, 6).map(group =>
          artifact("synthesis", "synthesis", "interpretation",
            "В этом фрагменте повторяется отношение «" + group[0].predicate + "» в нескольких утверждениях: "
              + group.map(item => item.subject + " → " + item.object).join("; ") + ".",
            group, "Сводка повторяющейся структуры в пределах одного источника."));
      },
      reflection({ claims, previousThoughts = [] }) {
        const output = claims.slice(0, 3).map(claim => artifact("reflection", "open-question", "open-question",
          "Открытый вопрос к утверждению «" + claim.subject + " — " + claim.predicate + " — "
            + claim.object + "»: при каких условиях это верно и какие ограничения у этого отношения?",
          [claim], "Фиксация недостающего контекста для последующего пересмотра."));
        for (const previous of previousThoughts.slice(-30)) {
          const content = normalize(previous.content).toLocaleLowerCase("ru");
          const claim = claims.find(item => [item.subject, item.object].some(value =>
            content.includes(normalize(value).toLocaleLowerCase("ru"))));
          if (!claim) continue;
          output.push(artifact("reflection", "open-question", "open-question",
            "Пересмотр прежней мысли: новое утверждение «" + claim.subject + " — " + claim.predicate
              + " — " + claim.object + "» связано с ранее сохранённой мыслью «"
              + normalize(previous.content).slice(0, 260)
              + "». Нужно проверить, уточняет ли оно прежнее представление или противоречит ему.",
            [claim], "Связь по общему понятию; это повод для пересмотра, а не установленное противоречие.",
            [String(previous.id || "")]));
          if (output.length >= 8) break;
        }
        return output;
      }
    };
  }
  root.ThoughtMethodRegistry = Object.freeze({ createMethods });
})();