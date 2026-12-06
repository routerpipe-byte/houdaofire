import {actorBaseY,isAirborne} from '../game/jump';
import {advanceGait,createGait,gaitContactWeight,type GaitState,type GaitProfile} from './locomotion';
import {CharacterDeathController} from './characterDeath';
import {loadRiggedSoldier} from './riggedSoldier';
import {applyTeamUniform} from './teamUniforms';
import {SOLDIER_MODELS,SOLDIER_TEAM_ROSTER,type SoldierModelId} from './soldierRoster';
import * as THREE from 'three';
import {GLTFLoader,type GLTF} from 'three/addons/loaders/GLTFLoader.js';
import {clone} from 'three/addons/utils/SkeletonUtils.js';
import {isHandgun,type Actor,type Team,type WeaponKind} from '../game/types';
import {WEAPONS} from '../game/simulation';
import {createHeldWeapon,updateHeldWeapon,weaponAssetSource,WEAPON_PRESENTATION} from './weapons';
import {THIRD_PERSON_KNIFE} from './knifeMotion';
import {THIRD_PERSON_ITEMS,createThirdPersonItem} from './heldItems';
import type {HeldItem} from '../game/types';
import type {FirstPersonController} from './firstPersonController';

let asset:GLTF|null=null;
const rosterAssets=new Map<SoldierModelId,GLTF>();
const stats={loaded:false,source:'own faction models with authored materials and shared locomotion',bytes:0,triangles:0,bones:49,clips:[] as string[],error:''};
export const characterDiagnostics=()=>({...stats,variants:SOLDIER_TEAM_ROSTER,models:SOLDIER_MODELS.filter(m=>rosterAssets.has(m.id))});
export async function loadCharacterAssets(){
 try{// 动作文件是图生 3D 服务的现成动作，tools/chars/make_locomotion.mjs 整理的；它的骨盆是 Y 朝上
  asset=await new GLTFLoader().loadAsync(import.meta.env.BASE_URL+'assets/characters/own/locomotion.glb?v=20261206');
  // 骨盆只留上下起伏，水平位移归移动和碰撞管。
  for(const clip of asset.animations)for(const track of clip.tracks)if(/hips\.position$/i.test(track.name)){
   const values=track.values,x=values[0],z=values[2];for(let i=0;i<values.length;i+=3){values[i]=x;values[i+2]=z;}
  }
  {
   const donor=asset;
   await Promise.all(SOLDIER_MODELS.map(async definition=>{rosterAssets.set(definition.id,await loadRiggedSoldier(donor,definition.id));}));
   asset=rosterAssets.get(SOLDIER_MODELS[0].id)!;
   stats.source=[...new Set(SOLDIER_MODELS.map(m=>m.file))].join(' + ')+' + retargeted Idle/Walk/Run';
   stats.bones=0;for(const model of rosterAssets.values())model.scene.traverse(o=>{if(o instanceof THREE.Bone)stats.bones++;});
   stats.bytes=[...new Map(SOLDIER_MODELS.map(m=>[m.file,m.bytes])).values()].reduce((sum,bytes)=>sum+bytes,0);
  }
  stats.loaded=true;stats.clips=asset.animations.map(c=>c.name);
 }catch(error){stats.error=String(error);throw error;}
}
interface Arm {upper:THREE.Object3D;lower:THREE.Object3D;hand:THREE.Object3D;side:number;basis:THREE.Quaternion;axis:THREE.Vector3;fingers:THREE.Object3D[];own:{rest:THREE.Quaternion;along:THREE.Vector3;fingers:THREE.Quaternion[];upperHinge:THREE.Vector3;lowerHinge:THREE.Vector3;elbow:THREE.Vector3;reach:number};}
interface SolePoint {mesh:THREE.SkinnedMesh;index:number;}
interface GroundPlane {x:number;z:number;height:number;dx:number;dz:number;}
const OWN_RUN_UPRIGHT=.38;
interface LegContact {upper:THREE.Object3D;lower:THREE.Object3D;foot:THREE.Object3D;anchor:THREE.Vector3;active:boolean;weight:number;last:THREE.Vector3;target:THREE.Vector3;sourceQ:THREE.Quaternion;targetQ:THREE.Quaternion;anchorQ:THREE.Quaternion;points:SolePoint[];restZ:number;gap:number;initialized:boolean;stepping:boolean;stepAge:number;stepStart:THREE.Vector3;stepQ:THREE.Quaternion;}

interface Rig {shoulder:THREE.Vector3;shoulderYaw:number;blade?:number;held?:THREE.Group;heldKind?:HeldItem;prime?:number;groundDrop:number;crouch:number;floor:number;frameDelta:number;turnFoot:number;reachOffset:THREE.Vector3;reachFrom:THREE.Vector3;reachAge:number;reachEnabled:boolean;reachKind:WeaponKind;gait:GaitState;profile:GaitProfile;legs:LegContact[];spines:THREE.Object3D[];initialized:boolean;deathController?:CharacterDeathController;pose:THREE.Group;model:THREE.Object3D;mixer:THREE.AnimationMixer;idle:THREE.AnimationAction;walk:THREE.AnimationAction;run:THREE.AnimationAction;arms:Arm[];head:THREE.Object3D;spine:THREE.Object3D;neck:THREE.Object3D;hip:THREE.Object3D;footL:THREE.Object3D;footR:THREE.Object3D;toeL:THREE.Object3D;toeR:THREE.Object3D;deathBones:{leftThigh:THREE.Object3D;rightThigh:THREE.Object3D;leftShin:THREE.Object3D;rightShin:THREE.Object3D};joints:THREE.Object3D[];baseQ:THREE.Quaternion[];baseP:THREE.Vector3[];gun:THREE.Group;kind:WeaponKind;shadow:THREE.Mesh;death:number;lastTime:number;lastX:number;lastZ:number;speed:number;hitSide:number;hitHead:number;hitFront:number;hitStrength:number;}
const sharedMaterials=new Map<string,THREE.MeshStandardMaterial>();
const patchMaterial=new THREE.MeshStandardMaterial({color:'#b9c0ad',roughness:.75});
const patchGeo=new THREE.BoxGeometry(.10,.06,.01);
const shadowTexture=(()=>{const c=document.createElement('canvas');c.width=c.height=64;const x=c.getContext('2d')!;const g=x.createRadialGradient(32,32,2,32,32,31);g.addColorStop(0,'rgba(15,16,14,.48)');g.addColorStop(.5,'rgba(15,16,14,.18)');g.addColorStop(1,'rgba(15,16,14,0)');x.fillStyle=g;x.fillRect(0,0,64,64);return new THREE.CanvasTexture(c);})();
const shadowMat=new THREE.MeshBasicMaterial({map:shadowTexture,transparent:true,depthWrite:false,toneMapped:false});
const v1=new THREE.Vector3(),v2=new THREE.Vector3(),v3=new THREE.Vector3(),v4=new THREE.Vector3(),v5=new THREE.Vector3(),q1=new THREE.Quaternion(),q2=new THREE.Quaternion(),q3=new THREE.Quaternion();
function bone(model:THREE.Object3D,name:string){let found:THREE.Object3D|undefined;model.traverse(o=>{if(o.name.replace(/[^a-z0-9]/gi,'').toLowerCase()==='mixamorig'+name.toLowerCase())found=o;});if(!found)throw new Error('Missing character joint: '+name);return found;}

const gaitProfiles=new WeakMap<GLTF,GaitProfile>();
/** Measure the actual retargeted support-foot slope in metres per cycle. This
 * follows roster proportions and model scale without editing source clips. */
export function measureCharacterGait(source:GLTF):GaitProfile{
 const cached=gaitProfiles.get(source);if(cached)return cached;
 const model=clone(source.scene);model.scale.setScalar(.982);
 const mixer=new THREE.AnimationMixer(model),feet=[bone(model,'LeftFoot'),bone(model,'RightFoot')];
 const strides:number[]=[];
 for(const name of ['Walk','Run']){
  mixer.stopAllAction();const clip=source.animations.find(c=>c.name===name)!;mixer.clipAction(clip).play();
  const samples:Array<{y:number;z:number}[]>=[];
  for(let i=0;i<120;i++){
   mixer.setTime(clip.duration*i/120);model.updateMatrixWorld(true);
   samples.push(feet.map(foot=>{const p=foot.getWorldPosition(new THREE.Vector3());return {y:p.y,z:p.z};}));
  }
  const run=name==='Run'?1:0,offset=run?.28:.19;
  const support=samples.slice(1).flatMap((sample,i)=>sample.map((p,side)=>({weight:gaitContactWeight((i+.5)/120-offset,side===0?-1:1,run),stride:(p.z-samples[i][side].z)*120}))).filter(p=>p.weight>.95&&p.stride>0).map(p=>p.stride).sort((a,b)=>a-b);
  strides.push(THREE.MathUtils.clamp(support[Math.floor(support.length*.5)]??(name==='Walk'?1.68:2.65),1,3.5));
 }
 mixer.stopAllAction();mixer.uncacheRoot(model);
 const profile={walkStride:strides[0],runStride:strides[1]};gaitProfiles.set(source,profile);return profile;
}

