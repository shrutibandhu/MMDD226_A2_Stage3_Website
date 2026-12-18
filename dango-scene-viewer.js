import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

class DangoSceneViewer extends HTMLElement {
  static get observedAttributes() {
    return ["src", "camera-orbit", "exposure", "shadow-intensity"];
  }

  constructor() {
    super();
    this.loadToken = 0;
    this.frameId = 0;
    this.interactionTimer = 0;
    this.userInteracting = false;
    this.modelRoot = null;
    this.effects = [];
    this.flavorHotspots = [];
    this.pointerDownPosition = null;
    this.hoveredObject = null;
    this.cameraTarget = new THREE.Vector3(0, 0.9, 0);
    this.defaultRadius = 3.6;
  }

  connectedCallback() {
    if (this.initialized) return;
    this.initialized = true;
    this.setAttribute("role", "img");
    this.setAttribute(
      "aria-label",
      `${this.getAttribute("alt") || "Dango"} — interactive 3D view. Drag to rotate, scroll to zoom, and hover or tap dango pieces to identify their flavour.`
    );
    this.tabIndex = 0;

    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.tabIndex = -1;
    this.append(this.canvas);
    this.progress = this.querySelector(".scene-progress");

    try {
      this.initializeScene();
    } catch (error) {
      this.fail(error);
      return;
    }

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this);
    this.visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        this.inViewport = entry.isIntersecting;
        if (this.inViewport && !this.frameId) {
          this.frameId = requestAnimationFrame(() => this.renderFrame());
        }
      },
      { rootMargin: "200px 0px" }
    );
    this.visibilityObserver.observe(this);
    this.addEventListener("pointermove", (event) => this.moveInteractionLight(event));
    this.addEventListener("pointerdown", (event) => {
      this.pointerDownPosition = { x: event.clientX, y: event.clientY };
      this.beginInteraction();
    });
    this.addEventListener("pointerup", (event) => {
      this.endInteractionSoon();
      this.selectAfterTap(event);
    });
    this.addEventListener("pointercancel", () => {
      this.pointerDownPosition = null;
      this.endInteractionSoon();
    });
    this.addEventListener("pointerleave", () => this.clearSurfaceHover());
    this.addEventListener("dblclick", (event) => this.toggleAutoRotate(event));
    this.addEventListener("keydown", (event) => this.onKeyDown(event));

    this.resize();
    this.loadModel(this.getAttribute("src"));
    this.applyOrbit(this.getAttribute("camera-orbit"), false);
    this.renderFrame();
  }

  attributeChangedCallback(name, previous, current) {
    if (!this.isConnected || previous === current) return;

    if (name === "src") this.loadModel(current);
    if (name === "camera-orbit") this.applyOrbit(current, true);
    if (name === "exposure" && this.renderer) {
      this.renderer.toneMappingExposure = Number(current) || 1;
    }
    if (name === "shadow-intensity" && this.shadowMaterial) {
      this.shadowMaterial.opacity = Math.min(0.35, (Number(current) || 1) * 0.16);
    }
  }

  initializeScene() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(34, 1, 0.05, 100);
    this.camera.position.set(0, 1.5, this.defaultRadius);

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: true,
      powerPreference: "high-performance"
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = Number(this.getAttribute("exposure")) || 1;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const environmentGenerator = new THREE.PMREMGenerator(this.renderer);
    this.environmentTarget = environmentGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = this.environmentTarget.texture;
    environmentGenerator.dispose();

    this.scene.add(new THREE.HemisphereLight(0xfff3f6, 0x624652, 1.65));
    this.scene.add(new THREE.AmbientLight(0xfff8fb, 0.55));

    this.keyLight = new THREE.DirectionalLight(0xfff0dc, 3.2);
    this.keyLight.position.set(3.5, 4.5, 4);
    this.keyLight.castShadow = true;
    this.keyLight.shadow.mapSize.set(1024, 1024);
    this.keyLight.shadow.camera.left = -3;
    this.keyLight.shadow.camera.right = 3;
    this.keyLight.shadow.camera.top = 3;
    this.keyLight.shadow.camera.bottom = -3;
    this.keyLight.shadow.bias = -0.0004;
    this.scene.add(this.keyLight);
    this.scene.add(this.keyLight.target);

    const fillLight = new THREE.DirectionalLight(0xff8fbd, 1.7);
    fillLight.position.set(-4, 2, 2);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffd58f, 2.4);
    rimLight.position.set(0, 3.5, -4);
    this.scene.add(rimLight);

    this.interactionLight = new THREE.DirectionalLight(0xffd9ec, 1.1);
    this.interactionLight.position.set(1, 3, 3);
    this.scene.add(this.interactionLight);

    this.hoverLight = new THREE.PointLight(0xffb7d5, 1.8, 1.5, 2);
    this.hoverLight.visible = false;
    this.scene.add(this.hoverLight);
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.sparkleTexture = this.createSparkleTexture();

    this.shadowMaterial = new THREE.ShadowMaterial({
      color: 0x76505d,
      opacity: Math.min(0.35, (Number(this.getAttribute("shadow-intensity")) || 1) * 0.16)
    });
    this.shadowPlane = new THREE.Mesh(new THREE.PlaneGeometry(200, 200), this.shadowMaterial);
    this.shadowPlane.rotation.x = -Math.PI / 2;
    this.shadowPlane.position.y = -0.025;
    this.shadowPlane.receiveShadow = true;
    this.scene.add(this.shadowPlane);

    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.4;
    this.controls.maxDistance = 8;
    this.controls.autoRotate = this.hasAttribute("auto-rotate");
    this.controls.autoRotateSpeed = 0.75;
    this.controls.target.copy(this.cameraTarget);
    this.controls.listenToKeyEvents(this);
    this.controls.addEventListener("start", () => this.beginInteraction());
    this.controls.addEventListener("end", () => this.endInteractionSoon());
    this.controls.addEventListener("change", () => {
      if (this.userInteracting) {
        this.dispatchEvent(
          new CustomEvent("camera-change", {
            bubbles: true,
            detail: { source: "user-interaction" }
          })
        );
      }
    });

    this.loader = new GLTFLoader();
  }

  resize() {
    if (!this.renderer) return;
    const width = this.clientWidth;
    const height = this.clientHeight;
    if (!width || !height) return;

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  loadModel(source) {
    if (!source || !this.loader) return;
    const token = ++this.loadToken;
    this.clearSurfaceHover();
    this.setProgress("Loading the 3D model…");

    this.loader.load(
      source,
      (gltf) => {
        if (token !== this.loadToken) {
          this.disposeObject(gltf.scene);
          return;
        }

        if (this.modelRoot) {
          this.scene.remove(this.modelRoot);
          this.disposeObject(this.modelRoot);
        }
        this.disposeFlavorHotspots();

        this.modelRoot = gltf.scene;
        this.currentSource = source;
        this.prepareFlavorSampler();
        this.modelRoot.traverse((object) => {
          if (!object.isMesh) return;
          object.castShadow = true;
          object.receiveShadow = true;
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((material) => {
            if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
          });
        });

        const bounds = new THREE.Box3().setFromObject(this.modelRoot);
        const dimensions = bounds.getSize(new THREE.Vector3());
        const maxDimension = Math.max(dimensions.x, dimensions.y, dimensions.z);
        if (!Number.isFinite(maxDimension) || maxDimension === 0) {
          this.fail(new Error("The 3D model has no measurable geometry."));
          return;
        }

        const center = bounds.getCenter(new THREE.Vector3());
        this.modelRoot.position.sub(center);
        this.modelRoot.scale.setScalar(2.2 / maxDimension);
        this.modelRoot.updateMatrixWorld(true);

        const fittedBounds = new THREE.Box3().setFromObject(this.modelRoot);
        const fittedSize = fittedBounds.getSize(new THREE.Vector3());
        this.modelRoot.position.y -= fittedBounds.min.y;
        this.modelRoot.updateMatrixWorld(true);
        const focusHeight = source.toLowerCase().includes("dango_shop.glb") ? 0.72 : 0.45;
        this.cameraTarget.set(0, fittedSize.y * focusHeight, 0);
        this.scene.add(this.modelRoot);
        this.keyLight.target.position.copy(this.cameraTarget);
        this.controls.target.copy(this.cameraTarget);
        this.applyOrbit(this.getAttribute("camera-orbit"), false);
        this.camera.updateMatrixWorld(true);
        this.createFlavorHotspots();
        this.setProgress("");
        this.dispatchEvent(
          new CustomEvent("load", {
            bubbles: true,
            detail: { source }
          })
        );
      },
      (event) => {
        if (token !== this.loadToken || !event.total) return;
        this.setProgress(`Loading the 3D model… ${Math.round((event.loaded / event.total) * 100)}%`);
      },
      (error) => {
        if (token === this.loadToken) this.fail(error);
      }
    );
  }

  applyOrbit(value, animate) {
    if (!value || !this.camera || !this.controls) return;
    const [thetaText, phiText, radiusText] = value.trim().split(/\s+/);
    const theta = (Number.parseFloat(thetaText) * Math.PI) / 180;
    const phi = (Number.parseFloat(phiText) * Math.PI) / 180;
    const radius = this.defaultRadius * (Number.parseFloat(radiusText) / 100);
    if (![theta, phi, radius].every(Number.isFinite) || radius <= 0) return;

    const spherical = new THREE.Spherical(
      radius,
      THREE.MathUtils.clamp(phi, 0.12, Math.PI - 0.12),
      theta
    );
    const targetPosition = this.cameraTarget
      .clone()
      .add(new THREE.Vector3().setFromSpherical(spherical));

    if (!animate) {
      this.camera.position.copy(targetPosition);
      this.controls.target.copy(this.cameraTarget);
      this.controls.update();
      return;
    }

    const startPosition = this.camera.position.clone();
    const startTarget = this.controls.target.clone();
    const startTime = performance.now();
    const duration = 850;
    this.controls.autoRotate = false;

    const moveCamera = (now) => {
      if (!this.isConnected) return;
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - (1 - progress) ** 3;
      this.camera.position.lerpVectors(startPosition, targetPosition, eased);
      this.controls.target.lerpVectors(startTarget, this.cameraTarget, eased);
      this.controls.update();
      if (progress < 1) {
        this.orbitFrame = requestAnimationFrame(moveCamera);
      } else {
        this.controls.autoRotate = this.hasAttribute("auto-rotate");
      }
    };

    cancelAnimationFrame(this.orbitFrame);
    this.orbitFrame = requestAnimationFrame(moveCamera);
  }

  moveInteractionLight(event) {
    if (!this.interactionLight) return;
    const bounds = this.getBoundingClientRect();
    const horizontal = (event.clientX - bounds.left) / Math.max(bounds.width, 1);
    const vertical = (event.clientY - bounds.top) / Math.max(bounds.height, 1);
    this.interactionLight.position.set((horizontal - 0.5) * 7, 2 + (1 - vertical) * 4, 3);
    if (this.userInteracting) this.interactionLight.intensity = 3.1;
    this.updateSurfaceHover(event.clientX, event.clientY);
  }

  raycastSurface(clientX, clientY) {
    if (!this.modelRoot || !this.camera || !this.canvas) return null;
    const bounds = this.canvas.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return null;

    this.pointer.set(
      ((clientX - bounds.left) / bounds.width) * 2 - 1,
      -((clientY - bounds.top) / bounds.height) * 2 + 1
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    return this.raycaster.intersectObject(this.modelRoot, true)[0] || null;
  }

  modelFileName() {
    return (this.currentSource || "")
      .split(/[\\/]/)
      .pop()
      .split("?")[0]
      .toLowerCase();
  }

  surfaceLabel(object) {
    const model = this.modelFileName();
    if (model === "dangos.glb") return "the dango tray";
    if (model === "dango_shop.glb" || model === "dango_on_shop_counter.glb") {
      return "the shop's dango counter";
    }
    return object.name.replace(/[_-]+/g, " ") || "the dango";
  }

  prepareFlavorSampler() {
    this.flavorSampler = null;
    if (this.modelFileName() !== "dangos.glb") return;

    let textureImage = null;
    this.modelRoot.traverse((object) => {
      if (!object.isMesh || textureImage) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      textureImage = materials.find((material) => material.map?.image)?.map.image || null;
    });
    if (!textureImage) return;

    const canvas = document.createElement("canvas");
    canvas.width = textureImage.width;
    canvas.height = textureImage.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.drawImage(textureImage, 0, 0, canvas.width, canvas.height);
    this.flavorSampler = { context, width: canvas.width, height: canvas.height };
  }

  flavorAt(intersection) {
    const hotspotFlavor = this.flavorAtHotspot(intersection.point);
    if (hotspotFlavor) return hotspotFlavor;
    if (!this.flavorSampler || !intersection.uv) return null;
    if (intersection.point.y < 0.32 && this.surfaceNormal(intersection).y > 0.9) return null;

    const { context, width, height } = this.flavorSampler;
    const x = Math.min(width - 1, Math.max(0, Math.floor(intersection.uv.x * width)));
    const y = Math.min(height - 1, Math.max(0, Math.floor((1 - intersection.uv.y) * height)));
    const [red, green, blue] = context.getImageData(x, y, 1, 1).data;

    if (green > red * 1.08 && green > blue * 0.96) {
      return { name: "Matcha", note: "green tea · gentle and earthy", color: 0x86a96b };
    }
    if (red > green * 1.12 && red > blue * 1.06) {
      return { name: "Sakura", note: "cherry blossom · soft and floral", color: 0xe85d88 };
    }
    if (red > 160 && green > 145 && blue > 130 && red - green < 65 && green - blue < 75) {
      return { name: "Shiro", note: "plain rice · delicate and mellow", color: 0xe6cba3 };
    }
    return null;
  }

  createFlavorHotspots() {
    if (this.modelFileName() !== "dangos.glb") return;

    this.disposeFlavorHotspots();
    const flavorNames = ["Sakura", "Matcha", "Shiro"];
    const candidates = new Map(flavorNames.map((name) => [name, []]));
    const bounds = this.canvas.getBoundingClientRect();
    for (let vertical = 0.18; vertical <= 0.82; vertical += 0.025) {
      for (let horizontal = 0.18; horizontal <= 0.82; horizontal += 0.025) {
        const intersection = this.raycastSurface(
          bounds.left + bounds.width * horizontal,
          bounds.top + bounds.height * vertical
        );
        if (!intersection || intersection.point.y < 0.5) continue;
        const flavor = this.flavorAt(intersection);
        if (!flavor || !candidates.has(flavor.name)) continue;
        candidates.get(flavor.name).push({
          point: intersection.point.clone(),
          normal: this.surfaceNormal(intersection),
          flavor
        });
      }
    }

    const selected = [];
    flavorNames.forEach((name) => {
      const options = candidates.get(name);
      if (!options.length) return;
      const candidate = options.reduce((best, option) => {
        if (!best) return option;
        const optionDistance = Math.min(
          ...selected.map((spot) => option.point.distanceTo(spot.point))
        );
        const bestDistance = Math.min(...selected.map((spot) => best.point.distanceTo(spot.point)));
        return optionDistance > bestDistance ? option : best;
      }, null);
      selected.push({
        ...candidate.flavor,
        point: candidate.point,
        normal: candidate.normal
      });
    });

    selected.forEach((flavor) => {
      const marker = new THREE.Mesh(
        new THREE.RingGeometry(0.065, 0.09, 32),
        new THREE.MeshBasicMaterial({
          color: flavor.color,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          depthWrite: false
        })
      );
      marker.position
        .copy(flavor.point)
        .addScaledVector(flavor.normal, 0.025);
      marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), flavor.normal);
      marker.renderOrder = 5;
      this.scene.add(marker);
      this.flavorHotspots.push({ ...flavor, marker });
    });
  }

  flavorAtHotspot(point) {
    let closest = null;
    let closestDistance = 0.3;
    this.flavorHotspots.forEach((hotspot) => {
      const distance = point.distanceTo(hotspot.marker.position);
      if (distance < closestDistance) {
        closest = hotspot;
        closestDistance = distance;
      }
    });
    if (!closest) return null;
    return { name: closest.name, note: closest.note, color: closest.color };
  }

  disposeFlavorHotspots() {
    this.flavorHotspots.forEach(({ marker }) => {
      this.scene.remove(marker);
      marker.geometry.dispose();
      marker.material.dispose();
    });
    this.flavorHotspots = [];
  }

  surfaceNormal(intersection) {
    if (!intersection.face) return new THREE.Vector3(0, 1, 0);
    return intersection.face.normal
      .clone()
      .applyMatrix3(new THREE.Matrix3().getNormalMatrix(intersection.object.matrixWorld))
      .normalize();
  }

  updateSurfaceHover(clientX, clientY) {
    const intersection = this.raycastSurface(clientX, clientY);
    if (!intersection) {
      this.clearSurfaceHover();
      return;
    }

    this.hoverLight.position.copy(intersection.point);
    this.hoverLight.visible = true;

    const flavor = this.flavorAt(intersection);
    const label = flavor ? flavor.name : this.surfaceLabel(intersection.object);
    this.dataset.hotspotActive = String(Boolean(flavor));
    if (this.hoveredObject === label) return;

    this.hoveredObject = label;
    this.dispatchEvent(
      new CustomEvent("surface-hover", {
        bubbles: true,
        detail: { label: this.surfaceLabel(intersection.object), flavor }
      })
    );
  }

  clearSurfaceHover() {
    if (this.hoverLight) this.hoverLight.visible = false;
    delete this.dataset.hotspotActive;
    if (!this.hoveredObject) return;
    this.hoveredObject = null;
    this.dispatchEvent(new CustomEvent("surface-leave", { bubbles: true }));
  }

  selectAfterTap(event) {
    const down = this.pointerDownPosition;
    this.pointerDownPosition = null;
    if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) return;

    const intersection = this.raycastSurface(event.clientX, event.clientY);
    if (!intersection) return;

    this.createSurfaceEffect(intersection);
    const flavor = this.flavorAt(intersection);
    this.dispatchEvent(
      new CustomEvent("surface-select", {
        bubbles: true,
        detail: { label: this.surfaceLabel(intersection.object), flavor }
      })
    );
  }

  createSparkleTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not create the model sparkle texture.");

    const gradient = context.createRadialGradient(32, 32, 1, 32, 32, 30);
    gradient.addColorStop(0, "rgba(255,255,255,1)");
    gradient.addColorStop(0.25, "rgba(255,244,215,0.9)");
    gradient.addColorStop(1, "rgba(255,185,217,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
    context.fillStyle = "#fffdf7";
    context.beginPath();
    context.moveTo(32, 4);
    context.lineTo(37, 27);
    context.lineTo(60, 32);
    context.lineTo(37, 37);
    context.lineTo(32, 60);
    context.lineTo(27, 37);
    context.lineTo(4, 32);
    context.lineTo(27, 27);
    context.closePath();
    context.fill();

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  createSurfaceEffect(intersection) {
    const normal = this.surfaceNormal(intersection);
    const group = new THREE.Group();
    group.position.copy(intersection.point).addScaledVector(normal, 0.012);
    group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal);
    this.scene.add(group);

    const ringMaterial = new THREE.MeshBasicMaterial({
      color: 0xffe6a8,
      transparent: true,
      opacity: 0.95,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.045, 0.065, 32), ringMaterial);
    group.add(ring);

    const sparks = [];
    for (let index = 0; index < 8; index += 1) {
      const angle = (Math.PI * 2 * index) / 8;
      const material = new THREE.SpriteMaterial({
        map: this.sparkleTexture,
        color: index % 2 === 0 ? 0xffe9ad : 0xff9ec6,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const sprite = new THREE.Sprite(material);
      const origin = new THREE.Vector3(Math.cos(angle) * 0.06, Math.sin(angle) * 0.06, 0.03);
      const velocity = new THREE.Vector3(
        Math.cos(angle) * (0.18 + (index % 3) * 0.04),
        Math.sin(angle) * (0.18 + (index % 3) * 0.04),
        0.05 + (index % 2) * 0.04
      );
      sprite.position.copy(origin);
      sprite.scale.setScalar(0.14);
      group.add(sprite);
      sparks.push({ sprite, origin, velocity, material });
    }

    const light = new THREE.PointLight(0xffd68c, 2.8, 1.8, 2);
    light.position.copy(group.position);
    this.scene.add(light);
    this.effects.push({ group, ring, ringMaterial, sparks, light, startedAt: performance.now() });
  }

  updateSurfaceEffects(now) {
    this.effects = this.effects.filter((effect) => {
      const progress = Math.min(1, (now - effect.startedAt) / 900);
      if (progress >= 1) {
        this.scene.remove(effect.group, effect.light);
        effect.ring.geometry.dispose();
        effect.ringMaterial.dispose();
        effect.sparks.forEach((spark) => spark.material.dispose());
        return false;
      }

      effect.ring.scale.setScalar(0.5 + progress * 4.5);
      effect.ringMaterial.opacity = 0.95 * (1 - progress);
      effect.light.intensity = 2.8 * (1 - progress);
      effect.sparks.forEach((spark) => {
        spark.sprite.position.copy(spark.origin).addScaledVector(spark.velocity, progress);
        spark.sprite.material.opacity = 1 - progress;
        spark.sprite.scale.setScalar(0.14 * (1 - progress * 0.65));
      });
      return true;
    });
  }

  toggleAutoRotate(event) {
    event?.preventDefault();
    this.controls.autoRotate = !this.controls.autoRotate;
    this.dispatchEvent(
      new CustomEvent("auto-rotate-change", {
        bubbles: true,
        detail: { enabled: this.controls.autoRotate }
      })
    );
  }

  beginInteraction() {
    this.userInteracting = true;
    this.interactionLight.intensity = 3.1;
    window.clearTimeout(this.interactionTimer);
  }

  endInteractionSoon() {
    window.clearTimeout(this.interactionTimer);
    this.interactionTimer = window.setTimeout(() => {
      this.userInteracting = false;
      this.interactionLight.intensity = 1.1;
    }, 500);
  }

  onKeyDown(event) {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    this.beginInteraction();
    this.endInteractionSoon();
    if (!this.modelRoot) return;

    const intersection = this.raycastSurface(
      this.canvas.getBoundingClientRect().left + this.canvas.clientWidth / 2,
      this.canvas.getBoundingClientRect().top + this.canvas.clientHeight / 2
    );
    if (!intersection) return;

    this.createSurfaceEffect(intersection);
    this.dispatchEvent(
      new CustomEvent("surface-select", {
        bubbles: true,
        detail: {
          label: this.surfaceLabel(intersection.object),
          flavor: this.flavorAt(intersection)
        }
      })
    );
  }

  setProgress(message) {
    if (!this.progress) return;
    this.progress.textContent = message;
    this.progress.hidden = !message;
  }

  fail(error) {
    this.setProgress("The 3D model could not load. Check your connection and try again.");
    this.dispatchEvent(new CustomEvent("error", { bubbles: true, detail: error }));
  }

  disposeObject(object) {
    object.traverse((child) => {
      if (!child.isMesh) return;
      child.geometry.dispose();
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((material) => {
        Object.values(material).forEach((value) => {
          if (value && value.isTexture) value.dispose();
        });
        material.dispose();
      });
    });
  }

  renderFrame() {
    if (!this.isConnected) return;
    if (!this.inViewport) {
      this.frameId = 0;
      return;
    }
    this.frameId = requestAnimationFrame(() => this.renderFrame());
    this.controls.update();
    this.updateSurfaceEffects(performance.now());
    this.flavorHotspots.forEach(({ marker }, index) => {
      marker.scale.setScalar(1 + Math.sin(performance.now() / 360 + index) * 0.08);
    });
    this.renderer.render(this.scene, this.camera);
  }

  disconnectedCallback() {
    cancelAnimationFrame(this.frameId);
    cancelAnimationFrame(this.orbitFrame);
    window.clearTimeout(this.interactionTimer);
    this.resizeObserver?.disconnect();
    this.visibilityObserver?.disconnect();
    this.controls?.dispose();
    if (this.modelRoot) this.disposeObject(this.modelRoot);
    this.disposeFlavorHotspots();
    this.effects.forEach((effect) => {
      this.scene.remove(effect.group, effect.light);
      effect.ring.geometry.dispose();
      effect.ringMaterial.dispose();
      effect.sparks.forEach((spark) => spark.material.dispose());
    });
    this.sparkleTexture?.dispose();
    this.shadowPlane?.geometry.dispose();
    this.shadowMaterial?.dispose();
    this.environmentTarget?.dispose();
    this.renderer?.dispose();
  }
}

customElements.define("dango-scene-viewer", DangoSceneViewer);
