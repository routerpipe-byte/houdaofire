import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {loadCPU} from './loadCharacterFixture';
import {Simulation,WEAPONS} from '../src/game/simulation';
import {FIREARM_KINDS,isHandgun} from '../src/game/types';
import {OWN_KNIFE,OWN_WEAPON_TABLE,ownWeapon} from '../src/render/ownWeapons';
import {createGroundWeapon,createHeldWeapon,createViewWeapon,loadImportedWeaponAssets,updateHeldWeapon,updateViewWeapon,weaponAssetSource} from '../src/render/weapons';
import {createKnifeModel,loadKnifeAsset} from '../src/render/knifeModel';
import {THIRD_PERSON_KNIFE} from '../src/render/knifeMotion';

// 枪模。表里每一把都按同一套查：文件合不合约定、手是不是贴在枪上、
// 枪管指不指准星、换弹和上膛时弹匣和栓动没动、手跟没跟。以后往表里加枪不用另写测试。
const ownKinds=FIREARM_KINDS.filter(kind=>OWN_WEAPON_TABLE[kind]);

function triangles(root:THREE.Object3D):number {
 let count=0;root.traverse(o=>{if(o instanceof THREE.Mesh)count+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;});return count;
}
function surfaceDistance(root:THREE.Object3D,point:readonly number[]):number {
 const target=new THREE.Vector3(...point),tri=new THREE.Triangle(),nearest=new THREE.Vector3();let distance=Infinity;
 root.updateMatrixWorld(true);root.traverse(o=>{if(!(o instanceof THREE.Mesh))return;const p=o.geometry.attributes.position,idx=o.geometry.index;
  for(let i=0;i<(idx?.count??p.count);i+=3){
   [tri.a,tri.b,tri.c].forEach((v,j)=>v.fromBufferAttribute(p,idx?idx.getX(i+j):i+j).applyMatrix4(o.matrixWorld));
   distance=Math.min(distance,tri.closestPointToPoint(target,nearest).distanceTo(target));
  }});
 return distance;
}

test('原创枪模：八把枪都在表里，刀不走这张表',()=>{
 assert.deepEqual([...ownKinds].sort(),['deagle','glock','m4','pistol','rifle','shotgun','smg','sniper']);
 for(const kind of FIREARM_KINDS)assert.equal(ownWeapon(kind),OWN_WEAPON_TABLE[kind],kind);
 assert.equal(ownWeapon('knife'),undefined);
});

