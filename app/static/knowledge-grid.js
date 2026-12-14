(() => {
  const canvas = document.getElementById("knowledge-grid-background");
  if (!canvas) return;

  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { x: -10000, y: -10000, active: false };
  let width = 0;
  let height = 0;
  let dpr = 1;
  let frame = 0;
  let points = [];
  let links = [];

  // Stable pseudo-random values keep the irregular mesh from changing on every redraw.
  function noise(column, row, salt = 0) {
    const value = Math.sin(column * 127.1 + row * 311.7 + salt * 74.7) * 43758.5453;
    return value - Math.floor(value);
  }

  function buildMesh() {
    const stepX = width < 600 ? 78 : 102;
    const stepY = width < 600 ? 62 : 78;
    const columns = Math.ceil(width / stepX) + 3;
    const rows = Math.ceil(height / stepY) + 3;
    points = [];
    links = [];

    for (let row = 0; row < rows; row += 1) {
      const line = [];
      for (let column = 0; column < columns; column += 1) {
        const x = (column - 1) * stepX
          + (noise(column, row, 1) - .5) * stepX * .62
          + (row - 1) * 9;
        const y = (row - 1) * stepY
          + (noise(column, row, 2) - .5) * stepY * .66
          + (column - 1) * 7;
        line.push({ x, y, column, row });
      }
      points.push(line);
    }

    // Uneven cells plus occasional diagonals make it feel like a loose graph/network.
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        if (column + 1 < columns && noise(column, row, 3) > .08) {
          links.push([points[row][column], points[row][column + 1]]);
        }
        if (row + 1 < rows && noise(column, row, 4) > .07) {
          links.push([points[row][column], points[row + 1][column]]);
        }
        if (row + 1 < rows && column + 1 < columns && noise(column, row, 5) > .57) {
          links.push([points[row][column], points[row + 1][column + 1]]);
        }
        if (row + 1 < rows && column > 0 && noise(column, row, 6) > .78) {
          links.push([points[row][column], points[row + 1][column - 1]]);
        }
        if (column + 2 < columns && noise(column, row, 7) > .94) {
          links.push([points[row][column], points[row][column + 2]]);
        }
      }
    }
  }

  function movedPoint(point) {
    let x = point.x;
    let y = point.y;
    if (pointer.active && !reducedMotion.matches) {
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const distance = Math.hypot(dx, dy);
      const radius = 190;
      if (distance < radius && distance > .1) {
        const force = Math.pow(1 - distance / radius, 2) * 17;
        x += dx / distance * force;
        y += dy / distance * force;
      }
    }
    return { x, y };
  }

  function draw() {
    if (document.hidden) return;
    ctx.clearRect(0, 0, width, height);

    const positions = new Map();
    for (const line of points) {
      for (const point of line) positions.set(point, movedPoint(point));
    }

    const palette = getComputedStyle(document.documentElement);
    const neuralTheme = document.documentElement.dataset.theme === "neural";
    ctx.lineWidth = neuralTheme ? 1.25 : 1;
    ctx.strokeStyle = palette.getPropertyValue("--grid-line").trim() || "rgba(77, 94, 153, .12)";
    ctx.beginPath();
    for (const [a, b] of links) {
      const pa = positions.get(a);
      const pb = positions.get(b);
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
    }
    ctx.stroke();

    for (const line of points) {
      for (const point of line) {
        const p = positions.get(point);
        const distance = pointer.active ? Math.hypot(p.x - pointer.x, p.y - pointer.y) : Infinity;
        const nearCursor = distance < 190;
        const seed = noise(point.column, point.row, 8);
        const isGold = seed > .91;
        const isViolet = seed > .76 && seed <= .91;
        const radius = nearCursor ? 1.3 + (1 - distance / 190) * 2.1 : (seed > .82 ? 1.45 : .8);
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
        ctx.shadowBlur = neuralTheme && (nearCursor || isGold || seed > .66) ? (nearCursor ? 16 : 9) : 0;
        ctx.shadowColor = "#00eaff";
        ctx.fillStyle = nearCursor
          ? (palette.getPropertyValue("--grid-glow").trim() || "rgba(111, 119, 220, .075)")
          : isGold
            ? (palette.getPropertyValue("--grid-dot-gold").trim() || "rgba(190, 151, 89, .38)")
            : isViolet
              ? (palette.getPropertyValue("--grid-dot-violet").trim() || "rgba(126, 111, 202, .36)")
              : (palette.getPropertyValue("--grid-dot").trim() || "rgba(88, 111, 174, .3)");
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }

    if (pointer.active && !reducedMotion.matches) {
      const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 175);
      glow.addColorStop(0, palette.getPropertyValue("--grid-glow").trim() || "rgba(111, 119, 220, .075)");
      glow.addColorStop(1, palette.getPropertyValue("--grid-glow-end").trim() || "rgba(111, 119, 220, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(pointer.x - 175, pointer.y - 175, 350, 350);
    }
  }

  function resize() {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildMesh();
    draw();
  }

  function scheduleDraw() {
    if (frame) return;
    frame = window.requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || reducedMotion.matches) return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.active = true;
    scheduleDraw();
  }, { passive: true });

  window.addEventListener("pointerleave", () => {
    pointer.active = false;
    scheduleDraw();
  }, { passive: true });

  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("knowcraft:theme-change", scheduleDraw);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleDraw();
  });
  reducedMotion.addEventListener?.("change", () => {
    pointer.active = false;
    scheduleDraw();
  });

  resize();
})();
