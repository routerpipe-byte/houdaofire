import * as THREE from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';
import type {HeldItem} from '../game/types';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

/**
 * 按 4 拿出手雷、按 5 拿出 C4 时，画面右下角显示的东西（CS 1.6 里这两样是拿在手里用的）。
 * 手用的是拿匕首的那双手（见 main.ts）：手雷握在右手里，C4 托在左手上，挂在第一人称武器的场景里。
 */
export interface HandRig{pivot:THREE.Object3D;left:THREE.Object3D;right:THREE.Object3D}
const ease=(from:number,to:number,value:number)=>{const t=Math.min(1,Math.max(0,(value-from)/(to-from)));return t*t*(3-2*t);};
export class HeldItems {
  readonly root=new THREE.Group();
  readonly grenade=new THREE.Group();
  readonly c4=new THREE.Group();
  constructor(){
    const olive=new THREE.MeshStandardMaterial({color:0x4b5534,roughness:.78,metalness:.1});
    const steel=new THREE.MeshStandardMaterial({color:0x8d9291,roughness:.42,metalness:.8});
    const band=new THREE.MeshStandardMaterial({color:0xc9a23a,roughness:.7});
    const body=new THREE.Mesh(new THREE.SphereGeometry(.043,20,14),olive);body.scale.y=1.22;
    const stripe=new THREE.Mesh(new THREE.CylinderGeometry(.0435,.0435,.012,20,1,true),band);stripe.position.y=.022;
    const neck=new THREE.Mesh(new THREE.CylinderGeometry(.015,.019,.03,12),steel);neck.position.y=.062;
    const lever=new THREE.Mesh(new THREE.BoxGeometry(.012,.075,.02),steel);lever.position.set(.036,.03,0);lever.rotation.z=.36;
    const ring=new THREE.Mesh(new THREE.TorusGeometry(.015,.0028,6,16),steel);ring.position.set(-.026,.07,0);
    this.grenade.add(body,stripe,neck,lever,ring);this.ring=ring;this.grenade.rotation.set(.15,-.5,-.2);this.grenade.scale.setScalar(.8);

    const fabric=new THREE.MeshStandardMaterial({color:0x77704d,roughness:.96});
    const dark=new THREE.MeshStandardMaterial({color:0x2c322f,roughness:.7,metalness:.15});
    const pack=new THREE.Mesh(new RoundedBoxGeometry(.21,.075,.135,2,.01),fabric);
    const casing=new THREE.Mesh(new RoundedBoxGeometry(.1,.022,.09,2,.004),dark);casing.position.set(.03,.047,0);
    const screen=new THREE.Mesh(new THREE.PlaneGeometry(.06,.022),new THREE.MeshBasicMaterial({color:0x7d1a12,toneMapped:false}));screen.rotation.x=-Math.PI/2;screen.position.set(.03,.0585,-.024);
    const keys=new THREE.Mesh(new THREE.PlaneGeometry(.06,.042),new THREE.MeshStandardMaterial({color:0x8a8f88,roughness:.6}));keys.rotation.x=-Math.PI/2;keys.position.set(.03,.0585,.016);
    const lamp=new THREE.Mesh(new THREE.SphereGeometry(.005,8,6),new THREE.MeshBasicMaterial({color:0xff4a35,toneMapped:false}));lamp.position.set(.072,.06,-.034);
    this.c4.add(pack,casing,screen,keys,lamp);
    for(const [z,color] of [[-.03,0xb02a20],[0,0xd9b23a],[.03,0x2f5fae]] as const){
      const wire=new THREE.Mesh(new THREE.CylinderGeometry(.0035,.0035,.075,6),new THREE.MeshStandardMaterial({color,roughness:.6}));
      wire.rotation.z=Math.PI/2;wire.position.set(-.055,.041,z);this.c4.add(wire);
    }
    this.c4.rotation.set(.95,-.35,.08);this.c4.scale.setScalar(.8);
    this.root.add(this.grenade,this.c4);this.root.visible=false;
    this.ready=this.loadOwn();
  }
  /** 手雷和炸弹换成 runtime/own/ 下的模型（tools/props/fit_prop.py 出的，中心在原点、Y 朝上、单位米）。取不到就留着上面代码搭的。 */
  ready:Promise<void>=Promise.resolve();
  private async loadOwn():Promise<void>{
    const loader=new GLTFLoader(),base=import.meta.env.BASE_URL+'assets/runtime/own/';
    for(const [name,group] of [['grenade',this.grenade],['c4',this.c4]] as const){
      try{
        const gltf=await loader.loadAsync(base+name+'.glb?v=20261206');
        // 生成模型的金属度偏高，第一人称场景里会反一片白：压下来
        gltf.scene.traverse(o=>{if(o instanceof THREE.Mesh){o.castShadow=false;o.frustumCulled=false;const m=o.material as THREE.MeshStandardMaterial;if(m.isMeshStandardMaterial){m.metalness=Math.min(m.metalness,.2);m.roughness=Math.max(m.roughness,.75);m.envMapIntensity=.3;m.color.multiplyScalar(name==='grenade'?.38:.8);}}});
        group.clear();group.add(gltf.scene);group.scale.setScalar(1);
      }catch{/* 留着代码搭的那个 */}
    }
  }
  /**
   * 摆两只手的位置。rig 是匕首那套手位（第一人称手臂跟着 left / right 走），坐标是匕首模型自己的：x 朝右、y 朝上、-z 朝前。
   * C4：左手托着炸弹，右手悬在键盘上面，安放时一下一下往下按。
   * 手雷：右手握着；按住左键后左手伸过来拉掉拉环再拿开（primed 是拉环以后过了几秒，没拉是 0）。
   */
  pose(item:HeldItem,rig:HandRig,state:{primed:number;planting:boolean;time:number}):void {
    const tune=this.tune,inverse=this.inverse.copy(rig.pivot.quaternion).invert();
    const place=(socket:THREE.Object3D,at:readonly number[],dx=0,dy=0,dz=0)=>socket.position.set(at[0]+dx,at[1]+dy,at[2]+dz).sub(rig.pivot.position).applyQuaternion(inverse);
    const turn=(socket:THREE.Object3D,euler:readonly number[])=>socket.quaternion.copy(inverse).multiply(this.q.setFromEuler(this.euler.set(euler[0],euler[1],euler[2])));
    if(item==='c4'){
      // 不安放的时候右手搭在旁边；按住左键安放时移到键盘上，一下一下往下按
      this.plant+=((state.planting?1:0)-this.plant)*.18;
      const press=state.planting?Math.abs(Math.sin(state.time*8.5)):0,idle=1-this.plant;
      place(rig.left,tune.c4.left);turn(rig.left,tune.c4.leftTurn);
      place(rig.right,tune.c4.right,tune.c4.idle[0]*idle,tune.c4.idle[1]*idle-press*tune.c4.press,tune.c4.idle[2]*idle);
      // 握刀的手是手心朝上的；按键要手背朝上，所以绕着小臂的方向把整只手翻过来
      const roll=tune.c4.rightRoll;this.q.setFromAxisAngle(this.axis.set(roll[0],roll[1],roll[2]).normalize(),roll[3]);
      rig.right.quaternion.premultiply(rig.pivot.quaternion).premultiply(this.q).premultiply(inverse);
      this.ring.visible=true;
    }else{
      const reach=ease(0,.16,state.primed)*(1-ease(.2,.4,state.primed)),away=ease(.2,.4,state.primed);
      place(rig.right,tune.grenade.right);
      const rest=tune.grenade.left,grab=tune.grenade.pin,out=tune.grenade.pulled;
      place(rig.left,rest,(grab[0]-rest[0])*reach+out[0]*away,(grab[1]-rest[1])*reach+out[1]*away,(grab[2]-rest[2])*reach+out[2]*away);
      this.ring.visible=state.primed<.2; // 拉环被左手拉走了
    }
  }
  /** 把物件放进手里：C4 在左手，手雷在右手。 */
  update(item:HeldItem|undefined,rig:HandRig):void {
    this.root.visible=!!item;if(!item)return;
    this.grenade.visible=item==='grenade';this.c4.visible=item==='c4';
    const hand=item==='c4'?rig.left:rig.right,tune=this.tune[item];
    hand.updateWorldMatrix(true,false);hand.matrixWorld.decompose(this.root.position,this.root.quaternion,this.scale);
    // C4 不跟着手腕转：键盘那一面始终朝着自己
    if(item==='c4')rig.pivot.parent?.getWorldQuaternion(this.root.quaternion);
    const model=item==='c4'?this.c4:this.grenade;
    model.position.set(tune.item[0],tune.item[1],tune.item[2]);model.rotation.set(tune.itemTurn[0],tune.itemTurn[1],tune.itemTurn[2]);
  }
  /** 手位的数值（调的时候在浏览器里改 __held.tune 看效果） */
  readonly tune={
    c4:{left:[-.12,-.045,-.09],leftTurn:[1.4818965,-.5430672,-1.5936480],right:[-.05,.03,-.035],rightRoll:[-.88,.35,-.33,Math.PI],idle:[.05,.012,0],press:.028,item:[0,.035,0],itemTurn:[.95,-.2,0]},
    grenade:{right:[0,.0001944,0],left:[-.223,.012,-.142],pin:[-.10,.04,-.03],pulled:[-.07,-.05,.02],item:[0,0,0],itemTurn:[.15,-.5,-.2]},
  };
  private scale=new THREE.Vector3();private inverse=new THREE.Quaternion();private q=new THREE.Quaternion();private euler=new THREE.Euler();private axis=new THREE.Vector3();private ring!:THREE.Object3D;private plant=0;
}

