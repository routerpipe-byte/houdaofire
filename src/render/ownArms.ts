import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';
import type {WeaponKind} from '../game/types';

// 第一人称手臂（public/assets/runtime/own/arms.glb）。文件取不到时这一局没有手臂，游戏照常能开。
//
// 做法：
//  - arms.glb 里是同一条右前臂的几个固定手形（arm-grip 握握把、arm-support 托护木、arm-fist 握拳握刀、arm-wrap 手枪上左手包住右手、arm-relaxed 半握），没有骨骼。
//    它们是 tools/arms/build_arms.py 从生成的那条摊平的手臂摆出来的，左手在这里镜像。
//    每个手形都是：x 右、y 上、z 后，手指朝 -z、手背朝 +y、拇指朝 -x（右手手心朝下平伸出去），原点在掌心的皮面上，小臂连着袖子一直伸到肘。
//  - 每帧把整条手臂当一个硬块摆到枪上的握点（weapons.ts 每帧算的 rig.left / rig.right，换弹、拉栓时它们会动），朝向按下面那张表。
//    手指不会动：换弹、拉栓时左手只是整只手跟着握点走、换个朝向。
//
// 调一把枪的手（开发版）：?debug=1&windowed=1&capture=active-play&weapon=<代号>，页面里 __ownArms.table.<代号> 就是下面表里那一项，改了马上生效，调好把数抄回来。
// 手形本身不对（哪根手指弯多少）改 tools/arms/poses.json 再跑 build_arms.py，然后把 OWN_ARMS_VERSION 改一下。
type V3=readonly [number,number,number];
export type HandShape='grip'|'support'|'fist'|'wrap'|'relaxed';
const SHAPES:readonly HandShape[]=['grip','support','fist','wrap','relaxed'];

/** 一只手怎么摆。 */
export interface HandPlacement {
  shape:HandShape;
  /** 手的朝向：[抬头, 转向, 侧滚] 弧度，按先侧滚、再抬头、最后转向的顺序转（欧拉角 YXZ）。
   * 都是 0 时这只手手心朝下、手指朝枪口方向平伸。右手握握把大致是侧滚 -90°（手心朝左），左手托护木是侧滚 180°（手心朝上）再转向。 */
  turn:V3;
  /** 手上的哪一点对在握点上（手自己的坐标，米；不写就是掌心皮面那一点）。左手的 x 已经镜像过：+x 是拇指那侧。 */
  seat?:V3;
  /** 握点之外整只手再挪多少（枪的坐标，米）。 */
  nudge?:V3;
  /** 'view'：朝向不跟枪、跟镜头（持刀时空着的那只手护在身前，不跟着刀挥）。 */
  frame?:'gun'|'view';
}
export interface OwnArmSetup {
  right:HandPlacement;left:HandPlacement;
  /** 换弹时左手抓弹匣（霰弹枪是塞弹）的朝向和对位点；不写就保持托枪的样子。 */
  reload?:{turn:V3;seat?:V3};
  /** 拉栓、上膛时那只手的朝向和对位点（狙击枪是右手，其余是左手）；不写就保持原样。 */
  rack?:{turn:V3;seat?:V3};
}

const H=Math.PI/2;
/** 每件武器的两只手。数是进游戏看着调的。 */
export const OWN_ARM_TABLE:Partial<Record<WeaponKind,OwnArmSetup>>={
  rifle:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,.012,0]},left:{shape:'support',turn:[.35,-.7,Math.PI]},reload:{turn:[.6,-.3,H]},rack:{turn:[.9,-.3,1],seat:[0,0,-.08]}},
  m4:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,.01,0]},left:{shape:'support',turn:[.35,-.7,Math.PI]},reload:{turn:[.6,-.3,H]},rack:{turn:[.9,-.3,1],seat:[0,0,-.08]}},
  smg:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,.012,0]},left:{shape:'support',turn:[.2,-.7,Math.PI-.4],nudge:[0,-.03,0]},reload:{turn:[.6,-.3,H]},rack:{turn:[.9,-.3,1],seat:[0,0,-.08]}},
  shotgun:{right:{shape:'grip',turn:[-.25,.2,-1.15],nudge:[.006,-.03,0]},left:{shape:'support',turn:[.2,-.7,Math.PI-.4],nudge:[0,-.03,0]},reload:{turn:[.5,-.5,2.2]}},
  sniper:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,-.01,-.02]},left:{shape:'support',turn:[.35,-.7,Math.PI]},reload:{turn:[.6,-.3,H]}},
  deagle:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,-.012,0]},left:{shape:'wrap',turn:[.4,-.1,H],nudge:[.012,-.045,0]},reload:{turn:[.5,-.8,Math.PI]},rack:{turn:[.9,.9,1.2],seat:[0,0,-.09]}},
  pistol:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,.004,0]},left:{shape:'wrap',turn:[.4,-.1,H],nudge:[.012,-.035,0]},reload:{turn:[.5,-.8,Math.PI]},rack:{turn:[.9,.9,1.2],seat:[0,0,-.09]}},
  glock:{right:{shape:'grip',turn:[-.15,0,-H],nudge:[0,0,0]},left:{shape:'wrap',turn:[.4,-.1,H],nudge:[.012,-.035,0]},reload:{turn:[.5,-.8,Math.PI]},rack:{turn:[.9,.9,1.2],seat:[0,0,-.09]}},
  knife:{right:{shape:'fist',turn:[0,1.2,-H],seat:[0,-.008,-.03]},left:{shape:'relaxed',turn:[.5,-.5,.6],frame:'view'}},
};