export function createCharacter(team:Team,variant=0,preparedAsset?:GLTF):THREE.Group{
 const look=team;
 const modelId=SOLDIER_TEAM_ROSTER[look][((Math.trunc(variant)%SOLDIER_TEAM_ROSTER[look].length)+SOLDIER_TEAM_ROSTER[look].length)%SOLDIER_TEAM_ROSTER[look].length];
 const selectedAsset=preparedAsset??rosterAssets.get(modelId)??asset;
 const definition=SOLDIER_MODELS.find(m=>m.id===modelId)!;
 if(!selectedAsset)throw new Error('Character assets are not loaded');
 const root=new THREE.Group(),pose=new THREE.Group(),model=clone(selectedAsset.scene);root.name='operator:'+team;root.add(pose);pose.add(model);model.scale.setScalar(.982);
 let sharedSkeleton:THREE.Skeleton|undefined;
 model.traverse(o=>{if(o instanceof THREE.Mesh){o.castShadow=!selectedAsset.scene.userData.importedSoldier;o.receiveShadow=true;o.frustumCulled=false;
  // The glTF's body and visor primitives use identical joints. Keep one bone
  // texture per imported body rather than uploading that palette twice.
  if(o instanceof THREE.SkinnedMesh){if(sharedSkeleton&&sharedSkeleton.bones.length===o.skeleton.bones.length&&sharedSkeleton.bones.every((b,i)=>b===o.skeleton.bones[i]))o.skeleton=sharedSkeleton;else sharedSkeleton??=o.skeleton;}
  if(selectedAsset.scene.userData.importedSoldier)return;
  const original=o.material as THREE.MeshStandardMaterial,key=team+original.name;
  if(!sharedMaterials.has(key)){const m=original.clone();m.color.set(team==='blue'?'#7192a0':'#b99874');m.roughness=.86;m.metalness=.05;if(m.normalMap)m.normalScale.set(.5,.5);sharedMaterials.set(key,m);}o.material=sharedMaterials.get(key)!;
 }});
 if(selectedAsset.scene.userData.authoredOutfit)applyTeamUniform(model,modelId,team);
 root.userData.operatorVariant={id:team+'-'+modelId,name:definition.name,source:definition.file,uniformColor:'authored'};
 let triangles=0;model.traverse(o=>{if(o instanceof THREE.Mesh&&o.visible)triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;});stats.triangles=Math.max(stats.triangles,triangles);
 const mixer=new THREE.AnimationMixer(model),clip=(n:string)=>mixer.clipAction(selectedAsset.animations.find(c=>c.name===n)!);
 const idle=clip('Idle'),walk=clip('Walk'),run=clip('Run');idle.play();walk.play();run.play();walk.paused=true;run.paused=true;walk.setEffectiveWeight(0);run.setEffectiveWeight(0);
 model.updateWorldMatrix(true,true);
 const arms=[-1,1].map(side=>{const prefix=side<0?'Left':'Right',hand=bone(model,prefix+'Hand');
  const finger=hand.worldToLocal(bone(model,prefix+'HandMiddle1').getWorldPosition(new THREE.Vector3())).normalize();
  const across=hand.worldToLocal(bone(model,prefix+'HandIndex1').getWorldPosition(new THREE.Vector3())).sub(hand.worldToLocal(bone(model,prefix+'HandPinky1').getWorldPosition(new THREE.Vector3()))).normalize().multiplyScalar(side<0?1:-1);
  const z=finger.negate(),y=new THREE.Vector3().crossVectors(z,across).normalize(),x=new THREE.Vector3().crossVectors(y,z).normalize();
  // 手指（拇指除外）：持刀时要握成拳头。弯曲轴就是手掌的横向 x。
  const fingers:THREE.Object3D[]=[];hand.traverse(o=>{if(o!==hand&&!/thumb/i.test(o.name))fingers.push(o);});
  const lower=bone(model,prefix+'ForeArm'),upper=bone(model,prefix+'Arm');
  // 记下绑定姿势下手相对前臂的转动、前臂的轴、每节手指的转动和手臂的长度，握东西时用（见 shareWristTwist、poseOwnFingers、ownGripTargets）；
  // 再记下肘的转轴在上臂、前臂各自坐标里的方向（绑定姿势下肘是往身体前方弯的，这时人物还没转向，前方就是 -Z），解手臂时用（见 alignElbowHinge）
  if(hand.parent!==lower)throw new Error('人物的手必须直接挂在前臂骨头上：'+prefix+'Hand');
  const shoulderAt=upper.getWorldPosition(new THREE.Vector3()),elbowAt=lower.getWorldPosition(new THREE.Vector3()),wristAt=hand.getWorldPosition(new THREE.Vector3());
  const hinge=new THREE.Vector3().crossVectors(elbowAt.clone().sub(shoulderAt).normalize(),new THREE.Vector3(0,0,-1)).normalize();
  const reach=shoulderAt.distanceTo(elbowAt)+elbowAt.distanceTo(wristAt),forearm=wristAt.sub(elbowAt).normalize();
  const own:Arm['own']={rest:hand.quaternion.clone(),along:hand.position.clone().normalize(),fingers:fingers.map(joint=>joint.quaternion.clone()),elbow:new THREE.Vector3(),reach,
   upperHinge:hinge.clone().applyQuaternion(upper.getWorldQuaternion(new THREE.Quaternion()).invert()),
   lowerHinge:hinge.clone().addScaledVector(forearm,-hinge.dot(forearm)).normalize().applyQuaternion(lower.getWorldQuaternion(new THREE.Quaternion()).invert())};
  return {upper,lower,hand,side,basis:new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x,y,z)).invert(),axis:x.clone(),fingers,own};});
 const gun=createHeldWeapon('rifle');pose.add(gun);gun.position.set(.09,1.23,-.28);
 const shadow=new THREE.Mesh(new THREE.PlaneGeometry(1.18,1.18),shadowMat);shadow.rotation.x=-Math.PI/2;shadow.position.y=.015;root.add(shadow);
 // Callsign plates are skinned with the vest in outfitOperator.
 mixer.update(0);const joints:THREE.Object3D[]=[];model.traverse(o=>{if(o instanceof THREE.Bone)joints.push(o);});
 root.userData.rig={shoulder:new THREE.Vector3(),shoulderYaw:0,groundDrop:0,crouch:0,floor:0,frameDelta:0,turnFoot:1,reachOffset:new THREE.Vector3(),reachFrom:new THREE.Vector3(),reachAge:.18,reachEnabled:false,reachKind:'rifle',gait:createGait(),profile:measureCharacterGait(selectedAsset),legs:['Left','Right'].map(side=>({upper:bone(model,side+'UpLeg'),lower:bone(model,side+'Leg'),foot:bone(model,side+'Foot'),anchor:new THREE.Vector3(),active:false,weight:0,last:new THREE.Vector3(),target:new THREE.Vector3(),sourceQ:new THREE.Quaternion(),targetQ:new THREE.Quaternion(),anchorQ:new THREE.Quaternion(),points:[],restZ:0,gap:0,initialized:false,stepping:false,stepAge:0,stepStart:new THREE.Vector3(),stepQ:new THREE.Quaternion()})),spines:['Spine','Spine1','Spine2'].map(name=>bone(model,name)),initialized:false,pose,model,mixer,idle,walk,run,arms,head:bone(model,'Head'),spine:bone(model,'Spine2'),neck:bone(model,'Neck'),hip:bone(model,'Hips'),footL:bone(model,'LeftFoot'),footR:bone(model,'RightFoot'),toeL:bone(model,'LeftToeBase'),toeR:bone(model,'RightToeBase'),deathBones:{leftThigh:bone(model,'LeftUpLeg'),rightThigh:bone(model,'RightUpLeg'),leftShin:bone(model,'LeftLeg'),rightShin:bone(model,'RightLeg')},joints,baseQ:joints.map(j=>j.quaternion.clone()),baseP:joints.map(j=>j.position.clone()),gun,kind:'rifle',shadow,death:0,lastTime:0,lastX:0,lastZ:0,speed:0,hitSide:0,hitHead:0,hitFront:-1,hitStrength:1} as Rig;
 const rig=root.userData.rig as Rig;
 // 记下站着不动（待机动作第一帧）时右肩的位置和肩线的角度，端枪时枪跟着右肩走（见 gunAtShoulder），肩线保持这个角度（见 updateCharacter）
 root.updateMatrixWorld(true);rightShoulder(rig,rig.shoulder);rig.shoulderYaw=shoulderYaw(rig);
 prepareFootSupports(root,rig);rig.deathController=new CharacterDeathController(root,rig);rig.deathController.captureAlive();
 root.userData.animation={clip:'Idle',speed:0,reload:0,death:0};
 return root;
}

