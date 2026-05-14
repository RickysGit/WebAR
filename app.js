import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { Compiler as MindARCompiler } from "https://cdn.jsdelivr.net/npm/mind-ar@1.2.5/dist/mindar-image.prod.js";
import { loadProject, saveProject, normalizeProject } from "./storage.js";
import { PRIMITIVE_LABELS, applyThreeTransform, createThreeModel, disposeThreeObject } from "./model-utils.js";

const PREVIEW_TARGET_WIDTH = 3;
const saveDelayMs = 150;

let project = normalizeProject(await loadProject());
let saveTimer = 0;
let preview = null;
let previewModel = null;
let markerTexture = null;

const elements = {
  markerInput: document.querySelector("#marker-input"),
  markerStatus: document.querySelector("#marker-status"),
  compileProgress: document.querySelector("#compile-progress"),
  markerPreview: document.querySelector(".marker-preview"),
  markerPreviewImage: document.querySelector("#marker-preview-image"),
  recompileButton: document.querySelector("#recompile-marker"),
  objectRadios: [...document.querySelectorAll('input[name="object-kind"]')],
  modelInput: document.querySelector("#model-input"),
  modelStatus: document.querySelector("#model-status"),
  previewCanvas: document.querySelector("#preview-canvas"),
  previewMessage: document.querySelector("#preview-message"),
  transformForm: document.querySelector("#transform-form"),
  openArButton: document.querySelector("#open-ar"),
  launchStatus: document.querySelector("#launch-status"),
};

initializePreview();
bindEvents();
syncInterface();
await rebuildPreviewModel();
renderMarkerPlane();
animate();
if (project.marker?.dataUrl && !project.target?.buffer) {
  compileCurrentMarker();
}

function bindEvents() {
  elements.markerInput.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    await handleMarkerUpload(file);
    event.target.value = "";
  });

  elements.recompileButton.addEventListener("click", compileCurrentMarker);

  elements.objectRadios.forEach((radio) => {
    radio.addEventListener("change", async () => {
      if (!radio.checked) return;
      project.object.kind = radio.value;
      setModelStatus();
      syncInterface();
      queueSave();
      await rebuildPreviewModel();
    });
  });

  elements.modelInput.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    project.object = {
      kind: "custom",
      customModel: {
        name: file.name,
        type: file.type || guessModelType(file.name),
        size: file.size,
        blob: file,
      },
    };
    elements.modelStatus.textContent = `已載入 ${file.name}`;
    elements.modelStatus.className = "status-line is-good";
    syncInterface();
    queueSave();
    await rebuildPreviewModel();
    event.target.value = "";
  });

  elements.transformForm.addEventListener("input", (event) => {
    const path = event.target.dataset.transform || event.target.dataset.transformNumber;
    if (!path) return;
    setTransformValue(path, Number(event.target.value));
    syncTransformControls(path);
    updatePreviewTransform();
    queueSave();
  });

  elements.openArButton.addEventListener("click", async () => {
    await saveProject(project);
    window.location.href = "./ar.html";
  });

  window.addEventListener("resize", resizePreview);
}

async function handleMarkerUpload(file) {
  if (!file.type.startsWith("image/")) {
    setStatus(elements.markerStatus, "請上傳圖片檔。", "is-error");
    return;
  }

  setStatus(elements.markerStatus, "讀取圖片中", "is-warning");
  elements.compileProgress.hidden = false;
  elements.compileProgress.value = 0;

  try {
    const dataUrl = await fileToDataUrl(file);
    const image = await loadImage(dataUrl);
    project.marker = {
      name: file.name,
      type: file.type,
      size: file.size,
      width: image.naturalWidth,
      height: image.naturalHeight,
      dataUrl,
    };

    project.target = null;
    syncMarkerPreview();
    renderMarkerPlane();
    setStatus(elements.markerStatus, "編譯辨識圖中，請稍候。", "is-warning");

    await compileLoadedImage(image);
  } catch (error) {
    console.error(error);
    project.target = null;
    setStatus(elements.markerStatus, `辨識圖編譯失敗：${getReadableError(error)}`, "is-error");
    syncInterface();
    queueSave();
  } finally {
    setTimeout(() => {
      elements.compileProgress.hidden = true;
    }, 650);
  }
}

