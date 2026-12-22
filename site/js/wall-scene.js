import * as THREE from "../vendor/three/three.module.min.js";
import { gsap } from "../vendor/gsap/index.js";
import { ScrollTrigger } from "../vendor/gsap/ScrollTrigger.js";
import Lenis from "../vendor/lenis.mjs";
import { bakery, store } from "./app-instance.js";
import { MENU } from "./bakery-data.js";
import { CONTOURS } from "../assets/contours.js";

gsap.registerPlugin(ScrollTrigger);

const FEATURED_IDS = ["butter-croissant", "blueberry-muffin", "chocolate-brownie", "sourdough-loaf", "flat-white"];
const ASSET_STEMS = {
  "butter-croissant": "butter-croissant",
  "blueberry-muffin": "blueberry-muffin",
  "chocolate-brownie": "chocolate-brownie",
  "sourdough-loaf": "sourdough",
  "flat-white": "flat-white",
};
const PRODUCTS = FEATURED_IDS.map((id, index) => ({ ...MENU.find((item) => item.id === id), index, stem: ASSET_STEMS[id] }));
const WALL_WIDTH = 16;
const WALL_HEIGHT = 9;
const WALL_EDGE_EXTENSION = 4;
const money = (cents) => `$${(cents / 100).toFixed(2)}`;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const wall = document.querySelector(".wall-scene");
const canvas = document.querySelector("#wall-canvas");
const hotspots = document.querySelector("#wall-hotspots");
const loader = document.querySelector("#wall-loader");
const card = document.querySelector("#product-card");
const cardAdd = card.querySelector(".product-add");
const posterProducts = document.querySelector(".poster-products");

let selected = null;
let renderer;
let camera;
let scene;
let cameraLookAt = new THREE.Vector3(0, -0.15, 0);
let cameraTween = null;
let cameraTransitioning = false;
let wordmarkMesh;
let fallbackActive = false;
let wallTarget = new THREE.Vector2(0, -0.15);
let pointerTarget = new THREE.Vector2(0, 0);
let panDrag = null;
const productObjects = [];
const hitElements = new Map();

function makeControls() {
  for (const item of PRODUCTS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "wall-hit";
    button.dataset.productId = item.id;
    button.setAttribute("aria-label", `${item.name}, ${money(item.priceCents)}. Open details`);
    button.innerHTML = `<img class="wall-fallback-product" src="assets/${item.stem}.webp" alt="" aria-hidden="true"><span class="wall-bag-pill" hidden>In your bag</span>`;
    button.addEventListener("click", () => openProduct(item.id));
    button.addEventListener("focus", () => setHover(item.id, true));
    button.addEventListener("blur", () => setHover(item.id, false));
    button.addEventListener("pointerenter", () => setHover(item.id, true));
    button.addEventListener("pointerleave", () => setHover(item.id, false));
    hotspots.append(button);
    hitElements.set(item.id, button);

    const poster = button.querySelector("img").cloneNode();
    poster.className = "poster-product";
    posterProducts.append(poster);
  }
}

function formatFacts(item) {
  document.querySelector("#product-title").textContent = item.name;
  document.querySelector("#product-description").textContent = item.description;
  document.querySelector("#product-dietary").textContent = item.dietary.join(", ");
  document.querySelector("#product-allergens").textContent = item.allergens.length ? item.allergens.join(", ") : "None listed";
  document.querySelector("#product-price").textContent = money(item.priceCents);
  card.dataset.productId = item.id;
  updateCartUI();
}

function updateCartUI() {
  const state = store.getState();
  for (const item of PRODUCTS) {
    const quantity = state.cart.find((line) => line.id === item.id)?.quantity ?? 0;
    const pill = hitElements.get(item.id)?.querySelector(".wall-bag-pill");
    if (pill) {
      pill.hidden = quantity < 1;
      pill.textContent = quantity > 0 ? `In your bag · ${quantity}` : "In your bag";
    }
  }
  if (selected) {
    const inBag = state.cart.some((line) => line.id === selected.id && line.quantity > 0);
    cardAdd.textContent = inBag ? "✓ In your bag" : "Add to bag";
    cardAdd.classList.toggle("is-in-bag", inBag);
  }
}

