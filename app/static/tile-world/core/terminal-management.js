(() => {
  "use strict";

  function create() {
    const { dialog, frame, canvas } = window.KnowcraftTileWorld.TerminalMapView.create();
    let activeBaseId = null;
    let latestComposition = [];
    let latestPrepared = null;
    let renderRevision = 0;

    const mapComposer = window.KnowcraftTileWorld?.TerminalMapComposer?.create();
    const mapData = window.KnowcraftTileWorld.TerminalMapData.create({ mapComposer });
    const markerAssets = window.KnowcraftTileWorld.TerminalMapAssets.create();
    const mapRenderer = window.KnowcraftTileWorld.TerminalMapRenderer.create({ canvas, markerAssets });
    const mapController = window.KnowcraftTileWorld.TerminalMapController.create({
      frame,
      canvas,
      getMapGeometry: () => latestPrepared,
      onLevelChange: renderMap
    });

    function renderMap() {
      const currentRenderRevision = ++renderRevision;
      const status = window.KnowcraftHeadquartersMap?.getMapStatus(activeBaseId);
      const prepared = mapData.prepare(status, mapController.getLevel());
      latestPrepared = prepared;
      latestComposition = prepared?.composition || [];
      if (!prepared) {
        canvas.hidden = true;
        return null;
      }

      if (prepared.centerCell.x >= prepared.left && prepared.centerCell.x <= prepared.right &&
          prepared.centerCell.y >= prepared.top && prepared.centerCell.y <= prepared.bottom) {
        mapRenderer.render(prepared, currentRenderRevision, revision => revision === renderRevision);
      }
      canvas.hidden = false;
      return prepared;
    }

    function closeDialog() {
      if (window.AppModalManager) window.AppModalManager.close(dialog);
      else {
        dialog.hidden = true;
        dialog.classList.remove("is-open");
      }
      activeBaseId = null;
    }

    function openDialog(baseId) {
      activeBaseId = String(baseId || "starting_base");
      mapController.reset();
      renderMap();
      if (window.AppModalManager) window.AppModalManager.open(dialog);
      else {
        dialog.hidden = false;
        dialog.classList.add("is-open");
      }
      dialog.focus();
    }

    dialog.addEventListener("pointerdown", event => {
      if (event.target === dialog) closeDialog();
    });
    dialog.addEventListener("keydown", event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeDialog();
      }
    });
    const refreshForBase = event => {
      if (!activeBaseId || event.detail?.baseId !== activeBaseId) return;
      Promise.resolve().then(renderMap);
    };
    window.addEventListener("knowcraft:base-coordination-changed", refreshForBase);
    window.addEventListener("knowcraft:headquarters-work-changed", refreshForBase);
    window.addEventListener("knowcraft:building-interact", event => {
      if (event.detail?.buildingId === "terminal") openDialog(event.detail.groupId);
    });

    return Object.freeze({
      open: openDialog,
      close: closeDialog,
      refresh: renderMap,
      getComposition: () => latestComposition
    });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  const api = Object.freeze({ create });
  window.KnowcraftTileWorld.TerminalManagement = api;
  window.KnowcraftTileWorld.TerminalManagementInstance = api.create();
})();