function turnBone(joint:THREE.Object3D,child:THREE.Object3D,target:THREE.Vector3){
 joint.getWorldPosition(v1);child.getWorldPosition(v2);v2.sub(v1).normalize();v3.copy(target).sub(v1).normalize();
 q1.setFromUnitVectors(v2,v3);joint.getWorldQuaternion(q2);q1.multiply(q2);joint.parent!.getWorldQuaternion(q3).invert();joint.quaternion.copy(q3.multiply(q1));joint.updateWorldMatrix(false,true);
}
const shoulder=new THREE.Vector3(),handTarget=new THREE.Vector3(),elbowTarget=new THREE.Vector3(),line=new THREE.Vector3(),bend=new THREE.Vector3(),hinge=new THREE.Vector3(),hingeNow=new THREE.Vector3(),boneLine=new THREE.Vector3();
/** 把一段手臂绕它自己的长轴转到「肘的转轴对准 target」。
 * turnBone 只管骨头指向哪，绕自身转了多少是从走跑动作里带过来的：跑步摆臂时这个量每一步都在大幅变，
 * 原创人物的袖子、护肘跟着来回拧，手腕分担拧转（shareWristTwist）也跟着忽左忽右。
 * 真人的上臂、前臂绕自身转多少是由肘往哪弯决定的，这里照这个定死，和动作无关。 */
function alignElbowHinge(joint:THREE.Object3D,child:THREE.Object3D,localHinge:THREE.Vector3,target:THREE.Vector3){
 joint.getWorldPosition(v1);child.getWorldPosition(boneLine).sub(v1).normalize();
 joint.getWorldQuaternion(q2);hingeNow.copy(localHinge).applyQuaternion(q2);
 const angle=Math.atan2(v2.crossVectors(hingeNow,target).dot(boneLine),hingeNow.dot(target));
 q1.setFromAxisAngle(boneLine,angle).multiply(q2);joint.parent!.getWorldQuaternion(q3).invert();joint.quaternion.copy(q3.multiply(q1));joint.updateWorldMatrix(false,true);
}
/** 原创人物的肘每秒最多摆这么多弧度（约 800°）：换弹、换枪这些正常动作够用，肘被甩到另一边的那种单帧跳变过不去。 */
const OWN_ELBOW_RATE=14;
function solveArm(root:THREE.Group,arm:Arm,target:THREE.Vector3,delta:number){
 arm.upper.getWorldPosition(shoulder);arm.lower.getWorldPosition(v4);arm.hand.getWorldPosition(v5);const l1=shoulder.distanceTo(v4),l2=v4.distanceTo(v5);
 handTarget.copy(target);root.localToWorld(handTarget);line.copy(handTarget).sub(shoulder);const d=THREE.MathUtils.clamp(line.length(),Math.abs(l1-l2)+.001,(l1+l2)*.995);line.normalize();handTarget.copy(shoulder).addScaledVector(line,d);
 const along=(l1*l1+d*d-l2*l2)/(2*Math.max(d,.001)),height=Math.sqrt(Math.max(0,l1*l1-along*along));
 bend.set(arm.side*.85,-1,.25).transformDirection(root.matrixWorld);bend.addScaledVector(line,-bend.dot(line)).normalize();
 elbowTarget.copy(shoulder).addScaledVector(line,along).addScaledVector(bend,height);
 // 1. 肘不许一帧甩很远。握把离肩膀只有几厘米时（枪被拉回胸前、再跑起来或低头），「肩 → 手」的方向每帧乱摆，按它算出来的肘会甩到另一边。
 //    记住上一帧上臂的指向（人物坐标里），每帧最多转 OWN_ELBOW_RATE × 帧长；这几帧里手可能离握点几厘米，肘追上就回去。平时碰不到这个上限。
 const state=arm.own.elbow;root.getWorldQuaternion(q1);
 v1.copy(elbowTarget).sub(shoulder).normalize();
 if(delta>0&&state.lengthSq()>.5){
  v2.copy(state).applyQuaternion(q1);const angle=v2.angleTo(v1),limit=OWN_ELBOW_RATE*delta;
  if(angle>limit){v3.crossVectors(v2,v1);if(v3.lengthSq()<1e-10)v3.crossVectors(v2,line);v1.copy(v2).applyAxisAngle(v3.normalize(),limit);}
 }
 state.copy(v1).applyQuaternion(q1.invert());
 elbowTarget.copy(shoulder).addScaledVector(v1,l1);
 // 2. 上臂、前臂绕自身转多少由肘往哪弯定死（见 alignElbowHinge）。肘的转轴垂直于上臂和「肘 → 手」；
 //    手臂几乎伸直或完全折起来时这两个方向成一条线、叉出来的量趋于零，所以始终掺一点按肘摆出去的方向算的转轴（两者平时同向），不会突然换算法。
 hinge.crossVectors(v1,v2.copy(handTarget).sub(elbowTarget).normalize()).addScaledVector(v3.crossVectors(bend,line),.15).normalize();
 turnBone(arm.upper,arm.lower,elbowTarget);alignElbowHinge(arm.upper,arm.lower,arm.own.upperHinge,hinge);
 turnBone(arm.lower,arm.hand,handTarget);alignElbowHinge(arm.lower,arm.hand,arm.own.lowerHinge,hinge);
}
/** A fixed fore-end can exceed the shorter roster arms. Translate the held
 * assembly minimally into both reach spheres, then solve both socket contacts.
 * Weapon aim/rotation and all authored recoil/reload tracks remain unchanged. */
function fitHeldWeaponReach(r:Rig){
 const grips=r.gun.userData.grips as {left:THREE.Object3D;right:THREE.Object3D};
 for(let pass=0;pass<3;pass++)for(let i=0;i<r.arms.length;i++){
  const arm=r.arms[i];arm.upper.getWorldPosition(shoulder);arm.lower.getWorldPosition(v4);arm.hand.getWorldPosition(v5);
  const reach=(shoulder.distanceTo(v4)+v4.distanceTo(v5))*.975;
  (i===0?grips.left:grips.right).getWorldPosition(handTarget);line.copy(handTarget).sub(shoulder);
  const distance=line.length();if(distance<=reach)continue;
  line.multiplyScalar((reach-distance)/distance);
  r.gun.getWorldPosition(v4).add(line);r.gun.position.copy(r.pose.worldToLocal(v4));r.gun.updateWorldMatrix(false,true);
 }
}
/** 肩线（左肩 → 右肩）在人物坐标里绕竖轴转了多少弧度：两肩正对前方是 0，左肩在前是负数。 */
function shoulderYaw(r:Rig){
 const root=r.pose.parent!;root.worldToLocal(r.arms[0].upper.getWorldPosition(v1));root.worldToLocal(r.arms[1].upper.getWorldPosition(v2)).sub(v1);
 return Math.atan2(-v2.z,v2.x);
}
/** 右肩在人物坐标里的位置。 */
function rightShoulder(r:Rig,out:THREE.Vector3){return r.pose.parent!.worldToLocal(r.arms[1].upper.getWorldPosition(out));}
/** 枪的位置本来是相对脚下定死的。人低头、抬头、跑起来前倾或者扭身时，右肩前后上下挪十几厘米，枪不跟着，
 * 握把就贴到右肩上（低头、前倾）：手臂折到底，肘往哪摆每帧都不一样，上臂、前臂来回甩。平视跑步端霰弹枪就会碰到。
 * 真人的枪托是抵在右肩上的。所以枪跟着右肩走：站着不动时还在原来的位置，右肩挪多少枪挪多少（蹲下、胯下沉都已经算在右肩里）。 */
