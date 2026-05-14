export const PRIMITIVE_LABELS = {
  cube: "方塊",
  sphere: "球體",
  cylinder: "圓柱體",
  custom: "GLB/glTF",
};

export async function createThreeModel(THREE, GLTFLoader, objectConfig) {
  const kind = objectConfig?.kind || "cube";

  if (kind === "custom" && objectConfig.customModel?.blob) {
    const loader = new GLTFLoader();
    const modelUrl = URL.createObjectURL(objectConfig.customModel.blob);
    try {
      const gltf = await loader.loadAsync(modelUrl);
      const group = new THREE.Group();
      normalizeModel(THREE, gltf.scene);
      group.add(gltf.scene);
      group.userData.objectUrl = modelUrl;
      return group;
    } catch (error) {
      URL.revokeObjectURL(modelUrl);
      throw error;
    }
  }

  return createPrimitive(THREE, kind);
}

export function applyThreeTransform(THREE, object, transform, targetWidth = 1) {
  const position = transform.position;
  const rotation = transform.rotation;
  object.position.set(position.x * targetWidth, position.y * targetWidth, position.z * targetWidth);
  object.rotation.set(
    THREE.MathUtils.degToRad(rotation.x),
    THREE.MathUtils.degToRad(rotation.y),
    THREE.MathUtils.degToRad(rotation.z),
  );
  object.scale.setScalar(transform.scale * targetWidth);
}

export function disposeThreeObject(object) {
  object.traverse((child) => {
    if (child.geometry) {
      child.geometry.dispose();
    }
    if (child.material) {
      const materials = Array.isArray(child.material) ? child.material : [child.material];
      materials.forEach((material) => {
        Object.values(material).forEach((value) => {
          if (value && typeof value.dispose === "function") {
            value.dispose();
          }
        });
        material.dispose();
      });
    }
  });

  if (object.userData.objectUrl) {
    URL.revokeObjectURL(object.userData.objectUrl);
  }
}

function createPrimitive(THREE, kind) {
  const material = new THREE.MeshStandardMaterial({
    color: kind === "sphere" ? 0xbe123c : kind === "cylinder" ? 0xb45309 : 0x0f766e,
    roughness: 0.46,
    metalness: 0.08,
  });
  const geometry =
    kind === "sphere"
      ? new THREE.SphereGeometry(0.5, 48, 32)
      : kind === "cylinder"
        ? new THREE.CylinderGeometry(0.42, 0.42, 1, 48)
        : new THREE.BoxGeometry(1, 1, 1);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function normalizeModel(THREE, object) {
  const box = new THREE.Box3().setFromObject(object);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxAxis = Math.max(size.x, size.y, size.z) || 1;
  const scalar = 1 / maxAxis;
  object.scale.multiplyScalar(scalar);
  object.position.addScaledVector(center, -scalar);
}
