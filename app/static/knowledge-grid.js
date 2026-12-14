(() => {
  const canvas = document.getElementById("knowledge-grid-background");
  if (!canvas) return;
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx) return;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const pointer = { x: -10000, y: -10000, active: false };
  let width = 0, height = 0, dpr = 1, frame = 0;
  let strands = [], joints = [];

  function noise(value, salt = 0) {
    const n = Math.sin(value * 127.1 + salt * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }

  // One continuous web, anchored near the center and spanning beyond all four edges.
  function buildWeb() {
    strands = [];
    joints = [];
    const cx = width * .52;
    const cy = height * .49;
    const radius = Math.hypot(width, height) * .76;
    const spokeCount = Math.max(26, Math.min(38, Math.round(width / 42)));
    const ringCount = 17;
    const rotation = -.12;
    const rays = [];

    for (let i = 0; i < spokeCount; i += 1) {
      const angle = rotation + i / spokeCount * Math.PI * 2;
      const irregularity = .91 + noise(i, 1) * .17;
      const reach = radius * irregularity;
      const bend = (noise(i, 2) - .5) * 38;
      const points = [
        { x: cx, y: cy, weight: 1.8 },
        { x: cx + Math.cos(angle) * reach * .48 + Math.cos(angle + Math.PI / 2) * bend * .55,
          y: cy + Math.sin(angle) * reach * .48 + Math.sin(angle + Math.PI / 2) * bend * .55 },
        { x: cx + Math.cos(angle) * reach + Math.cos(angle + Math.PI / 2) * bend,
          y: cy + Math.sin(angle) * reach + Math.sin(angle + Math.PI / 2) * bend, weight: .8 }
      ];
      rays.push({ angle, reach, bend });
      strands.push(points);
      joints.push(points[0], points[2]);
    }

    // Each cross-thread is a single uneven loop connecting every radial strand.
    for (let ring = 1; ring <= ringCount; ring += 1) {
      const fraction = Math.pow(ring / ringCount, .92);
      const points = [];
      for (let i = 0; i < spokeCount; i += 1) {
        const ray = rays[i];
        const wobble = (noise(i + ring * 19, 3) - .5) * radius * .022 * fraction;
        const r = ray.reach * fraction + wobble;
        const angle = ray.angle;
        points.push({
          x: cx + Math.cos(angle) * r + Math.cos(angle + Math.PI / 2) * ray.bend * fraction,
          y: cy + Math.sin(angle) * r + Math.sin(angle + Math.PI / 2) * ray.bend * fraction,
          weight: ring === ringCount ? .55 : .35
        });
      }
      strands.push([...points, points[0]]);
      if (ring % 2 === 0) joints.push(...points);
    }

    // A few deliberate gaps and short diagonal ties give the web a hand-woven feel.
    for (let i = 0; i < spokeCount; i += 3) {
      const a = rays[i];
      const b = rays[(i + 1) % spokeCount];
      const r = radius * (.28 + noise(i, 4) * .25);
      const midAngle = (a.angle + b.angle) * .5;
      const p1 = { x: cx + Math.cos(a.angle) * r, y: cy + Math.sin(a.angle) * r };
      const p2 = { x: cx + Math.cos(midAngle) * r * 1.08, y: cy + Math.sin(midAngle) * r * 1.08 };
      const p3 = { x: cx + Math.cos(b.angle) * r, y: cy + Math.sin(b.angle) * r };
      strands.push([p1, p2, p3]);
    }
    joints.push({ x: cx, y: cy, weight: 2.2 });
  }

  function moved(point) {
    let x = point.x, y = point.y;
    if (pointer.active && !reducedMotion.matches) {
      const dx = x - pointer.x, dy = y - pointer.y;
      const distance = Math.hypot(dx, dy);
      if (distance < 190 && distance > .1) {
        const force = Math.pow(1 - distance / 190, 2) * 11;
        x += dx / distance * force;
        y += dy / distance * force;
      }
    }
    return { x, y };
  }

  function drawCurve(points, positions) {
    if (points.length < 2) return;
    const first = positions.get(points[0]);
    ctx.moveTo(first.x, first.y);
    for (let i = 1; i < points.length - 1; i += 1) {
      const p = positions.get(points[i]);
      const next = positions.get(points[i + 1]);
      ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
    }
    const last = positions.get(points[points.length - 1]);
    ctx.lineTo(last.x, last.y);
  }

  function draw() {
    if (document.hidden) return;
    ctx.clearRect(0, 0, width, height);
    const palette = getComputedStyle(document.documentElement);
    const neural = document.documentElement.dataset.theme === "neural";
    const positions = new Map();
    for (const strand of strands) for (const p of strand) if (!positions.has(p)) positions.set(p, moved(p));
    for (const p of joints) if (!positions.has(p)) positions.set(p, moved(p));

    ctx.beginPath();
    for (const strand of strands) drawCurve(strand, positions);
    ctx.lineWidth = neural ? 1.15 : .85;
    ctx.strokeStyle = palette.getPropertyValue("--grid-line").trim() || "rgba(77,94,153,.12)";
    ctx.shadowBlur = neural ? 6 : 0;
    ctx.shadowColor = "#00eaff";
    ctx.stroke();
    ctx.shadowBlur = 0;

    for (const p of joints) {
      const q = positions.get(p);
      const distance = pointer.active ? Math.hypot(q.x - pointer.x, q.y - pointer.y) : Infinity;
      const near = distance < 190;
      ctx.beginPath();
      ctx.arc(q.x, q.y, near ? 1.1 + (1 - distance / 190) * 1.5 : (p.weight || .35), 0, Math.PI * 2);
      ctx.fillStyle = near
        ? (palette.getPropertyValue("--grid-dot-gold").trim() || "rgba(190,151,89,.38)")
        : (palette.getPropertyValue("--grid-dot").trim() || "rgba(88,111,174,.3)");
      ctx.shadowBlur = neural && (near || p.weight > 1) ? 9 : 0;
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
    buildWeb();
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