function gunAtShoulder(r:Rig,drop:number,pitch:number){
 rightShoulder(r,v2).sub(r.shoulder);
 // 枪托抵肩。枪托长的（狙击枪、霰弹枪）按原来的位置摆，枪托底在右肩后面十几厘米，从背后穿出来：超出 buttBehind 的部分整把枪往前挪。
 // back 是挪完以后枪的原点（握把顶）在右肩前面多远。
 const H=OWN_HOLD,back=.28+r.shoulder.z+Math.max(0,heldGunFact(r.gun).butt-.28-r.shoulder.z-H.buttBehind);
 // 抬头低头时枪绕肩窝转，不绕握把转：绕握把转的话，低头时枪托从肩后、脖子后面翘出来，握把又贴到右肩上、手臂折到底。
 // 转动的中心在右肩正前方、比握把顶高 pivotRise 的地方（枪托抵肩的高度）；平视时这一步不挪枪。
 const angle=pitch*.75,sin=Math.sin(angle),cos=Math.cos(angle);
 r.gun.position.set(.09+v2.x,1.23+v2.y+H.pivotRise*(1-cos)+back*sin,r.shoulder.z+v2.z-H.pivotRise*sin-back*cos);
}
/** 原创人物用：一把枪刚造出来（还没被开枪、换弹、拉栓挪过）时，两只手的握点在枪里的位置、枪托底在枪的原点后面多远。每种枪、每套模型只量一次。 */
const heldGunFacts=new Map<string,{grip:THREE.Vector3;support:THREE.Vector3;butt:number}>();
function heldGunFact(gun:THREE.Group):{grip:THREE.Vector3;support:THREE.Vector3;butt:number}{
 if(gun.userData.heldFacts)return gun.userData.heldFacts;
 const key=gun.userData.assetKind+':'+gun.userData.assetSource;let facts=heldGunFacts.get(key);
 if(!facts){
  const fresh=createHeldWeapon(gun.userData.assetKind as WeaponKind);fresh.updateMatrixWorld(true);
  facts={grip:(fresh.userData.grips.right as THREE.Object3D).parent!.position.clone(),support:(fresh.userData.grips.left as THREE.Object3D).parent!.position.clone(),butt:new THREE.Box3().setFromObject(fresh).max.z};heldGunFacts.set(key,facts);
 }
 return gun.userData.heldFacts=facts;
}
const reachBase=new THREE.Vector3(),reachTarget=new THREE.Vector3();
function updateHeldWeaponReach(r:Rig,enabled:boolean,delta:number,reset:boolean){
 reachBase.copy(r.gun.position);reachTarget.set(0,0,0);
 if(enabled){fitHeldWeaponReach(r);reachTarget.copy(r.gun.position).sub(reachBase);}
 if(reset){r.reachOffset.copy(reachTarget);r.reachFrom.copy(reachTarget);r.reachAge=.18;}
 else{
  if(enabled!==r.reachEnabled||r.kind!==r.reachKind){r.reachFrom.copy(r.reachOffset);r.reachAge=0;}
  r.reachAge=Math.min(.18,r.reachAge+Math.max(0,Math.min(.1,delta)));
  r.reachOffset.copy(r.reachFrom).lerp(reachTarget,THREE.MathUtils.smoothstep(r.reachAge,0,.18));
 }
 r.reachEnabled=enabled;r.reachKind=r.kind;
 r.gun.position.copy(reachBase).add(r.reachOffset);r.gun.updateWorldMatrix(false,true);
}
/** Rotation axes live in the actor frame, never imported bone-local axes. */
function rotateActorJoint(root:THREE.Group,joint:THREE.Object3D,x:number,y:number,z:number,angle:number){
 root.getWorldQuaternion(q1);v1.set(x,y,z).applyQuaternion(q1);
 joint.getWorldQuaternion(q2);q1.setFromAxisAngle(v1,angle).multiply(q2);
 joint.parent!.getWorldQuaternion(q3).invert();joint.quaternion.copy(q3.multiply(q1));joint.updateWorldMatrix(false,true);
}
const legOrigin=new THREE.Vector3(),legKnee=new THREE.Vector3(),legFoot=new THREE.Vector3(),legTarget=new THREE.Vector3(),legLine=new THREE.Vector3(),legBend=new THREE.Vector3(),legMiddle=new THREE.Vector3(),footOrientation=new THREE.Quaternion(),solePoint=new THREE.Vector3(),kneePole=new THREE.Vector3(),kneeUp=new THREE.Vector3(),kneeAcross=new THREE.Vector3(),kneeCenter=new THREE.Vector3();
/** Select extremal vertices once, retaining the actual weighted shoe surface.
 * At runtime each foot needs only a small convex support set, not a mesh scan. */
function prepareFootSupports(root:THREE.Group,r:Rig){
 root.updateMatrixWorld(true);const hip=r.hip.getWorldPosition(new THREE.Vector3());
 for(const leg of r.legs){
  const ankle=leg.foot.getWorldPosition(new THREE.Vector3());leg.restZ=ankle.z-hip.z;
  const candidates:Array<SolePoint&{point:THREE.Vector3}>=[];
  r.model.traverse(o=>{if(!(o instanceof THREE.SkinnedMesh))return;
   const indices=o.geometry.getAttribute('skinIndex'),weights=o.geometry.getAttribute('skinWeight');
   for(let i=0;i<indices.count;i++){
    let influence=0;for(let j=0;j<4;j++){const b=o.skeleton.bones[indices.getComponent(i,j)];if(b===leg.lower||b===leg.foot||b.parent===leg.foot)influence+=weights.getComponent(i,j);}
    if(influence<.5)continue;
    const p=o.getVertexPosition(i,new THREE.Vector3()).applyMatrix4(o.matrixWorld);
    if(p.y<ankle.y+.075)candidates.push({mesh:o,index:i,point:p});
   }
  });
  const selected=new Set<number>();
  for(const y of [-1,-.35,0,.35,1])for(let angle=0;angle<16;angle++){
   const direction=new THREE.Vector3(Math.cos(angle*Math.PI/8),y,Math.sin(angle*Math.PI/8));
   let index=-1,value=-Infinity;candidates.forEach((p,i)=>{const d=p.point.dot(direction);if(d>value){value=d;index=i;}});if(index>=0)selected.add(index);
  }
  leg.points=[...selected].map(i=>({mesh:candidates[i].mesh,index:candidates[i].index}));
 }
}
function soleGap(leg:LegContact,ground:GroundPlane){
 let gap=Infinity;
 for(const sample of leg.points){sample.mesh.getVertexPosition(sample.index,solePoint).applyMatrix4(sample.mesh.matrixWorld);const floor=ground.height+(solePoint.x-ground.x)*ground.dx+(solePoint.z-ground.z)*ground.dz;gap=Math.min(gap,solePoint.y-floor);}
 return Number.isFinite(gap)?gap:leg.foot.getWorldPosition(solePoint).y-ground.height-.085;
}
/** World-space two-bone IK with a semantic forward knee pole, independent of
 * the three imported skeleton axis conventions. All bone lengths are fixed. */
