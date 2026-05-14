import { loadProject, normalizeProject } from "./storage.js";
import { PRIMITIVE_LABELS } from "./model-utils.js";

let project = normalizeProject(await loadProject());
let sceneEl = null;
let targetUrl = null;
let modelUrl = null;
let isArRunning = false;

const TRACKING_MODE_KEY = "webar-tracking-mode";
const TRACKING_PROFILES = {
  realtime: {
    label: "追蹤：即時",
    status: "即時追蹤：延遲較低，畫面可能會比較抖。",
    filterMinCF: 1.5,
    filterBeta: 80,
    warmupTolerance: 1,
    missTolerance: 1,
  },
  stable: {
    label: "追蹤：穩定",
    status: "穩定追蹤：畫面較平滑，但跟隨速度會比較慢。",
    filterMinCF: 0.0001,
    filterBeta: 0.001,
    warmupTolerance: 5,
    missTolerance: 5,
  },
};

let trackingMode = localStorage.getItem(TRACKING_MODE_KEY) === "stable" ? "stable" : "realtime";

const elements = {
  stage: document.querySelector("#ar-stage"),
  status: document.querySelector("#ar-status"),
  startButton: document.querySelector("#start-ar"),
  stopButton: document.querySelector("#stop-ar"),
  trackingButton: document.querySelector("#tracking-mode"),
  mirrorButton: document.querySelector("#mirror-camera"),
};

initialize();
applyMirrorState(localStorage.getItem("webar-camera-mirrored") === "true");
applyTrackingModeState();

async function initialize() {
  if (!project.target?.buffer || !project.marker) {
    elements.trackingButton.disabled = true;
    setStatus("找不到已編譯的辨識圖。請先回到第一頁上傳圖片並完成編譯。");
    return;
  }

  targetUrl = URL.createObjectURL(new Blob([project.target.buffer], { type: "application/octet-stream" }));
  if (project.object.kind === "custom" && project.object.customModel?.blob) {
    modelUrl = URL.createObjectURL(project.object.customModel.blob);
  }

  buildScene();
  await waitForSceneLoad();
  elements.startButton.disabled = false;
  setStatus(`已載入 ${project.marker.name}，按下開始相機後將辨識並疊加模型。`);

  elements.startButton.addEventListener("click", startAr);
  elements.stopButton.addEventListener("click", stopAr);
  elements.trackingButton.addEventListener("click", toggleTrackingMode);
  elements.mirrorButton.addEventListener("click", toggleMirror);
  window.addEventListener("beforeunload", cleanupUrls);
}

function buildScene() {
  sceneEl = document.createElement("a-scene");
  sceneEl.setAttribute("embedded", "");
  sceneEl.setAttribute("vr-mode-ui", "enabled: false");
  sceneEl.setAttribute("device-orientation-permission-ui", "enabled: false");
  sceneEl.setAttribute("renderer", "colorManagement: true; physicallyCorrectLights: true; alpha: true");
  sceneEl.setAttribute("mindar-image", createMindArAttribute());

  const assets = document.createElement("a-assets");
  assets.setAttribute("timeout", "15000");
  if (modelUrl) {
    const item = document.createElement("a-asset-item");
    item.setAttribute("id", "custom-model");
    item.setAttribute("src", modelUrl);
    assets.appendChild(item);
  }

  const camera = document.createElement("a-camera");
  camera.setAttribute("position", "0 0 0");
  camera.setAttribute("look-controls", "enabled: false");

  const anchor = document.createElement("a-entity");
  anchor.setAttribute("mindar-image-target", "targetIndex: 0");
  anchor.addEventListener("targetFound", () => setStatus("已偵測到辨識圖，模型正在疊加。"));
  anchor.addEventListener("targetLost", () => setStatus("辨識圖離開畫面，請重新對準。"));

  const model = createAFrameModel();
  anchor.appendChild(model);
  sceneEl.append(assets, camera, anchor);
  elements.stage.appendChild(sceneEl);
}

function createAFrameModel() {
  const entity = document.createElement("a-entity");
  const transform = project.transform;
  entity.setAttribute("position", `${transform.position.x} ${transform.position.y} ${transform.position.z}`);
  entity.setAttribute("rotation", `${transform.rotation.x} ${transform.rotation.y} ${transform.rotation.z}`);
  entity.setAttribute("scale", `${transform.scale} ${transform.scale} ${transform.scale}`);

  if (project.object.kind === "custom" && modelUrl) {
    const model = document.createElement("a-entity");
    model.setAttribute("gltf-model", "#custom-model");
    model.setAttribute("animation-mixer", "");
    model.addEventListener("model-loaded", () => normalizeAFrameModel(model, entity));
    entity.appendChild(model);
    return entity;
  }

  if (project.object.kind === "sphere") {
    entity.setAttribute("geometry", "primitive: sphere; radius: 0.5; segmentsWidth: 48; segmentsHeight: 32");
    entity.setAttribute("material", "color: #be123c; roughness: 0.46; metalness: 0.08");
    return entity;
  }

  if (project.object.kind === "cylinder") {
    entity.setAttribute("geometry", "primitive: cylinder; radius: 0.42; height: 1; segmentsRadial: 48");
    entity.setAttribute("material", "color: #b45309; roughness: 0.46; metalness: 0.08");
    return entity;
  }

  entity.setAttribute("geometry", "primitive: box; width: 1; height: 1; depth: 1");
  entity.setAttribute("material", "color: #0f766e; roughness: 0.46; metalness: 0.08");
  return entity;
}

