import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import {loadCPU} from './loadCharacterFixture';
import {OWN_ARM_TABLE,OwnViewArms,createOwnViewArms,loadOwnArmsAsset,ownArmsReady} from '../src/render/ownArms';

const SHAPES=['grip','support','fist','wrap','relaxed'] as const;
const FILE='public/assets/runtime/own/arms.glb';
const camera=()=>{const c=new THREE.PerspectiveCamera(60,16/9,.01,10);c.updateMatrixWorld(true);return c;};

test('原创手臂：文件取不到时不建手臂，不让游戏起不来；下次再取还会去下载',async t=>{
 const requests:string[]=[],warned=t.mock.method(console,'warn',()=>{});
 t.mock.method(GLTFLoader.prototype,'loadAsync',async(url:string)=>{requests.push(url);throw new Error('404');});
 await loadOwnArmsAsset();
 assert.equal(requests.length,1);assert.ok(requests[0].includes('assets/runtime/own/arms.glb?v='));
 assert.equal(warned.mock.callCount(),1);
 assert.equal(ownArmsReady(),false);assert.equal(createOwnViewArms(new THREE.Scene(),camera()),null);
});

test('原创手臂：文件里手形齐全、面数在预算内，表里用到的手形都有',async()=>{
 const gltf=await loadCPU(FILE);
 for(const shape of SHAPES){
  const mesh=gltf.scene.getObjectByName('arm-'+shape) as THREE.Mesh;
  assert.ok(mesh instanceof THREE.Mesh,'缺手形 '+shape);
  const triangles=(mesh.geometry.index?mesh.geometry.index.count:mesh.geometry.getAttribute('position').count)/3;
  // 两只手合计不超过 1.2 万，左手是镜像，所以一条手臂 6000
  assert.ok(triangles<=6000,`${shape} 有 ${triangles} 个三角面`);
  mesh.geometry.computeBoundingBox();const box=mesh.geometry.boundingBox!;
  // 手指朝 -z、小臂朝 +z 伸到肘；原点在掌心附近
  assert.ok(box.min.z<-.03&&box.min.z>-.16,`${shape} 手指那头 ${box.min.z}`);
  assert.ok(box.max.z>.3&&box.max.z<.6,`${shape} 肘那头 ${box.max.z}`);
  assert.ok(Array.isArray(mesh.userData.elbow)&&mesh.userData.elbow.length===3,shape+' 没写肘的位置');
 }
 for(const [kind,setup] of Object.entries(OWN_ARM_TABLE)){
  for(const side of ['left','right'] as const)assert.ok((SHAPES as readonly string[]).includes(setup![side].shape),`${kind} ${side}`);
 }
 for(const kind of ['rifle','m4','smg','shotgun','sniper','deagle','pistol','glock','knife'] as const)assert.ok(OWN_ARM_TABLE[kind],kind+' 没有配手');
});

test('原创手臂：两只手摆在握点上，左手是镜像；九件武器都归它管',async t=>{
 t.mock.method(GLTFLoader.prototype,'loadAsync',async()=>loadCPU(FILE));
 await loadOwnArmsAsset();
 assert.equal(ownArmsReady(),true);
 const scene=new THREE.Scene(),view=camera(),arms=createOwnViewArms(scene,view);
 assert.ok(arms instanceof OwnViewArms);
 assert.equal(arms.handles('rifle'),true);assert.equal(arms.handles('knife'),true);
 const weapon=new THREE.Group(),pivot=new THREE.Group(),left=new THREE.Group(),right=new THREE.Group();
 weapon.position.set(.1,-.12,-.35);left.position.set(-.02,-.03,-.22);right.position.set(.01,-.06,.02);
 pivot.add(left,right);weapon.add(pivot);scene.add(weapon);
 weapon.userData.rig={kind:'rifle',pivot,left,right};weapon.userData.pose={progress:0};
 arms.update(weapon);
 assert.deepEqual(arms.shapes,{left:'support',right:'grip'});
 const leftRoot=arms.group.getObjectByName('own-arm:left')!,rightRoot=arms.group.getObjectByName('own-arm:right')!;
 const at=new THREE.Vector3(),want=new THREE.Vector3();
 // 左手没有微调，也没被转（肘在画面外），掌心正好在握点上
 assert.equal(arms.tucked.left,0);
 assert.ok(at.setFromMatrixPosition(leftRoot.matrix).distanceTo(left.getWorldPosition(want))<1e-6);
 // 右手只差表里那点微调
 const nudge=OWN_ARM_TABLE.rifle!.right.nudge!;
 assert.ok(at.setFromMatrixPosition(rightRoot.matrix).distanceTo(right.getWorldPosition(want).add(new THREE.Vector3(...nudge)))<1e-6);
 for(const shape of SHAPES){
  assert.equal(arms.group.getObjectByName('own-arm:left:'+shape)!.scale.x,-1);
  assert.equal(arms.group.getObjectByName('own-arm:left:'+shape)!.visible,shape==='support');
  assert.equal(arms.group.getObjectByName('own-arm:right:'+shape)!.visible,shape==='grip');
 }
 // 肘要是落在画面正中，整条手臂会被转到画面外，握点不动
 weapon.position.set(0,0,-1.2);left.position.set(0,0,0);weapon.userData.rig.kind='knife';
 arms.update(weapon);
 assert.deepEqual(arms.shapes,{left:'relaxed',right:'fist'});
 assert.ok(at.setFromMatrixPosition(leftRoot.matrix).distanceTo(left.getWorldPosition(want))<1e-6);
});
