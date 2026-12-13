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
  let columns = [];
  let rows = [];

  const makeAxis = (length, base, variation) => {
    const values = [0];
    let position = 0;
    let index = 0;
    while (position < length + base) {
      const wobble = Math.sin(index * 1.71) * variation
        + Math.cos(index * .63) * variation * .45;
      position += base + wobble;
      values.push(position);
      index += 1;
    }
    return values;
  };

  function resize() {
    const nextWidth = Math.max(1, window.innerWidth);
    const nextHeight = Math.max(1, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    width = nextWidth;
    height = nextHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Wider-than-tall cells give the background a calmer, horizontal rhythm.
    columns = makeAxis(width, width < 600 ? 69 : 84, width < 600 ? 7 : 9);
    rows = makeAxis(height, width < 600 ? 46 : 56, 6);
    draw();
  }

  function pointAt(column, row) {
    const x = columns[column] + Math.sin(row * 1.23 + column * .71) * 3.2;
    const y = rows[row] + Math.cos(column * .91 - row * .58) * 3.0;
    let px = x;
    let py = y;

    if (pointer.active && !reducedMotion.matches) {
      const dx = x - pointer.x;
      const dy = y - pointer.y;
      const distance = Math.hypot(dx, dy);
      const radius = 190;
      if (distance < radius && distance > 0.1) {
        const force = Math.pow(1 - distance / radius, 2) * 15;
        px += dx / distance * force;
        py += dy / distance * force;
      }
    }
    return { x: px, y: py };
  }

  function draw() {
    if (document.hidden) return;
    ctx.clearRect(0, 0, width, height);

    const columnCount = columns.length;
    const rowCount = rows.length;
    const points = Array.from({ length: rowCount }, (_, row) =>
      Array.from({ length: columnCount }, (_, column) => pointAt(column, row))
    );

    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(77, 94, 153, .105)";
    ctx.beginPath();
    for (let row = 0; row < rowCount; row += 1) {
      for (let column = 0; column < columnCount - 1; column += 1) {
        const a = points[row][column];
        const b = points[row][column + 1];
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
    }
    for (let column = 0; column < columnCount; column += 1) {
      for (let row = 0; row < rowCount - 1; row += 1) {
        const a = points[row][column];
        const b = points[row + 1][column];
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
      }
    }
    ctx.stroke();

    for (let row = 0; row < rowCount; row += 1) {
      for (let column = 0; column < columnCount; column += 1) {
        const point = points[row][column];
        const distance = pointer.active
          ? Math.hypot(point.x - pointer.x, point.y - pointer.y)
          : Infinity;
        const nearCursor = distance < 190;
        const seed = (column * 17 + row * 29) % 37;
        const isGold = seed === 4 || seed === 23;
        const isViolet = seed === 7 || seed === 18 || seed === 31;
        const radius = nearCursor ? 1.25 + (1 - distance / 190) * 2.1 : (seed % 5 === 0 ? 1.45 : .8);
        ctx.beginPath();
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2);
        ctx.fillStyle = nearCursor
          ? "rgba(105, 112, 218, " + (0.22 + (1 - distance / 190) * .5) + ")"
          : isGold
            ? "rgba(190, 151, 89, .35)"
            : isViolet
              ? "rgba(126, 111, 202, .34)"
              : "rgba(88, 111, 174, .28)";
        ctx.fill();
      }
    }

    if (pointer.active && !reducedMotion.matches) {
      const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 175);
      glow.addColorStop(0, "rgba(111, 119, 220, .075)");
      glow.addColorStop(1, "rgba(111, 119, 220, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(pointer.x - 175, pointer.y - 175, 350, 350);
    }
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
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) scheduleDraw();
  });
  reducedMotion.addEventListener?.("change", () => {
    pointer.active = false;
    scheduleDraw();
  });

  resize();
})();