async function startAr() {
  const system = sceneEl?.systems?.["mindar-image-system"];
  if (!system) {
    setStatus("AR 系統尚未初始化完成。");
    return;
  }

  try {
    elements.startButton.disabled = true;
    setStatus(`正在開啟相機，請將鏡頭對準 ${project.marker.name}。`);
    await system.start();
    isArRunning = true;
    elements.stopButton.disabled = false;
    setStatus(`相機已開啟，正在尋找辨識圖。目前模型：${getModelName()}；${TRACKING_PROFILES[trackingMode].status}`);
  } catch (error) {
    console.error(error);
    elements.startButton.disabled = false;
    setStatus(`相機啟動失敗：${error?.message || "請確認瀏覽器相機權限與 localhost/HTTPS 環境。"}`);
  }
}

function stopAr() {
  const system = sceneEl?.systems?.["mindar-image-system"];
  if (!system) return;
  system.stop();
  isArRunning = false;
  elements.startButton.disabled = false;
  elements.stopButton.disabled = true;
  setStatus("相機已停止。");
}

function waitForSceneLoad() {
  if (sceneEl.hasLoaded) return Promise.resolve();
  return new Promise((resolve) => {
    sceneEl.addEventListener("loaded", resolve, { once: true });
  });
}

function normalizeAFrameModel(entity, transformWrapper) {
  const THREE = AFRAME.THREE;
  const mesh = entity.getObject3D("mesh");
  if (!mesh) return;

  const saved = {
    position: transformWrapper.object3D.position.clone(),
    quaternion: transformWrapper.object3D.quaternion.clone(),
    scale: transformWrapper.object3D.scale.clone(),
  };

  transformWrapper.object3D.position.set(0, 0, 0);
  transformWrapper.object3D.quaternion.identity();
  transformWrapper.object3D.scale.set(1, 1, 1);
  transformWrapper.object3D.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(mesh);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxAxis = Math.max(size.x, size.y, size.z);
  if (Number.isFinite(maxAxis) && maxAxis > 0) {
    const scalar = 1 / maxAxis;
    mesh.scale.multiplyScalar(scalar);
    mesh.position.addScaledVector(center, -scalar);
  }

  transformWrapper.object3D.position.copy(saved.position);
  transformWrapper.object3D.quaternion.copy(saved.quaternion);
  transformWrapper.object3D.scale.copy(saved.scale);
  transformWrapper.object3D.updateMatrixWorld(true);
}

function getModelName() {
  if (project.object.kind === "custom") {
    return project.object.customModel?.name || "自訂模型";
  }
  return PRIMITIVE_LABELS[project.object.kind] || "方塊";
}

function createMindArAttribute() {
  const profile = TRACKING_PROFILES[trackingMode];
  return [
    `imageTargetSrc: ${targetUrl}`,
    "autoStart: false",
    "maxTrack: 1",
    `filterMinCF: ${profile.filterMinCF}`,
    `filterBeta: ${profile.filterBeta}`,
    `warmupTolerance: ${profile.warmupTolerance}`,
    `missTolerance: ${profile.missTolerance}`,
  ].join("; ");
}

function setStatus(message) {
  elements.status.textContent = message;
}

async function toggleTrackingMode() {
  trackingMode = trackingMode === "realtime" ? "stable" : "realtime";
  localStorage.setItem(TRACKING_MODE_KEY, trackingMode);
  applyTrackingModeState();
  await rebuildSceneForTrackingMode();
}

function applyTrackingModeState() {
  const profile = TRACKING_PROFILES[trackingMode];
  elements.trackingButton.textContent = profile.label;
  elements.trackingButton.setAttribute("aria-pressed", String(trackingMode === "realtime"));
}

async function rebuildSceneForTrackingMode() {
  const wasRunning = isArRunning;
  const system = sceneEl?.systems?.["mindar-image-system"];

  elements.trackingButton.disabled = true;
  elements.startButton.disabled = true;
  if (system && isArRunning) {
    system.stop();
    isArRunning = false;
  }

  if (sceneEl) {
    sceneEl.remove();
    sceneEl = null;
  }

  buildScene();
  await waitForSceneLoad();
  elements.trackingButton.disabled = false;
  elements.startButton.disabled = false;
  elements.stopButton.disabled = true;
  setStatus(`${TRACKING_PROFILES[trackingMode].status}${wasRunning ? " 請重新按開始相機套用。" : ""}`);
}

function toggleMirror() {
  const enabled = !document.body.classList.contains("is-mirrored");
  applyMirrorState(enabled);
  localStorage.setItem("webar-camera-mirrored", String(enabled));
}

function applyMirrorState(enabled) {
  document.body.classList.toggle("is-mirrored", enabled);
  elements.mirrorButton.setAttribute("aria-pressed", String(enabled));
  elements.mirrorButton.textContent = enabled ? "取消反轉" : "左右反轉";
}

function cleanupUrls() {
  if (targetUrl) URL.revokeObjectURL(targetUrl);
  if (modelUrl) URL.revokeObjectURL(modelUrl);
}
