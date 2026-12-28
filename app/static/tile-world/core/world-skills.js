(() => {
  "use strict";

  const namespace = window.KnowcraftTileWorld || (window.KnowcraftTileWorld = {});
  const CATALOG_URL = "/static/worlds/2d/evolution/shared/skills.json";
  let catalog = null;

  function validateCatalog(data) {
    if (!data || !Array.isArray(data.skills) || !data.operations || typeof data.operations !== "object") {
      throw new TypeError("Skill catalog must define skills and operations");
    }
    const skillIds = new Set();
    for (const skill of data.skills) {
      if (!skill || typeof skill.id !== "string" || !skill.id.trim() ||
          typeof skill.name !== "string" || !skill.name.trim() || skillIds.has(skill.id)) {
        throw new TypeError("Skill catalog contains an invalid or duplicate skill");
      }
      skillIds.add(skill.id);
      if (!Array.isArray(skill.actions) || !Array.isArray(skill.attribute_bonus_targets)) {
        throw new TypeError("Skill catalog entry has invalid action or attribute mappings: " + skill.id);
      }
    }
    for (const [id, operation] of Object.entries(data.operations)) {
      if (!id || !operation || !Number.isFinite(Number(operation.duration_seconds)) ||
          Number(operation.duration_seconds) <= 0) {
        throw new TypeError("Skill catalog contains an invalid operation duration: " + id);
      }
    }
    return data;
  }

  const ready = fetch(CATALOG_URL, { cache: "no-cache" })
    .then(response => {
      if (!response.ok) throw new Error("Не удалось загрузить каталог навыков");
      return response.json();
    })
    .then(data => {
      catalog = validateCatalog(data);
      return catalog;
    });

  function requireCatalog() {
    if (!catalog) throw new Error("Skill catalog is not ready");
    return catalog;
  }

  function getSkills() {
    return requireCatalog().skills.map(skill => ({ ...skill }));
  }

  function getSkill(skillId) {
    const skill = requireCatalog().skills.find(item => item.id === String(skillId || ""));
    return skill ? { ...skill } : null;
  }

  function getOperation(operationId) {
    const operation = requireCatalog().operations[String(operationId || "")];
    return operation ? { ...operation } : null;
  }

  function getOperationDurationSeconds(operationId) {
    const operation = getOperation(operationId);
    if (!operation) throw new RangeError("Unknown skill operation: " + operationId);
    return Number(operation.duration_seconds);
  }

  namespace.WorldSkills = Object.freeze({
    ready,
    getSkills,
    getSkill,
    getOperation,
    getOperationDurationSeconds
  });
  ready.catch(error => console.error("[2D world] Skill catalog load failed:", error));
})();
