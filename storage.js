const DB_NAME = "webar-project-store";
const DB_VERSION = 1;
const STORE_NAME = "records";
const PROJECT_KEY = "current";

export function createDefaultProject() {
  return {
    marker: null,
    target: null,
    object: {
      kind: "cube",
      customModel: null,
    },
    transform: {
      position: { x: 0, y: 0, z: 0.18 },
      rotation: { x: 0, y: 0, z: 0 },
      scale: 0.42,
    },
  };
}

export function normalizeProject(project) {
  const base = createDefaultProject();
  const incoming = project || {};
  const incomingTransform = incoming.transform || {};

  return {
    marker: incoming.marker || base.marker,
    target: incoming.target || base.target,
    object: {
      ...base.object,
      ...(incoming.object || {}),
    },
    transform: {
      position: {
        ...base.transform.position,
        ...(incomingTransform.position || {}),
      },
      rotation: {
        ...base.transform.rotation,
        ...(incomingTransform.rotation || {}),
      },
      scale: typeof incomingTransform.scale === "number" ? incomingTransform.scale : base.transform.scale,
    },
  };
}

export async function loadProject() {
  const db = await openDatabase();
  const saved = await requestToPromise(db.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(PROJECT_KEY));
  return normalizeProject(saved?.value);
}

export async function saveProject(project) {
  const db = await openDatabase();
  const tx = db.transaction(STORE_NAME, "readwrite");
  tx.objectStore(STORE_NAME).put({ id: PROJECT_KEY, value: normalizeProject(project) });
  await transactionDone(tx);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: "id" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
