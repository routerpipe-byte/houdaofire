import * as THREE from 'three';
import type {GLTF} from 'three/addons/loaders/GLTFLoader.js';
import {clone} from 'three/addons/utils/SkeletonUtils.js';
/** 人物名单（生成的模型经 tools/chars/fit_character.py 整理：只带骨骼和贴图，不带动作，走跑共用 own/locomotion.glb）。
 * 文件在 public/assets/characters/ 下面。重新生成文件后 bytes 要跟着改（它也是网址里的版本号）。 */
export const SOLDIER_MODELS = [
 {id:'own_ct',name:'特警（原创）',file:'own/ct.glb',bytes:1462936},
 {id:'own_t',name:'匪徒（原创）',file:'own/t.glb',bytes:1666808},
 {id:'own_ct2',name:'突击手（原创）',file:'own/ct2.glb',bytes:1542376},
 {id:'own_ct3',name:'侦察员（原创）',file:'own/ct3.glb',bytes:1609796},
 {id:'own_t2',name:'丛林佣兵（原创）',file:'own/t2.glb',bytes:1685812},
 {id:'own_ct4',name:'重甲破门手（原创）',file:'own/ct4.glb',bytes:1376420},
 {id:'own_t3',name:'街头枪手（原创）',file:'own/t3.glb',bytes:1617572},
] as const;
export type SoldierModelId = typeof SOLDIER_MODELS[number]['id'];
/** 蓝队、红队各用哪几个人物。 */
export const SOLDIER_TEAM_ROSTER:Record<'blue'|'red',readonly SoldierModelId[]> = {blue:['own_ct','own_ct2','own_ct3','own_ct4'],red:['own_t','own_t2','own_t3']};

/** 把人物的骨头名字统一成游戏里走跑、握枪、踩地用的那套叫法（mixamorig 开头）。 */
export function prepareRosterSoldier(input:GLTF,id:SoldierModelId):GLTF {
 const model=clone(input.scene) as THREE.Group,skeletons=new Set<THREE.Skeleton>(),weighted=new Set<THREE.Bone>();
 model.traverse(o=>{if(o instanceof THREE.SkinnedMesh){
  skeletons.add(o.skeleton);
  const indices=o.geometry.getAttribute('skinIndex'),weights=o.geometry.getAttribute('skinWeight');
  for(let i=0;i<indices.count;i++)for(let j=0;j<4;j++)if(weights.getComponent(i,j)>0)weighted.add(o.skeleton.bones[indices.getComponent(i,j)]);
 }});
 model.updateMatrixWorld(true);
 for(const skeleton of skeletons){
  // Some unweighted export end/thumbnail joints have identity inverse binds.
  // Recover those local pivots in bind space without changing the shared source.
  const inverses=skeleton.boneInverses.map(inverse=>inverse.clone());
  for(let i=0;i<skeleton.bones.length;i++){
   const bone=skeleton.bones[i],parent=skeleton.bones.indexOf(bone.parent as THREE.Bone);
   const e=inverses[i].elements;
   const placeholder=[1,2,3,4,6,7,8,9,11,12,13,14].every(index=>Math.abs(e[index])<1e-7);
   if(parent>=0&&!weighted.has(bone)&&placeholder)inverses[i]=inverses[parent].clone().invert().multiply(bone.matrix).invert();
  }
  skeleton.boneInverses=inverses;skeleton.pose();
 }
 model.updateMatrixWorld(true);
 model.traverse(o=>{
  if(!(o instanceof THREE.Bone))return;
  // 人物骨骼的名字本来就是这套叫法，只去掉导出时加的序号
  const name=o.name.replace(/_\d+$/,'').replace(/ /g,'_');
  if(name&&name!=='_rootJoint')o.name='mixamorig'+name;
 });
 const corrected=new THREE.Group();corrected.add(model);
 corrected.userData.authoredOutfit=true;corrected.userData.soldierModelId=id;
 return {...input,scene:corrected,scenes:[corrected]};
}
