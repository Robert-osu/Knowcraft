(() => {
  "use strict";

  const root = window.KnowcraftAssistant = window.KnowcraftAssistant || {};
  const STORAGE_KEY = "knowcraft.speech-style-profile.v1";
  const MAX_FEATURES = 48;
  const MIN_OBSERVATIONS = 4;
  const ACTIVATION_THRESHOLD = 0.65;
  const SAFE_MARKERS = [
    ["marker:kstati", /(?<![\p{L}\p{N}])кстати(?![\p{L}\p{N}])/iu],
    ["marker:vprochem", /(?<![\p{L}\p{N}])впрочем(?![\p{L}\p{N}])/iu],
    ["marker:pozhaluy", /(?<![\p{L}\p{N}])пожалуй(?![\p{L}\p{N}])/iu],
    ["marker:kazhetsya", /(?<![\p{L}\p{N}])кажется(?![\p{L}\p{N}])/iu],
    ["marker:po-suti", /(?<![\p{L}\p{N}])по сути(?![\p{L}\p{N}])/iu],
    ["marker:v-obshchem", /(?<![\p{L}\p{N}])в общем(?![\p{L}\p{N}])/iu]
  ];

  function emptyProfile() {
    return { schema: "knowcraft.speech-style-profile", version: 1, features: {} };
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyProfile();
      const parsed = JSON.parse(raw);
      if (parsed?.schema !== "knowcraft.speech-style-profile" || parsed.version !== 1
        || !parsed.features || typeof parsed.features !== "object") return emptyProfile();
      return parsed;
    } catch (_) {
      return emptyProfile();
    }
  }

  let profile = loadProfile();

  function persist() {
    try {
      const entries = Object.entries(profile.features)
        .sort((a, b) => (b[1]?.count || 0) - (a[1]?.count || 0))
        .slice(0, MAX_FEATURES);
      profile.features = Object.fromEntries(entries);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
      return true;
    } catch (error) {
      console.warn("[Knowcraft speech style] Profile persistence unavailable:", error);
      return false;
    }
  }

  function normalizeFeature(id, label, category) {
    let feature = profile.features[id];
    if (!feature) {
      feature = profile.features[id] = {
        id, label, category, count: 0, contexts: {},
        feedbackTotal: 0, feedbackCount: 0, rejected: false,
        firstSeenAt: new Date().toISOString(), lastSeenAt: null
      };
    }
    return feature;
  }

  function observeFeature(id, label, category, context) {
    const feature = normalizeFeature(id, label, category);
    if (feature.rejected) return;
    feature.count += 1;
    feature.contexts[context] = (feature.contexts[context] || 0) + 1;
    feature.lastSeenAt = new Date().toISOString();
  }

  function extractFeatures(text) {
    const value = String(text || "").trim();
    const words = value.match(/[\p{L}\p{N}]+/gu) || [];
    const features = [];
    if (/(?<![\p{L}\p{N}])(?:ты|тебя|тебе|тобой|твой|твоя|твое|твои)(?![\p{L}\p{N}])/iu.test(value)) {
      features.push(["register:informal", "Неформальное обращение", "register"]);
    }
    if (/(?<![\p{L}\p{N}])(?:вы|вас|вам|вами|ваш|ваша|ваше|ваши)(?![\p{L}\p{N}])/iu.test(value)) {
      features.push(["register:formal", "Формальное обращение", "register"]);
    }
    if (words.length >= 3 && words.length <= 10) {
      features.push(["rhythm:concise", "Краткие реплики", "rhythm"]);
    } else if (words.length >= 20) {
      features.push(["rhythm:elaborate", "Развёрнутые реплики", "rhythm"]);
    }
    for (const [id, pattern] of SAFE_MARKERS) {
      if (pattern.test(value)) {
        const labels = {
          "marker:kstati": "«кстати»", "marker:vprochem": "«впрочем»",
          "marker:pozhaluy": "«пожалуй»", "marker:kazhetsya": "«кажется»",
          "marker:po-suti": "«по сути»", "marker:v-obshchem": "«в общем»"
        };
        features.push([id, "Речевой маркер " + labels[id], "marker"]);
      }
    }
    return features;
  }

  function score(feature) {
    const count = Math.max(0, Number(feature.count) || 0);
    const frequency = Math.min(1, count / 6);
    const contextCount = Object.keys(feature.contexts || {}).length;
    const contextDiversity = Math.min(1, contextCount / 3);
    const feedback = feature.feedbackCount
      ? Math.max(0, Math.min(1, (feature.feedbackTotal / feature.feedbackCount + 1) / 2))
      : 0.5;
    return Math.round((frequency * 0.5 + contextDiversity * 0.2 + feedback * 0.3) * 100) / 100;
  }

  function observe(analysis) {
    const text = String(analysis?.source?.text || "").trim();
    if (!text || analysis?.source?.origin !== "corrected-message") return null;
    if (analysis?.discourse?.speechAct === "Directive"
      || analysis?.message?.outcomes?.actions?.length) return null;
    const words = text.match(/[\p{L}\p{N}]+/gu) || [];
    if (words.length < 2) return null;
    const context = String(analysis?.discourse?.speechAct || "Other");
    const features = extractFeatures(text);
    for (const [id, label, category] of features) observeFeature(id, label, category, context);
    if (features.length) persist();
    return { observed: features.length, candidates: features.map(([id]) => id) };
  }

  function rate(featureId, value) {
    const id = String(featureId || "");
    const rating = Number(value);
    const feature = profile.features[id];
    if (!feature || !Number.isFinite(rating) || rating < -1 || rating > 1) return false;
    feature.feedbackTotal += rating;
    feature.feedbackCount += 1;
    if (rating <= -0.75) feature.rejected = true;
    else if (rating >= 0.5) feature.rejected = false;
    persist();
    return true;
  }

  function getProfile() {
    const features = Object.values(profile.features).map(feature => ({
      id: feature.id,
      label: feature.label,
      category: feature.category,
      observations: feature.count,
      contexts: Object.keys(feature.contexts || {}).length,
      score: score(feature),
      active: !feature.rejected && feature.count >= MIN_OBSERVATIONS
        && score(feature) >= ACTIVATION_THRESHOLD,
      rejected: feature.rejected,
      feedbackCount: feature.feedbackCount
    })).sort((a, b) => b.score - a.score || b.observations - a.observations);
    return { schema: profile.schema, version: profile.version, features };
  }

  function rateMany(ratings) {
    if (!ratings || typeof ratings !== "object" || Array.isArray(ratings)) {
      return { ok: false, error: "Передайте объект { featureId: -1 | 0 | 1 }." };
    }
    const entries = Object.entries(ratings);
    if (!entries.length) return { ok: false, error: "Пакет оценок пуст." };
    const normalized = entries.map(([id, value]) => [String(id), Number(value)]);
    const invalid = normalized.filter(([id, value]) =>
      !profile.features[id] || !Number.isFinite(value) || ![-1, 0, 1].includes(value)
    );
    if (invalid.length) {
      return {
        ok: false,
        error: "Пакет не применён: неизвестный признак или оценка вне {-1, 0, 1}.",
        invalid: invalid.map(([id]) => id)
      };
    }
    for (const [id, value] of normalized) {
      const feature = profile.features[id];
      feature.feedbackTotal += value;
      feature.feedbackCount += 1;
      if (value === -1) feature.rejected = true;
      else if (value === 1) feature.rejected = false;
    }
    const saved = persist();
    return { ok: saved, updated: normalized.length, features: getProfile().features };
  }

  function exportProfile() {
    return JSON.parse(JSON.stringify(profile));
  }

  function showInConsole() {
    const features = getProfile().features;
    if (typeof console !== "undefined") {
      console.group("[Knowcraft] Речевой профиль Комплекса");
      console.table(features.map(item => ({
        id: item.id, особенность: item.label, наблюдений: item.observations,
        контекстов: item.contexts, оценка: item.score, активна: item.active,
        отклонена: item.rejected, "ручных оценок": item.feedbackCount
      })));
      console.info("Пакетная оценка: KnowcraftSpeechStyle.rate({ \"feature-id\": 1, \"other-id\": -1 })");
      console.info("Экспорт: KnowcraftSpeechStyle.export()");
      console.groupEnd();
    }
    return features;
  }

  function installConsoleApi() {
    const api = Object.freeze({
      show: showInConsole,
      rate: rateMany,
      export: exportProfile,
      help() {
        const help = {
          show: "KnowcraftSpeechStyle.show() — вывести профиль и идентификаторы.",
          rate: "KnowcraftSpeechStyle.rate({ \"feature-id\": 1, \"other-id\": -1 }) — пакетная оценка.",
          values: "1 — перенимать; 0 — нейтрально; -1 — не перенимать.",
          export: "KnowcraftSpeechStyle.export() — получить копию профиля в JSON-совместимом виде."
        };
        if (typeof console !== "undefined") console.table(help);
        return help;
      }
    });
    window.KnowcraftSpeechStyle = api;
    return api;
  }

  function getPreferredRegister() {
    const active = getProfile().features.filter(item =>
      item.category === "register" && item.active
    );
    if (!active.length) return null;
    const selected = active.sort((a, b) => b.score - a.score)[0];
    return selected.id === "register:formal" ? "formal"
      : selected.id === "register:informal" ? "informal" : null;
  }

  function reset() {
    profile = emptyProfile();
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    return true;
  }

  root.speechStyleLearning = Object.freeze({
    schema: "knowcraft.speech-style-learning",
    version: 1,
    observe,
    rate,
    rateMany,
    getProfile,
    getPreferredRegister,
    reset
  });
  installConsoleApi();
})();