/** 手里拿的不是枪（手雷、炸弹）时两只手怎么摆。握点用的是刀那一套（heldItems.ts 把它们挪到了物件上）。 */
export const OWN_ITEM_TABLE:Record<'grenade'|'c4',OwnArmSetup>={
  grenade:{right:{shape:'wrap',turn:[.3,.95,-H],nudge:[.055,-.03,0]},left:{shape:'relaxed',turn:[.5,-.5,.6],frame:'view'}},
  c4:{left:{shape:'support',turn:[.35,-1,Math.PI]},right:{shape:'relaxed',turn:[.5,.5,0],frame:'view'}},
};

/** 重新出过 arms.glb 就改它，浏览器才会重新下载。 */
export const OWN_ARMS_VERSION='arms-20261206d';
const FILE='own/arms.glb';
/** 手臂亮度里不随朝向变的那部分、和跟着灯光变的那部分。 */
const ARM_FILL=.42,ARM_LIT=.38;

let template:THREE.Group|undefined,pending:Promise<void>|undefined;
/** 手臂的文件取到了没有。 */
export const ownArmsReady=():boolean=>!!template;

/** 开局时下载手臂。文件取不到、或者里面缺手形，就不建手臂（这一局没有手臂），不让游戏起不来；下次再调会重新取。 */
export function loadOwnArmsAsset(anisotropy=1):Promise<void> {
  return pending??=(async()=>{
    try{
      const gltf=await new GLTFLoader().loadAsync(`${import.meta.env?.BASE_URL??'/'}assets/runtime/${FILE}?v=${OWN_ARMS_VERSION}`);
      for(const shape of SHAPES)if(!(gltf.scene.getObjectByName('arm-'+shape) instanceof THREE.Mesh))throw new Error('arms.glb 里没有手形 arm-'+shape);
      const level=Number.isFinite(anisotropy)?Math.max(1,Math.min(4,anisotropy)):1;
      gltf.scene.traverse(o=>{
        if(!(o instanceof THREE.Mesh))return;
        for(const m of Array.isArray(o.material)?o.material:[o.material])if(m instanceof THREE.MeshStandardMaterial){
          for(const t of [m.map,m.normalMap,m.roughnessMap,m.metalnessMap,m.aoMap])if(t)t.anisotropy=level;
          // 手臂在各件武器下要看着是同一副：端步枪时袖子背光会发黑、拿手枪和刀时受光发浅灰（用户 2026-12-06 指出）。
          // 所以大半亮度由贴图自己发出来（不随朝向变），直射光只留一小部分做体积感。
          m.emissiveMap=m.map;m.emissive.setScalar(ARM_FILL);m.color.setScalar(ARM_LIT);m.metalness=0;m.roughness=Math.max(m.roughness,.9);m.envMapIntensity=.15;m.aoMap=null;if(m.normalMap)m.normalScale.multiplyScalar(.6);m.needsUpdate=true;
        }
      });
      template=gltf.scene;
    }catch(error){
      console.warn('手臂没取到，这一局没有手臂',error);pending=undefined;
    }
  })();
}

const ease=(a:number,b:number,t:number)=>THREE.MathUtils.smoothstep(t,a,b);
/** 画面外肘该在的地方（镜头的坐标：x 右、y 上、z 朝后），只在要把肘藏出画面时用来定往哪边转。 */
const ELBOW_HOME:{left:V3;right:V3}={left:[-.25,-.55,.15],right:[.42,-.52,.2]};
const NEAR=.02,SLEEVE_END=.07;
interface Rig {kind:WeaponKind;pivot:THREE.Group;left:THREE.Group;right:THREE.Group}