test('原创枪模：每把枪都下载 own/ 下的文件，握持、换弹、上膛都走通用的那一套',async t=>{
 const requests:string[]=[];
 const mock=t.mock.method(GLTFLoader.prototype,'loadAsync',async(url:string)=>{requests.push(url);return loadCPU('public/'+url.slice(url.indexOf('assets/runtime/')).split('?')[0]);});
 await loadImportedWeaponAssets();mock.mock.restore();
 // 每把下载 own/ 下面那个，一个不多一个不少
 assert.equal(requests.length,FIREARM_KINDS.length);
 for(const kind of FIREARM_KINDS){
  const url=requests.find(r=>r.split('?')[0].endsWith('/'+kind+'.glb'))!;
  assert.match(url,new RegExp(`assets/runtime/own/${kind}\\.glb\\?v=own-`));
  assert.equal(weaponAssetSource(kind),'own');
 }
 const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(56,16/9,.02,5);scene.add(camera);camera.updateMatrixWorld();
 const actor=new Simulation(42).state.player;actor.shotTime=-10;actor.moving=false;

 for(const kind of ownKinds){
  const own=OWN_WEAPON_TABLE[kind]!,shotgun=kind==='shotgun';
  // 文件：大小、面数、批次在预算内
  const bytes=fs.statSync(`public/assets/runtime/own/${kind}.glb`).size,ground=createGroundWeapon(kind);
  assert.ok(bytes<=(isHandgun(kind)?1.5:3)*1024*1024,`${kind} 文件 ${bytes} 字节，超了`);
  // 面数预算：长枪 2.5 万（木托步枪是样板，放到 4 万），手枪 1.2 万。沙鹰例外：减到 1.2 万套筒侧面明显起皱，留着 2.2 万（原来那把沙鹰是 2 万）
  const budget=kind==='rifle'?40000:kind==='deagle'?22000:isHandgun(kind)?12000:25000;
  assert.ok(triangles(ground)<=budget,`${kind} 面数 ${triangles(ground)} 超了`);
  let meshes=0;ground.traverse(o=>{if(o instanceof THREE.Mesh)meshes++;});assert.ok(meshes<=3,`${kind} 有 ${meshes} 个批次`);

  // 三个场合都用同一个模型
  const view=createViewWeapon(kind),held=createHeldWeapon(kind),root=new THREE.Group();root.add(view);scene.add(root);
  for(const made of [view,held,ground])assert.equal(made.userData.assetSource,'own',kind);
  const rig=view.userData.rig,control=shotgun?rig.pump:rig.bolt;
  assert.ok(triangles(control)>0,kind+' 的栓（霰弹枪是护木）是空的');
  if(!shotgun)assert.ok(triangles(rig.magazine)>0,kind+' 的弹匣是空的');

  // 枪口：在枪膛轴线上（x=0）、不带旋转，是整把枪最靠前的地方
  const muzzle=ground.getObjectByName('muzzle')!,eject=ground.getObjectByName('eject')!;assert.ok(eject);
  ground.updateMatrixWorld(true);
  const bounds=new THREE.Box3().setFromObject(ground),tip=muzzle.getWorldPosition(new THREE.Vector3());
  assert.ok(Math.abs(tip.x)<1e-4&&Math.abs(tip.z-bounds.min.z)<.003,`${kind} 的枪口点不在枪管最前头`);
  assert.ok(muzzle.getWorldQuaternion(new THREE.Quaternion()).angleTo(new THREE.Quaternion())<1e-6);

  // 手贴在枪上：扣扳机的手离握把表面 3 毫米以内；长枪托枪的手离护木表面 3 毫米以内
  assert.ok(surfaceDistance(ground,own.viewHands.right)<.003,`${kind} 第一人称右手没贴着握把`);
  if(!isHandgun(kind))assert.ok(surfaceDistance(ground,own.viewHands.left)<.003,`${kind} 第一人称左手没贴着护木`);

  // 静止：枪管的延长线穿过屏幕中心的准星，枪口在准星右下方
  root.position.set(own.view.x,own.view.y,own.view.z);
  actor.weapon=kind;actor.weaponSwitch=undefined;actor.guns[kind].reloadLeft=0;
  const pose=()=>{updateViewWeapon(view,actor,5,0);root.updateMatrixWorld(true);};
  pose();
  const viewMuzzle=view.getObjectByName('muzzle')!,at=viewMuzzle.getWorldPosition(new THREE.Vector3()),dir=viewMuzzle.getWorldDirection(new THREE.Vector3());
  const far=at.clone().addScaledVector(dir,-500).project(camera),near=at.clone().project(camera);
  const dx=far.x-near.x,dy=far.y-near.y,miss=Math.abs(near.x*dy-near.y*dx)/Math.hypot(dx,dy);
  assert.ok(miss<.002,`${kind} 的枪管延长线离准星 ${miss.toFixed(4)}`);
  assert.ok(near.x>0&&near.y<0,`${kind} 的枪口应该在准星的右下方`);
  assert.deepEqual(rig.left.position.toArray(),[...own.viewHands.left]);assert.deepEqual(rig.right.position.toArray(),[...own.viewHands.right]);

  // 换弹：弹匣离开枪再回来，抓弹匣的手一路跟着；栓拉到表里写的行程，不超过
  if(own.reload){
   let lowest=0,pulled=0,followed=0;
   for(let frame=0;frame<=120;frame++){
    actor.guns[kind].reloadLeft=frame===120?0:WEAPONS[kind].reload*(1-frame/120);pose();
    lowest=Math.min(lowest,rig.magazine.position.y);pulled=Math.max(pulled,rig.bolt.position.z);
    if(frame/120>.2&&frame/120<.78){
     const grasp=new THREE.Vector3(...own.reload.contact).applyEuler(rig.magazine.rotation).add(rig.magazine.position);
     assert.ok(grasp.distanceTo(rig.left.position)<1e-6,`${kind} 换弹到 ${frame}/120 时手没跟着弹匣`);followed++;
    }
   }
   assert.ok(followed>60);
   assert.ok(lowest<own.reload.travel[1]*.95,`${kind} 的弹匣没抽出来（最低 ${lowest}）`);
   assert.ok(pulled>own.reload.rackTravel*.9&&pulled<=own.reload.rackTravel+1e-9,`${kind} 换弹拉栓 ${pulled}，表里是 ${own.reload.rackTravel}`);
   assert.deepEqual(rig.magazine.position.toArray(),[0,0,0]);assert.equal(rig.bolt.position.z,0);
   assert.deepEqual(rig.left.position.toArray(),[...own.viewHands.left],'换完弹手没回到护木');
   // 掏枪上膛：栓拉到同样的行程，手伸到表里写的拉栓位置
   actor.weaponSwitch={displayed:kind,phase:'rack',depth:0,rackProgress:.58,shotTime:-10};pose();
   assert.ok(Math.abs(rig.bolt.position.z-own.reload.rackTravel)<1e-3,`${kind} 上膛时栓在 ${rig.bolt.position.z}`);
   actor.weaponSwitch={displayed:kind,phase:'rack',depth:0,rackProgress:.29,shotTime:-10};pose();
   if(!own.boltHandle)assert.ok(rig.left.position.distanceTo(new THREE.Vector3(...own.reload.rack))<.02,kind+' 上膛时手没伸到拉栓的位置');
   actor.weaponSwitch=undefined;pose();assert.equal(rig.bolt.position.z,0);
  }

  // 狙击枪的栓柄：开枪后、掏枪时右手握着栓柄那颗球，栓柄绕枪膛轴线抬起来（球往上走，不是往下甩），往后不超过表里的行程；做完回到握把
  if(own.boltHandle){
   const knob=()=>new THREE.Vector3(...own.boltHandle!.knob).applyEuler(rig.bolt.rotation).add(rig.bolt.position);
   let highest=0,pulled=0,held=0;
   const check=(label:string)=>{
    const at=knob();highest=Math.max(highest,at.y-own.boltHandle!.knob[1]);pulled=Math.max(pulled,rig.bolt.position.z);
    // 枪膛轴线上的点不该被这一转带走
    const axis=new THREE.Vector3(0,own.boltHandle!.axisY,0).applyEuler(rig.bolt.rotation).add(rig.bolt.position);
    assert.ok(Math.hypot(axis.x,axis.y-own.boltHandle!.axisY)<1e-9,`${kind} ${label} 栓柄不是绕枪膛轴线转的`);
    if(rig.bolt.position.z>.01){assert.ok(at.distanceTo(rig.right.position)<1e-6,`${kind} ${label} 右手没握着栓柄`);held++;}
   };
   for(let frame=0;frame<=70;frame++){actor.shotTime=5-frame/100;pose();check('开枪后 '+frame/100+' 秒');}
   assert.ok(held>10&&highest>.03,`${kind} 开枪后栓柄没抬起来（最高 ${highest}）`);
   assert.ok(pulled>own.reload!.rackTravel*.9&&pulled<=own.reload!.rackTravel+1e-9,`${kind} 开枪后拉栓 ${pulled}`);
   actor.shotTime=-10;
   for(let frame=1;frame<100;frame++){actor.weaponSwitch={displayed:kind,phase:'rack',depth:0,rackProgress:frame/100,shotTime:-10};pose();check('掏枪 '+frame);}
   actor.weaponSwitch=undefined;pose();
   assert.deepEqual(rig.bolt.position.toArray(),[0,0,0]);assert.equal(rig.bolt.rotation.z,0);
   assert.deepEqual(rig.right.position.toArray(),[...own.viewHands.right],'拉完栓右手没回到握把');
  }

  // 霰弹枪的护木：开枪后、装完弹、掏枪时都拉到表里写的行程，不超过（超了护木会套到机匣上）；托枪的手跟着护木走
  if(own.pumpTravel){
   let pulled=0;
   const check=()=>{pulled=Math.max(pulled,rig.pump.position.z);assert.ok(Math.abs(rig.left.position.z-own.viewHands.left[2]-rig.pump.position.z)<1e-9||actor.guns[kind].reloadLeft>0,kind+' 托枪的手没跟着护木');};
   for(let frame=0;frame<=60;frame++){actor.shotTime=5-frame/100;pose();check();}
   assert.ok(pulled>own.pumpTravel*.9&&pulled<=own.pumpTravel+1e-9,`${kind} 开枪后护木拉了 ${pulled}，表里是 ${own.pumpTravel}`);
   actor.shotTime=-10;pulled=0;
   for(let frame=0;frame<=200;frame++){actor.guns[kind].ammo=5;actor.guns[kind].reloadLeft=frame===200?0:WEAPONS[kind].reload*(1-frame/200);pose();check();}
   assert.ok(pulled>own.pumpTravel*.9&&pulled<=own.pumpTravel+1e-9,`${kind} 装完弹护木拉了 ${pulled}`);
   pulled=0;
   for(let frame=1;frame<100;frame++){actor.weaponSwitch={displayed:kind,phase:'rack',depth:0,rackProgress:frame/100,shotTime:-10};pose();check();}
   assert.ok(pulled>own.pumpTravel*.9&&pulled<=own.pumpTravel+1e-9,`${kind} 掏枪时护木拉了 ${pulled}`);
   actor.weaponSwitch=undefined;pose();assert.equal(rig.pump.position.z,0);
  }

  // 别人眼里：两只手的握点用表里的数
  const other={...actor,weapon:kind} as typeof actor;updateHeldWeapon(held,other,5);
  assert.deepEqual(held.userData.rig.right.position.toArray(),[...own.held.grip]);assert.deepEqual(held.userData.rig.left.position.toArray(),[...own.held.support]);
  assert.ok(held.userData.grips.left&&held.userData.grips.right);
  scene.remove(root);
 }

 // 刀：下载 own/ 下面那把；刀尖朝上、握柄中心在原点，别人眼里不放大
 const knifeRequests:string[]=[];
 const knifeMock=t.mock.method(GLTFLoader.prototype,'loadAsync',async(url:string)=>{knifeRequests.push(url);return loadCPU('public/'+url.slice(url.indexOf('assets/runtime/')).split('?')[0]);});
 await loadKnifeAsset();knifeMock.mock.restore();
 assert.equal(knifeRequests.length,1);assert.match(knifeRequests[0],/assets\/runtime\/own\/knife\.glb\?v=own-/);
 assert.equal(weaponAssetSource('knife'),'own');assert.equal(THIRD_PERSON_KNIFE.scale,OWN_KNIFE.heldScale);
 const knife=createKnifeModel();knife.updateMatrixWorld(true);
 const blade=new THREE.Box3().setFromObject(knife),tip=knife.getObjectByName('muzzle')!.getWorldPosition(new THREE.Vector3());
 assert.ok(triangles(knife)>0&&triangles(knife)<=12600,`刀的面数 ${triangles(knife)}`);
 assert.ok(fs.statSync('public/assets/runtime/own/knife.glb').size<=1.5*1024*1024);
 assert.ok(Math.abs(blade.max.y-blade.min.y-.32)<.005,'刀全长应该是 0.32 米');
 assert.ok(Math.abs(tip.y-blade.max.y)<.002&&tip.y>.2,'刀尖应该朝上');
 assert.ok(blade.min.y<-.05&&blade.max.x<.04&&blade.min.x>-.04&&blade.max.z<.02&&blade.min.z>-.02,'握柄中心应该在原点、刀面在 xy 平面');
 for(const name of ['magazine','bolt','pump','eject'])assert.ok(knife.getObjectByName(name),'刀缺节点 '+name);
});
