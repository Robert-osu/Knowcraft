"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.NodeRegistry = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  const definitions = [
    {
      type: "start",
      domTemplateId: "program-node-start",
      domClasses: ["program-node-start"],
      domFields: {},
      label: "Начало программы",
      category: "flow",
      icon: "▶",
      description: "Точка входа в последовательность команд.",
      paletteVisible: false,
      ports: { input: false, output: true },
      defaultParams: {},
      requiredCapabilities: [],
      terminal: false,
      passThrough: false
    },
    {
      type: "move",
      domTemplateId: "program-node-move",
      domClasses: ["program-node-action"],
      domFields: { count: 'input[type="number"]' },
      label: "Движение",
      category: "action",
      icon: "↗",
      description: "Перемещает робота вперёд на заданное число шагов.",
      paletteVisible: true,
      ports: { input: true, output: true },
      defaultParams: { count: 1 },
      params: {
        count: {
          type: "integer",
          label: "Количество шагов",
          min: 1,
          max: 99,
          step: 1
        }
      },
      requiredCapabilities: ["movement.basic"],
      terminal: false,
      passThrough: false
    },
    {
      type: "turn",
      domTemplateId: "program-node-turn",
      domClasses: ["program-node-action", "program-node-turn"],
      domFields: { direction: "select" },
      label: "Поворот",
      category: "action",
      icon: "↻",
      description: "Поворачивает робота в выбранную сторону.",
      paletteVisible: true,
      ports: { input: true, output: true },
      defaultParams: { direction: "right" },
      params: {
        direction: {
          type: "enum",
          label: "Направление",
          options: [
            { value: "right", label: "Направо" },
            { value: "left", label: "Налево" }
          ]
        }
      },
      requiredCapabilities: ["rotation.basic"],
      terminal: false,
      passThrough: false
    },
    {
      type: "empty",
      domTemplateId: "program-node-empty",
      domClasses: ["program-node-empty"],
      domFields: {},
      label: "Пустая нода",
      category: "flow",
      icon: "◇",
      description: "Передаёт управление следующей ноде без выполнения действия.",
      paletteVisible: true,
      ports: { input: true, output: true },
      defaultParams: {},
      requiredCapabilities: [],
      terminal: false,
      passThrough: true
    }
  ];

  const byType = new Map(definitions.map(definition => [definition.type, definition]));

  function clone(value) {
    if (Array.isArray(value)) return value.map(clone);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
    }
    return value;
  }

  function deepFreeze(value) {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
    Object.values(value).forEach(deepFreeze);
    return Object.freeze(value);
  }

  definitions.forEach(deepFreeze);

  function getDefinition(type) {
    return byType.get(type) || null;
  }

  function get(type) {
    const definition = getDefinition(type);
    return definition ? clone(definition) : null;
  }

  function list(options = {}) {
    const items = definitions.filter(definition =>
      options.paletteOnly !== true || definition.paletteVisible
    );
    return items.map(clone);
  }

  function has(type) {
    return byType.has(type);
  }

  function createNode(type, options = {}) {
    const definition = getDefinition(type);
    if (!definition) throw new Error("Unknown node type: " + type);
    const params = normalizeParams(type, options.params || {});
    if (!params.valid) throw new TypeError(params.errors.join("; "));
    return {
      id: options.id || type,
      type,
      position: {
        x: Number.isFinite(options.position?.x) ? options.position.x : 0,
        y: Number.isFinite(options.position?.y) ? options.position.y : 0
      },
      params: params.params
    };
  }

  function normalizeParams(type, input = {}) {
    const definition = getDefinition(type);
    if (!definition) return { valid: false, params: null, errors: ["Unknown node type: " + type] };
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return { valid: false, params: null, errors: ["Node params must be an object"] };
    }

    const params = clone(definition.defaultParams);
    const errors = [];
    for (const [key, value] of Object.entries(input)) {
      const rule = definition.params?.[key];
      if (!rule) {
        errors.push("Unknown parameter for " + type + ": " + key);
        continue;
      }
      if (rule.type === "integer") {
        const number = typeof value === "number" ? value : Number(value);
        if (!Number.isInteger(number) || number < rule.min || number > rule.max) {
          errors.push(key + " must be an integer from " + rule.min + " to " + rule.max);
        } else {
          params[key] = number;
        }
      } else if (rule.type === "enum") {
        if (!rule.options.some(option => option.value === value)) {
          errors.push(key + " has an unsupported value");
        } else {
          params[key] = value;
        }
      } else {
        errors.push("Unsupported parameter rule: " + key);
      }
    }
    return { valid: errors.length === 0, params, errors };
  }

  function validateNode(node) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return ["Node must be an object"];
    if (typeof node.type !== "string" || !has(node.type)) return ["Unknown node type: " + node.type];
    return normalizeParams(node.type, node.params || {}).errors;
  }

  function requiredCapabilities(nodes) {
    const result = new Set();
    for (const node of nodes || []) {
      const definition = getDefinition(node?.type);
      if (!definition) continue;
      definition.requiredCapabilities.forEach(capability => result.add(capability));
    }
    return [...result].sort();
  }

  function getPaletteEntries() {
    return list({ paletteOnly: true }).map(({ type, label, category, icon, description }) => ({
      type, label, category, icon, description
    }));
  }

  return Object.freeze({
    get,
    list,
    has,
    createNode,
    normalizeParams,
    validateNode,
    requiredCapabilities,
    getPaletteEntries
  });
});
