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
          materials.filter(Boolean).forEach(material => {
            material.map?.dispose?.();
            material.dispose?.();
          });
        });
      });
      render();
    },
    createBlockCluster(kind = "small-sand") {
      const source = this.createBlock(kind);
      if (!source) return null;
      scene.remove(source);
      const cluster = new THREE.Group();
      cluster.name = "assembled-block-cube";
      const step = 0.302;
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
            position.x += (Math.random() - 0.5) * 0.004;
            position.y += (Math.random() - 0.5) * 0.004;
            position.z += (Math.random() - 0.5) * 0.004;
            // Иногда одна деталь заметно выходит из своего паза — до 10% размера кубика.
            if (Math.random() < 0.28) {
              const axis = Math.floor(Math.random() * 3);
              const offset = (0.012 + Math.random() * 0.018) * (Math.random() < 0.5 ? -1 : 1);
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
      scene.add(cluster);
      // Геометрия исходного кубика используется клонами, поэтому не освобождаем её.
      render();
      return cluster;
    },
    createBlock(kind = "grass") {
      if (["small-sand", "small-dirt", "small-stone"].includes(kind)) {
        const palettes = {
          "small-sand": { name: "small-sandstone-cube", color: 0xd99a45, edge: 0x70431f },
          "small-dirt": { name: "small-dirt-cube", color: 0x8b5735, edge: 0x4f3021 },
          "small-stone": { name: "small-stone-cube", color: 0x788f9f, edge: 0x3f5968 }
        };
        const palette = palettes[kind];
        const group = new THREE.Group();
        group.name = palette.name;
        const shape = new THREE.Shape();
        const h = 0.15, r = 0.006;
        shape.moveTo(-h+r,-h); shape.lineTo(h-r,-h); shape.quadraticCurveTo(h,-h,h,-h+r);
        shape.lineTo(h,h-r); shape.quadraticCurveTo(h,h,h-r,h);
        shape.lineTo(-h+r,h); shape.quadraticCurveTo(-h,h,-h,h-r);
        shape.lineTo(-h,-h+r); shape.quadraticCurveTo(-h,-h,-h+r,-h);
        const geometry = new THREE.ExtrudeGeometry(shape, {
          depth: 0.30, steps: 1, bevelEnabled: true,
          bevelSegments: 1, bevelThickness: 0.003, bevelSize: 0.003, curveSegments: 1
        });
        geometry.translate(0, 0, -0.15);
        const material = new THREE.MeshStandardMaterial({
          color: palette.color, roughness: kind === "small-stone" ? 0.9 : 0.84, metalness: 0
        });
        const cube = new THREE.Mesh(geometry, material);
        cube.castShadow = true; cube.receiveShadow = true;
        group.add(cube);
        const edgeMaterial = new THREE.LineBasicMaterial({
          color: palette.edge, transparent: true, opacity: 0.18
        });
        group.add(new THREE.LineSegments(
          new THREE.EdgesGeometry(geometry, 28), edgeMaterial
        ));
        scene.add(group);
        render();
        return group;
      }
      // Sand is built from individual beveled stone slabs, not a flat painted cube.
      if (kind === "sand") {
        const group = new THREE.Group();
        group.name = "voxel-block-sand";
        const grout = new THREE.MeshStandardMaterial({ color: 0x987642, roughness: 1 });
        const base = new THREE.Mesh(new THREE.BoxGeometry(1, 0.88, 1), grout);
        base.position.y = -0.06;
        base.castShadow = true;
        base.receiveShadow = true;
        group.add(base);

        const tileColors = [0xe8c66e, 0xf2d581, 0xdcb65c, 0xf6d98a, 0xe5c16b, 0xf8df9b, 0xd9b45c, 0xefcf7c, 0xe9c36a];
        const makeTileShape = (width, radius) => {
          const h = width / 2, r = radius;
          const shape = new THREE.Shape();
          shape.moveTo(-h + r, -h);
          shape.lineTo(h - r, -h); shape.quadraticCurveTo(h, -h, h, -h + r);
          shape.lineTo(h, h - r); shape.quadraticCurveTo(h, h, h - r, h);
          shape.lineTo(-h + r, h); shape.quadraticCurveTo(-h, h, -h, h - r);
          shape.lineTo(-h, -h + r); shape.quadraticCurveTo(-h, -h, -h + r, -h);
          return shape;
        };

        for (let row = 0; row < 3; row++) {
          for (let col = 0; col < 3; col++) {
            const index = row * 3 + col;
            const material = new THREE.MeshStandardMaterial({
              color: tileColors[index], roughness: 0.88,
              metalness: 0, flatShading: false
            });
            const geometry = new THREE.ExtrudeGeometry(makeTileShape(0.306, 0.018), {
              depth: 0.052, steps: 1, bevelEnabled: true,
              bevelSegments: 2, bevelThickness: 0.012, bevelSize: 0.009,
              curveSegments: 3
            });
            geometry.rotateX(-Math.PI / 2);
            geometry.computeVertexNormals();
            const tile = new THREE.Mesh(geometry, material);
            tile.position.set((col - 1) * 0.327, 0.38 + ((index % 3) - 1) * 0.0015, (row - 1) * 0.327);
            tile.castShadow = true;
            tile.receiveShadow = true;
            group.add(tile);

            // A few tiny warm mineral flecks make the surface less synthetic.
            if (index === 1 || index === 4 || index === 6) {
              const fleckMat = new THREE.MeshStandardMaterial({ color: 0xc49b4e, roughness: 1 });
              for (let n = 0; n < 3; n++) {
                const fleck = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.002, 0.006), fleckMat);
                fleck.position.set(
                  tile.position.x - 0.07 + n * 0.045,
                  0.478,
                  tile.position.z + 0.055 - n * 0.018
                );
                group.add(fleck);
              }
            }
          }
        }

        group.position.set(0, 0, 0);
        scene.add(group);
        render();
        return group;
      }

      const palettes = {
        grass:{top:["#76ad45","#8fc65a","#65983d"],side:["#8b5a35","#a16a3e","#74472d"],edge:0xc1d99b},
        dirt:{top:["#9b6942","#ad794d","#805331"],side:["#8b5a35","#a16a3e","#74472d"],edge:0xc1d99b},
        stone:{top:["#aeb5b9","#c5c9c9","#929a9f"],side:["#858e94","#9da5a8","#747d83"],edge:0xdce2df},
        water:{top:["#63d7e8","#8ce9f2","#38b8d4"],side:["#168caf","#26abc8","#087b9f"],edge:0xb8faff}
      };
      const p=palettes[kind]||palettes.grass, water=kind==="water";
      let seed=({grass:17,dirt:29,stone:61,water:79})[kind]||17;
      const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
      const texture=face=>{
        const c=document.createElement("canvas");c.width=c.height=128;const x=c.getContext("2d"),colors=face==="top"?p.top:p.side;
        x.fillStyle=colors[0];x.fillRect(0,0,128,128);
        if(kind==="stone"){
          for(let yy=0;yy<128;yy+=8)for(let xx=0;xx<128;xx+=8)if(rnd()>.35){x.fillStyle=colors[Math.floor(rnd()*colors.length)];x.fillRect(xx+1,yy+1,6,6);}
          x.strokeStyle="rgba(48,55,59,.65)";x.lineWidth=2;
          const paths=face==="top"?[[18,15,30,28,24,43,40,54],[91,22,80,37,89,49,76,63],[48,87,59,98,52,113,67,122]]:[[16,17,30,29,22,43,39,55],[91,27,79,39,89,51,77,67]];
          paths.forEach(q=>{x.beginPath();x.moveTo(q[0],q[1]);for(let i=2;i<q.length;i+=2)x.lineTo(q[i],q[i+1]);x.stroke();});
        }else if(water){
          for(let i=0;i<40;i++){x.strokeStyle=i%2?"rgba(220,255,255,.55)":"rgba(5,103,145,.25)";x.lineWidth=1+rnd()*2;x.beginPath();x.ellipse(rnd()*128,rnd()*128,5+rnd()*15,2+rnd()*3,-.15,0,Math.PI*2);x.stroke();}
          if(face==="side"){x.fillStyle="rgba(195,250,255,.28)";x.fillRect(0,0,128,5);}
        }else{
          for(let i=0;i<360;i++){x.fillStyle=colors[Math.floor(rnd()*colors.length)];x.globalAlpha=.18+rnd()*.38;x.fillRect(rnd()*128,rnd()*128,2+rnd()*5,2+rnd()*4);}x.globalAlpha=1;
          if(kind==="grass"&&face==="side"){x.fillStyle="#548a35";x.fillRect(0,0,128,15);for(let xx=0;xx<128;xx+=5){x.fillStyle=rnd()>.5?"#6fae43":"#4f8c35";x.fillRect(xx,11,3,3+rnd()*8);}}
        }
        const t=new THREE.CanvasTexture(c);t.colorSpace=THREE.SRGBColorSpace;t.magFilter=THREE.LinearFilter;t.minFilter=THREE.LinearMipmapLinearFilter;t.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());return t;
      };
      const top=texture("top"),side=texture("side");
      const sideMat=new THREE.MeshStandardMaterial({map:side,roughness:water?.22:.92,metalness:water?.08:0,transparent:water,opacity:water?.78:1,depthWrite:!water,emissive:water?0x063b50:0,emissiveIntensity:water?.24:0});
      const topMat=new THREE.MeshStandardMaterial({map:top,roughness:water?.16:.9,metalness:water?.12:0,transparent:water,opacity:water?.84:1,depthWrite:!water,emissive:water?0x06465a:0,emissiveIntensity:water?.28:0});
      const group=new THREE.Group();group.name="voxel-block-"+kind;
      const cube=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),[sideMat,sideMat,topMat,sideMat,sideMat,sideMat]);cube.castShadow=true;cube.receiveShadow=true;group.add(cube);
      const outline=new THREE.LineBasicMaterial({color:p.edge,transparent:true,opacity:water?.42:.3});
      group.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002,1.002,1.002)),outline));
      if(kind==="grass"){
        const blades=new THREE.MeshStandardMaterial({color:0x69a83e,roughness:1,side:THREE.DoubleSide});
        for(let i=0;i<5;i++){const blade=new THREE.Mesh(new THREE.PlaneGeometry(.055,.13+(i%2)*.035),blades);blade.position.set(-.28+i*.12,.565+(i%2)*.015,-.12+(i%3)*.1);blade.rotation.y=(i%2)*Math.PI/2;blade.rotation.z=(i-2)*.13;group.add(blade);}
      }
      group.position.set(0,0,0);scene.add(group);render();return group;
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

  window.dispatchEvent(new CustomEvent("world-runtime-ready"));
  resize();
  startLoop();
})();