function solveLeg(root:THREE.Group,r:Rig,leg:LegContact,target:THREE.Vector3,orientation:THREE.Quaternion,ground:GroundPlane){
 leg.upper.getWorldPosition(legOrigin);leg.lower.getWorldPosition(legKnee);leg.foot.getWorldPosition(legFoot);
 const l1=legOrigin.distanceTo(legKnee),l2=legKnee.distanceTo(legFoot);
 legLine.copy(target).sub(legOrigin);const d=THREE.MathUtils.clamp(legLine.length(),Math.abs(l1-l2)+.001,l1+l2-.001);legLine.normalize();
 legTarget.copy(legOrigin).addScaledVector(legLine,d);
 const along=(l1*l1+d*d-l2*l2)/(2*d),height=Math.sqrt(Math.max(0,l1*l1-along*along));
 legBend.copy(legKnee).sub(legOrigin);legBend.addScaledVector(legLine,-legBend.dot(legLine));
 const yaw=r.gait.bodyYaw??root.rotation.y;
 kneePole.set(-Math.sin(yaw),0,-Math.cos(yaw));kneePole.addScaledVector(legLine,-kneePole.dot(legLine)).normalize();
 // Keep a continuous forward pole. Switching from the source knee to a
 // forward pole at a dot-product sign change makes a bent swing knee snap.
 if(legBend.lengthSq()<1e-6)legBend.copy(kneePole);else legBend.normalize().lerp(kneePole,.8+.2*r.crouch).normalize();
 // The knee must remain above the floor too: a low hip and a trailing
 // ankle otherwise choose the valid IK circle solution below the ground.
 kneeCenter.copy(legOrigin).addScaledVector(legLine,along);
 kneeUp.set(-ground.dx,1,-ground.dz);const floorConstant=ground.height-ground.dx*ground.x-ground.dz*ground.z+.145;
 const planeAtCenter=kneeUp.dot(kneeCenter);kneeUp.addScaledVector(legLine,-kneeUp.dot(legLine));
 const verticalSpan=height*kneeUp.length();kneeUp.normalize();
 const needed=THREE.MathUtils.clamp((floorConstant-planeAtCenter)/Math.max(.0001,verticalSpan),-1,.999);
 const current=legBend.dot(kneeUp);
 if(current<needed){kneeAcross.copy(legBend).addScaledVector(kneeUp,-current).normalize();legBend.copy(kneeUp).multiplyScalar(needed).addScaledVector(kneeAcross,Math.sqrt(1-needed*needed)).normalize();}
 legMiddle.copy(kneeCenter).addScaledVector(legBend,height);
 turnBone(leg.upper,leg.lower,legMiddle);turnBone(leg.lower,leg.foot,legTarget);
 leg.foot.parent!.getWorldQuaternion(q1).invert();leg.foot.quaternion.copy(q1.multiply(orientation));leg.foot.updateWorldMatrix(false,true);
}
const surfaceTarget=new THREE.Vector3(),surfaceOrientation=new THREE.Quaternion(),surfaceTilt=new THREE.Quaternion(),surfaceNormal=new THREE.Vector3();
function groundLeg(root:THREE.Group,r:Rig,leg:LegContact,ground:GroundPlane){
 surfaceTarget.copy(leg.target);surfaceTarget.y+=ground.height-r.floor;
 surfaceNormal.set(-ground.dx,1,-ground.dz).normalize();surfaceTilt.setFromUnitVectors(v1.set(0,1,0),surfaceNormal);
 surfaceOrientation.copy(surfaceTilt).multiply(leg.targetQ);
 solveLeg(root,r,leg,surfaceTarget,surfaceOrientation,ground);
 // Place the lowest actual shoe support on the local plane. Swing feet only
 // receive an upward safety correction, preserving their authored clearance.
 for(let i=0;i<2;i++){
  const gap=soleGap(leg,ground),correction=.004-gap;
  if(correction>0||leg.weight>.001){surfaceTarget.y+=correction>0?correction:correction*leg.weight;solveLeg(root,r,leg,surfaceTarget,surfaceOrientation,ground);}
 }
 leg.gap=soleGap(leg,ground);leg.foot.getWorldPosition(leg.last);leg.initialized=true;
}
function beginFootStep(leg:LegContact){leg.stepping=true;leg.stepAge=0;leg.stepStart.copy(leg.last);leg.stepQ.copy(leg.anchorQ);leg.active=false;}
function applyFootContacts(root:THREE.Group,r:Rig,disabled:boolean,run:number){
 if(disabled){r.groundDrop=0;r.legs.forEach(leg=>{leg.active=false;leg.weight=0;leg.stepping=false;leg.initialized=false;});return;}
 root.updateMatrixWorld(true);
 const still=r.gait.speed<.16,bodyYaw=r.gait.bodyYaw??root.rotation.y,travelYaw=(r.gait.travelYaw??bodyYaw)+(r.gait.backward?Math.PI:0);
 const bx=Math.sin(bodyYaw),bz=Math.cos(bodyYaw),tx=Math.sin(travelYaw),tz=Math.cos(travelYaw),crouchBack=.065*r.crouch;
 r.hip.getWorldPosition(legOrigin);
 for(const leg of r.legs){
  leg.foot.getWorldPosition(leg.target);leg.foot.getWorldQuaternion(leg.sourceQ);
  // Only redirect the longitudinal excursion; lateral stance width remains in
  // the pelvis frame. This gives sideways/curved travel the correct foot speed.
  if(!still){const z=(leg.target.x-legOrigin.x)*bx+(leg.target.z-legOrigin.z)*bz-leg.restZ;leg.target.x+=z*(tx-bx);leg.target.z+=z*(tz-bz);}
  leg.target.y+=.43*r.crouch;leg.target.x-=Math.sin(root.rotation.y)*crouchBack;leg.target.z-=Math.cos(root.rotation.y)*crouchBack;
  leg.targetQ.copy(leg.sourceQ);
 }
 // At rest keep both soles planted until the aiming turn requires a short
 // alternating step. Never rotate the whole pair of shoes around the actor.
 if(still&&!r.legs.some(leg=>leg.stepping))for(let n=1;n<=2;n++){
  const i=(r.turnFoot+n)%2,leg=r.legs[i];
  if(leg.initialized&&leg.active&&(Math.hypot(leg.target.x-leg.anchor.x,leg.target.z-leg.anchor.z)>.12||leg.anchorQ.angleTo(leg.sourceQ)>.62)){beginFootStep(leg);r.turnFoot=i;break;}
 }
 for(let i=0;i<r.legs.length;i++){
  const leg=r.legs[i],weight=still?1:gaitContactWeight(r.gait.phase,i===0?-1:1,run);
  if(leg.stepping){
   leg.stepAge=Math.min(.24,leg.stepAge+r.frameDelta);const t=leg.stepAge/.24,u=t*t*(3-2*t);
   leg.target.lerpVectors(leg.stepStart,leg.target,u);leg.target.y+=Math.sin(Math.PI*t)*.065;
   leg.targetQ.copy(leg.stepQ).slerp(leg.sourceQ,u);leg.weight=0;
   if(t>=1){leg.stepping=false;leg.active=true;leg.anchor.copy(leg.target);leg.anchorQ.copy(leg.targetQ);}
  }else{
   leg.weight=weight;
   if(weight>.001){
    if(!leg.active){leg.anchor.copy(still&&leg.initialized?leg.last:leg.target);leg.anchorQ.copy(leg.sourceQ);leg.active=true;}
    const offset=Math.hypot(leg.target.x-leg.anchor.x,leg.target.z-leg.anchor.z);
    if(offset>.38&&leg.initialized){beginFootStep(leg);leg.target.copy(leg.last);leg.weight=0;}
    else{leg.target.x=THREE.MathUtils.lerp(leg.target.x,leg.anchor.x,weight);leg.target.z=THREE.MathUtils.lerp(leg.target.z,leg.anchor.z,weight);leg.targetQ.slerp(leg.anchorQ,weight);}
   }else leg.active=false;
  }
 }
 // With the soles on the ground, a retargeted standing hip can be a few cm
 // too high for a planted leg. Lower only the hip to keep that contact within
 // reach, before the weapon/arm solve; never drag the planted ankle instead.
 let neededDrop=0;
 for(const leg of r.legs){
  if(leg.weight<.05)continue;
  leg.upper.getWorldPosition(legOrigin);leg.lower.getWorldPosition(legKnee);leg.foot.getWorldPosition(legFoot);
  const length=legOrigin.distanceTo(legKnee)+legKnee.distanceTo(legFoot)-.008;
  const ankleY=legFoot.y-soleGap(leg,{x:leg.target.x,z:leg.target.z,height:r.floor,dx:0,dz:0})+.004;
  const horizontal=(leg.target.x-legOrigin.x)**2+(leg.target.z-legOrigin.z)**2;
  const reachableY=ankleY+Math.sqrt(Math.max(.01,length*length-horizontal));
  neededDrop=Math.max(neededDrop,(legOrigin.y-reachableY)*leg.weight);
 }
 // Acquire the required reach immediately; release pelvis compensation at a
 // bounded speed so a support-to-swing transition cannot pop a straight knee.
 r.groundDrop=Math.max(THREE.MathUtils.clamp(neededDrop,0,.22),r.groundDrop-.55*r.frameDelta);
 if(r.groundDrop>0){r.hip.getWorldPosition(v1);v1.y-=r.groundDrop;r.hip.position.copy(r.hip.parent!.worldToLocal(v1));r.hip.updateWorldMatrix(false,true);}
 for(const leg of r.legs)groundLeg(root,r,leg,{x:leg.target.x,z:leg.target.z,height:r.floor,dx:0,dz:0});
}
const handL=new THREE.Vector3(),handR=new THREE.Vector3(),frameM=new THREE.Matrix4(),itemAt=new THREE.Vector3(),mixA=[0,0,0],mixB=[0,0,0];
const mix=(a:readonly number[],b:readonly number[],t:number,out:number[])=>{for(let i=0;i<3;i++)out[i]=a[i]+(b[i]-a[i])*t;return out;};
/** 把手指再弯一些（握拳）。每节手指绕手掌横向转，轴先换到这节手指父骨骼的坐标里。 */
function curlFingers(arm:Arm,angle:number){
 if(!angle)return;
 arm.hand.getWorldQuaternion(q2);
 for(const joint of arm.fingers){
  joint.parent!.getWorldQuaternion(q3).invert();
  v1.copy(arm.axis).applyQuaternion(q2).applyQuaternion(q3).normalize();
  joint.quaternion.premultiply(q1.setFromAxisAngle(v1,-angle));
 }
 arm.hand.updateWorldMatrix(false,true);
}
/** 握枪时手腕要拧很多（端步枪托护木的左手拧一百多度），全压在手腕那一圈顶点上，手腕会被拧扁。
 * 把绕前臂轴的那部分转动分一半给前臂：手的位置和朝向都不变，只是小臂跟着转过去一些，和真人一样。
 *
 * 分给前臂的角度必须随总拧转连续变化，不能有坎：直接取半角的话，总拧转越过 ±180° 时半角从 +90° 跳到 -90°，前臂一帧里翻个面。
 * 做法：总拧转先折到以 WRIST_TWIST_CENTRE 为中心的一圈里（各种握法逐帧量下来，左手在 -165°～+105°，右手在 -120°～+110°，中心各取中间附近）；
 * 离中心 140° 以内分一半；再往外到正对面（180°）这 40° 里线性收回到零，圈的两头就接上了。
 * 前提是前臂自身的转动已经由 solveArm 定死（alignElbowHinge），不然总拧转会跟着跑步动作乱摆。 */
