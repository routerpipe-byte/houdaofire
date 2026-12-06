import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {OWN_KNIFE,OWN_WEAPON_VERSION} from './ownWeapons';
import {THIRD_PERSON_KNIFE} from './knifeMotion';

let importedTemplate:THREE.Group|undefined;
let importPromise:Promise<void>|undefined;

export function knifeAssetSource():string {
 return importedTemplate?importedTemplate.userData.assetSource:'knife-pending';
}

/** One embedded asset serves view, held and ground contexts. Immutable geometry,
 * textures and PBR materials are shared; each instance owns its transforms. */
export function loadKnifeAsset(anisotropy=1):Promise<void> {
 return importPromise??=(async()=>{
  // 刀的坐标约定见 ownWeapons.ts 的 OWN_KNIFE
  const gltf=await new GLTFLoader().loadAsync(`${import.meta.env?.BASE_URL??'/'}assets/runtime/${OWN_KNIFE.file}?v=${OWN_WEAPON_VERSION}`);
  THIRD_PERSON_KNIFE.scale=OWN_KNIFE.heldScale;
  const model=gltf.scene,source=model.getObjectByName('own-knife');
  model.name='own:knife';
  model.userData={...model.userData,...source?.userData,assetSource:'own',assetKind:'knife'};
  const textureAnisotropy=Number.isFinite(anisotropy)?Math.max(1,Math.min(4,anisotropy)):1;
  model.traverse(o=>{
   if(!(o instanceof THREE.Mesh))return;
   o.castShadow=o.receiveShadow=true;
   for(const m of Array.isArray(o.material)?o.material:[o.material])if(m instanceof THREE.MeshStandardMaterial){
    for(const t of [m.map,m.normalMap,m.roughnessMap,m.metalnessMap,m.aoMap])if(t)t.anisotropy=textureAnisotropy;
   }
  });
  importedTemplate=model;
 })().catch(error=>{importPromise=undefined;throw error;});
}

/** Startup preloads the knife before constructing gameplay. A caller constructing
 * a rig earlier receives sockets only, never retired or substitute geometry. */
export function createKnifeModel():THREE.Group {
 if(importedTemplate)return importedTemplate.clone(true);
 const pending=new THREE.Group();pending.name='knife-pending';
 pending.userData={assetSource:'knife-pending',assetKind:'knife'};
 for(const name of ['muzzle','magazine','bolt','pump','eject']){
  const socket=new THREE.Group();socket.name=name;pending.add(socket);
 }
 return pending;
}
