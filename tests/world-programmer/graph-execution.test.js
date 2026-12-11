import test from "node:test";
import assert from "node:assert/strict";
import {
  createProgramContext,
  cloneProgramContext,
  applyCommandToProgramContext,
  evaluateProgramCondition,
  resolveProgramContexts
} from "../../app/static/world-programmer-core.js";

test("создаёт начальный контекст с настройками мира по умолчанию", () => {
  const context = createProgramContext();
  assert.deepEqual(context.terrain.chunk, { size: 16, x: 0, z: 0, scale: 1 });
  assert.deepEqual(context.terrain.height, { base: 3, amplitude: 2.5 });
  assert.equal(context.terrain.water.level, null);
  assert.equal(context.terrain.materials.length, 3);
  assert.deepEqual(context.variables, { global: {}, local: {} });
});

test("клонирование контекста не разделяет вложенные изменяемые данные", () => {
  const original = createProgramContext();
  const copy = cloneProgramContext(original);
  copy.terrain.chunk.x = 12;
  copy.terrain.materials[0].kind = "small-stone";
  copy.variables.global.score = 10;
  assert.equal(original.terrain.chunk.x, 0);
  assert.equal(original.terrain.materials[0].kind, "small-sand");
  assert.equal(original.variables.global.score, undefined);
});

test("применяет параметры чанка и масштаб области к общему контексту", () => {
  const context = createProgramContext();
  applyCommandToProgramContext(context, {
    type: "terrain-chunk", size: 8, chunkX: -2, chunkZ: 4, scale: 3
  });
  assert.deepEqual(context.terrain.chunk, { size: 8, x: -2, z: 4, scale: 3 });
});

test("новые правила материалов заменяют стандартный набор, а следующие добавляются", () => {
  const context = createProgramContext();
  applyCommandToProgramContext(context, {
    type: "terrain-material", kind: "small-stone",
    heightMin: 4, heightMax: 2, slopeMin: 0.9, slopeMax: 0.1, blend: 0.5
  });
  applyCommandToProgramContext(context, {
    type: "terrain-material", kind: "small-dirt",
    heightMin: 1, heightMax: 5, slopeMin: 0, slopeMax: 1, blend: 1
  });
  assert.equal(context.terrain.materials.length, 2);
  assert.deepEqual(context.terrain.materials[0], {
    kind: "small-stone", heightMin: 2, heightMax: 4,
    slopeMin: 0.1, slopeMax: 0.9, blend: 0.5
  });
});

test("переопределяет унаследованные правила при входе в пользовательскую функцию", () => {
  const context = createProgramContext();
  applyCommandToProgramContext(context, { type: "terrain-material-reset" });
  applyCommandToProgramContext(context, {
    type: "terrain-material", kind: "small-stone",
    heightMin: 2, heightMax: 8, slopeMin: 0, slopeMax: 1, blend: 1
  });
  assert.equal(context.terrain.materials.length, 1);
  assert.equal(context.terrain.materials[0].kind, "small-stone");
});

test("переменная локальной области имеет приоритет при проверке условия", () => {
  const context = createProgramContext();
  context.variables.global.score = 5;
  context.variables.local.score = 8;
  assert.equal(evaluateProgramCondition(context, {
    variable: "score", operator: ">", value: 6
  }), true);
  assert.equal(evaluateProgramCondition(context, {
    variable: "missing", operator: "==", value: 0
  }), false);
});

test("выполняет только достижимые команды и передаёт контекст до создания ландшафта", () => {
  const plan = {
    entryIndex: 0,
    commands: [
      { type: "terrain-chunk", nodeId: "chunk", size: 8, chunkX: 1, chunkZ: 2, scale: 2, nextIndex: 1 },
      { type: "terrain-build", nodeId: "build", depth: 4 },
      { type: "terrain-chunk", nodeId: "disconnected", size: 32, chunkX: 9, chunkZ: 9, scale: 1 }
    ]
  };
  const result = resolveProgramContexts(plan);
  assert.deepEqual([...result.reachedNodeIds], ["chunk", "build"]);
  assert.deepEqual(result.executionOrder, ["chunk", "build"]);
  assert.deepEqual(result.terrainByNode.get("build").chunk, {
    size: 8, x: 1, z: 2, scale: 2
  });
  assert.equal(result.terrainByNode.get("build").depth, 4);
});

