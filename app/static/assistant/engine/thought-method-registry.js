(() => {
  "use strict";
  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const normalize = value => String(value || "").replace(/\s+/gu, " ").trim();
  function sourceIndexes(claims) {
    return [...new Set(claims.map(item => Number(item.sentence_index))
      .filter(Number.isInteger).filter(value => value >= 0))].slice(0, 20);
  }
  function artifact(method, kind, status, content, claims, rationale, dependencies = [], metadata = {}) {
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
      rationale: normalize(rationale).slice(0, 500),
      ...metadata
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
      "cross-source-comparison"({ claims }) {
        const groups = new Map();
        for (const claim of claims) {
          const channel = claim.source?.channel;
          if (!channel) continue;
          const key = normalize(claim.subject).toLocaleLowerCase("ru") + "|"
            + normalize(claim.predicate).toLocaleLowerCase("ru");
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(claim);
        }
        const output = [];
        for (const group of groups.values()) {
          const channels = new Set(group.map(item => item.source?.channel));
          const objects = new Set(group.map(item => normalize(item.object).toLocaleLowerCase("ru")));
          if (channels.size < 2 || objects.size < 2) continue;
          output.push(artifact("cross-source-comparison", "cross-source-comparison", "cross-source-comparison",
            "Разные источники сообщают неодинаковые значения для отношения «" + group[0].subject
              + " — " + group[0].predicate + "»: " + group.map(item =>
                item.object + " [" + item.source.channel + "]").join("; ")
              + ". Проверь время, контекст и значение терминов, прежде чем считать сведения противоречивыми.",
            group.slice(0, 8), "Сопоставлены утверждения из разных каналов; различие не объявляется противоречием без контекста."));
          if (output.length >= 8) break;
        }
        return output;
      },
      "cross-source-association"({ claims }) {
        const output = [];
        for (let i = 0; i < claims.length; i++) for (let j = i + 1; j < claims.length; j++) {
          const left = claims[i], right = claims[j];
          if (!left.source?.channel || !right.source?.channel || left.source.channel === right.source.channel) continue;
          const shared = [left.subject, left.object].find(value =>
            [right.subject, right.object].some(other => normalize(value).toLocaleLowerCase("ru")
              === normalize(other).toLocaleLowerCase("ru")));
          if (!shared) continue;
          output.push(artifact("cross-source-association", "cross-source-association", "cross-source-association",
            "Между каналами «" + left.source.channel + "» и «" + right.source.channel
              + "» найдено общее понятие «" + shared + "». Возможная связь: (" + left.subject
              + " — " + left.predicate + " — " + left.object + ") и (" + right.subject
              + " — " + right.predicate + " — " + right.object + "). Это ассоциация, а не доказательство.",
            [left, right], "Связь построена по общему понятию при различном происхождении сведений."));
          if (output.length >= 12) return output;
        }
        return output;
      },
      "source-convergence-analysis"({ claims }) {
        const groups = new Map();
        for (const claim of claims) {
          const channel = claim.source?.channel;
          if (!channel) continue;
          const key = [claim.subject, claim.predicate, claim.object]
            .map(value => normalize(value).toLocaleLowerCase("ru")).join("|");
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(claim);
        }
        const output = [];
        for (const group of groups.values()) {
          const channels = [...new Set(group.map(item => item.source.channel))];
          if (channels.length < 2) continue;
          output.push(artifact("source-convergence-analysis", "source-convergence", "source-convergence",
            "Независимые каналы содержат сходное утверждение: «" + group[0].subject + " — "
              + group[0].predicate + " — " + group[0].object + "». Каналы: "
              + channels.join(", ") + ". Нужно отдельно проверить независимость источников и условия наблюдения.",
            group.slice(0, 8), "Совпадение формулировок отмечено как кандидат на подтверждение, не как автоматическая верификация."));
          if (output.length >= 8) break;
        }
        return output;
      },
      "causal-chain-analysis"({ claims }) {
        const output = [];
        for (let i = 0; i < claims.length; i++) {
          const first = claims[i];
          const predicate = normalize(first.predicate).toLocaleLowerCase("ru");
          if (!/(причин|вызыва|приводит|обуслов|зависит|влияет|порожда)/u.test(predicate)) continue;
          for (let j = 0; j < claims.length; j++) {
            if (i === j) continue;
            const next = claims[j];
            if (normalize(first.object).toLocaleLowerCase("ru") !== normalize(next.subject).toLocaleLowerCase("ru")) continue;
            output.push(artifact("causal-chain-analysis", "inference-candidate", "inference-candidate",
              "Возможная цепочка для проверки: «" + first.subject + " — " + first.predicate + " — "
                + first.object + "», затем «" + next.subject + " — " + next.predicate + " — "
                + next.object + "». Связность по общему понятию сама по себе не доказывает причинность.",
              [first, next], "Обнаружена структурная цепочка; причинная связь между её звеньями требует отдельного обоснования."));
            if (output.length >= 6) return output;
          }
        }
        return output;
      },
      "analogy-search"({ claims }) {
        const groups = new Map();
        for (const claim of claims) {
          const key = normalize(claim.predicate).toLocaleLowerCase("ru");
          if (!key) continue;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(claim);
        }
        const output = [];
        for (const [predicate, group] of groups) {
          const distinct = new Set(group.map(item => normalize(item.subject).toLocaleLowerCase("ru")));
          if (distinct.size < 2) continue;
          output.push(artifact("analogy-search", "analogy", "hypothesis",
            "Возможная аналогия: разные понятия описаны одним отношением «" + group[0].predicate
              + "». Сравнить их свойства и проверить, какие характеристики действительно общие.",
            group.slice(0, 6), "Аналогия обнаружена по общей формулировке отношения; перенос свойств между объектами не предполагается."));
          if (output.length >= 4) break;
        }
        return output;
      },
      "knowledge-gap-analysis"({ claims }) {
        const output = [];
        for (const claim of claims.slice(0, 6)) {
          const predicate = normalize(claim.predicate);
          if (!predicate) continue;
          output.push(artifact("knowledge-gap-analysis", "knowledge-gap", "open-question",
            "Пробел контекста: для отношения «" + predicate + "» между «" + claim.subject
              + "» и «" + claim.object + "» пока не указаны условия применимости, ограничения и возможные исключения.",
            [claim], "Недостающие условия выделены как вопрос; отсутствующая информация не заполняется догадками."));
        }
        return output;
      },
      "relation-scope-review"({ claims }) {
        const output = [];
        for (const claim of claims.slice(0, 5)) {
          const text = [claim.subject, claim.predicate, claim.object].join(" ").toLocaleLowerCase("ru");
          if (!/(всегда|никогда|только|все|любой|каждый|обязательно|невозможно)/u.test(text)) continue;
          output.push(artifact("relation-scope-review", "scope-check", "open-question",
            "Проверка области действия: утверждение «" + claim.subject + " — " + claim.predicate
              + " — " + claim.object + "» может зависеть от условий и исключений. Нужно выяснить, насколько формулировка универсальна.",
            [claim], "Абсолютная или обобщающая формулировка требует проверки границ применимости."));
        }
        return output;
      },
      "explanatory-model-building"({ claims }) {
        const groups = new Map();
        for (const claim of claims) {
          const predicate = normalize(claim.predicate).toLocaleLowerCase("ru");
          if (!predicate) continue;
          if (!groups.has(predicate)) groups.set(predicate, []);
          groups.get(predicate).push(claim);
        }
        const output = [];
        for (const [predicate, group] of groups) {
          const uniquePairs = new Set(group.map(item =>
            normalize(item.subject).toLocaleLowerCase("ru") + "|" +
            normalize(item.object).toLocaleLowerCase("ru")));
          if (uniquePairs.size < 2) continue;
          const examples = group.slice(0, 8);
          const signature = predicate + "|" + [...uniquePairs].sort().join(";");
          output.push(artifact("explanatory-model-building", "explanatory-model",
            "model-candidate",
            "Кандидат объяснительной модели: в доступных утверждениях повторяется отношение «"
              + group[0].predicate + "». Наблюдаемые связи: "
              + examples.map(item => item.subject + " → " + item.object).join("; ")
              + ". Модель описывает найденную структуру, но пока не объясняет механизм и не устанавливает причинность.",
            examples, "Модель построена только из повторяющихся отношений в исходных утверждениях; механизм, условия и причинность не предполагаются.",
            [], { model_signature: signature, model_components: examples.map(item => ({
              subject: item.subject, predicate: item.predicate, object: item.object,
              fact_id: item.fact_id || null, channel: item.source?.channel || null
            })) }));
          if (output.length >= 6) break;
        }
        return output;
      },
      "counterexample-search"({ claims }) {
        const groups = new Map();
        for (const claim of claims) {
          const key = normalize(claim.subject).toLocaleLowerCase("ru") + "|"
            + normalize(claim.predicate).toLocaleLowerCase("ru");
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(claim);
        }
        const output = [];
        for (const group of groups.values()) {
          const objects = new Set(group.map(item => normalize(item.object).toLocaleLowerCase("ru")));
          if (objects.size < 2) continue;
          const examples = group.slice(0, 8);
          output.push(artifact("counterexample-search", "counterexample-candidate",
            "counterexample-candidate",
            "Кандидаты на контрпример для обобщения «" + group[0].subject + " — "
              + group[0].predicate + "»: обнаружены разные значения — "
              + examples.map(item => "«" + item.object + "» [" + (item.source?.channel || "источник не указан") + "]").join("; ")
              + ". Сначала проверь различия времени, условий, контекста и смысла отношения.",
            examples, "Найдено расхождение внутри одного отношения; оно может быть контекстным и не опровергает модель автоматически.",
            [], { counterexample_fact_ids: examples.map(item => item.fact_id).filter(Boolean) }));
          if (output.length >= 8) break;
        }
        return output;
      },
      "alternative-explanation-generation"({ claims }) {
        const output = [];
        for (let i = 0; i < claims.length; i++) {
          const base = claims[i];
          const alternatives = claims.filter((other, index) => index !== i
            && normalize(other.subject).toLocaleLowerCase("ru") === normalize(base.subject).toLocaleLowerCase("ru")
            && normalize(other.object).toLocaleLowerCase("ru") === normalize(base.object).toLocaleLowerCase("ru")
            && normalize(other.predicate).toLocaleLowerCase("ru") !== normalize(base.predicate).toLocaleLowerCase("ru"));
          if (!alternatives.length) continue;
          const selected = [base, ...alternatives.slice(0, 3)];
          output.push(artifact("alternative-explanation-generation", "alternative-explanation",
            "alternative-candidate",
            "Альтернативные описания связи между «" + base.subject + "» и «" + base.object
              + "»: «" + base.predicate + "» и "
              + alternatives.slice(0, 3).map(item => "«" + item.predicate + "»").join(", ")
              + ". Это разные возможные интерпретации наблюдений; выбрать объяснение без проверки нельзя.",
            selected, "Альтернативы извлечены из реально сохранённых отношений с теми же понятиями, а не придуманы как факты."));
          if (output.length >= 8) break;
        }
        return output;
      },
      "explanatory-model-revision"({ claims, previousThoughts = [] }) {
        const priorModels = previousThoughts.filter(item =>
          item.method === "explanatory-model-building" && item.kind === "explanatory-model");
        const output = [];
        for (const previous of priorModels.slice(-20)) {
          const components = Array.isArray(previous.model_components) ? previous.model_components : [];
          const terms = components.flatMap(item => [item.subject, item.object])
            .map(value => normalize(value).toLocaleLowerCase("ru")).filter(Boolean);
          if (!terms.length) continue;
          const related = claims.filter(claim => terms.includes(normalize(claim.subject).toLocaleLowerCase("ru"))
            || terms.includes(normalize(claim.object).toLocaleLowerCase("ru")));
          if (!related.length) continue;
          const newFactIds = related.map(item => item.fact_id).filter(Boolean);
          const priorFactIds = new Set(components.map(item => item.fact_id).filter(Boolean));
          const genuinelyNew = related.filter(item => !priorFactIds.has(item.fact_id));
          if (!genuinelyNew.length) continue;
          output.push(artifact("explanatory-model-revision", "model-revision",
            "revision-candidate",
            "Требуется пересмотреть прежнюю модель «" + normalize(previous.content).slice(0, 240)
              + "». Появились новые связанные сведения: "
              + genuinelyNew.slice(0, 5).map(item => item.subject + " — " + item.predicate + " — " + item.object
                + " [" + (item.source?.channel || "источник не указан") + "]").join("; ")
              + ". Они могут расширять модель, ограничивать её область действия или требовать альтернативного объяснения.",
            related.slice(0, 8), "Пересмотр вызван новыми фактами, связанными с компонентами прежней модели; автоматическая замена модели не выполняется.",
            [String(previous.id || "")], {
              revision_of: String(previous.id || ""),
              revision_status: "candidate",
              new_fact_ids: newFactIds.slice(0, 20)
            }));
          if (output.length >= 8) break;
        }
        return output;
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