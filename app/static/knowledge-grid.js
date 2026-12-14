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
  let strands = [];
  let joints = [];

  function noise(a, b, salt = 0) {
    const value = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
    return value - Math.floor(value);
  }

  function buildWebs() {
    strands = [];
    joints = [];
    const spacingX = width < 600 ? 310 : 390;
    const spacingY = width < 600 ? 270 : 330;
    const columns = Math.ceil(width / spacingX) + 2;
    const rows = Math.ceil(height / spacingY) + 2;

    for (let row = -1; row < rows; row += 1) {
      for (let column = -1; column < columns; column += 1) {
        const seed = noise(column, row, 11);
        const cx = column * spacingX + spacingX * (.5 + (noise(column, row, 12) - .5) * .42);
        const cy = row * spacingY + spacingY * (.5 + (noise(column, row, 13) - .5) * .42);
        const radius = Math.min(spacingX, spacingY) * (.43 + seed * .12);
        const spokeCount = 10 + Math.floor(noise(column, row, 14) * 5);
        const rotation = noise(column, row, 15) * Math.PI * 2;
        const ringCount = 4 + Math.floor(noise(column, row, 16) * 2);
        const center = { x: cx, y: cy, weight: 1.35 };
        joints.push(center);

        const rayEnds = [];
        for (let spoke = 0; spoke < spokeCount; spoke += 1) {
          const angle = rotation + spoke / spokeCount * Math.PI * 2;
          const reach = radius * (.82 + noise(column + spoke, row, 17) * .2);
          const bend = (noise(column, row + spoke, 18) - .5) * 22;
          const end = {
            x: cx + Math.cos(angle) * reach + Math.cos(angle + Math.PI / 2) * bend,
            y: cy + Math.sin(angle) * reach + Math.sin(angle + Math.PI / 2) * bend,
            weight: .65
          };
          rayEnds.push({ angle, end });
          strands.push([
            center,
            { x: cx + Math.cos(angle + .12) * reach * .48 + Math.cos(angle + Math.PI / 2) * bend * .5,
              y: cy + Math.sin(angle + .12) * reach * .48 + Math.sin(angle + Math.PI / 2) * bend * .5 },
            end
          ]);
          joints.push(end);
        }

        // Uneven curved cross-threads connect neighboring radial strands into a web.
        for (let ring = 1; ring <= ringCount; ring += 1) {
          const fraction = ring / (ringCount + .35);
          const ringPoints = [];
          for (let spoke = 0; spoke < spokeCount; spoke += 1) {
            const { angle } = rayEnds[spoke];
            const wobble = (noise(column + spoke, row + ring, 19) - .5) * radius * .12;
            const r = radius * fraction + wobble;
            ringPoints.push({
              x: cx + Math.cos(angle) * r,
              y: cy + Math.sin(angle) * r,
              weight: ring === ringCount ? .45 : .7
            });
          }
          const closed = [...ringPoints, ringPoints[0]];
          strands.push(closed);
          if (ring % 2 === 0) joints.push(...ringPoints);
        }

        // A few loose bridge threads make neighboring webs feel naturally entangled.
        if (column < columns - 1 && noise(column, row, 20) > .35) {
          const targetX = cx + spacingX * (.72 + noise(column, row, 21) * .12);
          const targetY = cy + (noise(column, row, 22) - .5) * spacingY * .55;
          strands.push([
            { x: cx + radius * .55, y: cy - radius * .12 },
            { x: (cx + targetX) * .5, y: (cy + targetY) * .5 - 18 },
            { x: targetX, y: targetY }
          ]);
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
      const radius = 175;
      if (distance < radius && distance > .1) {
        const force = Math.pow(1 - distance / radius, 2) * 13;
        x += dx / distance * force;
        y += dy / distance * force;
      }
    }
    return { x, y };
  }

  function drawStrand(points, positions) {
    if (points.length < 2) return;
    const first = positions.get(points[0]);
    ctx.moveTo(first.x, first.y);
    if (points.length === 2) {
      const last = positions.get(points[1]);
      ctx.lineTo(last.x, last.y);
      return;
    }
    for (let i = 1; i < points.length - 1; i += 1) {
      const current = positions.get(points[i]);
      const next = positions.get(points[i + 1]);
      const mx = (current.x + next.x) * .5;
      const my = (current.y + next.y) * .5;
      ctx.quadraticCurveTo(current.x, current.y, mx, my);
    }
    const last = positions.get(points[points.length - 1]);
    ctx.lineTo(last.x, last.y);
  }

  function draw() {
    if (document.hidden) return;
    ctx.clearRect(0, 0, width, height);
    const positions = new Map();
    for (const strand of strands) {
      for (const point of strand) if (!positions.has(point)) positions.set(point, movedPoint(point));
    }
    for (const point of joints) if (!positions.has(point)) positions.set(point, movedPoint(point));

    const palette = getComputedStyle(document.documentElement);
    const neuralTheme = document.documentElement.dataset.theme === "neural";
    ctx.lineWidth = neuralTheme ? 1.15 : .9;
    ctx.strokeStyle = palette.getPropertyValue("--grid-line").trim() || "rgba(77, 94, 153, .12)";
    ctx.shadowBlur = neuralTheme ? 5 : 0;
    ctx.shadowColor = "#00eaff";
    ctx.beginPath();
    for (const strand of strands) drawStrand(strand, positions);
    ctx.stroke();
    ctx.shadowBlur = 0;

    for (const point of joints) {
      const p = positions.get(point);
      const distance = pointer.active ? Math.hypot(p.x - pointer.x, p.y - pointer.y) : Infinity;
      const nearCursor = distance < 175;
      const seed = noise(Math.round(point.x), Math.round(point.y), 23);
      const radius = nearCursor ? 1.1 + (1 - distance / 175) * 1.6 : (point.weight > 1 ? 1.25 : .55);
      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.shadowBlur = neuralTheme && (nearCursor || point.weight > 1) ? (nearCursor ? 13 : 7) : 0;
      ctx.shadowColor = "#00eaff";
      ctx.fillStyle = nearCursor
        ? (palette.getPropertyValue("--grid-glow").trim() || "rgba(111, 119, 220, .075)")
        : seed > .72
          ? (palette.getPropertyValue("--grid-dot-violet").trim() || "rgba(126, 111, 202, .36)")
          : (palette.getPropertyValue("--grid-dot").trim() || "rgba(88, 111, 174, .3)");
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    if (pointer.active && !reducedMotion.matches) {
      const glow = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, 165);
      glow.addColorStop(0, palette.getPropertyValue("--grid-glow").trim() || "rgba(111, 119, 220, .075)");
      glow.addColorStop(1, palette.getPropertyValue("--grid-glow-end").trim() || "rgba(111, 119, 220, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(pointer.x - 165, pointer.y - 165, 330, 330);
    }
  }

  function resize() {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildWebs();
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
