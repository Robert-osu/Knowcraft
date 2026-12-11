// Чистая логика контекста программатора мира.
// Модуль не зависит от DOM, браузерного интерфейса или Three.js.

  // Общий контекст программы. Каждая нода получает состояние предыдущей
  // и передаёт обновлённое состояние дальше. Вызовы пользовательских нод уже
  // раскрыты в общий граф, поэтому для них не нужен отдельный путь обработки.
  function createProgramContext() {
    return {
      terrain: {
        chunk: { size: 16, x: 0, z: 0, scale: 1 },
        height: { base: 3, amplitude: 2.5 },
        noise: { scale: 0.12, strength: 1, seed: 21 },
        slope: { influence: 1 },
        water: { level: null },
        materials: [
          { kind: "small-sand", heightMin: 0, heightMax: 3, slopeMin: 0, slopeMax: 0.8, blend: 1.5 },
          { kind: "small-dirt", heightMin: 1, heightMax: 5, slopeMin: 0, slopeMax: 0.8, blend: 1.4 },
          { kind: "small-stone", heightMin: 2, heightMax: 12, slopeMin: 0.2, slopeMax: 1, blend: 1.2 }
        ],
        sizeRules: [],
        depth: 3
      },
      atmosphere: null,
      materialsOverridden: false,
      variables: { global: {}, local: {} }
    };
  }

  function cloneProgramContext(context) {
    return {
      terrain: {
        chunk: { ...context.terrain.chunk },
        height: { ...context.terrain.height },
        noise: { ...context.terrain.noise },
        slope: { ...context.terrain.slope },
        water: context.terrain.water ? { ...context.terrain.water } : { level: null },
        materials: context.terrain.materials.map(rule => ({ ...rule })),
        sizeRules: context.terrain.sizeRules.map(rule => ({ ...rule })),
        depth: context.terrain.depth
      },
      atmosphere: context.atmosphere ? { ...context.atmosphere } : null,
      materialsOverridden: context.materialsOverridden,
      variables: {
        global: { ...context.variables.global },
        local: { ...context.variables.local }
      }
    };
  }

  function applyCommandToProgramContext(context, command) {
    const terrain = context.terrain;
    if (command.type === "terrain-chunk") {
      terrain.chunk = { size: command.size, x: command.chunkX, z: command.chunkZ, scale: command.scale || 1 };
    } else if (command.type === "terrain-height") {
      terrain.height = { base: command.base, amplitude: command.amplitude };
    } else if (command.type === "terrain-noise") {
      terrain.noise = { scale: command.scale, strength: command.strength, seed: command.seed };
    } else if (command.type === "terrain-slope") {
      terrain.slope = { influence: command.influence };
    } else if (command.type === "terrain-water") {
      terrain.water = { level: command.level };
    } else if (command.type === "terrain-material-reset") {
      // Пользовательская функция со своей цепочкой пород начинает новый набор.
      // Он заменяет все правила, накопленные до вызова функции.
      terrain.materials = [];
      context.materialsOverridden = true;
    } else if (command.type === "terrain-material") {
      if (!context.materialsOverridden) {
        terrain.materials = [];
        context.materialsOverridden = true;
      }
      const nextRule = {
        kind: command.kind,
        heightMin: Math.min(command.heightMin, command.heightMax),
        heightMax: Math.max(command.heightMin, command.heightMax),
        slopeMin: Math.min(command.slopeMin, command.slopeMax),
        slopeMax: Math.max(command.slopeMin, command.slopeMax),
        blend: command.blend
      };
      // Сохраняем все правила цепочки: несколько диапазонов одной породы
      // могут описывать разные высоты и уклоны. Замена унаследованного набора
      // выполняется отдельно при входе в функцию через terrain-material-reset.
      terrain.materials.push(nextRule);
    } else if (command.type === "terrain-size") {
      terrain.sizeRules.push({
        kind: command.kind, layer: command.layer, size: command.size,
        probability: command.probability
      });
    } else if (command.type === "terrain-build") {
      terrain.depth = command.depth;
    } else if (command.type === "atmosphere") {
      context.atmosphere = {
        skyColor: command.skyColor, fogEnabled: command.fogEnabled,
        fogDistance: command.fogDistance, ambientIntensity: command.ambientIntensity,
        sunColor: command.sunColor, sunIntensity: command.sunIntensity
      };
    } else if (command.type === "set") {
      const target = command.scope === "local" ? context.variables.local : context.variables.global;
      target[command.name] = command.value;
    }
    return context;
  }

  function evaluateProgramCondition(context, command) {
    const name = command.variable;
    const value = Object.prototype.hasOwnProperty.call(context.variables.local, name)
      ? context.variables.local[name]
      : context.variables.global[name];
    if (value === undefined) return false;
    const expected = command.value;
    switch (command.operator) {
      case "==": return value === expected;
      case "!=": return value !== expected;
      case ">": return Number(value) > Number(expected);
      case "<": return Number(value) < Number(expected);
      case ">=": return Number(value) >= Number(expected);
      case "<=": return Number(value) <= Number(expected);
      default: return false;
    }
  }

  function resolveProgramContexts(plan) {
    const result = {
      terrainByNode: new Map(),
      atmosphere: null,
      reachedNodeIds: new Set(),
      executionOrder: [],
      cycleEdges: [],
      stoppedAtCycle: false
    };
    if (!Number.isInteger(plan.entryIndex) || plan.entryIndex < 0) return result;
    const pending = [{
      index: plan.entryIndex,
      fromIndex: null,
      context: createProgramContext(),
      path: new Set()
    }];
    let processed = 0;
    while (pending.length && processed++ < 10000) {
      const current = pending.pop();
      if (current.path.has(current.index)) {
        // Анализ предпросмотра не зацикливается, но сам переход остаётся
        // частью плана и может быть выполнен отдельным runtime-исполнителем.
        result.stoppedAtCycle = true;
        const from = plan.commands[current.fromIndex];
        const to = plan.commands[current.index];
        if (from && to) {
          result.cycleEdges.push({
            fromNodeId: from.nodeId,
            toNodeId: to.nodeId,
            fromIndex: current.fromIndex,
            toIndex: current.index
          });
        }
        continue;
      }
      const command = plan.commands[current.index];
      if (!command) continue;
      // Фиксируем реальный порядок обхода графа, а не порядок команд в массиве.
      result.executionOrder.push(command.nodeId);
      result.reachedNodeIds.add(command.nodeId);
      const context = applyCommandToProgramContext(current.context, command);
      if (command.type === "terrain-build") {
        result.terrainByNode.set(command.nodeId, cloneProgramContext(context).terrain);
      }
      if (context.atmosphere) result.atmosphere = { ...context.atmosphere };
      const path = new Set(current.path);
      path.add(current.index);
      if (command.type === "branch") {
        const nextIndex = evaluateProgramCondition(context, command)
          ? command.trueIndex : command.falseIndex;
        if (Number.isInteger(nextIndex) && nextIndex >= 0) {
          pending.push({
            index: nextIndex,
            fromIndex: current.index,
            context: cloneProgramContext(context),
            path
          });
        }
      } else if (Number.isInteger(command.nextIndex) && command.nextIndex >= 0) {
        pending.push({
          index: command.nextIndex,
          fromIndex: current.index,
          context: cloneProgramContext(context),
          path
        });
      }
    }
    if (processed >= 10000) throw new Error("Предпросмотр остановлен: слишком много шагов в графе");
    return result;
  }


  // Runtime-исполнитель проходит по соединениям повторно, в том числе по циклам.
  // maxSteps нужен для тестов и защитных запусков; обычное завершение определяется
  // отсутствием следующего перехода, а не повторным посещением ноды.
  function executeProgramSteps(plan, options = {}) {
    const maxSteps = Number.isInteger(options.maxSteps) && options.maxSteps > 0
      ? options.maxSteps
      : 10000;
    const result = {
      status: "finished",
      stepsExecuted: 0,
      currentNodeId: null,
      context: createProgramContext()
    };
    if (!Number.isInteger(plan.entryIndex) || plan.entryIndex < 0) return result;

    let index = plan.entryIndex;
    while (Number.isInteger(index) && index >= 0) {
      if (options.shouldStop?.()) {
        result.status = "stopped";
        return result;
      }
      const command = plan.commands[index];
      if (!command) return result;

      result.context = applyCommandToProgramContext(result.context, command);
      result.currentNodeId = command.nodeId ?? null;
      result.stepsExecuted += 1;
      options.onStep?.({
        step: result.stepsExecuted,
        nodeId: result.currentNodeId,
        command,
        context: cloneProgramContext(result.context)
      });

      if (command.type === "branch") {
        index = evaluateProgramCondition(result.context, command)
          ? command.trueIndex
          : command.falseIndex;
      } else {
        index = command.nextIndex;
      }

      if (!Number.isInteger(index) || index < 0) return result;
      if (result.stepsExecuted >= maxSteps) {
        result.status = "step-limit";
        return result;
      }
    }
    return result;
  }


export {
  createProgramContext,
  cloneProgramContext,
  applyCommandToProgramContext,
  evaluateProgramCondition,
  resolveProgramContexts,
  executeProgramSteps
};