async function compileCurrentMarker() {
  if (!project.marker?.dataUrl) {
    setStatus(elements.markerStatus, "請先上傳圖片。", "is-error");
    return;
  }

  elements.recompileButton.disabled = true;
  elements.compileProgress.hidden = false;
  elements.compileProgress.value = 0;
  setStatus(elements.markerStatus, "正在重新編譯辨識圖。", "is-warning");

  try {
    const image = await loadImage(project.marker.dataUrl);
    await compileLoadedImage(image);
  } catch (error) {
    console.error(error);
    project.target = null;
    setStatus(elements.markerStatus, `辨識圖編譯失敗：${getReadableError(error)}`, "is-error");
    syncInterface();
    queueSave();
  } finally {
    elements.recompileButton.disabled = false;
    setTimeout(() => {
      elements.compileProgress.hidden = true;
    }, 650);
  }
}

async function compileLoadedImage(image) {
  const buffer = await compileMindTarget(image, (progress) => {
    elements.compileProgress.value = Math.round(progress * 100);
  });

  project.target = {
    buffer,
    updatedAt: new Date().toISOString(),
  };
  elements.compileProgress.value = 100;
  setStatus(elements.markerStatus, `已完成 ${project.marker.name} 的 AR 辨識圖編譯，可以開啟相機頁。`, "is-good");
  syncInterface();
  await saveProject(project);
}

async function compileMindTarget(image, onProgress) {
  if (!MindARCompiler) {
    throw new Error("MindAR 編譯器未載入，請確認網路可連線到 CDN。");
  }

  const compiler = new MindARCompiler();
  await compiler.compileImageTargets([image], (progress) => {
    const normalized = Number.isFinite(progress) ? (progress > 1 ? progress / 100 : progress) : 0;
    onProgress(normalized);
  });
  return compiler.exportData();
}

function initializePreview() {
  const renderer = new THREE.WebGLRenderer({
    canvas: elements.previewCanvas,
    antialias: true,
    alpha: false,
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe8ecef);

  const camera = new THREE.PerspectiveCamera(42, 1, 0.01, 100);
  camera.position.set(0, -4.8, 3.4);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 0, 0.25);
  controls.minDistance = 2.8;
  controls.maxDistance = 8;
  controls.update();

  const ambient = new THREE.HemisphereLight(0xffffff, 0x6d7882, 2.4);
  scene.add(ambient);

  const key = new THREE.DirectionalLight(0xffffff, 2.4);
  key.position.set(2.2, -3.4, 5);
  key.castShadow = true;
  scene.add(key);

  const markerGroup = new THREE.Group();
  scene.add(markerGroup);

  const modelRoot = new THREE.Group();
  scene.add(modelRoot);

  const grid = new THREE.GridHelper(PREVIEW_TARGET_WIDTH * 1.6, 8, 0xb9c1c8, 0xd5dade);
  grid.rotation.x = Math.PI / 2;
  grid.position.z = -0.012;
  scene.add(grid);

  preview = { renderer, scene, camera, controls, markerGroup, modelRoot };
  resizePreview();
}

function animate() {
  requestAnimationFrame(animate);
  preview.controls.update();
  preview.renderer.render(preview.scene, preview.camera);
}

function resizePreview() {
  const rect = elements.previewCanvas.parentElement.getBoundingClientRect();
  const width = Math.max(320, rect.width);
  const height = Math.max(320, rect.height);

  preview.renderer.setSize(width, height, false);
  preview.camera.aspect = width / height;
  preview.camera.updateProjectionMatrix();
}

function renderMarkerPlane() {
  if (!preview) return;
  preview.markerGroup.clear();
  if (markerTexture) {
    markerTexture.dispose();
    markerTexture = null;
  }

  const ratio = project.marker?.width ? project.marker.height / project.marker.width : 0.68;
  const geometry = new THREE.PlaneGeometry(PREVIEW_TARGET_WIDTH, PREVIEW_TARGET_WIDTH * ratio);
  markerTexture = project.marker?.dataUrl ? new THREE.TextureLoader().load(project.marker.dataUrl) : createPlaceholderTexture();
  markerTexture.colorSpace = THREE.SRGBColorSpace;

  const material = new THREE.MeshStandardMaterial({
    map: markerTexture,
    roughness: 0.84,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  const plane = new THREE.Mesh(geometry, material);
  plane.receiveShadow = true;
  preview.markerGroup.add(plane);
}

async function rebuildPreviewModel() {
  if (previewModel) {
    preview.modelRoot.remove(previewModel);
    disposeThreeObject(previewModel);
    previewModel = null;
  }

  try {
    elements.previewMessage.textContent = "載入模型中";
    previewModel = await createThreeModel(THREE, GLTFLoader, project.object);
    preview.modelRoot.add(previewModel);
    updatePreviewTransform();
    elements.previewMessage.textContent = project.marker ? "" : "上傳辨識圖後會套用到此預覽平面";
  } catch (error) {
    console.error(error);
    elements.previewMessage.textContent = `模型載入失敗：${getReadableError(error)}`;
  }
}

function updatePreviewTransform() {
  if (!previewModel) return;
  applyThreeTransform(THREE, previewModel, project.transform, PREVIEW_TARGET_WIDTH);
}

function createPlaceholderTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 700;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#f8fafb";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  for (let y = 0; y < canvas.height; y += 80) {
    for (let x = 0; x < canvas.width; x += 80) {
      ctx.fillStyle = (x + y) / 80 % 2 === 0 ? "#dce7e6" : "#edf2f2";
      ctx.fillRect(x, y, 80, 80);
    }
  }

  ctx.fillStyle = "#0f766e";
  ctx.font = "700 56px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("AR Marker", canvas.width / 2, canvas.height / 2 - 12);
  ctx.fillStyle = "#667085";
  ctx.font = "32px sans-serif";
  ctx.fillText("Upload an image", canvas.width / 2, canvas.height / 2 + 48);

  return new THREE.CanvasTexture(canvas);
}

