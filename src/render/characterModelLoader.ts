import * as THREE from 'three';

// 人物文件名不变而内容换了的时候改它，绕开旧的离线缓存。
export const CHARACTER_ASSET_REVISION = 'glb3-20261023';

/** 保留作者法线、UV 和切线，不焊接硬边、不重新生成已有法线。 */
export function prepareCharacterMaterials(scene: THREE.Object3D, maxTextureSize = 2048): void {
  const materials = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const textures = new Set<THREE.Texture>();
  const capTexture = (texture: THREE.Texture | null, color: boolean) => {
    if (!texture || textures.has(texture)) return;
    textures.add(texture);
    texture.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.anisotropy = 2;
    const image = texture.image;
    if (image?.width && image?.height && Math.max(image.width, image.height) > maxTextureSize) {
      // 仅缩小 GPU 上传尺寸；不会生成缺失的法线/粗糙度信息，也不会减少模型三角形。
      const scale = maxTextureSize / Math.max(image.width, image.height);
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (context) { context.drawImage(image, 0, 0, canvas.width, canvas.height); texture.image = canvas; }
    }
    // GLTFLoader 已处理 flipY / ImageBitmap 方向，不能在这里一律翻转。
    texture.needsUpdate = true;
  };
  scene.traverse(object => {
    if (!(object instanceof THREE.Mesh)) return;
    if (!object.geometry.hasAttribute('normal')) object.geometry.computeVertexNormals();
    object.castShadow = false; // 手机不额外增加人物实时阴影通道，沿用现有接地阴影。
    object.receiveShadow = true;
    // 蒙皮动画可能超出静态包围盒，避免行走时身体部件突然消失。
    if (object instanceof THREE.SkinnedMesh) object.frustumCulled = false;
    const convert = (source: THREE.Material) => {
      const cached = materials.get(source); if (cached) return cached;
      let target: THREE.MeshStandardMaterial;
      if (source instanceof THREE.MeshStandardMaterial) target = source.clone();
      else {
        const original = source as THREE.MeshBasicMaterial;
        target = new THREE.MeshStandardMaterial({
          color: original.color ?? 0xffffff, map: original.map ?? null,
          alphaMap: original.alphaMap ?? null, transparent: source.transparent,
          opacity: source.opacity, alphaTest: source.alphaTest, side: source.side,
          depthWrite: source.depthWrite, roughness: .8, metalness: 0,
        });
      }
      target.name = source.name; target.flatShading = false;
      capTexture(target.map, true); capTexture(target.emissiveMap, true);
      capTexture(target.normalMap, false); capTexture(target.roughnessMap, false);
      capTexture(target.metalnessMap, false); capTexture(target.aoMap, false); capTexture(target.alphaMap, false);
      materials.set(source, target); return target;
    };
    object.material = Array.isArray(object.material) ? object.material.map(convert) : convert(object.material);
  });
}
