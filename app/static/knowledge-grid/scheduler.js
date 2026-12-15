/* Knowcraft background grid — single requestAnimationFrame scheduler. */
(() => {
  "use strict";
  function createScheduler({
    render, isHidden, isReducedMotion,
    spiderRuntime, graphModel, dynamicNodes, dynamicLinks,
    markCacheDirty, saveGraph
  }) {
    const requestFrame = callback => window.requestAnimationFrame(callback);
    const cancelFrame = id => window.cancelAnimationFrame(id);
    let frameId = 0;
    let lastFrameAt = 0;

  function update(deltaTime, now) {
    const spidersAnimating = spiderRuntime.advance(deltaTime, now);
    let graphAnimating = false;

    let completedRetractions = null;
    for (const node of dynamicNodes) {
      if (!node.retracting) continue;
      const retractProgress = Math.min(1, node.retractProgress + deltaTime / 1050);
      graphModel.updateNode(node, {
        retractProgress,
        weight: Math.max(.01, node.retractStartedWeight * (1 - retractProgress)),
        alpha: 1 - retractProgress
      });
      if (retractProgress >= 1) (completedRetractions ||= []).push(node);
      else graphAnimating = true;
    }
    if (completedRetractions?.length) {
      for (const node of completedRetractions) {
        spiderRuntime.completeRetraction(node);
      }
      const removed = graphModel.removeNodes(completedRetractions);
      for (const node of completedRetractions) dynamicNodes.delete(node);
      for (const link of removed.removedLinks) dynamicLinks.delete(link);
      for (const node of removed.affectedNodes) spiderRuntime.refreshCrowdedCandidate(node);
      markCacheDirty();
      saveGraph();
    }

    // Fade newly woven threads in and removed threads out without rebuilding the canvas graph.
    for (const link of dynamicLinks) {
      if (link.retractFrom) continue;
      const alpha = link.alpha + ((link.targetAlpha ?? 1) - link.alpha) * .055;
      if (!link.fading && alpha > .985) {
        graphModel.updateLink(link, { alpha: 1, dynamic: false });
        dynamicLinks.delete(link);
        markCacheDirty();
        // Give spiders one more frame to resume after their silk becomes static.
        graphAnimating = true;
      } else {
        graphModel.updateLink(link, { alpha });
        if (link.fading || Math.abs((link.targetAlpha ?? 1) - alpha) > .015) {
          graphAnimating = true;
        }
      }
    }
    for (const node of dynamicNodes) {
      if (node.waitingForSpider || node.retracting) continue;
      const alpha = node.alpha + (1 - node.alpha) * .045;
      if (alpha > .985) {
        graphModel.updateNode(node, { alpha: 1, dynamic: false });
        dynamicNodes.delete(node);
        markCacheDirty();
        // A waiting spider must get a frame after the endpoint becomes static.
        graphAnimating = true;
      } else {
        graphModel.updateNode(node, { alpha });
        graphAnimating = true;
      }
    }
    let expiredLinks = null;
    for (const link of dynamicLinks) {
      if (link.fading && link.alpha < .035) (expiredLinks ||= []).push(link);
    }
    if (expiredLinks?.length) {
      for (const link of expiredLinks) {
        spiderRuntime.refreshCrowdedCandidate(link.a);
        spiderRuntime.refreshCrowdedCandidate(link.b);
      }
      graphModel.removeLinks(expiredLinks);
      for (const link of expiredLinks) dynamicLinks.delete(link);
      markCacheDirty();
      saveGraph();
    }
    return spidersAnimating || graphAnimating;
  }

    function tick(now) {
      frameId = 0;
      if (isHidden() || isReducedMotion()) return;
      if (lastFrameAt && now - lastFrameAt < 1000 / 30) {
        frameId = requestFrame(tick);
        return;
      }
      const deltaTime = Math.min(40, now - (lastFrameAt || now));
      lastFrameAt = now;
      const needsAnotherFrame = update(deltaTime, now);
      render(now);
      if (needsAnotherFrame) {
        frameId = requestFrame(tick);
      } else {
        frameId = 0;
        lastFrameAt = 0;
      }
    }

    function request() {
      if (frameId || isHidden()) return;
      if (isReducedMotion()) {
        frameId = requestFrame(() => { frameId = 0; render(); });
        return;
      }
      lastFrameAt = 0;
      frameId = requestFrame(tick);
    }

    function pause() {
      if (frameId) cancelFrame(frameId);
      frameId = 0;
      lastFrameAt = 0;
    }

    function renderOnce() {
      pause();
      if (!isHidden()) render();
    }

    return Object.freeze({ request, pause, renderOnce, get running() { return frameId !== 0; } });
  }
  window.KnowcraftGridScheduler = Object.freeze({ create: createScheduler });
})();