function syncInterface() {
  syncMarkerPreview();
  elements.objectRadios.forEach((radio) => {
    radio.checked = radio.value === project.object.kind;
  });
  setModelStatus();
  syncAllTransformControls();

  const ready = Boolean(project.target?.buffer);
  elements.openArButton.disabled = !ready;
  elements.recompileButton.hidden = !project.marker?.dataUrl || ready;
  elements.launchStatus.textContent = ready
    ? "辨識圖已完成編譯，可以開啟第二頁相機。"
    : "上傳並完成編譯辨識圖後，即可在第二頁開啟相機。";
}

function syncMarkerPreview() {
  if (!project.marker?.dataUrl) {
    elements.markerPreview.classList.remove("has-image");
    elements.markerPreviewImage.removeAttribute("src");
    setStatus(elements.markerStatus, "尚未上傳辨識圖", "");
    return;
  }

  elements.markerPreview.classList.add("has-image");
  elements.markerPreviewImage.src = project.marker.dataUrl;
  if (project.target?.buffer) {
    setStatus(elements.markerStatus, `已完成 AR 編譯：${project.marker.name}`, "is-good");
  } else {
    setStatus(elements.markerStatus, "已載入圖片，但尚未產生 AR 辨識檔；請等待編譯或按重新編譯。", "is-warning");
  }
}

function setModelStatus() {
  if (project.object.kind === "custom") {
    if (project.object.customModel?.name) {
      elements.modelStatus.textContent = `目前使用 ${project.object.customModel.name}`;
      elements.modelStatus.className = "status-line is-good";
    } else {
      elements.modelStatus.textContent = "請上傳 GLB/glTF 檔案。";
      elements.modelStatus.className = "status-line is-warning";
    }
    return;
  }

  elements.modelStatus.textContent = `目前使用預設${PRIMITIVE_LABELS[project.object.kind]}`;
  elements.modelStatus.className = "status-line";
}

function syncAllTransformControls() {
  ["position.x", "position.y", "position.z", "rotation.x", "rotation.y", "rotation.z", "scale"].forEach(syncTransformControls);
}

function syncTransformControls(path) {
  const value = getTransformValue(path);
  const range = elements.transformForm.querySelector(`[data-transform="${path}"]`);
  const number = elements.transformForm.querySelector(`[data-transform-number="${path}"]`);
  if (range) range.value = value;
  if (number) number.value = value;
}

function getTransformValue(path) {
  if (path === "scale") return project.transform.scale;
  const [group, axis] = path.split(".");
  return project.transform[group][axis];
}

function setTransformValue(path, value) {
  if (!Number.isFinite(value)) return;
  if (path === "scale") {
    project.transform.scale = clamp(value, 0.05, 2);
    return;
  }
  const [group, axis] = path.split(".");
  const min = group === "rotation" ? -180 : axis === "z" ? -0.5 : -1;
  const max = group === "rotation" ? 180 : axis === "z" ? 1.5 : 1;
  project.transform[group][axis] = clamp(value, min, max);
}

function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveProject(project).catch((error) => {
      console.error(error);
    });
  }, saveDelayMs);
}

function setStatus(element, message, className) {
  element.textContent = message;
  element.className = `status-line ${className || ""}`.trim();
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("圖片無法讀取。"));
    image.src = src;
  });
}

function guessModelType(name) {
  return name.toLowerCase().endsWith(".glb") ? "model/gltf-binary" : "model/gltf+json";
}

function getReadableError(error) {
  return error?.message || "未知錯誤";
}
