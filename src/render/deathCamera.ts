import type * as THREE from 'three';
import {direction,eyeHeight,MAX_LOOK_PITCH} from '../game/simulation';
import {actorBaseY} from '../game/jump';
import {wallDistance} from '../game/collision';
import {hasRespawns} from '../game/offlineModes';
import type {Actor,GameSnapshot} from '../game/types';
import {RULES} from '../game/rules';

/** 死后先看自己倒下这么久，再去看队友（原版 CS 1.6 也是先看一会儿自己） */
export const DEATH_VIEW_SECONDS=2;
/** 镜头离被看的人多远（米）。原版追踪镜头是 112 个单位左右 */
const CHASE_DISTANCE=2.9;
const wrap=(v:number)=>Math.atan2(Math.sin(v),Math.cos(v));

/**
 * 死后的观战镜头，照 CS 1.6 的习惯：镜头退到被看的人身后，鼠标可以绕着转。
 *  - 刚死的头两秒（或者没有活着的队友、或者是几秒后就复活的模式）看的是自己倒下的地方；
 *  - 之后看活着的队友，点左键换下一个（原版右键是上一个；这里的输入层只在拿刀时才报右键，所以只做了左键，转一圈就回来）；
 *  - 镜头被墙挡住时往前收，不会穿到墙外面去。
 * 视角是镜头自己记的（从死的那一刻的朝向开始，鼠标继续转），不依赖游戏逻辑里那个人的朝向，所以单机、联网、回合结束时都一样能转。
 */
export class DeathCamera {
 private deadAt=-1;
 private yaw=0;
 private pitch=0;
 private watchId=-1;
 /** 现在看的是谁；活着的时候是 null */
 watching:Actor|null=null;
 /** 现在是用被看的人的眼睛在看（服务器设了 mp_forcecamera 2）：这时不能画他的身体，否则镜头在他脑袋里 */
 firstPerson=false;
 /** 调试用：镜头现在的朝向 */
 get angles(){return {yaw:this.yaw,pitch:this.pitch};}
 /**
  * 每帧调用。玩家活着（或者在菜单里）时什么都不做，返回 null；死了就摆好镜头，返回正在看的那个人。
  * lookYaw / lookPitch 是这一帧鼠标转过的角度（弧度），next 是这一帧点了左键。
  */
 update(s:GameSnapshot,camera:THREE.PerspectiveCamera,lookYaw:number,lookPitch:number,next:boolean):Actor|null {
  const p=s.player;
  if(p.health>0||s.phase==='menu'){this.deadAt=-1;this.watchId=-1;this.watching=null;this.firstPerson=false;return null;}
  if(this.deadAt<0||s.time<this.deadAt){
   // 从死的那一刻的朝向接着转；稍微往下看一点，自己倒在哪儿一眼看得到
   this.deadAt=s.time;this.yaw=p.yaw;this.pitch=Math.max(-MAX_LOOK_PITCH,Math.min(MAX_LOOK_PITCH,p.pitch-.3));this.watchId=-1;
  }
  this.yaw=wrap(this.yaw+lookYaw);this.pitch=Math.max(-MAX_LOOK_PITCH,Math.min(MAX_LOOK_PITCH,this.pitch+lookPitch));
  const mates=s.mode==='armsRace'?[]:s.actors.filter(a=>a!==p&&a.team===p.team&&a.health>0&&a.active!==false);
  let focus=p;
  if(mates.length&&!hasRespawns(s.mode)&&s.time-this.deadAt>=DEATH_VIEW_SECONDS){
   let index=mates.findIndex(a=>a.id===this.watchId);
   if(index<0)index=Math.max(0,s.spectating?mates.indexOf(s.spectating):0);
   else if(next)index=(index+1)%mates.length;
   focus=mates[index];this.watchId=focus.id;
  }
  // mp_forcecamera 2：只能用队友的眼睛看，镜头在他眼睛的位置、跟着他的视角，鼠标转不动
  this.firstPerson=RULES.forceCamera===2&&focus!==p;
  if(this.firstPerson){camera.position.set(focus.x,eyeHeight(focus),focus.z);camera.rotation.set(focus.pitch,focus.yaw,0,'YXZ');this.watching=focus;return focus;}
  // 看活人时绕着他的头转，看自己时绕着倒下的身体转
  const pivotY=focus===p?actorBaseY(p)+.6:eyeHeight(focus)+.1,dir=direction(this.yaw,this.pitch);
  const wall=wallDistance(focus.x,pivotY,focus.z,-dir.x,-dir.y,-dir.z),distance=Math.max(.3,Math.min(CHASE_DISTANCE,wall-.25));
  camera.position.set(focus.x-dir.x*distance,pivotY-dir.y*distance,focus.z-dir.z*distance);
  camera.rotation.set(this.pitch,this.yaw,0,'YXZ');
  this.watching=focus;
  return focus;
 }
}