const WRIST_TWIST_CENTRE=[-.44,0] as const,WRIST_TWIST_LINEAR=2.44;
function shareWristTwist(arm:Arm){
 const t=arm.own;
 const centre=WRIST_TWIST_CENTRE[arm.side<0?0:1];
 // 手比绑定姿势多转的那部分（在前臂的坐标里），取它绕前臂轴的角度
 q1.copy(arm.hand.quaternion).multiply(q2.copy(t.rest).invert());
 let offset=2*Math.atan2(q1.x*t.along.x+q1.y*t.along.y+q1.z*t.along.z,q1.w)-centre;
 offset-=2*Math.PI*Math.round(offset/(2*Math.PI));
 const size=Math.abs(offset),share=size<=WRIST_TWIST_LINEAR?offset*.5:Math.sign(offset)*WRIST_TWIST_LINEAR*.5*(Math.PI-size)/(Math.PI-WRIST_TWIST_LINEAR);
 q3.setFromAxisAngle(t.along,centre*.5+share);
 arm.lower.quaternion.multiply(q3);arm.hand.quaternion.premultiply(q3.invert());arm.lower.updateWorldMatrix(false,true);
}
/** 原创人物握枪时每节手指比绑定姿势多弯多少（左手、右手）。 */
const OWN_GRIP_CURL=[.4,.62] as const;
/** 枪上的握点定的是：扳机手手心朝下、摆在握把右边偏下，托枪手的手腕在护木下面几厘米。
 * 人物的手有手指、有手套细节，照着摆近看就是拳头悬在握把旁边、左手没托住。
 * 所以端枪时在握点的基础上再调一下（握点数据本身在武器那边，不动）：
 *  扳机手：绕手指方向转 90°，手心朝左贴住握把；手腕横向挪到离枪身中线 triggerSide 的地方（握把半个厚度加半个手掌），
 *          再按握点自己的坐标挪 triggerShift（+Y 往上，+Z 往手腕方向退：新人物的手长，掌心离手腕更远）。
 *  托枪手：沿手心方向往护木贴 supportLift。
 * 这几个数和后来加的都在下面的 OWN_HOLD 里。 */
const OWN_TRIGGER_ROLL=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1),-Math.PI/2);
/** 原创人物端枪用的数，集中放在这里（米、弧度）。握点数据在武器那边，这里只管人物的手和枪在身上的位置。
 *  triggerSide / triggerShift / supportLift：见上面那段说明。
 *  palm：狙击枪、霰弹枪的扳机手握点是通用值，没按枪身量过（原创枪模的表里抄的也是这组数），手会悬在扳机护圈下面。
 *        这里直接给出掌心该贴在握把的哪儿：枪自己坐标里的 [上, 后]（原点在握把顶、扳机后方），是对着枪模调的。
 *        武器那边以后把这两把枪的握点量准了也不要紧：这里给的是绝对位置，和握点的数无关（握把本身挪了才要重调，有测试盯着）。
 *  pistolSupport：双手持手枪时，托枪手在握点基础上挪 [往枪身贴（负数是往外让）, 往上, 往手腕方向退]。
 *        手枪的托枪握点在扳机护圈前下方，手照着放会变成一个拳头顶在枪口下面；
 *        往后退、往下放、往外让出右手手指的厚度，左手才包在右手外面。pistolCurl 是这时左手每节手指多弯多少。
 *  buttBehind / pivotRise：见 gunAtShoulder。
 *  blade：端这种枪时上身朝右多转多少（左肩在前）。霰弹枪的护木离枪托底 0.75 米，正对前方站着左手够不到，要侧一点身。 */
export const OWN_HOLD={
 triggerSide:.03,triggerShift:[.022,.015],supportLift:.025,
 palm:{sniper:[-.05,.14],shotgun:[-.03,.11]} as Partial<Record<WeaponKind,number[]>>,
 pistolSupport:[-.025,-.015,.04],pistolCurl:.5,
 buttBehind:.055,pivotRise:.04,
 blade:{shotgun:.35} as Partial<Record<WeaponKind,number>>,
};
const gunUp=new THREE.Vector3(),gunBack=new THREE.Vector3();
function ownGripTargets(root:THREE.Group,r:Rig,left:THREE.Vector3,right:THREE.Vector3){
 const grips=r.gun.userData.grips as {left:THREE.Object3D;right:THREE.Object3D},H=OWN_HOLD;
 // 握点挂在「握把」那一组下面，这一组又挂在枪身上：它在枪身里的 x 就是离中线多远。拉栓时这只手会离开握把去够枪栓，所以横向最多挪 2 厘米。
 const hold=grips.right.parent!;grips.right.getWorldPosition(v1);hold.parent!.getWorldQuaternion(q1);grips.right.getWorldQuaternion(q2);
 gunUp.set(0,1,0).applyQuaternion(q1);gunBack.set(0,0,1).applyQuaternion(q1);
 v1.addScaledVector(v2.set(1,0,0).applyQuaternion(q1),THREE.MathUtils.clamp(H.triggerSide-hold.position.x,-.02,.02)).addScaledVector(v2.set(0,1,0).applyQuaternion(q2),H.triggerShift[0]).addScaledVector(v2.set(0,0,1).applyQuaternion(q2),H.triggerShift[1]);
 // 握点是通用值的枪（见 OWN_HOLD.palm）：把手从通用握点挪到 palm 给的地方。手离开握把去拉栓、装弹时（握点被动作挪走 1～6 厘米）逐渐不挪，跟着动作走。
 const palm=H.palm[r.kind];
 if(palm){const rest=heldGunFact(r.gun).grip,stay=1-THREE.MathUtils.smoothstep(hold.position.distanceTo(rest),.01,.06);v1.addScaledVector(gunUp,(palm[0]-rest.y)*stay).addScaledVector(gunBack,(palm[1]-rest.z)*stay);}
 right.copy(root.worldToLocal(v1));
 grips.left.getWorldPosition(v1);grips.left.getWorldQuaternion(q2);
 // 左手去抽弹匣、拉栓、拉套筒时（握点被动作挪走）同样逐渐不挪
 const stay=1-THREE.MathUtils.smoothstep(grips.left.parent!.position.distanceTo(heldGunFact(r.gun).support),.01,.06);
 if(isHandgun(r.kind)){
  v1.addScaledVector(v2.set(0,-1,0).applyQuaternion(q2),H.pistolSupport[0]*stay).addScaledVector(gunUp,H.pistolSupport[1]*stay).addScaledVector(v2.set(0,0,1).applyQuaternion(q2),H.pistolSupport[2]*stay);
 }
 else{
  v1.addScaledVector(v2.set(0,-1,0).applyQuaternion(q2),H.supportLift);
  // 枪不为了让左手够到护木而往回拉（那样枪托会顶进肩膀）：够不到时左手顺着枪身往回挪到刚好够得着的地方，和真人一样。
  const arm=r.arms[0],reach=arm.own.reach*.97;arm.upper.getWorldPosition(v2);v3.copy(v1).sub(v2);
  const along=v3.dot(gunBack),beyond=v3.lengthSq()-reach*reach;
  if(beyond>0)v1.addScaledVector(gunBack,(-along-Math.sqrt(Math.max(0,along*along-beyond)))*stay);
 }
 left.copy(root.worldToLocal(v1));
}
/** 原创人物的手指是一节一节分开的，绑定姿势本来就半握着；动作来源里跑步那段每节还要再弯七八十度，叠上去手指会拧进手心。
 * 所以握东西时手指不跟动作走：先回到绑定姿势，再按握的东西弯一个固定的角度（握枪用 OWN_GRIP_CURL，持刀、手雷、C4 用它们自己的）。 */
function poseOwnFingers(arm:Arm,index:number,curl:number){
 arm.fingers.forEach((joint,i)=>joint.quaternion.copy(arm.own.fingers[i]));
 return curl||OWN_GRIP_CURL[index];
}
/** 按“手指指向 + 手背朝向”（人物坐标）算出手的朝向。握点坐标约定：-Z 指向手指，+Y 是手背。 */
function handFrame(fingers:readonly number[],back:readonly number[],out:THREE.Quaternion){
 v1.set(-fingers[0],-fingers[1],-fingers[2]).normalize();
 v2.set(back[0],back[1],back[2]);v2.addScaledVector(v1,-v2.dot(v1)).normalize();
 v3.crossVectors(v2,v1);
 return out.setFromRotationMatrix(frameM.makeBasis(v3,v2,v1));
}
export function registerCharacterHit(root:THREE.Group,side:number,headshot=false,front=-1,strength=1):void{
 const r=root.userData.rig as Rig;
 r.hitSide=THREE.MathUtils.clamp(side,-1,1); r.hitHead=headshot?1:0;r.hitFront=THREE.MathUtils.clamp(front,-1,1);r.hitStrength=THREE.MathUtils.clamp(strength,1,1.4);
}
/** Each shoe receives its own local terrain plane and leg solve. The actor
 * and torso never inherit an average foot-height correction. */
export function solveCharacterFootIK(root:THREE.Group,controller:FirstPersonController,_delta:number):void{
 const r=root.userData.rig as Rig;if(!r||r.death>0||root.userData.airborne)return;
 for(const leg of r.legs){
  const x=leg.target.x,z=leg.target.z,y=Math.max(r.floor,leg.target.y)+.4;
  const height=controller.groundHeight(x,y,z);if(height===null)continue;
  const right=controller.groundHeight(x+.12,y,z),front=controller.groundHeight(x,y,z+.12);
  const dx=right===null?0:THREE.MathUtils.clamp((right-height)/.12,-.65,.65),dz=front===null?0:THREE.MathUtils.clamp((front-height)/.12,-.65,.65);
  groundLeg(root,r,leg,{x,z,height,dx,dz});
 }
 r.deathController?.captureAlive();
 if(root.userData.animation)root.userData.animation.soleClearance=r.legs.map(leg=>+leg.gap.toFixed(4));
}
/**
 * unseen：这个人现在不在镜头里（或者是第一人称的自己，身体本来就不画）。骨骼解算（脚贴地、手握枪）是每帧最贵的一项，
 * 十个人全算要占掉三分之一的帧时间，所以看不见的人只记账：位置、朝向、步态照常往前走，骨骼停在上一次算的样子。
 * 调用的人（main.ts）每秒还会让看不见的人完整算几次，倒地动画的起始姿势、枪口位置才不会太旧。
 * 倒地的人不走这条路：他们本来就便宜，而且倒地动画不能断。
 */