function openProduct(id) {
  const item = PRODUCTS.find((product) => product.id === id);
  if (!item) return;
  if (selected?.id === id) return;
  const previous = selected;
  if (previous) {
    const oldObject = productObjects.find((entry) => entry.item.id === previous.id);
    if (oldObject) {
      gsap.to(oldObject.group.position, { z: 0.2, duration: reducedMotion ? 0 : 0.55, ease: "power2.out" });
      gsap.to(oldObject.group.rotation, { y: 0, duration: reducedMotion ? 0 : 0.55, ease: "power2.out" });
    }
  }
  selected = item;
  formatFacts(item);
  card.hidden = false;
  card.classList.add("is-visible");
  document.body.classList.add("product-open");
  gsap.killTweensOf(card);
  if (!reducedMotion) gsap.fromTo(card, { autoAlpha: 0, scale: 0.94 }, { autoAlpha: 1, scale: 1, duration: 0.75, delay: 0.75, ease: "power2.out" });
  else gsap.set(card, { autoAlpha: 1, scale: 1 });
  if (renderer && camera) {
    const object = productObjects.find((entry) => entry.item.id === id);
    if (object) {
      gsap.to(object.group.position, { z: 2.15, duration: reducedMotion ? 0 : 1.3, ease: "expo.inOut" });
      gsap.to(object.group.rotation, { y: -0.2, duration: reducedMotion ? 0 : 1.3, ease: "expo.inOut" });
      productObjects.forEach((entry) => gsap.to(entry.face.color, {
        r: entry.item.id === id ? 1 : 0.82,
        g: entry.item.id === id ? 1 : 0.8,
        b: entry.item.id === id ? 1 : 0.79,
        duration: reducedMotion ? 0 : 0.5,
      }));
      const narrow = viewSize().width <= 700 || viewSize().width / viewSize().height < 0.82;
      const focusX = object.group.position.x;
      const focusY = object.group.position.y;
      const cameraOffset = narrow ? { x: -1.7, y: 0.5, z: 13.6 } : { x: -3.6, y: 0.55, z: 10.2 };
      const lookAt = narrow
        ? { x: focusX + 0.2, y: focusY - 1.15, z: 2.15 * 0.6 }
        : { x: focusX + 1.75, y: focusY + 0.2, z: 2.15 * 0.55 };
      if (!narrow) {
        const halfViewWidth = cameraOffset.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
        const maxLookX = Math.max(0, WALL_WIDTH / 2 + WALL_EDGE_EXTENSION - halfViewWidth - 0.25);
        lookAt.x = THREE.MathUtils.clamp(lookAt.x, -maxLookX, maxLookX);
      }
      animateCameraTo({
        x: lookAt.x + cameraOffset.x,
        y: lookAt.y + cameraOffset.y,
        z: cameraOffset.z,
        lookX: lookAt.x,
        lookY: lookAt.y,
        lookZ: lookAt.z,
      }, reducedMotion ? 0 : 1.35);
    }
  }
  cardCloseFocus();
  updateHitTargets();
}

function cardCloseFocus() {
  requestAnimationFrame(() => card.querySelector("[data-wall-action='close']")?.focus({ preventScroll: true }));
}

function closeProduct() {
  if (!selected) return;
  const previous = selected;
  selected = null;
  card.classList.remove("is-visible");
  document.body.classList.remove("product-open");
  if (reducedMotion) {
    card.hidden = true;
    gsap.set(card, { clearProps: "all" });
  } else {
    gsap.to(card, { autoAlpha: 0, scale: 0.96, duration: 0.28, onComplete: () => { card.hidden = true; gsap.set(card, { clearProps: "all" }); } });
  }
  const active = productObjects.find((entry) => entry.item.id === previous.id);
  if (active) {
    gsap.to(active.group.position, { z: 0.2, duration: reducedMotion ? 0 : 1.1, ease: "expo.inOut" });
    gsap.to(active.group.rotation, { y: 0, duration: reducedMotion ? 0 : 1.1, ease: "expo.inOut" });
  }
  productObjects.forEach((entry) => gsap.to(entry.face.color, { r: 1, g: 1, b: 1, duration: reducedMotion ? 0 : 0.35 }));
  if (camera) animateCameraTo({
    x: wallTarget.x,
    y: wallTarget.y,
    z: baseCameraDistance(),
    lookX: wallTarget.x,
    lookY: wallTarget.y,
    lookZ: 0,
  }, reducedMotion ? 0 : 1.1);
  hitElements.get(previous.id)?.focus({ preventScroll: true });
  updateHitTargets();
}

