import {MAP_BOXES,getActiveMap} from './map';
import type {Grenade} from './types';

// 手雷照 CS 1.6 的数值（ReGameDLL_CS 的 wpn_hegrenade.cpp、ggrenade.cpp 的 ShootTimed2），1 单位 = 0.0254 米：
//  方向比视线高 10 度（往上看时再按 80/90 收一点，往下看时按 100/90 放一点）；
//  出手速度 =（90 − 这个角度）× 6 单位/秒，最多 750（平视 600 单位 = 15.24 米/秒，抬头 28 度以上到顶 19.05 米/秒）；
//  从眼睛前面 16 单位处出手，再加上人自己的速度；重力是人的 0.55 倍；出手后 1.5 秒到点、实际 1.6 秒爆炸（TumbleThink 每 0.1 秒一拍，到点后下一拍才 Detonate3）；
//  撞到东西只留下垂直于表面那部分速度的 0.3 倍（friction 0.7 → 反弹系数 2 − 0.7 = 1.3），沿表面的速度不变。
const UNIT=.0254;
export const GRENADE={lift:10,speedPerDegree:6*UNIT,maxSpeed:750*UNIT,forward:16*UNIT,gravity:.55*800*UNIT,
 /** 原版写的是 1.5 秒，但它每 0.1 秒才检查一次，到点后再过一拍（0.1 秒）才炸，实际是 1.6 秒 */ fuse:1.6,bounce:.3,
 /** 弹起的速度小于这个数就算停在地上（原版是 8 单位/秒） */ rest:8*UNIT,
 /** 停在地上以后每 0.01 秒速度剩下的比例（原版每次碰地 ×0.8） */ slide:.8};

/** 视线的俯仰（弧度，向上为正）→ 手雷出手的俯仰和速度 */
export function grenadeThrow(lookPitch:number){
 const down=-lookPitch*180/Math.PI,angle=-GRENADE.lift+down*((down<0?90-GRENADE.lift:90+GRENADE.lift)/90);
 return {pitch:-angle*Math.PI/180,speed:Math.min(GRENADE.maxSpeed,(90-angle)*GRENADE.speedPerDegree)};
}

// Few arcade projectiles, swept in <= 4 cm substeps to keep the 8 cm radius outside cover.
// Collision proxies exactly match the movement/visibility map; this is deliberately not a rigid-body stack.
const radius=.08;
function solid(x:number,y:number,z:number){return y<radius||MAP_BOXES.some(b=>x>b.x-b.w/2-radius&&x<b.x+b.w/2+radius&&z>b.z-b.d/2-radius&&z<b.z+b.d/2+radius&&y<b.h+radius&&y>-radius);}
/** 撞到地面：弹起来，或者（弹不起来时）停在地上滑一小段 */
function land(g:Grenade,h:number){
 if(Math.abs(g.vy)>.3)g.bounces++;
 const up=-g.vy*GRENADE.bounce;
 if(Math.abs(up)<GRENADE.rest){g.vy=0;const keep=Math.pow(GRENADE.slide,h/.01);g.vx*=keep;g.vz*=keep;if(Math.hypot(g.vx,g.vz)<30*UNIT){g.vx=0;g.vz=0;}}
 else g.vy=up;
}
/** stride：每一小步最多走多远。画面上用默认的 4 厘米；机器人预估落点时用粗一点的步子 */
export function advanceGrenade(g:Grenade,dt:number,stride=.04){
 const geometry=getActiveMap().geometry;
 const steps=Math.max(1,Math.ceil(Math.hypot(g.vx,g.vy,g.vz)*dt/stride)),h=dt/steps;
 if(geometry){
  for(let i=0;i<steps;i++){
   g.vy-=GRENADE.gravity*h;
   for(const [position,velocity,axis] of [['x','vx',[1,0,0]],['z','vz',[0,0,1]],['y','vy',[0,1,0]]] as const){
    const delta=g[velocity]*h,sign=Math.sign(delta);if(!sign)continue;
    if(geometry.ray(g.x,g.y,g.z,axis[0]*sign,axis[1]*sign,axis[2]*sign)<=Math.abs(delta)+radius){
     if(position==='y'&&sign<0)land(g,h);
     else{if(Math.abs(g[velocity])>.3)g.bounces++;g[velocity]=-g[velocity]*GRENADE.bounce;}
    }else g[position]+=delta;
   }
  }return;
 }
 for(let i=0;i<steps;i++){
  g.vy-=GRENADE.gravity*h;
  const nx=g.x+g.vx*h;if(solid(nx,g.y,g.z)){g.vx*=-GRENADE.bounce;g.bounces++;}else g.x=nx;
  const nz=g.z+g.vz*h;if(solid(g.x,g.y,nz)){g.vz*=-GRENADE.bounce;g.bounces++;}else g.z=nz;
  const ny=g.y+g.vy*h;if(solid(g.x,ny,g.z)){if(g.vy<0)land(g,h);else{g.bounces++;g.vy*=-GRENADE.bounce;}}else g.y=ny;
  if(Math.abs(g.x)>23||Math.abs(g.z)>21){g.x=Math.max(-21.3,Math.min(21.3,g.x));g.z=Math.max(-19.3,Math.min(19.3,g.z));g.vx=0;g.vz=0;}
 }
}