/** 别人眼里拿着手雷、C4 的样子（第三人称）。坐标是人物自己的：x 右、y 上、-z 前，单位米。
 * 手雷握在右手里放在身体右前方，拉环以后举到耳边准备扔；C4 两只手捧在肚子前面。 */
export const THIRD_PERSON_ITEMS={
 grenade:{at:[.27,1.14,-.28],raised:[.34,1.56,.04],wrist:[.03,-.02,.075],raisedWrist:[.02,-.075,.03],
  fingers:[0,.3,-1],back:[1,0,.1],raisedFingers:[0,1,.1],raisedBack:[.3,0,1],scale:1,curl:.35},
 c4:{at:[0,1.03,-.37],turn:[-.75,0,0],scale:1.25,hand:[.15,-.015,.06],fingers:[-.25,.1,-1],back:[1,.25,0],curl:.1},
};
let template:HeldItems|undefined;
/** 给别的人物用的手雷 / C4 模型（和第一人称共用几何体和材质，各自一份摆放）。 */
export function createThirdPersonItem(item:HeldItem):THREE.Group {
  template??=new HeldItems();
  const holder=new THREE.Group(),model=template[item].clone(true);holder.name='held-item:'+item;
  model.rotation.set(0,0,0);model.scale.setScalar(1);model.visible=true;holder.add(model);
  holder.traverse(o=>{if(o instanceof THREE.Mesh)o.castShadow=false;});
  // 原创模型是后到的：到了以后把这一份也换掉
  const source=template;void source.ready.then(()=>{if(source[item].children.length===model.children.length&&source[item].children[0]?.type===model.children[0]?.type)return;holder.remove(model);const fresh=source[item].clone(true);fresh.rotation.set(0,0,0);fresh.scale.setScalar(1);fresh.visible=true;holder.add(fresh);});
  return holder;
}