function setHover(id, active) {
  if (!renderer || selected) return;
  const object = productObjects.find((entry) => entry.item.id === id);
  if (!object) return;
  gsap.to(object.group.position, { z: active ? 0.62 : 0.2, duration: reducedMotion ? 0 : 0.55, ease: "power3.out" });
}

function baseCameraDistance() {
  const { width, height } = viewSize();
  const aspect = width / height;
  const half = Math.tan(THREE.MathUtils.degToRad(14));
  if (aspect < 0.8) return 7.4 / (2 * half);
  return Math.min(9 / (2 * half), 16 / (2 * half * aspect)) * 0.93;
}

function viewSize() {
  return { width: wall.clientWidth || window.innerWidth, height: wall.clientHeight || window.innerHeight };
}

function animateCameraTo(destination, duration) {
  cameraTween?.kill();
  const target = {
    x: camera.position.x,
    y: camera.position.y,
    z: camera.position.z,
    lookX: cameraLookAt.x,
    lookY: cameraLookAt.y,
    lookZ: cameraLookAt.z,
  };
  cameraTransitioning = duration > 0;
  cameraTween = gsap.to(target, {
    ...destination,
    duration,
    ease: "expo.inOut",
    onUpdate: () => {
      camera.position.set(target.x, target.y, target.z);
      cameraLookAt.set(target.lookX, target.lookY, target.lookZ);
      camera.lookAt(cameraLookAt);
    },
    onComplete: () => {
      cameraTransitioning = false;
      cameraTween = null;
    },
  });
}

function drawBrand() {
  const label = document.createElement("canvas");
  label.width = 2048;
  label.height = 256;
  const context = label.getContext("2d");
  context.clearRect(0, 0, label.width, label.height);
  context.fillStyle = "#5d4638";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = '500 132px Georgia, "Times New Roman", serif';
  context.fillText("LUMEN LANE", label.width / 2, label.height / 2 + 4);
  const texture = new THREE.CanvasTexture(label);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  document.fonts.load('500 132px Georgia, "Times New Roman", serif').then(() => {
    context.clearRect(0, 0, label.width, label.height);
    context.font = '500 132px Georgia, "Times New Roman", serif';
    context.fillStyle = "#5d4638";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("LUMEN LANE", label.width / 2, label.height / 2 + 4);
    texture.needsUpdate = true;
  });
  return texture;
}

function extendWallEdges(texture) {
  const image = texture.image;
  const padding = Math.ceil(image.width * WALL_EDGE_EXTENSION / WALL_WIDTH);
  const canvas = document.createElement("canvas");
  canvas.width = image.width + padding * 2;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  context.fillStyle = "#efe6e2";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, padding, 0);
  // Blend only the plain wall margins into the plaster continuation. This
  // avoids carrying edge pixels into the wider camera view as stripes.
  const blendWidth = Math.min(Math.ceil(image.width * 0.055), padding);
  const leftBlend = context.createLinearGradient(padding, 0, padding + blendWidth, 0);
  leftBlend.addColorStop(0, "#efe6e2");
  leftBlend.addColorStop(1, "rgba(239, 230, 226, 0)");
  context.fillStyle = leftBlend;
  context.fillRect(padding, 0, blendWidth, canvas.height);

  const rightStart = padding + image.width - blendWidth;
  const rightBlend = context.createLinearGradient(rightStart, 0, padding + image.width, 0);
  rightBlend.addColorStop(0, "rgba(239, 230, 226, 0)");
  rightBlend.addColorStop(1, "#efe6e2");
  context.fillStyle = rightBlend;
  context.fillRect(rightStart, 0, blendWidth, canvas.height);

  const extended = new THREE.CanvasTexture(canvas);
  extended.colorSpace = texture.colorSpace;
  extended.minFilter = THREE.LinearMipmapLinearFilter;
  extended.magFilter = texture.magFilter;
  extended.generateMipmaps = true;
  extended.needsUpdate = true;
  return extended;
}

function betweenPoints(a, b, radius, material) {
  const delta = new THREE.Vector3().subVectors(b, a);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 1, 16), material);
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize());
  mesh.scale.y = delta.length();
  mesh.castShadow = true;
  return mesh;
}

