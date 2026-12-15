/* Knowcraft background grid — read-only canvas renderer and caches. */
(() => {
  "use strict";
  function createRenderer(dependencies) {
    const {
      document, canvas, baseCtx, maskCtx, ctx,
      graphModel, getAgents, dynamicNodes, dynamicLinks, reducedMotion,
      getViewport, getDpr, getPointer
    } = dependencies;
    const nodes = graphModel.nodes;
    const links = graphModel.links;
    const staticCanvas = document.createElement("canvas");
    const staticCtx = staticCanvas.getContext("2d", { alpha: true });
    const previousMask = { x: 0, y: 0, radius: 0 };
    let hasPreviousMask = false;
    const cursorNodes = [];
    const cursorLinks = new Set();
    const cursorDisplacements = new Map();
    const displacementPointCache = new WeakMap();
    let positionX = Float32Array.from(graphModel.nodes, node => node.x);
    let positionY = Float32Array.from(graphModel.nodes, node => node.y);
    let palette = null;
    let staticCacheDirty = true;
  function moved(node, point) {
    const pointer = getPointer();
    let x = node.x, y = node.y;
    if (pointer.active && !reducedMotion.matches) {
      const dx = x - pointer.x, dy = y - pointer.y, distanceToPointer = Math.hypot(dx, dy);
      if (distanceToPointer < 175 && distanceToPointer > .1) {
        const force = Math.pow(1 - distanceToPointer / 175, 2) * 13;
        x += dx / distanceToPointer * force;
        y += dy / distanceToPointer * force;
      }
    }
    point.x = x;
    point.y = y;
    return point;
  }

  // [MODULE 05A: RENDERER — graph primitives]
  // Read-only presentation of graph state.
  function drawLink(link, xs, ys, targetCtx = ctx, pointOverrides = null) {
    const pointA = pointOverrides?.get(link.a);
    const pointB = pointOverrides?.get(link.b);
    const ax = pointA ? pointA.x : xs[link.a.index];
    const ay = pointA ? pointA.y : ys[link.a.index];
    const bx = pointB ? pointB.x : xs[link.b.index];
    const by = pointB ? pointB.y : ys[link.b.index];
    const dx = bx - ax, dy = by - ay;
    const control = {
      x: (ax + bx) * .5 - dy * link.bend * link.side,
      y: (ay + by) * .5 + dx * link.bend * link.side
    };
    const progress = link.retractFrom
      ? Math.max(0, Math.min(1, link.retractFrom.retractProgress || 0)) : 0;
    const t0 = link.retractFrom === link.a ? progress : 0;
    const t1 = link.retractFrom === link.b ? 1 - progress : 1;
    const inv = 1 - t0;
    const start = {
      x: inv * inv * ax + 2 * inv * t0 * control.x + t0 * t0 * bx,
      y: inv * inv * ay + 2 * inv * t0 * control.y + t0 * t0 * by
    };
    const endInv = 1 - t1;
    const end = {
      x: endInv * endInv * ax + 2 * endInv * t1 * control.x + t1 * t1 * bx,
      y: endInv * endInv * ay + 2 * endInv * t1 * control.y + t1 * t1 * by
    };
    const derivative = {
      x: 2 * (inv * (control.x - ax) + t0 * (bx - control.x)),
      y: 2 * (inv * (control.y - ay) + t0 * (by - control.y))
    };
    const span = t1 - t0;
    targetCtx.moveTo(start.x, start.y);
    targetCtx.quadraticCurveTo(
      start.x + derivative.x * span * .5,
      start.y + derivative.y * span * .5,
      end.x, end.y
    );
  }

  const SPIDER_HIPS = [1.8, 0, -1.8];
  const SPIDER_KNEE_FAN = [1.35, .15, -1.05];
  const SPIDER_STRIDE = [34, 27, 20];

  // [MODULE 05B: RENDERER — spider presentation]
  // Draws an agent; must not advance its route or persist state.
  function drawSpider(agent, now, neural) {
    // A malformed/legacy snapshot must never take down the entire canvas.
    if (!agent || !agent.from || !agent.to || !agent.link) return;
    const gaitPhase = agent.gaitPhase || 0;

    ctx.save();
    ctx.translate(agent.x, agent.y);
    ctx.rotate(agent.angle);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    const legColor = neural ? "rgba(0,238,255,.92)" : "rgba(39,49,72,.94)";
    const jointColor = neural ? "#54f5ff" : "#647493";
    const bodyColor = neural ? "#071827" : "#263149";
    const bodyEdge = neural ? "rgba(0,224,245,.8)" : "rgba(107,126,163,.85)";
    // Three leg pairs per side (six legs total), moving in three
    // alternating diagonal pairs. The other four feet remain in stance.
    // Attach the legs along the thorax with a compact, naturally fanned stance.
    // Spread the attachment points along the thorax without changing leg proportions.
    // kneeFan and all relative knee/foot offsets stay unchanged, so each leg keeps its shape.
    // Project both ends of the current thread into the spider's local frame.
    // Feet are kept between these limits so a stride cannot overshoot a junction
    // and visibly step into empty space at the end of a short thread.
    const cos = Math.cos(agent.angle);
    const sin = Math.sin(agent.angle);
    const fromDx = agent.from.x - agent.x;
    const fromDy = agent.from.y - agent.y;
    const toDx = agent.to.x - agent.x;
    const toDy = agent.to.y - agent.y;
    const threadStartX = fromDx * cos + fromDy * sin;
    const threadEndX = toDx * cos + toDy * sin;
    const footMinX = Math.min(threadStartX, threadEndX, 0);
    const footMaxX = Math.max(threadStartX, threadEndX, 0);

    for (let pair = 0; pair < 3; pair += 1) {
      for (const side of [-1, 1]) {
        const group = (pair + (side > 0 ? 1 : 0)) % 3;
        const phase = ((gaitPhase + group / 3) % 1 + 1) % 1;
        const swingDuration = 1 / 3;
        const hipX = SPIDER_HIPS[pair];
        const splay = Math.max(0, Math.min(1, agent.fallPose || 0));
        const hipY = side * (1.45 + splay * .35);
        const stride = SPIDER_STRIDE[pair];
        const strideStart = stride * .43;
        let kneeX;
        let kneeY;
        let footX;
        let footY;

        // During stance the foot is fixed to the web. Relative to the moving
        // body it travels smoothly from ahead to behind; all six support feet
        // remain planted while only the active diagonal pair is lifted.
        if (phase >= swingDuration) {
          const stance = (phase - swingDuration) / (1 - swingDuration);
          footX = hipX + strideStart - stride * stance;
          footY = 0;
          kneeX = hipX + SPIDER_KNEE_FAN[pair] + (footX - hipX) * .22;
          kneeY = side * (7.4 + splay * 4.2);
          footX += (pair - 1) * splay * 5;
          footY = side * splay * 8;
        } else {
          // Only the distal tip leaves the silk. It travels forward along the
          // thread axis (local X); the small normal offset lifts it clear of
          // the line, then returns it to y=0 for magnetic contact.
          const swing = phase / swingDuration;
          const alongThread = swing * swing * (3 - 2 * swing);
          const lift = Math.sin(swing * Math.PI) * 8;
          footX = hipX + strideStart - stride + stride * alongThread +
            (pair - 1) * splay * 5;
          // During the drop, legs fan outward; the ordinary stepping lift
          // remains visible underneath that wider pose.
          footY = side * (lift + splay * 8);

          // Keep the same forward/backward knee path, while lifting the knee
          // outward with the foot instead of leaving it pressed against the line.
          kneeX = hipX + SPIDER_KNEE_FAN[pair] + (footX - hipX) * .22;
          kneeY = side * (7.4 + lift * .7 + splay * 4.2);
        }

        // Clamp the actual contact point to the current thread segment.
        // This matters most when the spider reaches a short link's endpoint.
        footX = Math.max(footMinX, Math.min(footMaxX, footX));

        ctx.strokeStyle = legColor;
        // Both sides use identical opacity and thickness; neither side is dimmed.
        ctx.globalAlpha = 1;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(hipX, hipY);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(footX, footY);
        ctx.stroke();

        // Rounded knee joint emphasizes the articulation instead of a straight line.
        ctx.fillStyle = jointColor;
        ctx.beginPath();
        ctx.arc(kneeX, kneeY, .72, 0, Math.PI * 2);
        ctx.fill();

        // Show the hooked contact only while the foot is planted on the web.
        // During swing the tip is visibly lifted and has no silk contact.
        if (phase >= swingDuration) {
          ctx.lineWidth = .95;
          ctx.beginPath();
          ctx.moveTo(footX, footY);
          ctx.lineTo(Math.max(footMinX, Math.min(footMaxX, footX + .9)), footY);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      }
    }
    // A heavier abdomen and a separate head give the spider a readable body.
    ctx.fillStyle = bodyColor;
    ctx.strokeStyle = bodyEdge;
    ctx.lineWidth = neural ? .72 : .58;
    ctx.beginPath();
    ctx.ellipse(-3.0, 0, 4.25, 2.85, -.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.ellipse(2.0, 0, 2.65, 2.05, .04, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Forward-facing eyes and short chelicerae make the head unmistakable.
    ctx.fillStyle = neural ? "#8dfaff" : "#b6c4df";
    ctx.beginPath();
    ctx.arc(3.55, -.78, .48, 0, Math.PI * 2);
    ctx.arc(3.55, .78, .48, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = legColor;
    ctx.lineWidth = .85;
    ctx.beginPath();
    ctx.moveTo(3.45, -.95);
    ctx.quadraticCurveTo(4.8, -1.8, 5.0, -1.25);
    ctx.moveTo(3.45, .95);
    ctx.quadraticCurveTo(4.8, 1.8, 5.0, 1.25);
    ctx.stroke();

    ctx.fillStyle = neural ? "rgba(0,220,240,.22)" : "rgba(153,171,205,.28)";
    ctx.beginPath();
    ctx.ellipse(-3.45, 0, 2.15, 1.05, -.12, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function drawNode(targetCtx, node, alpha = 1) {
    if (alpha <= .01) return;
    targetCtx.globalAlpha = alpha;
    targetCtx.beginPath();
    targetCtx.arc(node.x, node.y, node.weight, 0, Math.PI * 2);
    targetCtx.fillStyle = node.seed > .72
      ? (palette?.violet || "rgba(126,111,202,.36)")
      : (palette?.dot || "rgba(88,111,174,.3)");
    targetCtx.fill();
  }

  function rebuildStaticCache() {
    const { width, height } = getViewport();
    const dpr = getDpr();
    // Resizing a canvas clears its backing store. Only resize when the actual
    // pixel dimensions changed; ordinary cache refreshes must not reset it.
    if (staticCanvas.width !== canvas.width) staticCanvas.width = canvas.width;
    if (staticCanvas.height !== canvas.height) staticCanvas.height = canvas.height;
    staticCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    staticCtx.clearRect(0, 0, width, height);
    staticCtx.beginPath();
    // Curved links can bow beyond their endpoints; keep a conservative margin
    // so partially visible curves are retained while fully offscreen links skip.
    const edgePadding = 32;
    for (const link of links) {
      if (link.dynamic || link.fading || link.alpha <= .01) continue;
      const a = link.a, b = link.b;
      if (Math.max(a.x, b.x) + edgePadding < 0 ||
          Math.min(a.x, b.x) - edgePadding > width ||
          Math.max(a.y, b.y) + edgePadding < 0 ||
          Math.min(a.y, b.y) - edgePadding > height) continue;
      staticCtx.globalAlpha = link.alpha;
      drawLink(link, positionX, positionY, staticCtx);
    }
    staticCtx.lineWidth = document.documentElement.dataset.theme === "neural" ? 1.05 : .85;
    staticCtx.strokeStyle = palette?.line || "rgba(77,94,153,.12)";
    staticCtx.stroke();
    staticCtx.globalAlpha = 1;
    for (const node of nodes) {
      if (node.dynamic || node.x + node.weight < 0 || node.x - node.weight > width ||
          node.y + node.weight < 0 || node.y - node.weight > height) continue;
      drawNode(staticCtx, node, node.alpha);
    }
    staticCacheDirty = false;
  }

  // [MODULE 05C: RENDERER — frame composition and canvas caches]
  // Composes the visible frame from already-computed model state.
  function draw(now = performance.now()) {
    const { width, height } = getViewport();
    const dpr = getDpr();
    const pointer = getPointer();
    if (document.hidden) return;
    if (staticCacheDirty) {
      rebuildStaticCache();
      baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      baseCtx.clearRect(0, 0, width, height);
      baseCtx.drawImage(staticCanvas, 0, 0, width, height);
    }
    // Reuse scratch collections and displacement points between frames.
    const pointerInfluenceActive = pointer.active && !reducedMotion.matches;
    cursorNodes.length = 0;
    cursorLinks.clear();
    cursorDisplacements.clear();
    if (pointerInfluenceActive) {
      graphModel.querySpatialNodes(pointer, 193, cursorNodes);
      for (const node of cursorNodes) {
        let point = displacementPointCache.get(node);
        if (!point) {
          point = { x: 0, y: 0 };
          displacementPointCache.set(node, point);
        }
        cursorDisplacements.set(node, moved(node, point));
        for (const link of node.links || []) cursorLinks.add(link);
      }
    }

    // Erase only the previous mask footprint, then place an opaque patch
    // beneath the dynamic canvas. The original static canvas is never modified.
    if (hasPreviousMask) {
      maskCtx.clearRect(previousMask.x - previousMask.radius,
        previousMask.y - previousMask.radius,
        previousMask.radius * 2, previousMask.radius * 2);
      hasPreviousMask = false;
    }
    if (pointerInfluenceActive) {
      const maskRadius = 193;

      // Erase only the original geometry belonging to nearby nodes. The
      // displaced versions are painted by the transparent dynamic layer.
      maskCtx.save();
      maskCtx.beginPath();
      maskCtx.arc(pointer.x, pointer.y, maskRadius, 0, Math.PI * 2);
      maskCtx.clip();
      maskCtx.strokeStyle = palette?.background || "#f5f6f8";
      maskCtx.fillStyle = palette?.background || "#f5f6f8";
      maskCtx.lineWidth = 3.2;
      maskCtx.lineCap = "round";
      maskCtx.lineJoin = "round";

      for (const link of cursorLinks) {
        if (link.dynamic || link.fading || link.alpha <= .01) continue;
        const a = link.a, b = link.b;
        const dx = b.x - a.x, dy = b.y - a.y;
        maskCtx.globalAlpha = link.alpha ?? 1;
        maskCtx.beginPath();
        maskCtx.moveTo(a.x, a.y);
        maskCtx.quadraticCurveTo((a.x + b.x) * .5 - dy * link.bend * link.side,
          (a.y + b.y) * .5 + dx * link.bend * link.side, b.x, b.y);
        maskCtx.stroke();
      }

      maskCtx.globalAlpha = 1;
      for (const node of cursorNodes) {
        if (node.dynamic) continue;
        maskCtx.beginPath();
        maskCtx.arc(node.x, node.y, node.weight + 1.8, 0, Math.PI * 2);
        maskCtx.fill();
      }
      maskCtx.restore();
      previousMask.x = pointer.x;
      previousMask.y = pointer.y;
      previousMask.radius = maskRadius;
      hasPreviousMask = true;
    }

    ctx.clearRect(0, 0, width, height);

    // Share the cursor neighborhood across cached and dynamic threads so each
    // node's displaced coordinates and incident links are computed only once.
    if (pointerInfluenceActive) {
      const influenceRadius = 175;
      const redrawRadius = 193;
      const isNeuralTheme = document.documentElement.dataset.theme === "neural";

      ctx.save();
      ctx.beginPath();
      ctx.arc(pointer.x, pointer.y, redrawRadius, 0, Math.PI * 2);
      ctx.clip();
      ctx.clearRect(pointer.x - redrawRadius, pointer.y - redrawRadius,
        redrawRadius * 2, redrawRadius * 2);

      // Redraw displaced threads with their original palette and opacity.
      // Hover emphasis is reserved for nodes; threads receive no highlight.
      ctx.lineWidth = document.documentElement.dataset.theme === "neural" ? 1.05 : .85;
      ctx.strokeStyle = palette?.line || "rgba(77,94,153,.12)";
      for (const link of cursorLinks) {
        if (link.dynamic || link.fading) continue;
        const a = cursorDisplacements.get(link.a) || link.a;
        const b = cursorDisplacements.get(link.b) || link.b;
        const dx = b.x - a.x, dy = b.y - a.y;
        ctx.globalAlpha = link.alpha ?? 1;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo((a.x + b.x) * .5 - dy * link.bend * link.side,
          (a.y + b.y) * .5 + dx * link.bend * link.side, b.x, b.y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      for (const [node, point] of cursorDisplacements) {
        if (node.dynamic) continue;
        const distanceToPointer = Math.hypot(node.x - pointer.x, node.y - pointer.y);
        if (distanceToPointer >= influenceRadius) continue;
        const proximity = 1 - distanceToPointer / influenceRadius;
        ctx.globalAlpha = 1;
        ctx.beginPath();
        ctx.arc(point.x, point.y, node.weight, 0, Math.PI * 2);
        ctx.fillStyle = node.seed > .72
          ? (palette?.violet || "rgba(126,111,202,.36)")
          : (palette?.dot || "rgba(88,111,174,.3)");
        ctx.fill();

        // Brighten the existing node color instead of replacing it with a
        // generic hover color. The white overlay preserves its original hue.
        ctx.globalAlpha = proximity * (isNeuralTheme ? .24 : .3);
        ctx.beginPath();
        ctx.arc(point.x, point.y, node.weight, 0, Math.PI * 2);
        ctx.fillStyle = "#fff";
        ctx.fill();
      }
      ctx.restore();
      ctx.globalAlpha = 1;
    }

    // Draw transient growth/removal elements after the cursor's clipped redraw.
    // Otherwise clearRect() erases them wherever the pointer influence overlaps.
    ctx.beginPath();
    for (const link of dynamicLinks) {
      if (link.alpha <= .01) continue;
      ctx.globalAlpha = link.alpha;
      // Dynamic threads share the same cursor-displaced endpoint positions as
      // cached threads. Otherwise one endpoint can visually detach from a node
      // while the other connected threads follow its displacement.
      drawLink(link, positionX, positionY, ctx, cursorDisplacements);
    }
    ctx.lineWidth = document.documentElement.dataset.theme === "neural" ? 1.05 : .85;
    ctx.strokeStyle = palette?.line || "rgba(77,94,153,.12)";
    ctx.stroke();
    ctx.globalAlpha = 1;
    for (const node of dynamicNodes) drawNode(ctx, node, node.alpha);

    const neural = document.documentElement.dataset.theme === "neural";
    for (const agent of getAgents()) drawSpider(agent, now, neural);
  }


    function resetMask() { hasPreviousMask = false; }
    function syncGraph() {
      positionX = Float32Array.from(graphModel.nodes, node => node.x);
      positionY = Float32Array.from(graphModel.nodes, node => node.y);
      staticCacheDirty = true;
    }
    function invalidate() { staticCacheDirty = true; }
    function setPalette(value) { palette = value; invalidate(); }
    function isDirty() { return staticCacheDirty; }
    const unsubscribe = graphModel.subscribe(syncGraph);
    return Object.freeze({ draw, resetMask, invalidate, setPalette, isDirty, dispose: unsubscribe });
  }
  window.KnowcraftGridRenderer = Object.freeze({ create: createRenderer });
})();