export function updateCharacter(root:THREE.Group,a:Actor,time:number,delta:number,unseen=false){
 const r=root.userData.rig as Rig;const reset=!r.initialized||a.health>0&&r.death>0||time<r.lastTime||Math.hypot(a.x-r.lastX,a.z-r.lastZ)>4;
 if(unseen&&!reset&&a.health>0){
  const simDelta=time-r.lastTime;
  advanceGait(r.gait,a.x-r.lastX,a.z-r.lastZ,a.yaw,simDelta>0?simDelta:0,a.moving&&!isAirborne(a),r.profile);
  r.speed=r.gait.speed;r.lastX=a.x;r.lastZ=a.z;r.lastTime=time;
  root.position.set(a.x,actorBaseY(a),a.z);root.userData.airborne=isAirborne(a);root.rotation.y=a.yaw;
  r.shadow.position.y=.015-actorBaseY(a);r.floor=actorBaseY(a);r.crouch=a.crouched?1:0;r.groundDrop=0;
  // 枪口大致跟着抬头低头走：别人开枪的曳光弹是从枪口位置画出来的
  r.gun.rotation.x=a.pitch*.75;
  // 脚的落点记录作废：重新进镜头时按当时的动作直接落脚，不从很久以前的位置迈一步过来
  for(const leg of r.legs){leg.active=false;leg.weight=0;leg.initialized=false;leg.stepping=false;}
  // 肘的摆向记录同样作废（见 solveArm）
  for(const arm of r.arms)arm.own.elbow.set(0,0,0);
  return;
 }
 r.joints.forEach((j,i)=>{j.quaternion.copy(r.baseQ[i]);j.position.copy(r.baseP[i]);});
 if(reset){r.death=0;r.groundDrop=0;r.speed=0;r.gait=createGait((a.id*.23)%1,a.yaw);r.mixer.setTime(0);r.deathController?.reset();r.legs.forEach(leg=>{leg.active=false;leg.weight=0;leg.initialized=false;leg.stepping=false;});r.crouch=a.crouched?1:0;r.turnFoot=1;r.initialized=true;r.arms.forEach(arm=>arm.own.elbow.set(0,0,0));}
 const moving=a.moving&&a.health>0&&!isAirborne(a),simDelta=time-r.lastTime;
 const weights=advanceGait(r.gait,reset?0:a.x-r.lastX,reset?0:a.z-r.lastZ,a.yaw,simDelta>0&&!reset?simDelta:0,moving,r.profile);
 r.speed=r.gait.speed;r.lastX=a.x;r.lastZ=a.z;r.lastTime=time;
 const runWeight=weights.run;
 r.idle.setEffectiveWeight(weights.idle);r.walk.setEffectiveWeight(weights.walk);r.run.setEffectiveWeight(weights.run);
 // Match the left-foot forward pose in both retargeted clips; one distance-driven
 // phase prevents the two gaits drifting into opposite steps during blending.
 r.walk.time=((r.gait.phase+.19)%1)*r.walk.getClip().duration;
 r.run.time=((r.gait.phase+.28)%1)*r.run.getClip().duration;
 if(a.health>0)r.mixer.update(Math.max(0,Math.min(.1,delta)));else if(reset)r.mixer.update(0);
 r.joints.forEach((j,i)=>{r.baseQ[i].copy(j.quaternion);r.baseP[i].copy(j.position);});
 root.position.set(a.x,actorBaseY(a),a.z);root.userData.airborne=isAirborne(a);
 r.shadow.position.y=.015-actorBaseY(a);
 // Spectator look can continue changing the player yaw; a falling body keeps its impact frame.
 if(a.health>0||r.death===0)root.rotation.y=a.yaw;
 if(a.health<=0){
  if(r.held)r.held.visible=false;
  updateHeldWeapon(r.gun,a,time);
  r.death=r.deathController!.update(delta,a.id,r.hitSide,r.hitFront,r.hitStrength);
  r.shadow.scale.set(1.5,1.8,1);
  root.userData.animation={clip:'Death',speed:0,reload:0,recoil:0,death:+r.death.toFixed(3),direction:r.hitFront>.15?'backward':'forward'};
  return;
 }
 r.death=0;r.frameDelta=Math.max(0,Math.min(.1,delta));r.floor=actorBaseY(a);
 r.crouch=THREE.MathUtils.damp(r.crouch,a.crouched?1:0,12,r.frameDelta);
 const death=0,drop=.43*r.crouch;
 r.pose.position.set(0,0,0);r.pose.rotation.set(0,0,0);
 // The pelvis retains a continuous world heading as aim changes. Share the
 // counter-rotation across the spine instead of twisting one chest joint.
 root.updateWorldMatrix(true,true);
 rotateActorJoint(root,r.hip,0,1,0,r.gait.heading);
 for(const spine of r.spines)rotateActorJoint(root,spine,0,1,0,-r.gait.heading/3);
 // Acceleration moves the chest over the support leg; braking gently brings it
 // back. Only the presentation bones move, never the actor/collision position.
 rotateActorJoint(root,r.spines[0],1,0,0,-(r.gait.leanForward??0)*.65);
 rotateActorJoint(root,r.spines[0],0,0,1,-(r.gait.leanSide??0)*.65);
 rotateActorJoint(root,r.spine,1,0,0,-(r.gait.leanForward??0)*.35);
 rotateActorJoint(root,r.spine,0,0,1,-(r.gait.leanSide??0)*.35);
 // 原创那套跑步动作（图生 3D 服务给的预设）上身前倾三四十度，像弯腰冲刺；跑起来时把胸腰往回扳一些（OWN_RUN_UPRIGHT，弧度），腿不动
 if(runWeight>1e-3){rotateActorJoint(root,r.spines[0],1,0,0,OWN_RUN_UPRIGHT*.6*runWeight);rotateActorJoint(root,r.spine,1,0,0,OWN_RUN_UPRIGHT*.4*runWeight);}
 if(r.crouch>1e-5){
  r.hip.getWorldPosition(v1);v1.y-=drop;v1.x+=Math.sin(a.yaw)*.065*r.crouch;v1.z+=Math.cos(a.yaw)*.065*r.crouch;r.hip.position.copy(r.hip.parent!.worldToLocal(v1));r.hip.updateWorldMatrix(false,true);
  rotateActorJoint(root,r.spines[0],1,0,0,-.12*r.crouch);rotateActorJoint(root,r.spine,1,0,0,-.06*r.crouch);
 }

 // 肩线不跟着走跑动作来回拧。动作来源是空手跑的，两肩一前一后各摆十来厘米；枪是抵在右肩上的，左手托在护木上，
 // 肩这么摆的话左手每一步都要在枪身上来回滑二三十厘米。端着枪跑的人上身本来就是稳的：把肩线转回站着时的角度（端某些枪再多侧一点，见 OWN_HOLD.blade），
 // 上身三节各分三分之一；脖子和头反过来转同样多，脸的朝向和原来一样。
 {
  const wanted=a.item||a.weapon==='knife'?0:OWN_HOLD.blade[a.weapon]??0;r.blade=reset?wanted:THREE.MathUtils.damp(r.blade??0,wanted,8,r.frameDelta);
  const turn=r.shoulderYaw-r.blade-shoulderYaw(r);
  for(const spine of r.spines)rotateActorJoint(root,spine,0,1,0,turn/3);
  rotateActorJoint(root,r.neck,0,1,0,-turn/2);rotateActorJoint(root,r.head,0,1,0,-turn/2);
 }
 if(isAirborne(a)){
  const tuck=THREE.MathUtils.smoothstep(actorBaseY(a),0,.5);
  // A light knee tuck in actor space works across imported bone orientations.
  for(const [joint,angle] of [[r.deathBones.leftThigh,.26],[r.deathBones.rightThigh,.20],[r.deathBones.leftShin,-.48],[r.deathBones.rightShin,-.40]] as const){
   root.getWorldQuaternion(q1);v1.set(1,0,0).applyQuaternion(q1);
   joint.getWorldQuaternion(q2);q1.setFromAxisAngle(v1,angle*tuck).multiply(q2);
   joint.parent!.getWorldQuaternion(q3).invert();joint.quaternion.copy(q3.multiply(q1));joint.updateWorldMatrix(false,true);
  }
 }
 const shotAge=time-a.shotTime,shotRecoil=Math.max(0,1-shotAge/.16),recoilPower=WEAPON_PRESENTATION[a.weapon].recoilPitch;
 // Layer aim on the torso first, then solve the arms to the weapon sockets.
 // This keeps the shoulder line and neck aligned with the rifle rather than
 // making the wrists carry the entire pose.
 const moveSway=Math.sin(r.gait.phase*Math.PI*2)*.014*Math.min(1,r.gait.speed/1.5);
 r.hip.rotateY(moveSway*.45); r.spine.rotateY(-a.pitch*.22+moveSway); r.spine.rotateX(-a.pitch*.38-shotRecoil*recoilPower*.18);
 r.neck.rotateX(-a.pitch*.20); r.head.rotateX(-a.pitch*.34-shotRecoil*recoilPower*.10);
 const hurtAge=time-a.hurtTime,hurt=hurtAge>=0?Math.exp(-hurtAge*13):0;
 const hitWave=Math.sin(hurtAge*31)*hurt,hitDrop=(1-Math.cos(Math.min(hurtAge,.22)*Math.PI*4))*.5*hurt;
 r.spine.rotateZ(-r.hitSide*hitWave*(r.hitHead?.11:.075)); r.spine.rotateX(hitDrop*(r.hitFront>.15?.22:-.10)*r.hitStrength);
 r.neck.rotateZ(r.hitSide*hitWave*.07); r.head.rotateZ(r.hitSide*hitWave*.14);
 r.arms[0].upper.rotateZ(-r.hitSide*hitWave*.16); r.arms[1].upper.rotateZ(-r.hitSide*hitWave*.11);
 if(hurt<.015){r.hitSide*=Math.exp(-delta*18);r.hitHead=0;}
 const reload=a.guns[a.weapon].reloadLeft>0?1-a.guns[a.weapon].reloadLeft/WEAPONS[a.weapon].reload:0,throwAge=time-a.throwTime;
 if(r.kind!==a.weapon||r.gun.userData.assetSource!==weaponAssetSource(a.weapon)){r.pose.remove(r.gun);r.gun=createHeldWeapon(a.weapon);r.pose.add(r.gun);r.kind=a.weapon;}
 applyFootContacts(root,r,isAirborne(a),weights.run/Math.max(.001,weights.walk+weights.run));
 // 刀不是枪：不摆在胸口正前方，而是握在身体右前方（见 THIRD_PERSON_KNIFE）
 const knife=a.weapon==='knife',K=THIRD_PERSON_KNIFE;
 // 手里拿着手雷或 C4（按 4 / 5 拿出来的）时，别人看到的也是它，不是枪（见 THIRD_PERSON_ITEMS）
 const item=a.item,T=THIRD_PERSON_ITEMS;
 if(r.heldKind!==item){if(r.held)r.pose.remove(r.held);r.held=item?createThirdPersonItem(item):undefined;if(r.held)r.pose.add(r.held);r.heldKind=item;}
 r.prime=THREE.MathUtils.damp(r.prime??0,item==='grenade'&&a.itemPrimed?1:0,9,r.frameDelta);
 if(knife)r.gun.position.set(K.grip[0],K.grip[1]-drop-r.groundDrop,K.grip[2]);else gunAtShoulder(r,drop,a.pitch);
 r.gun.scale.setScalar(knife?K.scale:1);
 r.gun.rotation.set(a.pitch*.75,0,0);r.gun.visible=throwAge>.52&&!item;
 updateHeldWeapon(r.gun,a,time);r.gun.traverse(o=>{if(o instanceof THREE.Mesh)o.castShadow=false;});
 root.updateWorldMatrix(true,true);
 updateHeldWeaponReach(r,false,delta,reset);
 const grips=r.gun.userData.grips as {left:THREE.Object3D;right:THREE.Object3D};grips.right.getWorldPosition(handR);root.worldToLocal(handR);grips.left.getWorldPosition(handL);root.worldToLocal(handL);
 // 不握枪的那几种情况：手的朝向按人物坐标直接给（手指指向 + 手背朝向），手指握拳
 let fingersL:readonly number[]|undefined,backL:readonly number[]|undefined,fingersR:readonly number[]|undefined,backR:readonly number[]|undefined,curlL=0,curlR=0;
 const ownGrip=!knife&&!item;if(ownGrip){ownGripTargets(root,r,handL,handR);if(isHandgun(a.weapon))curlL=OWN_HOLD.pistolCurl;}
 const low=drop+r.groundDrop;
 if(item==='grenade'&&r.held){
  const g=T.grenade,p=r.prime;mix(g.at,g.raised,p,mixA);itemAt.set(mixA[0],mixA[1]-low,mixA[2]);
  r.held.position.copy(itemAt);r.held.rotation.set(0,0,0);r.held.scale.setScalar(g.scale);r.held.visible=throwAge>.52;
  mix(g.wrist,g.raisedWrist,p,mixA);handR.copy(itemAt);handR.x+=mixA[0];handR.y+=mixA[1];handR.z+=mixA[2];
  fingersR=mix(g.fingers,g.raisedFingers,p,mixA);backR=mix(g.back,g.raisedBack,p,mixB);curlR=g.curl;
  handL.set(K.guard[0],K.guard[1]-low,K.guard[2]);fingersL=K.guardFingers;backL=K.guardBack;curlL=K.curl[0];
 }else if(item==='c4'&&r.held){
  const c=T.c4;itemAt.set(c.at[0],c.at[1]-low,c.at[2]);
  r.held.position.copy(itemAt);r.held.rotation.set(c.turn[0],c.turn[1],c.turn[2]);r.held.scale.setScalar(c.scale);r.held.visible=true;
  handR.set(itemAt.x+c.hand[0],itemAt.y+c.hand[1],itemAt.z+c.hand[2]);handL.set(itemAt.x-c.hand[0],itemAt.y+c.hand[1],itemAt.z+c.hand[2]);
  fingersR=c.fingers;backR=c.back;fingersL=mixA;mixA[0]=-c.fingers[0];mixA[1]=c.fingers[1];mixA[2]=c.fingers[2];backL=mixB;mixB[0]=-c.back[0];mixB[1]=c.back[1];mixB[2]=c.back[2];curlL=curlR=c.curl;
 }else if(knife){
  // 持刀时左手不跟着刀走：握拳护在胸前
  handL.set(K.guard[0],K.guard[1]-low,K.guard[2]);fingersL=K.guardFingers;backL=K.guardBack;curlL=K.curl[0];curlR=K.curl[1];
 }
 if(throwAge>=0&&throwAge<.65){handR.set(.26,1.3+Math.sin(throwAge/.65*Math.PI)*.3-drop,-.25-Math.sin(throwAge/.65*Math.PI)*.3);handL.set(-.25,1.04-drop,-.1);}
 if(death===0){solveArm(root,r.arms[0],handL,r.frameDelta);solveArm(root,r.arms[1],handR,r.frameDelta);if(throwAge>.65){r.arms.forEach((arm,i)=>{
   const fingers=i===0?fingersL:fingersR,back=i===0?backL:backR;
   if(fingers&&back)root.getWorldQuaternion(q1).multiply(handFrame(fingers,back,q2));else{(i===0?grips.left:grips.right).getWorldQuaternion(q1);if(ownGrip&&i===1)q1.multiply(OWN_TRIGGER_ROLL);}
   q1.multiply(arm.basis);arm.hand.parent!.getWorldQuaternion(q2).invert();arm.hand.quaternion.copy(q2.multiply(q1));arm.hand.updateWorldMatrix(false,true);shareWristTwist(arm);});
  curlFingers(r.arms[0],poseOwnFingers(r.arms[0],0,curlL));curlFingers(r.arms[1],poseOwnFingers(r.arms[1],1,curlR));}
  // 出手的那 0.65 秒：手的朝向跟着动作走，但原创人物的手指照样用固定握法，不跟动作来源（见 poseOwnFingers）
  else r.arms.forEach((arm,i)=>curlFingers(arm,poseOwnFingers(arm,i,0)));}
 r.deathController!.captureAlive();
 r.shadow.scale.set(1+death*.7,1+death*.4,1);root.userData.animation={clip:isAirborne(a)?'Jump':moving?(runWeight>.5?'Run':'Walk'):'Idle',speed:+r.speed.toFixed(2),reload:+reload.toFixed(3),recoil:+shotRecoil.toFixed(3),death:+death.toFixed(2),gaitPhase:+r.gait.phase.toFixed(3),pelvisYaw:+r.gait.heading.toFixed(3),stride:+(r.profile.walkStride+(r.profile.runStride-r.profile.walkStride)*runWeight).toFixed(3),footContacts:r.legs.map(leg=>+leg.weight.toFixed(2)),crouch:+r.crouch.toFixed(3),groundDrop:+r.groundDrop.toFixed(4),soleClearance:r.legs.map(leg=>+leg.gap.toFixed(4)),turnSteps:r.legs.map(leg=>leg.stepping),soleSamples:r.legs.map(leg=>leg.points.length),feetApart:+r.legs[0].last.distanceTo(r.legs[1].last).toFixed(3)};
}