export class OwnViewArms {
  readonly group=new THREE.Group();
  /** 当前每只手用的是哪个手形（验收、测试用）。 */
  readonly shapes:{left:HandShape|null;right:HandShape|null}={left:null,right:null};
  private readonly hands:Record<'left'|'right',{root:THREE.Group;meshes:Record<HandShape,THREE.Mesh>;elbows:Record<HandShape,THREE.Vector3>}>;
  private readonly q=new THREE.Quaternion();
  private readonly q2=new THREE.Quaternion();
  private readonly euler=new THREE.Euler(0,0,0,'YXZ');
  private readonly at=new THREE.Vector3();
  private readonly seat=new THREE.Vector3();
  private readonly seat2=new THREE.Vector3();
  private readonly one=new THREE.Vector3(1,1,1);
  private readonly local=new THREE.Matrix4();
  private readonly pivotPoint=new THREE.Vector3();
  private readonly elbow=new THREE.Vector3();
  private readonly arm=new THREE.Vector3();
  private readonly probe=new THREE.Vector3();
  private readonly wanted=new THREE.Vector3();
  private readonly swing=new THREE.Quaternion();
  private readonly step=new THREE.Quaternion();
  private readonly none=new THREE.Quaternion();
  /** 每只手这一帧为了把肘藏到画面外，整条手臂绕握点多转了多少（0 没转，1 转到头）。验收、测试用。 */
  readonly tucked={left:0,right:0};

  constructor(parent:THREE.Object3D,private readonly camera:THREE.PerspectiveCamera){
    if(!template)throw new Error('原创手臂还没加载');
    this.group.name='own view arms';parent.add(this.group);
    const build=(side:'left'|'right')=>{
      const root=new THREE.Group();root.name='own-arm:'+side;root.matrixAutoUpdate=false;
      const meshes={} as Record<HandShape,THREE.Mesh>,elbows={} as Record<HandShape,THREE.Vector3>;
      for(const shape of SHAPES){
        const source=template!.getObjectByName('arm-'+shape) as THREE.Mesh,mesh=new THREE.Mesh(source.geometry,source.material);
        mesh.name=`own-arm:${side}:${shape}`;mesh.castShadow=mesh.receiveShadow=true;mesh.frustumCulled=false;mesh.visible=false;
        // 文件里只有右手，左手镜像
        if(side==='left')mesh.scale.x=-1;
        meshes[shape]=mesh;root.add(mesh);
        // 袖子肘那头的中心（build_arms.py 写在节点上的），左手跟着镜像
        const e=source.userData.elbow as number[]|undefined;
        elbows[shape]=new THREE.Vector3(e?(side==='left'?-e[0]:e[0]):0,e?e[1]:0,e?e[2]:.42);
      }
      this.group.add(root);return {root,meshes,elbows};
    };
    this.hands={left:build('left'),right:build('right')};
  }

  /** 这件武器归不归这副手臂管：表里有它才管。 */
  handles(kind:WeaponKind):boolean {
    return !!OWN_ARM_TABLE[kind];
  }

  private turnOf(turn:V3,out:THREE.Quaternion):THREE.Quaternion {
    return out.setFromEuler(this.euler.set(turn[0],turn[1],turn[2],'YXZ'));
  }

  /** 袖子肘那头是个平的截面，露在画面里就穿帮（霰弹枪装弹时整把枪侧过来，左小臂会被带成横的）。
   * 肘要是落在画面里，就把整条手臂绕握点朝「画面外的肘该在的地方」转，转到刚好出画面为止；握点不动，手和枪的夹角会跟着变一点。
   * 返回转了多少（0~1）。 */
  private tuck(side:'left'|'right',matrix:THREE.Matrix4,elbow:THREE.Vector3):number {
    const camera=this.camera,half=Math.tan(THREE.MathUtils.degToRad(camera.fov)/2);
    const seen=(point:THREE.Vector3):boolean=>{
      this.probe.copy(point).applyMatrix4(camera.matrixWorldInverse);
      const depth=-this.probe.z;if(depth<NEAR)return false;
      // 截面半径约 7 厘米，中心要出画面这么多才算藏住
      return Math.abs(this.probe.x)<depth*half*camera.aspect+SLEEVE_END&&this.probe.y>-depth*half-SLEEVE_END&&this.probe.y<depth*half+SLEEVE_END;
    };
    this.elbow.copy(elbow).applyMatrix4(matrix);
    if(!seen(this.elbow))return 0;
    this.arm.copy(this.elbow).sub(this.pivotPoint);const length=this.arm.length();
    this.wanted.set(...ELBOW_HOME[side]).applyMatrix4(camera.matrixWorld).sub(this.pivotPoint).normalize();
    this.swing.setFromUnitVectors(this.arm.normalize(),this.wanted);
    const at=(t:number):THREE.Vector3=>this.elbow.copy(this.arm).applyQuaternion(this.step.copy(this.none).slerp(this.swing,t)).multiplyScalar(length).add(this.pivotPoint);
    let low=0,high=1;
    for(let i=0;i<7;i++){const middle=(low+high)/2;if(seen(at(middle)))low=middle;else high=middle;}
    this.step.copy(this.none).slerp(this.swing,high);
    matrix.premultiply(this.local.makeTranslation(-this.pivotPoint.x,-this.pivotPoint.y,-this.pivotPoint.z))
      .premultiply(this.local.makeRotationFromQuaternion(this.step))
      .premultiply(this.local.makeTranslation(this.pivotPoint.x,this.pivotPoint.y,this.pivotPoint.z));
    return high;
  }

