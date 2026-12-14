(() => {
  const canvas = document.getElementById("knowledge-grid-background");
  if (!canvas) return;
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { x: -10000, y: -10000, active: false };
  let width = 0, height = 0, dpr = 1, frame = 0;
  let nodes = [], links = [];

  function noise(a, b, salt = 0) {
    const value = Math.sin(a * 127.1 + b * 311.7 + salt * 74.7) * 43758.5453;
    return value - Math.floor(value);
  }

  // The original irregular graph remains the foundation; web-like curves are a light treatment.
  function buildGraph() {
    nodes = [];
    links = [];
    const spacing = width < 600 ? 92 : 116;
    const columns = Math.ceil(width / spacing) + 2;
    const rows = Math.ceil(height / spacing) + 2;
    const grid = [];

    for (let row = -1; row < rows; row += 1) {
      const line = [];
      for (let column = -1; column < columns; column += 1) {
        const node = {
          x: column * spacing + (noise(column, row, 1) - .5) * spacing * .72,
          y: row * spacing + (noise(column, row, 2) - .5) * spacing * .72,
          weight: noise(column, row, 3) > .91 ? 1.65 : .6,
          id: nodes.length
        };
        nodes.push(node);
        line.push(node);
      }
      grid.push(line);
    }

    for (let r = 0; r < grid.length; r += 1) {
      for (let c = 0; c < grid[r].length; c += 1) {
        const node = grid[r][c];
        const candidates = [
          grid[r][c + 1],
          grid[r + 1]?.[c],
          grid[r + 1]?.[c + 1],
          grid[r + 1]?.[c - 1]
        ];
        candidates.forEach((target, index) => {
          if (!target) return;
          const chance = [0.82, 0.78, 0.34, 0.24][index];
          if (noise(node.id, target.id, 4 + index) < chance) {
            links.push({ a: node, b: target, type: index < 2 ? "thread" : "cross" });
          }
        });
      }
    }

    // A few longer, irregular anchor threads connect distant parts of the same network.
    for (let r = 0; r < grid.length; r += 2) {
      for (let c = 0; c < grid[r].length; c += 3) {
        const target = grid[r + 1]?.[c + 2];
        if (target && noise(r, c, 29) > .38) links.push({ a: grid[r][c], b: target, type: "anchor" });
      }
    }

    // Scattered local hubs create subtle radial clusters without a single focal point.
    for (const node of nodes) {
      if (noise(node.id, 0, 31) > .965) {
        const nearby = nodes
          .filter(other => other !== node && Math.hypot(other.x - node.x, other.y - node.y) < spacing * 1.75)
          .sort((a, b) => Math.hypot(a.x - node.x, a.y - node.y) - Math.hypot(b.x - node.x, b.y - node.y))
          .slice(0, 3);
        for (const target of nearby) links.push({ a: node, b: target, type: "spoke" });
        node.weight = 2;
      }
    }
  }

  function moved(node) {
    let x = node.x, y = node.y;
    if (pointer.active && !reducedMotion.matches) {
      const dx = x - pointer.x, dy = y - pointer.y, distance = Math.hypot(dx, dy);
      if (distance < 175 && distance > .1) {
        const force = Math.pow(1 - distance / 175, 2) * 13;
        x += dx / distance * force;
        y += dy / distance * force;
      }
    }
    return { x, y };
  }

  function drawLink(link, positions) {
    const a = positions.get(link.a), b = positions.get(link.b);
    const dx = b.x - a.x, dy = b.y - a.y;
    const bend = link.type === "thread" ? .018 : link.type === "anchor" ? .055 : .105;
    const side = noise(link.a.id, link.b.id, 37) > .5 ? 1 : -1;
    const mx = (a.x + b.x) * .5 - dy * bend * side;
    const my = (a.y + b.y) * .5 + dx * bend * side;
    ctx.moveTo(a.x, a.y);
    ctx.quadraticCurveTo(mx, my, b.x, b.y);
  }

  function draw() {
    if (document.hidden) return;
    ctx.clearRect(0, 0, width, height);
    const palette = getComputedStyle(document.documentElement);
    const neural = document.documentElement.dataset.theme === "neural";
    const positions = new Map(nodes.map(node => [node, moved(node)]));

    ctx.beginPath();
    for (const link of links) drawLink(link, positions);
    ctx.lineWidth = neural ? 1.05 : .85;
    ctx.strokeStyle = palette.getPropertyValue("--grid-line").trim() || "rgba(77,94,153,.12)";
    ctx.shadowBlur = neural ? 5 : 0;
    ctx.shadowColor = "#00eaff";
    ctx.stroke();
    ctx.shadowBlur = 0;

    for (const node of nodes) {
      const p = positions.get(node);
      const distance = pointer.active ? Math.hypot(p.x - pointer.x, p.y - pointer.y) : Infinity;
      const near = distance < 175;
      const seed = noise(node.id, 0, 41);
      ctx.beginPath();
      ctx.arc(p.x, p.y, near ? 1.1 + (1 - distance / 175) * 1.5 : node.weight, 0, Math.PI * 2);
      ctx.fillStyle = near
        ? (palette.getPropertyValue("--grid-dot-gold").trim() || "rgba(190,151,89,.38)")
        : seed > .72
          ? (palette.getPropertyValue("--grid-dot-violet").trim() || "rgba(126,111,202,.36)")
          : (palette.getPropertyValue("--grid-dot").trim() || "rgba(88,111,174,.3)");
      ctx.shadowBlur = neural && (near || node.weight > 1) ? (near ? 12 : 7) : 0;
      ctx.shadowColor = "#00eaff";
      ctx.fill();
    }
    ctx.shadowBlur = 0;
  }

  function resize() {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    buildGraph();
    draw();
  }

  function scheduleDraw() {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerType === "touch" || reducedMotion.matches) return;
    pointer.x = event.clientX; pointer.y = event.clientY; pointer.active = true;
    scheduleDraw();
  }, { passive: true });
  window.addEventListener("pointerleave", () => { pointer.active = false; scheduleDraw(); }, { passive: true });
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("knowcraft:theme-change", scheduleDraw);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleDraw(); });
  reducedMotion.addEventListener?.("change", () => { pointer.active = false; scheduleDraw(); });
  resize();
})();