function createArm(group, item, edgeMaterial) {
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.15, 0.05, 32), edgeMaterial);
  plate.rotation.x = Math.PI / 2;
  plate.position.set(0, 0, -0.04);
  plate.castShadow = true;
  group.add(plate);
  const rod = betweenPoints(new THREE.Vector3(0, 0, 0.02), new THREE.Vector3(0, 0, 0.22), 0.032, edgeMaterial);
  group.add(rod);
  const yoke = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.024, 8, 28, Math.PI), edgeMaterial);
  yoke.rotation.set(Math.PI / 2, 0, Math.PI);
  yoke.position.set(0, 0, 0.14);
  yoke.castShadow = true;
  group.add(yoke);
  const armLeft = betweenPoints(new THREE.Vector3(-0.085, 0, 0.07), new THREE.Vector3(-0.085, 0, 0.17), 0.017, edgeMaterial);
  const armRight = betweenPoints(new THREE.Vector3(0.085, 0, 0.07), new THREE.Vector3(0.085, 0, 0.17), 0.017, edgeMaterial);
  group.add(armLeft, armRight);
  return { plate, rod, yoke, armLeft, armRight };
}

function updateArm(itemObject) {
  const { group, arm } = itemObject;
  arm.plate.position.set(group.position.x, group.position.y, -0.04);
  const start = new THREE.Vector3(group.position.x, group.position.y, 0.04);
  const endZ = group.position.z - 0.07;
  const end = new THREE.Vector3(group.position.x, group.position.y, endZ);
  const delta = new THREE.Vector3().subVectors(end, start);
  arm.rod.position.copy(start).add(end).multiplyScalar(0.5);
  arm.rod.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize());
  arm.rod.scale.y = Math.max(0.04, delta.length());
  arm.yoke.position.set(group.position.x, group.position.y, endZ + 0.035);
  arm.armLeft.position.x = group.position.x - 0.085;
  arm.armRight.position.x = group.position.x + 0.085;
  arm.armLeft.position.y = group.position.y;
  arm.armRight.position.y = group.position.y;
  arm.armLeft.position.z = endZ * 0.52;
  arm.armRight.position.z = endZ * 0.52;
}

function createBoard(item, texture) {
  const outline = CONTOURS[item.id];
  const width = 1.46;
  const height = width * outline.height / outline.width;
  const shape = new THREE.Shape();
  outline.points.forEach(([x, y], index) => {
    const px = (x - 0.5) * width;
    const py = (y - 0.5) * height;
    if (index === 0) shape.moveTo(px, py);
    else shape.lineTo(px, py);
  });
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: 0.11,
    bevelEnabled: true,
    bevelThickness: 0.018,
    bevelSize: 0.006,
    bevelSegments: 3,
    curveSegments: 1,
  });
  geometry.translate(0, 0, -0.055);
  const positions = geometry.getAttribute("position");
  const uv = new Float32Array(positions.count * 2);
  for (let i = 0; i < positions.count; i += 1) {
    uv[i * 2] = THREE.MathUtils.clamp((positions.getX(i) + width / 2) / width, 0, 1);
    uv[i * 2 + 1] = THREE.MathUtils.clamp((positions.getY(i) + height / 2) / height, 0, 1);
  }
  geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  const face = new THREE.MeshBasicMaterial({ map: texture, alphaTest: 0.25, toneMapped: false });
  const edge = new THREE.MeshStandardMaterial({
    color: outline.edgeColor,
    emissive: outline.edgeColor,
    emissiveIntensity: 0.55,
    roughness: 0.3,
    metalness: 0.24,
  });
  const mesh = new THREE.Mesh(geometry, [face, edge]);
  mesh.castShadow = true;
  mesh.customDepthMaterial = new THREE.MeshDepthMaterial({ map: texture, alphaTest: 0.5, depthPacking: THREE.RGBADepthPacking });
  const group = new THREE.Group();
  group.position.set(-3.62 + item.index * 1.81, -0.32, 3.2);
  group.add(mesh);
  const materials = new THREE.MeshStandardMaterial({ color: 0xa9844b, metalness: 0.78, roughness: 0.3, emissive: 0x2a1b0a, emissiveIntensity: 0.12 });
  const armGroup = new THREE.Group();
  scene.add(armGroup);
  const arm = createArm(armGroup, item, materials);
  scene.add(group);
  const object = { item, group, face, mesh, arm, width, height };
  productObjects.push(object);
  return object;
}