  /** item：手里拿着手雷或炸弹时传它，weapon 传刀（握点是刀的那一套）。 */
  update(weapon:THREE.Group,item?:'grenade'|'c4'):void {
    const rig=weapon.userData.rig as Rig|undefined,setup=rig&&(item?OWN_ITEM_TABLE[item]:OWN_ARM_TABLE[rig.kind]);
    if(!rig?.left||!rig.right||!setup)return;
    const pose=weapon.userData.pose as {progress?:number;equipReach?:number;equipHand?:string}|undefined;
    const p=item?0:pose?.progress??0,knife=rig.kind==='knife'||!!item;
    // 换弹：左手伸过去抓弹匣的那一段（和 weapons.ts 里手挪过去、挪回来的时间一致）
    const reloading=knife?0:rig.kind==='shotgun'?ease(0,.15,p)*(1-ease(.83,.94,p)):ease(0,.18,p)*(1-ease(.8,.86,p));
    // 拉栓、上膛：换弹收尾那一下，或者掏枪时
    const racking=knife?0:Math.max(rig.kind==='shotgun'?0:ease(.8,.85,p)*(1-ease(.93,1,p)),pose?.equipReach??0);
    if(item)weapon.visible||rig.pivot.updateWorldMatrix(true,true);
    const rackHand=rig.kind==='sniper'?'right':'left';
    weapon.updateWorldMatrix(true,true);this.camera.updateWorldMatrix(true,false);this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
    for(const side of ['left','right'] as const){
      const hand=this.hands[side],place=setup[side],driver=rig[side];
      for(const shape of SHAPES)hand.meshes[shape].visible=shape===place.shape;
      this.shapes[side]=place.shape;
      this.turnOf(place.turn,this.q);this.seat.set(...(place.seat??[0,0,0]));
      if(side==='left'&&setup.reload&&reloading>0){
        this.q.slerp(this.turnOf(setup.reload.turn,this.q2),reloading);this.seat.lerp(this.seat2.set(...(setup.reload.seat??place.seat??[0,0,0])),reloading);
      }
      if(side===rackHand&&setup.rack&&racking>0){
        this.q.slerp(this.turnOf(setup.rack.turn,this.q2),racking);this.seat.lerp(this.seat2.set(...(setup.rack.seat??place.seat??[0,0,0])),racking);
      }
      // nudge 是端枪时的微调；手离开去抓弹匣、拉栓时要落在那个点本身上
      const settled=1-Math.max(side==='left'?reloading:0,side===rackHand?racking:0);
      this.at.copy(driver.position);if(place.nudge)this.at.x+=place.nudge[0]*settled,this.at.y+=place.nudge[1]*settled,this.at.z+=place.nudge[2]*settled;
      if(place.frame==='view'){
        // 位置还是握点的位置，朝向跟着整件武器的根（也就是镜头加上走路晃动），不跟刀的挥砍
        this.at.applyMatrix4(rig.pivot.matrixWorld);weapon.getWorldQuaternion(this.q2);
        hand.root.matrix.compose(this.at,this.q2.multiply(this.q),this.one);
      }else hand.root.matrix.compose(this.at,this.q,this.one).premultiply(rig.pivot.matrixWorld);
      this.pivotPoint.setFromMatrixPosition(hand.root.matrix);
      hand.root.matrix.multiply(this.local.makeTranslation(-this.seat.x,-this.seat.y,-this.seat.z));
      this.tucked[side]=this.tuck(side,hand.root.matrix,hand.elbows[place.shape]);
      hand.root.matrixWorldNeedsUpdate=true;
    }
  }
}

/** 手臂取到了，就建一副挂到第一人称的小场景里；否则没有。 */
export function createOwnViewArms(parent:THREE.Object3D,camera:THREE.PerspectiveCamera):OwnViewArms|null {
  if(!ownArmsReady())return null;
  const arms=new OwnViewArms(parent,camera);
  if(typeof window!=='undefined'&&new URLSearchParams(location.search).has('debug'))Object.assign(window,{__ownArms:{arms,table:OWN_ARM_TABLE,items:OWN_ITEM_TABLE}});
  return arms;
}