test("выполняет ноды по соединениям, а не по порядку команд в массиве", () => {
  // Массив намеренно расположен в обратном порядке относительно цепочки.
  // Переходы nextIndex задают правильную последовательность.
  const plan = {
    entryIndex: 3,
    commands: [
      { type: "terrain-build", nodeId: "build", depth: 4 },
      { type: "terrain-noise", nodeId: "noise", scale: 0.25, strength: 2, seed: 42, nextIndex: 0 },
      { type: "terrain-height", nodeId: "height", base: 7, amplitude: 3, nextIndex: 1 },
      { type: "start", nodeId: "start", nextIndex: 2 }
    ]
  };

  const result = resolveProgramContexts(plan);

  assert.deepEqual(result.executionOrder, ["start", "height", "noise", "build"]);
  assert.deepEqual(result.terrainByNode.get("build").height, {
    base: 7, amplitude: 3
  });
  assert.deepEqual(result.terrainByNode.get("build").noise, {
    scale: 0.25, strength: 2, seed: 42
  });
});

test("условие выбирает только соответствующую ветку графа", () => {
  const plan = {
    entryIndex: 0,
    commands: [
      { type: "set", nodeId: "score", name: "score", scope: "global", value: 10, nextIndex: 1 },
      { type: "branch", nodeId: "branch", variable: "score", operator: ">=", value: 10, trueIndex: 2, falseIndex: 3 },
      { type: "terrain-build", nodeId: "yes", depth: 2 },
      { type: "terrain-build", nodeId: "no", depth: 7 }
    ]
  };
  const result = resolveProgramContexts(plan);
  assert.deepEqual([...result.reachedNodeIds], ["score", "branch", "yes"]);
  assert.equal(result.terrainByNode.get("yes").depth, 2);
  assert.equal(result.terrainByNode.has("no"), false);
});

test("фиксирует обратный переход, но анализирует каждую ноду цикла только один раз", () => {
  const plan = {
    entryIndex: 0,
    commands: [
      { type: "set", nodeId: "first", name: "counter", scope: "global", value: 1, nextIndex: 1 },
      { type: "set", nodeId: "second", name: "counter", scope: "global", value: 2, nextIndex: 0 }
    ]
  };

  const result = resolveProgramContexts(plan);

  assert.equal(result.stoppedAtCycle, true);
  assert.deepEqual(result.executionOrder, ["first", "second"]);
  assert.deepEqual([...result.reachedNodeIds], ["first", "second"]);
  assert.deepEqual(result.cycleEdges, [{
    fromNodeId: "second",
    toNodeId: "first",
    fromIndex: 1,
    toIndex: 0
  }]);
  // Обратное соединение не удаляется из исходного плана.
  assert.equal(plan.commands[1].nextIndex, 0);
});


test("фиксирует цикл, проходящий через выбранную ветку условия", () => {
  const plan = {
    entryIndex: 0,
    commands: [
      { type: "set", nodeId: "counter", name: "ready", scope: "global", value: true, nextIndex: 1 },
      { type: "branch", nodeId: "check", variable: "ready", operator: "==", value: true, trueIndex: 0, falseIndex: 2 },
      { type: "set", nodeId: "unselected", name: "wrong", scope: "global", value: true }
    ]
  };

  const result = resolveProgramContexts(plan);

  assert.deepEqual(result.executionOrder, ["counter", "check"]);
  assert.deepEqual([...result.reachedNodeIds], ["counter", "check"]);
  assert.deepEqual(result.cycleEdges, [{
    fromNodeId: "check",
    toNodeId: "counter",
    fromIndex: 1,
    toIndex: 0
  }]);
  assert.equal(result.reachedNodeIds.has("unselected"), false);
});

test("для программы без циклов не создаёт ложных циклических переходов", () => {
  const result = resolveProgramContexts({
    entryIndex: 0,
    commands: [
      { type: "set", nodeId: "first", name: "value", scope: "global", value: 1, nextIndex: 1 },
      { type: "set", nodeId: "second", name: "value", scope: "global", value: 2 }
    ]
  });

  assert.equal(result.stoppedAtCycle, false);
  assert.deepEqual(result.cycleEdges, []);
  assert.deepEqual(result.executionOrder, ["first", "second"]);
});

test("фиксирует самозацикливание как переход, не повторяя ноду в анализе", () => {
  const result = resolveProgramContexts({
    entryIndex: 0,
    commands: [
      { type: "set", nodeId: "loop", name: "counter", scope: "global", value: 1, nextIndex: 0 }
    ]
  });

  assert.equal(result.stoppedAtCycle, true);
  assert.deepEqual(result.executionOrder, ["loop"]);
  assert.deepEqual(result.cycleEdges, [{
    fromNodeId: "loop",
    toNodeId: "loop",
    fromIndex: 0,
    toIndex: 0
  }]);
});
