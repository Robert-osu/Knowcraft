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
  let isEnabled = true;

  const scene = new THREE.Scene();
  let currentAtmosphereColor = "#000000";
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
    if (isEnabled && !isDisposed && renderer) renderer.render(scene, camera);
  }

  function stopLoop() {
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = 0;
  }

  function startLoop() {
    if (!isEnabled || isDisposed || !isVisible || animationFrame || document.hidden) return;
    const frame = () => {
      animationFrame = 0;
      if (!isEnabled || isDisposed || !isVisible || document.hidden) return;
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
    setEnabled(enabled) {
      isEnabled = Boolean(enabled);
      if (isEnabled) {
        render();
        startLoop();
      } else {
        stopLoop();
      }
      return isEnabled;
    },
    get enabled() { return isEnabled; },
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
          materials.filter(Boolean).forEach(material => {
            material.map?.dispose?.();
            material.dispose?.();
          });
        });
      });
      render();
    },
    removeObject(object) {
      if (!object || object === hemisphereLight || object === sunlight) return;
      scene.remove(object);
      const geometries = new Set();
      const materials = new Set();
      object.traverse?.(child => {
        if (child.geometry) geometries.add(child.geometry);
        const list = Array.isArray(child.material) ? child.material : [child.material];
        list.filter(Boolean).forEach(material => materials.add(material));
      });
      geometries.forEach(geometry => geometry.dispose?.());
      materials.forEach(material => {
        material.map?.dispose?.();
        material.dispose?.();
      });
      render();
    },
    createBlockCluster(kind = "small-sand") {
      const source = this.createBlock(kind);
      if (!source) return null;
      scene.remove(source);
      const cluster = new THREE.Group();
      cluster.name = "assembled-block-cube";
      const step = 0.502;
      const angle = 0.012;
      for (let x = 0; x < 2; x++) {
        for (let y = 0; y < 2; y++) {
          for (let z = 0; z < 2; z++) {
            const piece = source.clone(true);
            const position = new THREE.Vector3(
              (x - 0.5) * step,
              (y - 0.5) * step,
              (z - 0.5) * step
            );
            // Небольшой естественный разброс у всех деталей.
            position.x += (Math.random() - 0.5) * 0.006;
            position.y += (Math.random() - 0.5) * 0.004;
            position.z += (Math.random() - 0.5) * 0.004;
            // Иногда одна деталь заметно выходит из своего паза — до 10% размера кубика.
            if (Math.random() < 0.28) {
              const axis = Math.floor(Math.random() * 3);
              const offset = (0.02 + Math.random() * 0.03) * (Math.random() < 0.5 ? -1 : 1);
              if (axis === 0) position.x += offset;
              else if (axis === 1) position.y += offset;
              else position.z += offset;
            }
            piece.position.copy(position);
            piece.rotation.set(
              (Math.random() - 0.5) * angle * 2,
              (Math.random() - 0.5) * angle * 2,
              (Math.random() - 0.5) * angle * 2
            );
            piece.traverse(child => {
              if (!child.isMesh || !child.material) return;
              child.material = child.material.clone();
              if (child.material.color) {
                child.material.color.multiplyScalar(0.92 + ((x * 7 + y * 5 + z * 3) % 7) * 0.025);
              }
            });
            cluster.add(piece);
          }
        }
      }
      cluster.userData.blockKind = kind;
      scene.add(cluster);
      // Геометрия исходного кубика используется клонами, поэтому не освобождаем её.
      render();
      return cluster;
    },
    createTerrainChunk(config = {}) {
      const chunk = config.chunk || {};
      const heightSettings = config.height || {};
      const noiseSettings = config.noise || {};
      const slopeSettings = config.slope || {};
      const waterSettings = config.water || {};
      const waterLevel = waterSettings.level == null ? null : Math.max(1, Math.min(16, Number(waterSettings.level) || 1));
      const rules = Array.isArray(config.materials) && config.materials.length
        ? config.materials : [
          { kind: "small-sand", heightMin: 0, heightMax: 2, slopeMin: 0, slopeMax: 0.6, blend: 1.2 },
          { kind: "small-dirt", heightMin: 1, heightMax: 5, slopeMin: 0, slopeMax: 0.85, blend: 1.4 },
          { kind: "small-stone", heightMin: 2, heightMax: 12, slopeMin: 0.25, slopeMax: 1, blend: 1.2 }
        ];
      const sizeRules = Array.isArray(config.sizeRules) ? config.sizeRules : [];
      const size = Math.max(8, Math.min(32, Math.round(Number(chunk.size) || 16)));
      const chunkX = Math.max(-999, Math.min(999, Math.round(Number(chunk.x) || 0)));
      const chunkZ = Math.max(-999, Math.min(999, Math.round(Number(chunk.z) || 0)));
      const base = Math.max(1, Math.min(10, Number(heightSettings.base) || 3));
      const amplitude = Math.max(0, Math.min(6, Number(heightSettings.amplitude) || 0));
      const frequency = Math.max(0.03, Math.min(1, Number(noiseSettings.scale) || 0.12));
      const strength = Math.max(0, Math.min(3, Number(noiseSettings.strength) || 0));
      const seed = Math.max(1, Math.round(Number(noiseSettings.seed) || 21));
      const slopeInfluence = Math.max(0, Math.min(2, Number(slopeSettings.influence) ?? 1));
      const depth = Math.max(1, Math.min(8, Math.round(Number(config.depth) || 3)));
      const startX = chunkX * size;
      const startZ = chunkZ * size;

      const hash = (x, z, salt = 0) => {
        let n = Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + Math.imul((seed + salt) | 0, 1442695041);
        n = Math.imul(n ^ (n >>> 13), 1274126177);
        return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
      };
      const fade = value => value * value * (3 - 2 * value);
      const lerp = (a, b, t) => a + (b - a) * t;
      const valueNoise = (x, z, salt = 0) => {
        const x0 = Math.floor(x), z0 = Math.floor(z);
        const tx = fade(x - x0), tz = fade(z - z0);
        const a = lerp(hash(x0, z0, salt), hash(x0 + 1, z0, salt), tx);
        const b = lerp(hash(x0, z0 + 1, salt), hash(x0 + 1, z0 + 1, salt), tx);
        return lerp(a, b, tz) * 2 - 1;
      };
      const heights = new Map();
      const key = (x, z) => x + "," + z;
      for (let z = 0; z < size; z++) {
        for (let x = 0; x < size; x++) {
          const wx = startX + x, wz = startZ + z;
          const broad = valueNoise(wx * frequency, wz * frequency, 0) * 0.72;
          const detail = valueNoise(wx * frequency * 2.1, wz * frequency * 2.1, 37) * 0.28;
          const elevation = Math.max(1, Math.min(16, Math.round(base + (broad + detail) * amplitude * strength)));
          heights.set(key(x, z), elevation);
        }
      }
      const smoothRange = (value, min, max, blend) => {
        const width = Math.max(0.001, blend);
        const smooth = t => { t = Math.max(0, Math.min(1, t)); return t * t * (3 - 2 * t); };
        return smooth((value - (min - width)) / width) * smooth(((max + width) - value) / width);
      };
      const chooseMaterial = (x, z, elevation, slope) => {
        const weighted = rules.map(rule => {
          const hWeight = smoothRange(elevation, Number(rule.heightMin) || 0, Number(rule.heightMax) || 0, Number(rule.blend) || 1);
          const sWeight = smoothRange(slope, Number(rule.slopeMin) || 0, Number(rule.slopeMax) ?? 1, 0.16);
          return { kind: rule.kind, weight: hWeight * sWeight };
        }).filter(item => ["small-sand", "small-dirt", "small-stone"].includes(item.kind));
        const total = weighted.reduce((sum, item) => sum + item.weight, 0);
        if (total <= 0) return "small-dirt";
        const patch = (valueNoise((startX + x) * 0.24, (startZ + z) * 0.24, 333) + 1) * 0.5;
        let target = patch * total;
        for (const item of weighted) {
          target -= item.weight;
          if (target <= 0) return item.kind;
        }
        return weighted[weighted.length - 1]?.kind || "small-dirt";
      };

      const buckets = new Map([
        ["small-sand", []], ["small-dirt", []], ["small-stone", []]
      ]);
      const waterCells = [];
      const addBlockInstances = (kind, x, y, z, tint, assembled = false, salt = 0) => {
        const bucket = buckets.get(kind);
        if (!bucket) return;
        for (let sy = 0; sy < 2; sy++) for (let sx = 0; sx < 2; sx++) for (let sz = 0; sz < 2; sz++) {
          let px = x + (sx - 0.5) * 0.502;
          let py = y + (sy - 0.5) * 0.502;
          let pz = z + (sz - 0.5) * 0.502;
          let rx = 0, ry = 0, rz = 0;
          if (assembled) {
            const a = hash(x * 2 + sx, z * 2 + sz, salt + sy * 17 + 701);
            const b = hash(x * 2 + sx + 31, z * 2 + sz - 19, salt + sy * 23 + 719);
            const c = hash(x * 2 + sx - 13, z * 2 + sz + 7, salt + sy * 29 + 733);
            px += (a - 0.5) * 0.006;
            py += (b - 0.5) * 0.004;
            pz += (c - 0.5) * 0.004;
            if (a > 0.72) {
              const offset = (0.02 + b * 0.03) * (c < 0.5 ? -1 : 1);
              if (c < 0.33) px += offset;
              else if (c < 0.66) py += offset;
              else pz += offset;
            }
            rx = (a - 0.5) * 0.024;
            ry = (b - 0.5) * 0.024;
            rz = (c - 0.5) * 0.024;
          }
          const underwaterDepth = waterLevel == null ? 0 : Math.max(0, waterLevel - (y + 0.5));
          bucket.push({ x: px, y: py, z: pz, rx, ry, rz, tint, underwaterDepth });
        }
      };

      const slopes = new Map();
      for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
        const elevation = heights.get(key(x, z));
        const neighbors = [
          heights.get(key(x - 1, z)) ?? elevation,
          heights.get(key(x + 1, z)) ?? elevation,
          heights.get(key(x, z - 1)) ?? elevation,
          heights.get(key(x, z + 1)) ?? elevation
        ];
        const difference = Math.max(...neighbors.map(value => Math.abs(value - elevation)));
        slopes.set(key(x, z), Math.min(1, difference * 0.34 * slopeInfluence));
      }
      const lowestSurface = Math.min(...heights.values());
      const foundationY = lowestSurface - depth;
      for (let z = 0; z < size; z++) for (let x = 0; x < size; x++) {
        const elevation = heights.get(key(x, z));
        const slope = slopes.get(key(x, z));
        const topKind = chooseMaterial(x, z, elevation, slope);
        const worldX = startX + x;
        const worldZ = startZ + z;
        for (let y = foundationY; y < elevation; y++) {
          const layer = elevation - y - 1;
          const kind = layer === 0 ? topKind : (layer >= depth - 1 || topKind === "small-stone" ? "small-stone" : "small-dirt");
          const layerType = layer === 0 ? "surface" : "foundation";
          const sizeRule = sizeRules.filter(rule => rule.kind === kind &&
            (rule.layer === "both" || rule.layer === layerType)).at(-1);
          const isAssembled = sizeRule?.size === "large" &&
            hash(worldX + layer * 17, worldZ - layer * 13, 701) < Math.max(0, Math.min(100, Number(sizeRule.probability) || 0)) / 100;
          const tint = 0.94 + hash(worldX * 2 + layer, worldZ * 2 - layer, 211) * 0.08;
          addBlockInstances(kind, worldX, y + 0.5, worldZ, tint, isAssembled, layer * 101 + worldX * 7 + worldZ);
        }
        // Отмечаем затопленные клетки; сама вода будет одной плоской поверхностью.
        if (waterLevel != null && elevation < waterLevel) {
          waterCells.push({ x: worldX, z: worldZ });
        }
      }

      const terrain = new THREE.Group();
      terrain.name = "terrain-chunk-" + chunkX + "-" + chunkZ;
      terrain.userData.terrainChunk = { x: chunkX, z: chunkZ, size };
      if (waterCells.length && waterLevel != null) {
        const positions = [];
        const y = waterLevel + 0.015;
        waterCells.forEach(({ x, z }) => {
          const x0 = x - 0.5, x1 = x + 0.5;
          const z0 = z - 0.5, z1 = z + 0.5;
          positions.push(
            x0, y, z0, x1, y, z0, x1, y, z1,
            x0, y, z0, x1, y, z1, x0, y, z1
          );
        });
        const waterGeometry = new THREE.BufferGeometry();
        waterGeometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
        waterGeometry.computeVertexNormals();
        const waterMaterial = new THREE.MeshPhysicalMaterial({
          color: 0x78c9e8, roughness: 0.12, metalness: 0,
          transparent: true, opacity: 0.38, depthWrite: false,
          side: THREE.DoubleSide, clearcoat: 0.7, clearcoatRoughness: 0.12
        });
        const waterSurface = new THREE.Mesh(waterGeometry, waterMaterial);
        waterSurface.name = "terrain-water-surface";
        waterSurface.renderOrder = 2;
        terrain.add(waterSurface);
      }
      const templateKinds = ["small-sand", "small-dirt", "small-stone"];
      templateKinds.forEach(kind => {
        const entries = buckets.get(kind);
        if (!entries.length) return;
        const source = this.createBlock(kind);
        if (!source) return;
        scene.remove(source);
        const mesh = source.children.find(child => child.isMesh);
        const edges = source.children.find(child => child.isLineSegments);
        if (edges) {
          edges.geometry?.dispose?.();
          edges.material?.dispose?.();
        }
        if (!mesh) return;
        const instanced = new THREE.InstancedMesh(mesh.geometry, mesh.material, entries.length);
        instanced.name = kind + "-terrain-instances";
        instanced.instanceMatrix.setUsage(THREE.StaticDrawUsage);
        const dummy = new THREE.Object3D();
        entries.forEach((entry, index) => {
          dummy.position.set(entry.x, entry.y, entry.z);
          dummy.rotation.set(entry.rx || 0, entry.ry || 0, entry.rz || 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          instanced.setMatrixAt(index, dummy.matrix);
          const underwaterAmount = Math.min(0.5, entry.underwaterDepth * 0.085);
          const instanceColor = new THREE.Color(1, 1, 1)
            .lerp(new THREE.Color(0x426b82), underwaterAmount)
            .multiplyScalar(entry.tint);
          instanced.setColorAt(index, instanceColor);
        });
        instanced.instanceMatrix.needsUpdate = true;
        if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
        instanced.computeBoundingSphere();
        terrain.add(instanced);
      });
      scene.add(terrain);
      render();
      return terrain;
    },
    createTerrainArea(config = {}) {
      const chunk = config.chunk || {};
      const count = Math.max(1, Math.min(8, Math.round(Number(chunk.scale) || 1)));
      if (count === 1) return this.createTerrainChunk(config);
      const area = new THREE.Group();
      area.name = "terrain-area-" + (chunk.x || 0) + "-" + (chunk.z || 0) + "-" + count;
      area.userData.terrainArea = { x: chunk.x || 0, z: chunk.z || 0, scale: count, chunkSize: chunk.size || 16 };
      try {
        for (let z = 0; z < count; z++) {
          for (let x = 0; x < count; x++) {
            const part = this.createTerrainChunk({
              ...config,
              chunk: { ...chunk, x: (Number(chunk.x) || 0) + x, z: (Number(chunk.z) || 0) + z, scale: 1 }
            });
            if (!part) throw new Error("Не удалось создать чанк области");
            scene.remove(part);
            area.add(part);
          }
        }
      } catch (error) {
        this.removeObject(area);
        throw error;
      }
      scene.add(area);
      render();
      return area;
    },
    createIsland({ radius = 7, height = 3, roughness = 25, waterLevel = 0, depth = 3, seed = 1 } = {}) {
      const island = new THREE.Group();
      island.name = "generated-island";
      const size = Math.max(3, Math.min(14, Math.round(Number(radius) || 7)));
      const peak = Math.max(2, Math.min(7, Math.round(Number(height) || 3)));
      const noise = Math.max(0, Math.min(1, Number(roughness) / 100 || 0));
      const waterY = Math.max(-3, Math.min(4, Math.round(Number(waterLevel) || 0)));
      const baseDepth = Math.max(1, Math.min(6, Math.round(Number(depth) || 3)));
      let randomState = (Math.round(Number(seed) || 1) >>> 0) || 1;
      const random = () => { randomState = (randomState * 1664525 + 1013904223) >>> 0; return randomState / 4294967296; };
      const land = new Map();
      const key = (x, z) => x + "," + z;
      for (let x = -size - 2; x <= size + 2; x++) for (let z = -size - 2; z <= size + 2; z++) {
        const distance = Math.hypot(x, z);
        const localRadius = size + (random() - 0.5) * 2 * noise * 1.8;
        if (distance > localRadius) continue;
        const normalized = Math.min(1, distance / size);
        const columnHeight = Math.max(1, Math.round(peak * Math.pow(1 - normalized, 0.72) + (random() - 0.5) * noise * 1.5));
        land.set(key(x, z), { x, z, top: columnHeight, distance });
      }
      const addBigBlock = (kind, x, y, z) => {
        const block = this.createBlockCluster(kind);
        if (!block) return;
        scene.remove(block);
        block.position.set(x, y, z);
        island.add(block);
      };
      land.forEach(column => {
        for (let layer = -baseDepth; layer < column.top; layer++) {
          let kind = "small-stone";
          if (layer === column.top - 1) kind = column.distance >= size * 0.68 ? "small-sand" : "small-dirt";
          else if (layer >= column.top - 3) kind = "small-dirt";
          addBigBlock(kind, column.x, layer + 0.5, column.z);
        }
      });

      for (let x = -size - 2; x <= size + 2; x++) for (let z = -size - 2; z <= size + 2; z++) {
        if (land.has(key(x, z)) || Math.hypot(x, z) > size + 2.1) continue;
        addBigBlock("small-water", x, waterY + 0.5, z);
      }
      scene.add(island);
      render();
      return island;
    },
    createBlock(kind = "small-sand") {
      const palettes = {
        "small-sand": { name: "small-sandstone-cube", color: 0xd99a45, edge: 0x70431f },
        "small-dirt": { name: "small-dirt-cube", color: 0x8b5735, edge: 0x4f3021 },
        "small-stone": { name: "small-stone-cube", color: 0x748fa5, edge: 0x3c586c },
        "small-water": { name: "small-water-cube", color: currentAtmosphereColor, edge: currentAtmosphereColor }
      };
      const palette = palettes[kind];
      if (!palette) return null;
      const group = new THREE.Group();
      group.name = palette.name;
      const shape = new THREE.Shape();
      const h = 0.25, r = 0.01;
      shape.moveTo(-h+r,-h); shape.lineTo(h-r,-h); shape.quadraticCurveTo(h,-h,h,-h+r);
      shape.lineTo(h,h-r); shape.quadraticCurveTo(h,h,h-r,h);
      shape.lineTo(-h+r,h); shape.quadraticCurveTo(-h,h,-h,h-r);
      shape.lineTo(-h,-h+r); shape.quadraticCurveTo(-h,-h,-h+r,-h);
      const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: 0.50, steps: 1, bevelEnabled: true,
        bevelSegments: 1, bevelThickness: 0.005, bevelSize: 0.005, curveSegments: 1
      });
      geometry.translate(0, 0, -0.25);
      const material = new THREE.MeshStandardMaterial({
        color: palette.color, roughness: kind === "small-water" ? 0.16 : kind === "small-stone" ? 0.9 : 0.84, metalness: 0,
        transparent: kind === "small-water", opacity: kind === "small-water" ? 0.48 : 1,
        depthWrite: kind !== "small-water"
      });
      if (kind === "small-water") material.userData.atmosphereWater = true;
      const cube = new THREE.Mesh(geometry, material);
      cube.castShadow = true; cube.receiveShadow = true;
      group.add(cube);
      const edgeMaterial = new THREE.LineBasicMaterial({
        color: palette.edge, transparent: true, opacity: kind === "small-water" ? 0.12 : 0.18
      });
      if (kind === "small-water") edgeMaterial.userData.atmosphereWater = true;
      group.userData.blockKind = kind;
      group.add(new THREE.LineSegments(
        new THREE.EdgesGeometry(geometry, 28), edgeMaterial
      ));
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
      if (skyColor !== undefined) {
        currentAtmosphereColor = new THREE.Color(skyColor).getStyle();
        scene.background = new THREE.Color(skyColor);
        // Обновляем уже созданные водные блоки, не пересоздавая их и не ломая кеш нод.
        scene.traverse(object => {
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.filter(material => material?.userData?.atmosphereWater).forEach(material => {
            material.color.set(currentAtmosphereColor);
          });
        });
      }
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

  window.dispatchEvent(new CustomEvent("world-runtime-ready"));
  resize();
  startLoop();
})();