function setupScene(textures) {
  scene = new THREE.Scene();
  // Leave the canvas transparent so the local plaster poster remains a real
  // fallback until the first WebGL frame has drawn successfully.
  scene.background = null;
  const { width, height } = viewSize();
  camera = new THREE.PerspectiveCamera(28, width / height, 0.1, 160);
  camera.position.set(0, -0.15, baseCameraDistance());
  camera.lookAt(cameraLookAt);

  const sourceWallTexture = textures.wall;
  sourceWallTexture.colorSpace = THREE.SRGBColorSpace;
  const wallTexture = extendWallEdges(sourceWallTexture);
  const fullWallWidth = WALL_WIDTH + WALL_EDGE_EXTENSION * 2;
  const wallPlane = new THREE.Mesh(new THREE.PlaneGeometry(fullWallWidth, WALL_HEIGHT), new THREE.MeshBasicMaterial({ map: wallTexture, toneMapped: false }));
  wallPlane.position.z = 0;
  scene.add(wallPlane);
  const upper = new THREE.Mesh(new THREE.PlaneGeometry(fullWallWidth, 8), new THREE.MeshBasicMaterial({ color: "#ccbdb6", toneMapped: false }));
  upper.position.set(0, 8.5, -0.02);
  const lower = new THREE.Mesh(new THREE.PlaneGeometry(fullWallWidth, 8), new THREE.MeshBasicMaterial({ color: "#dcd1cf", toneMapped: false }));
  lower.position.set(0, -8.5, -0.02);
  scene.add(upper, lower);

  const shadowReceiver = new THREE.Mesh(new THREE.PlaneGeometry(fullWallWidth, WALL_HEIGHT), new THREE.ShadowMaterial({ opacity: 0.32 }));
  shadowReceiver.position.z = 0.004;
  shadowReceiver.receiveShadow = true;
  scene.add(shadowReceiver);

  const directional = new THREE.DirectionalLight("#fff4ea", 2.4);
  directional.position.set(-5.5, 7, 10);
  directional.castShadow = true;
  directional.shadow.mapSize.set(2048, 2048);
  Object.assign(directional.shadow.camera, { left: -10, right: 10, top: 7, bottom: -7, near: 1, far: 40 });
  directional.shadow.radius = 9;
  directional.shadow.blurSamples = 18;
  directional.shadow.bias = -0.0004;
  scene.add(directional, new THREE.AmbientLight("#fff9f2", 1.25), new THREE.HemisphereLight("#fff6ee", "#7d6b62", 0.5));

  const wordmarkTexture = drawBrand();
  const wordmark = new THREE.Mesh(
    new THREE.PlaneGeometry(8.3, 1.1),
    new THREE.MeshBasicMaterial({ map: wordmarkTexture, transparent: true, alphaTest: 0.35, toneMapped: false }),
  );
  // Keep the full wordmark plane visually above the tall display boards while
  // the wall artwork continues to set the camera's origin and overall scale.
  wordmark.position.set(0, 2.0, 0.07);
  wordmark.rotation.z = -0.05;
  wordmarkMesh = wordmark;
  wordmark.customDepthMaterial = new THREE.MeshDepthMaterial({ map: wordmarkTexture, alphaTest: 0.5, depthPacking: THREE.RGBADepthPacking });
  scene.add(wordmark);
  fitWordmark(true);

  PRODUCTS.forEach((item, index) => {
    const texture = textures[item.id];
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    const board = createBoard(item, texture);
    if (reducedMotion) board.group.position.z = 0.2;
    else gsap.to(board.group.position, { z: 0.2, delay: index * 0.09, duration: 1.5, ease: "expo.out" });
  });

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(width, height, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.VSMShadowMap;
  wall.classList.remove("no-webgl");
  loader.hidden = true;
}

function project(point) {
  const projected = point.clone().project(camera);
  const { width, height } = viewSize();
  return { x: (projected.x + 1) * width / 2, y: (1 - projected.y) * height / 2 };
}

function updateHitTargets() {
  if (!wall || !hotspots) return;
  if (!camera) return;
  camera.updateMatrixWorld(true);
  const { width: screenWidth, height: screenHeight } = viewSize();
  productObjects.forEach(({ item, group, width: boardWidth, height: boardHeight }) => {
    const points = [
      project(new THREE.Vector3(group.position.x - boardWidth / 2 - 0.08, group.position.y - boardHeight / 2 - 0.08, group.position.z)),
      project(new THREE.Vector3(group.position.x + boardWidth / 2 + 0.08, group.position.y - boardHeight / 2 - 0.08, group.position.z)),
      project(new THREE.Vector3(group.position.x - boardWidth / 2 - 0.08, group.position.y + boardHeight / 2 + 0.08, group.position.z)),
      project(new THREE.Vector3(group.position.x + boardWidth / 2 + 0.08, group.position.y + boardHeight / 2 + 0.08, group.position.z)),
    ];
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const left = Math.max(0, Math.min(...xs));
    const top = Math.max(0, Math.min(...ys));
    const right = Math.min(screenWidth, Math.max(...xs));
    const bottom = Math.min(screenHeight, Math.max(...ys));
    const button = hitElements.get(item.id);
    button.style.left = `${left}px`;
    button.style.top = `${top}px`;
    button.style.width = `${Math.max(44, right - left)}px`;
    button.style.height = `${Math.max(44, bottom - top)}px`;
    const pill = button.querySelector(".wall-bag-pill");
    if (pill && !pill.hidden) {
      const pillHeight = pill.offsetHeight || 32;
      const gap = 8;
      const lastVisibleTop = Math.max(0, screenHeight - pillHeight - gap);
      const pillScreenTop = Math.min(bottom + gap, lastVisibleTop);
      pill.style.top = `${pillScreenTop - top}px`;
      pill.style.bottom = "auto";
    }
  });

  if (selected) {
    const object = productObjects.find((entry) => entry.item.id === selected.id);
    if (object && screenWidth > 700 && screenWidth / screenHeight >= 0.82) {
      const anchor = project(new THREE.Vector3(object.group.position.x + object.width / 2 + 0.22, object.group.position.y + 0.1, object.group.position.z));
      const cardWidth = Math.min(370, screenWidth * 0.86);
      const left = Math.max(18, Math.min(screenWidth - cardWidth - 18, anchor.x + 28));
      card.style.left = `${left}px`;
      card.style.top = `${Math.max(130, Math.min(screenHeight - 150, anchor.y))}px`;
    }
  }
}

function setupFallbackPositions() {
  fallbackActive = true;
  wall.classList.add("no-webgl");
  wall.classList.remove("has-webgl");
  loader.hidden = true;
  PRODUCTS.forEach((item, index) => {
    const button = hitElements.get(item.id);
    const left = 7.5 + index * 18.2;
    button.style.left = `${left}%`;
    button.style.top = "38%";
    button.style.width = "11%";
    button.style.height = "43%";
  });
}

function fitWordmark(animate = false) {
  if (!wordmarkMesh || !camera) return;
  const { width, height } = viewSize();
  const visibleWorldWidth = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (width / height);
  const scale = Math.min(1, visibleWorldWidth * 0.88 / 8.3);
  wordmarkMesh.visible = height > 560;
  gsap.killTweensOf(wordmarkMesh.scale);
  if (animate && !reducedMotion) {
    wordmarkMesh.scale.set(scale * 0.9, scale * 0.9, 0.9);
    gsap.to(wordmarkMesh.scale, { x: scale, y: scale, z: 1, duration: 1.4, ease: "expo.out" });
  } else wordmarkMesh.scale.set(scale, scale, 1);
}

function resize() {
  updateWallHint();
  if (!renderer || !camera) {
    if (fallbackActive) setupFallbackPositions();
    return;
  }
  const { width, height } = viewSize();
  camera.aspect = width / height;
  camera.position.z = selected ? camera.position.z : baseCameraDistance();
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(width, height, false);
  fitWordmark();
  updateHitTargets();
}

function updateWallHint() {
  const { width, height } = viewSize();
  const narrow = width <= 700 || width / height < 0.82;
  wall.dataset.layout = narrow ? "compact" : "wide";
  document.querySelector("#wall-hint").textContent = narrow
    ? "Swipe the wall to explore · scroll for the counter"
    : "Choose a bakery favorite · Scroll down for the counter";
}

async function createExperience() {
  const loader3d = new THREE.TextureLoader();
  const assets = [
    ["wall", "assets/wall.webp"],
    ...PRODUCTS.map((item) => [item.id, `assets/${item.stem}.webp`]),
  ];
  try {
    const textures = Object.fromEntries(await Promise.all(assets.map(async ([key, url]) => [key, await loader3d.loadAsync(url)])));
    setupScene(textures);
  } catch (error) {
    console.warn("The 3D wall is unavailable; showing the accessible poster wall.", error);
    setupFallbackPositions();
  }

  const renderFrame = () => {
    if (renderer && scene && camera) {
      if (!selected && !cameraTransitioning) {
        if (viewSize().width > 700) {
          const pointerLook = new THREE.Vector3(pointerTarget.x * 0.45, -0.15 - pointerTarget.y * 0.25, 0);
          wallTarget.lerp(pointerLook, 0.05);
        }
        camera.position.x += (wallTarget.x - camera.position.x) * 0.05;
        camera.position.y += (wallTarget.y - camera.position.y) * 0.05;
        cameraLookAt.set(camera.position.x, camera.position.y, 0);
      }
      camera.lookAt(cameraLookAt);
      productObjects.forEach(updateArm);
      renderer.render(scene, camera);
      wall.classList.add("has-webgl");
      updateHitTargets();
    }
    requestAnimationFrame(renderFrame);
  };
  renderFrame();
  updateCartUI();
}

function wireInterface() {
  if (new URLSearchParams(window.location.search).has("capture-first")) document.body.classList.add("capture-first-frame");
  updateWallHint();
  makeControls();
  card.addEventListener("click", async (event) => {
    const action = event.target.closest("[data-wall-action]")?.dataset.wallAction;
    if (action === "close") closeProduct();
    if (action === "add" && selected) {
      const itemId = selected.id;
      cardAdd.disabled = true;
      try {
        const result = await bakery.addItem(itemId, 1);
        if (!result.ok) cardAdd.title = result.reason ?? "The bakery could not update your bag.";
        else cardAdd.title = "Added to your bag";
      } catch (error) {
        cardAdd.title = error.message ?? "The bakery server is unavailable.";
      } finally {
        cardAdd.disabled = false;
        updateCartUI();
      }
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && selected) closeProduct();
  });
  wall.addEventListener("pointermove", (event) => {
    const { width, height } = viewSize();
    const bounds = wall.getBoundingClientRect();
    if (panDrag && event.pointerId === panDrag.id && event.pointerType === "touch") {
      const dx = event.clientX - panDrag.x;
      const dy = event.clientY - panDrag.y;
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy)) panDrag.moved = true;
      if (panDrag.moved && !selected) {
        const worldPerPixel = (2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))) / height;
        wallTarget.x = THREE.MathUtils.clamp(wallTarget.x - dx * worldPerPixel, -4.3, 4.3);
        panDrag.x = event.clientX;
        panDrag.y = event.clientY;
        updateHitTargets();
      }
      return;
    }
    if (event.pointerType !== "touch") pointerTarget.set(((event.clientX - bounds.left) / width) * 2 - 1, ((event.clientY - bounds.top) / height) * 2 - 1);
  });
  wall.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") panDrag = { x: event.clientX, y: event.clientY, moved: false, id: event.pointerId };
  });
  wall.addEventListener("pointerup", (event) => {
    if (panDrag?.id !== event.pointerId) return;
    if (panDrag.moved) {
      wall.dataset.panMoved = "true";
      setTimeout(() => delete wall.dataset.panMoved, 120);
    }
    panDrag = null;
  });
  wall.addEventListener("pointercancel", () => { panDrag = null; });
  wall.addEventListener("click", (event) => {
    if (wall.dataset.panMoved === "true") {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  wall.addEventListener("click", (event) => {
    if (selected && event.target === canvas) closeProduct();
  });
  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener("click", () => {
      if (selected) closeProduct();
    });
  });
  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("orientationchange", resize, { passive: true });
  window.visualViewport?.addEventListener("resize", resize, { passive: true });
  const wallResizeObserver = new ResizeObserver(resize);
  wallResizeObserver.observe(wall);
  store.subscribe(updateCartUI);
  updateCartUI();
  createExperience();
}

wireInterface();
