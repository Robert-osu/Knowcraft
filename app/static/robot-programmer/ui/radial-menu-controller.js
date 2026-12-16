"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) {
    root.RobotProgrammerCore = root.RobotProgrammerCore || {};
    root.RobotProgrammerCore.RadialMenuController = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  function create(options = {}) {
    const {
      workspace, viewport, getZoom, getRegistry, getLastPointer,
      onPointer: onPointerChanged = () => {}, onSelect = () => {},
      documentRef = typeof document !== "undefined" ? document : null
    } = options;

    let menu = null;
    let menuPosition = null;
    let menuOptions = [];
    let activeIndex = -1;

    function close() {
      menu?.remove();
      menu = null;
      menuPosition = null;
      menuOptions = [];
      activeIndex = -1;
    }

    function updateSelection(clientX, clientY) {
      if (!menu || !menuOptions.length) return;
      const radial = globalThis.RobotProgrammerCore?.RadialMenu;
      if (!radial) return;
      const next = radial.getSelectionIndex(menu.getBoundingClientRect(), clientX, clientY, menuOptions.length);
      if (next === activeIndex) return;
      activeIndex = next;
      menu.querySelectorAll(".programmer-pie-option").forEach((button, index) => {
        button.classList.toggle("is-active", index === next);
      });
    }

    function open(clientX, clientY) {
      close();
      const rect = viewport.getBoundingClientRect();
      const zoom = getZoom();
      const point = {
        x: Math.max(0, Math.min(workspace.offsetWidth,
          (viewport.scrollLeft + clientX - rect.left) / zoom)),
        y: Math.max(0, Math.min(workspace.offsetHeight,
          (viewport.scrollTop + clientY - rect.top) / zoom))
      };
      menuPosition = point;
      const registry = getRegistry();
      if (!registry) return false;
      const radial = globalThis.RobotProgrammerCore?.RadialMenu;
      if (!radial) return false;
      menuOptions = radial.getOptions(registry);
      if (!menuOptions.length) return false;

      const element = documentRef.createElement("div");
      element.className = "programmer-pie-menu";
      element.setAttribute("role", "group");
      element.setAttribute("aria-label", "Добавить ноду");
      const diameter = 320;
      const radius = menuOptions.length === 1 ? 0 : 132;
      const sectorAngle = (Math.PI * 2) / menuOptions.length;
      menuOptions.forEach((item, index) => {
        const button = documentRef.createElement("button");
        button.type = "button";
        button.className = "programmer-pie-option " + item.className;
        button.dataset.nodeKind = item.kind;
        button.innerHTML = '<span class="programmer-pie-icon">' + item.icon +
          '</span><span>' + item.label + '</span>';
        button.setAttribute("aria-label", "Добавить ноду " + item.label.toLowerCase());
        button.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          const selectedPoint = menuPosition ? { ...menuPosition } : null;
          close();
          if (selectedPoint) onSelect(item.kind, selectedPoint);
        });
        const angle = -Math.PI / 2 + (index + 0.5) * sectorAngle;
        button.style.left = (50 + Math.cos(angle) * radius / diameter * 100) + "%";
        button.style.top = (50 + Math.sin(angle) * radius / diameter * 100) + "%";
        element.appendChild(button);
      });
      element.style.left = Math.max(8, Math.min(
        workspace.offsetWidth - diameter - 8, point.x - diameter / 2
      )) + "px";
      element.style.top = Math.max(8, Math.min(
        workspace.offsetHeight - diameter - 8, point.y - diameter / 2
      )) + "px";
      workspace.appendChild(element);
      menu = element;
      activeIndex = -2;
      updateSelection(clientX, clientY);
      return true;
    }

    function isEditable(target) {
      return Boolean(target && (
        target.isContentEditable ||
        target.matches?.("input, textarea, select")
      ));
    }

    function handlePointerMove(event) {
      const point = { x: event.clientX, y: event.clientY };
      onPointerChanged(point);
      updateSelection(point.x, point.y);
    }

    function onKeyDown(event) {
      if (event.code !== "Space" || isEditable(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || menu) return;
      const pointer = getLastPointer();
      if (!pointer) return;
      const rect = viewport.getBoundingClientRect();
      if (pointer.x < rect.left || pointer.x > rect.right ||
          pointer.y < rect.top || pointer.y > rect.bottom) return;
      open(pointer.x, pointer.y);
    }

    function onKeyUp(event) {
      if (event.code !== "Space" || isEditable(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!menu) return;
      const selected = menuOptions[activeIndex];
      const point = menuPosition ? { ...menuPosition } : null;
      close();
      if (selected && point) onSelect(selected.kind, point);
    }

    function onEscape(event) {
      if (event.key === "Escape" && menu) close();
    }
    function onOutsidePointerDown(event) {
      if (menu && !menu.contains(event.target)) close();
    }
    function onCenterClick(event) {
      if (menu && event.target === menu) close();
    }

    documentRef.addEventListener("pointermove", handlePointerMove, { passive: true });
    documentRef.addEventListener("keydown", onKeyDown, true);
    documentRef.addEventListener("keyup", onKeyUp, true);
    documentRef.addEventListener("keydown", onEscape);
    documentRef.addEventListener("pointerdown", onOutsidePointerDown);
    documentRef.addEventListener("click", onCenterClick);

    function destroy() {
      documentRef.removeEventListener("pointermove", handlePointerMove);
      documentRef.removeEventListener("keydown", onKeyDown, true);
      documentRef.removeEventListener("keyup", onKeyUp, true);
      documentRef.removeEventListener("keydown", onEscape);
      documentRef.removeEventListener("pointerdown", onOutsidePointerDown);
      documentRef.removeEventListener("click", onCenterClick);
      close();
    }

    return Object.freeze({ open, close, updateSelection, destroy, isOpen: () => Boolean(menu) });
  }

  return Object.freeze({ create });
});
