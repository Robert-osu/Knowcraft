(() => {
  "use strict";

  function create() {
    const markerImagePromises = new Map();
    const MARKER_BASE_PATH = "/static/worlds/2d/ui/map/markers/";

    function makeMarkerBackgroundTransparent(image) {
      const width = image.naturalWidth || image.width;
      const height = image.naturalHeight || image.height;
      const work = document.createElement("canvas");
      work.width = width;
      work.height = height;
      const workContext = work.getContext("2d", { willReadFrequently: true });
      workContext.drawImage(image, 0, 0);
      const frame = workContext.getImageData(0, 0, width, height);
      const pixels = frame.data;
      const corners = [
        0,
        (width - 1) * 4,
        ((height - 1) * width) * 4,
        ((height * width) - 1) * 4
      ];
      const background = [0, 0, 0];
      for (const offset of corners) {
        for (let channel = 0; channel < 3; channel += 1) background[channel] += pixels[offset + channel] / corners.length;
      }
      const visited = new Uint8Array(width * height);
      const queue = new Int32Array(width * height);
      let head = 0;
      let tail = 0;
      for (const offset of corners) {
        const index = offset / 4;
        if (!visited[index]) {
          visited[index] = 1;
          queue[tail++] = index;
        }
      }
      while (head < tail) {
        const index = queue[head++];
        const offset = index * 4;
        const dr = pixels[offset] - background[0];
        const dg = pixels[offset + 1] - background[1];
        const db = pixels[offset + 2] - background[2];
        const distance = Math.sqrt(dr * dr + dg * dg + db * db);
        if (distance > 92 || pixels[offset + 3] === 0) continue;
        pixels[offset + 3] = Math.round(pixels[offset + 3] * Math.max(0, Math.min(1, (distance - 42) / 50)));
        const x = index % width;
        const y = Math.floor(index / width);
        const neighbors = [
          x > 0 ? index - 1 : -1,
          x + 1 < width ? index + 1 : -1,
          y > 0 ? index - width : -1,
          y + 1 < height ? index + width : -1
        ];
        for (const next of neighbors) {
          if (next < 0 || visited[next]) continue;
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
      workContext.putImageData(frame, 0, 0);
      return work;
    }

    function getMarkerImage(resourceType, size) {
      const prefix = resourceType === "crystal" ? "crystal"
        : resourceType === "rock" ? "stone"
        : null;
      if (!prefix || !Number.isInteger(size) || size < 1 || size > 5) {
        return Promise.resolve(null);
      }
      const key = prefix + "-" + size;
      if (markerImagePromises.has(key)) return markerImagePromises.get(key);

      const promise = new Promise(resolve => {
        const image = new Image();
        image.onload = () => resolve(resourceType === "rock" ? makeMarkerBackgroundTransparent(image) : image);
        image.onerror = () => {
          console.warn("[Knowcraft terminal] Не удалось загрузить маркер карты: " + key);
          resolve(null);
        };
        image.src = MARKER_BASE_PATH + key + ".png?v=map-markers-1";
      });
      markerImagePromises.set(key, promise);
      return promise;
    }

    return Object.freeze({ getMarkerImage });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapAssets = Object.freeze({ create });
})();
