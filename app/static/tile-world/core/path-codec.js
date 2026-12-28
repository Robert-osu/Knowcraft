(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.KnowcraftTileWorld = root.KnowcraftTileWorld || {};
    root.KnowcraftTileWorld.PathCodec = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const MAX_STEPS = 65536;
  const DELTAS = Object.freeze({
    N: Object.freeze([0, -1]), S: Object.freeze([0, 1]),
    E: Object.freeze([1, 0]), W: Object.freeze([-1, 0])
  });

  function point(value) {
    if (!value || !Number.isSafeInteger(value.x) || !Number.isSafeInteger(value.y)) {
      throw new TypeError("Path coordinates must be safe integers");
    }
    return { x: value.x, y: value.y };
  }

  function encodePath(path) {
    if (!Array.isArray(path) || path.length < 1 || path.length > MAX_STEPS + 1) {
      throw new RangeError("Path must contain between 1 and 65537 points");
    }
    const start = point(path[0]);
    let previous = start;
    let direction = "";
    let count = 0;
    const runs = [];
    const flush = () => {
      if (count) runs.push(direction + String(count));
    };
    for (let i = 1; i < path.length; i += 1) {
      const current = point(path[i]);
      const dx = current.x - previous.x;
      const dy = current.y - previous.y;
      const next = dx === 1 && dy === 0 ? "E" :
        dx === -1 && dy === 0 ? "W" :
        dx === 0 && dy === 1 ? "S" :
        dx === 0 && dy === -1 ? "N" : null;
      if (!next) throw new RangeError("Path points must be cardinally adjacent");
      if (next !== direction) {
        flush();
        direction = next;
        count = 0;
      }
      count += 1;
      previous = current;
    }
    flush();
    return { version: 1, codec: "rle-nesw", start: [start.x, start.y], path: runs.join("") };
  }

  function decodePath(encoded) {
    if (!encoded || encoded.version !== 1 || encoded.codec !== "rle-nesw" ||
        !Array.isArray(encoded.start) || encoded.start.length !== 2 ||
        typeof encoded.path !== "string") {
      throw new TypeError("Unsupported encoded path");
    }
    let { x, y } = point({ x: encoded.start[0], y: encoded.start[1] });
    const data = encoded.path;
    if (data.length > MAX_STEPS * 2) throw new RangeError("Encoded path is too long");
    const result = [{ x, y }];
    let index = 0;
    let steps = 0;
    while (index < data.length) {
      const direction = data[index++];
      if (!Object.prototype.hasOwnProperty.call(DELTAS, direction)) {
        throw new TypeError("Invalid path direction");
      }
      const begin = index;
      while (index < data.length && data[index] >= "0" && data[index] <= "9") index += 1;
      if (index === begin || data[begin] === "0") throw new TypeError("Invalid run length");
      const count = Number(data.slice(begin, index));
      if (!Number.isSafeInteger(count) || count < 1 || count > MAX_STEPS - steps) {
        throw new RangeError("Path exceeds step limit");
      }
      steps += count;
      const [dx, dy] = DELTAS[direction];
      for (let i = 0; i < count; i += 1) {
        x += dx;
        y += dy;
        if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
          throw new RangeError("Path coordinate overflow");
        }
        result.push({ x, y });
      }
    }
    return result;
  }

  return Object.freeze({ encodePath, decodePath, MAX_STEPS });
});
