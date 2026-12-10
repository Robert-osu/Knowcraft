import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js";

(() => {
  "use strict";

  const viewport = document.getElementById("world-scene-viewport");
  const fallback = document.getElementById("world-scene-fallback");
  if (!viewport) return;

  let renderer;
  let animationFrame = 0;
  let isVisible = true;
  let isDisposed = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x000000);
  scene.fog = null;

  const camera = new THREE.PerspectiveCamera(48, 1, 0.1, 300);
  camera.position.set(10, 9, 12);
  camera.lookAt(0, 0, 0);

  const hemisphereLight = new THREE.HemisphereLight(0xdceeff, 0x526047, 0);
  scene.add(hemisphereLight);

  const sunlight = new THREE.DirectionalLight(0xffe6bd, 0);
  sunlight.position.set(-8, 14, 7);
  scene.add(sunlight);

  try {
    renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: false,
      powerPreference: "low-power"
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1;
    renderer.shadowMap.enabled = false;
    renderer.domElement.setAttribute("aria-label", "3D-сцена нового мира");
    viewport.prepend(renderer.domElement);
    if (fallback) fallback.hidden = true;
  } catch (error) {
    console.error("Не удалось создать WebGL-сцену:", error);
    if (fallback) {
      fallback.hidden = false;
      fallback.querySelector("strong").textContent = "WebGL недоступен";
      fallback.querySelector("span:last-child").textContent =
        "Проверь поддержку аппаратного ускорения в браузере";
    }
    return;
  }


  // Camera navigation: left mouse rotates, right/middle mouse pans, wheel zooms.
  const cameraTarget = new THREE.Vector3(0, 0, 0);
  const homePosition = new THREE.Vector3(10, 9, 12);
  const orbit = {
    radius: homePosition.length(),
    theta: Math.atan2(homePosition.x, homePosition.z),
    phi: Math.acos(homePosition.y / homePosition.length())
  };
  const activePointers = new Map();
  let pinchDistance = 0;
  let pinchCenter = null;

  function updateCamera() {
    orbit.phi = THREE.MathUtils.clamp(orbit.phi, 0.08, Math.PI / 2 - 0.015);
    orbit.radius = THREE.MathUtils.clamp(orbit.radius, 2.5, 90);
    const sinPhi = Math.sin(orbit.phi);
    camera.position.set(
      cameraTarget.x + orbit.radius * sinPhi * Math.sin(orbit.theta),
      cameraTarget.y + orbit.radius * Math.cos(orbit.phi),
      cameraTarget.z + orbit.radius * sinPhi * Math.cos(orbit.theta)
    );
    camera.lookAt(cameraTarget);
    render();
  }

  function zoomCamera(factor) {
    orbit.radius = THREE.MathUtils.clamp(orbit.radius * factor, 2.5, 90);
    updateCamera();
  }

  function panCamera(dx, dy) {
    const offset = camera.position.clone().sub(cameraTarget);
    const right = new THREE.Vector3().crossVectors(camera.up, offset).normalize();
    const forward = new THREE.Vector3().crossVectors(offset, right).normalize();
    const scale = orbit.radius * 0.0018;
    cameraTarget.addScaledVector(right, -dx * scale);
    cameraTarget.addScaledVector(forward, dy * scale);
    updateCamera();
  }

  function localPointer(event) {
    const rect = renderer.domElement.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function onPointerDown(event) {
    let mode;
    if (event.pointerType === "mouse") {
      if (event.button === 0) mode = "orbit";
      else if (event.button === 1 || event.button === 2) mode = "pan";
      else return;
    } else {
      mode = "touch";
    }
    event.preventDefault();
    try {
      renderer.domElement.setPointerCapture(event.pointerId);
    } catch (_) {
      // Pointer capture can fail if the pointer is no longer active.
    }
    activePointers.set(event.pointerId, { ...localPointer(event), mode });
    if (activePointers.size === 2) {
      const pair = [...activePointers.values()];
      pinchDistance = Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y);
      pinchCenter = { x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 };
    }
    renderer.domElement.classList.add("is-camera-dragging");
  }

  function onPointerMove(event) {
    const previous = activePointers.get(event.pointerId);
    if (!previous) return;
    if (event.pointerType === "mouse" && event.buttons === 0) {
      onPointerUp(event);
      return;
    }
    const point = localPointer(event);
    activePointers.set(event.pointerId, { ...point, mode: previous.mode });
    if (activePointers.size >= 2) {
      const pair = [...activePointers.values()];
      const distance = Math.hypot(pair[0].x - pair[1].x, pair[0].y - pair[1].y);
      const center = { x: (pair[0].x + pair[1].x) / 2, y: (pair[0].y + pair[1].y) / 2 };
      if (pinchDistance > 0) zoomCamera(pinchDistance / Math.max(1, distance));
      if (pinchCenter) panCamera(center.x - pinchCenter.x, center.y - pinchCenter.y);
      pinchDistance = distance;
      pinchCenter = center;
      return;
    }
    const dx = point.x - previous.x;
    const dy = point.y - previous.y;
    if (previous.mode === "pan") panCamera(dx, dy);
    else {
      orbit.theta -= dx * 0.006;
      orbit.phi -= dy * 0.006;
      updateCamera();
    }
  }

  function onPointerUp(event) {
    activePointers.delete(event.pointerId);
    pinchDistance = 0;
    pinchCenter = null;
    if (!activePointers.size) renderer.domElement.classList.remove("is-camera-dragging");
  }

  function clearPointerState() {
    activePointers.clear();
    pinchDistance = 0;
    pinchCenter = null;
    renderer.domElement.classList.remove("is-camera-dragging");
  }

  function onWheel(event) {
    event.preventDefault();
    zoomCamera(Math.exp(event.deltaY * 0.001));
  }

  renderer.domElement.addEventListener("contextmenu", event => event.preventDefault());
  renderer.domElement.addEventListener("pointerdown", onPointerDown);
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerup", onPointerUp);
  renderer.domElement.addEventListener("pointercancel", onPointerUp);
  renderer.domElement.addEventListener("lostpointercapture", onPointerUp);
  window.addEventListener("blur", clearPointerState);
  renderer.domElement.addEventListener("wheel", onWheel, { passive: false });

  const cameraControls = document.createElement("div");
  cameraControls.className = "world-camera-controls";
  cameraControls.innerHTML = '<button type="button" class="world-camera-reset" aria-label="Сбросить камеру" title="Вернуть исходный ракурс">⟲</button><span class="world-camera-help">ЛКМ — вращение · ПКМ — перемещение · Колесо — масштаб</span>';
  viewport.appendChild(cameraControls);
  cameraControls.querySelector("button").addEventListener("click", () => {
    cameraTarget.set(0, 0, 0);
    orbit.radius = homePosition.length();
    orbit.theta = Math.atan2(homePosition.x, homePosition.z);
    orbit.phi = Math.acos(homePosition.y / orbit.radius);
    updateCamera();
  });
  updateCamera();

  function resize() {
    if (isDisposed || !renderer) return;
    const width = Math.max(1, viewport.clientWidth);
    const height = Math.max(1, viewport.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    render();
  }

  function render() {
    if (!isDisposed && renderer) renderer.render(scene, camera);
  }

  function stopLoop() {
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
  }

  function startLoop() {
    if (isDisposed || !isVisible || animationFrame || document.hidden) return;
    const frame = () => {
      animationFrame = 0;
      if (isDisposed || !isVisible || document.hidden) return;
      render();
      animationFrame = requestAnimationFrame(frame);
    };
    animationFrame = requestAnimationFrame(frame);
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(viewport);

  const visibilityObserver = new IntersectionObserver(entries => {
    isVisible = entries.some(entry => entry.isIntersecting);
    if (isVisible) startLoop();
    else stopLoop();
  });
  visibilityObserver.observe(viewport);

  function onVisibilityChange() {
    if (document.hidden) stopLoop();
    else startLoop();
  }
  document.addEventListener("visibilitychange", onVisibilityChange);

  window.worldRuntime = {
    THREE,
    scene,
    camera,
    renderer,
    clearWorld() {
      [...scene.children].forEach(object => {
        if (object === hemisphereLight || object === sunlight) return;
        scene.remove(object);
        object.traverse?.(child => {
          child.geometry?.dispose?.();
          const materials = Array.isArray(child.material) ? child.material : [child.material];
          materials.filter(Boolean).forEach(material => material.dispose?.());
        });
      });
      render();
    },
    createBlock(kind = "grass") {
      const palette = {
        grass: { side: 0x80502f, top: 0x65a83e, emissive: 0x182b0e },
        dirt: { side: 0x80502f, top: 0x80502f, emissive: 0x241306 },
        stone: { side: 0x858b91, top: 0x9da3a8, emissive: 0x202326 }
      };
      const colors = palette[kind] || palette.grass;
      const material = color => new THREE.MeshStandardMaterial({
        color, roughness: 1, metalness: 0,
        emissive: color, emissiveIntensity: 0.12
      });
      const group = new THREE.Group();
      group.name = "voxel-block-" + (palette[kind] ? kind : "grass");
      if (kind === "grass") {
        const soil = new THREE.Mesh(new THREE.BoxGeometry(1, 0.86, 1), material(colors.side));
        soil.position.y = -0.07;
        const turf = new THREE.Mesh(new THREE.BoxGeometry(1, 0.14, 1), material(colors.top));
        turf.position.y = 0.43;
        group.add(soil, turf);
      } else {
        const cube = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material(colors.side));
        group.add(cube);
      }
      group.position.set(0, 0, 0);
      scene.add(group);
      render();
      return group;
    },
    setSkyColor(color) {
      scene.background = new THREE.Color(color);
      if (scene.fog) scene.fog.color.set(color);
      render();
    },
    setAtmosphere({ skyColor, fogEnabled = false, fogColor, fogNear = 18, fogFar = 72,
      ambientIntensity = 1.7, sunColor = "#ffe6bd", sunIntensity = 2.1 } = {}) {
      if (skyColor !== undefined) scene.background = new THREE.Color(skyColor);
      scene.fog = fogEnabled
        ? new THREE.Fog(fogColor || skyColor || 0x9bbbd4, Math.max(0, Number(fogNear) || 0),
          Math.max((Number(fogNear) || 0) + 0.1, Number(fogFar) || 72))
        : null;
      hemisphereLight.intensity = Math.max(0, Number(ambientIntensity) || 0);
      sunlight.color.set(sunColor);
      sunlight.intensity = Math.max(0, Number(sunIntensity) || 0);
      render();
    },
    setFog(enabled, color = 0x9bbbd4, near = 24, far = 72) {
      scene.fog = enabled ? new THREE.Fog(color, near, Math.max(near + 0.1, far)) : null;
      render();
    },
    setSunlight({ color, intensity, x, y, z } = {}) {
      if (color !== undefined) sunlight.color.set(color);
      if (intensity !== undefined) sunlight.intensity = Math.max(0, Number(intensity) || 0);
      if ([x, y, z].every(value => value !== undefined)) {
        sunlight.position.set(Number(x), Number(y), Number(z));
      }
      render();
    },
    setAmbientLight(intensity, color) {
      hemisphereLight.intensity = Math.max(0, Number(intensity) || 0);
      if (color !== undefined) hemisphereLight.color.set(color);
      render();
    },
    setShadows(enabled) {
      renderer.shadowMap.enabled = Boolean(enabled);
      sunlight.castShadow = Boolean(enabled);
      render();
    },
    render,
    dispose() {
      if (isDisposed) return;
      isDisposed = true;
      stopLoop();
      resizeObserver.disconnect();
      visibilityObserver.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      renderer.domElement.removeEventListener("pointercancel", onPointerUp);
      renderer.domElement.removeEventListener("lostpointercapture", onPointerUp);
      window.removeEventListener("blur", clearPointerState);
      renderer.domElement.removeEventListener("wheel", onWheel);
      cameraControls.remove();
      renderer.dispose();
      renderer.domElement.remove();
    }
  };

  resize();
  startLoop();
})();
