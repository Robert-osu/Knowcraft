(() => {
  "use strict";

  function create() {
    const dialog = document.createElement("section");
    dialog.className = "knowcraft-terminal";
    dialog.hidden = true;
    dialog.dataset.appModal = "";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Карта разведки Штаба");
    dialog.tabIndex = -1;

    const panel = document.createElement("div");
    panel.className = "knowcraft-terminal-panel";

    const frame = document.createElement("div");
    frame.className = "knowcraft-terminal-map-frame";

    const canvas = document.createElement("canvas");
    canvas.className = "knowcraft-terminal-map";
    canvas.hidden = true;
    frame.append(canvas);

    const panelBackground = document.createElement("img");
    panelBackground.className = "knowcraft-terminal-panel-background";
    panelBackground.src = "/static/worlds/2d/ui/map/bg.png";
    panelBackground.alt = "";
    panelBackground.draggable = false;

    const panelBorder = document.createElement("img");
    panelBorder.className = "knowcraft-terminal-panel-border";
    panelBorder.src = "/static/worlds/2d/ui/map/border.png";
    panelBorder.alt = "";
    panelBorder.draggable = false;

    const content = document.createElement("div");
    content.className = "knowcraft-terminal-panel-content";
    const cellDetails = document.createElement("div");
    cellDetails.className = "knowcraft-terminal-map-cell-details";
    cellDetails.setAttribute("aria-live", "polite");
    cellDetails.textContent = "Нажмите на клетку карты, чтобы увидеть состав.";
    content.append(frame, cellDetails);
    panel.append(panelBackground, content, panelBorder);
    dialog.append(panel);
    document.body.append(dialog);

    return Object.freeze({ dialog, frame, canvas, cellDetails });
  }

  window.KnowcraftTileWorld = window.KnowcraftTileWorld || {};
  window.KnowcraftTileWorld.TerminalMapView = Object.freeze({ create });
})();
