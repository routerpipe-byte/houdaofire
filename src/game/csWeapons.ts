/**
 * Counter-Strike 1.6 weapon handling: accuracy, spread, recoil (punch angle),
 * damage and range falloff.
 *
 * Numbers and rules are taken from ReGameDLL_CS (MIT License,
 * https://github.com/s1lentq/ReGameDLL_CS): regamedll/dlls/wpn_shared/wpn_*.cpp,
 * weapons.h and CBasePlayerWeapon::KickBack. Angles there are in degrees and
 * speeds in CS 1.6 map units (inches) per second; this module converts at the edges.
 */
import {isHandgun,type WeaponKind} from './types';

export const UNIT=.0254;                        // one CS 1.6 map unit (an inch) in metres
const RAD=Math.PI/180;
/** up_base, lateral_base, up_modifier, lateral_modifier, up_max, lateral_max, direction_change */
type Kick=readonly [number,number,number,number,number,number,number];
export interface CsGun { weapon:WeaponKind; shots:number; accuracy:number; dir:0|1; punchX:number; punchY:number; lastFire:number; decAt:number; }
export interface CsStance { air:boolean; speed:number; duck:boolean; } // speed in units per second
interface Spec {
  damage:number; rangeMod:number; cycle:number; reload:number; maxSpeed:number; accuracy:number;
  spread(g:CsGun,s:CsStance):number;
  /** Called once per shot after the bullet left: accuracy for the next shot, then the kick. */
  after(g:CsGun,s:CsStance,time:number,rnd:()=>number):void;
}

function kickBack(g:CsGun,k:Kick,rnd:()=>number){
  const up=g.shots===1?k[0]:g.shots*k[2]+k[0],lateral=g.shots===1?k[1]:g.shots*k[3]+k[1];
  g.punchX-=up;if(g.punchX<-k[4])g.punchX=-k[4];
  if(g.dir===1){g.punchY+=lateral;if(g.punchY>k[5])g.punchY=k[5];}
  else{g.punchY-=lateral;if(g.punchY<-k[5])g.punchY=-k[5];}
  if(Math.floor(rnd()*(k[6]+1))===0)g.dir=g.dir===1?0:1;
}
const auto=(divisor:number,power:number,base:number,cap:number,kicks:{move:Kick;air:Kick;duck:Kick;stand:Kick},airFirst:boolean)=>(g:CsGun,s:CsStance,_time:number,rnd:()=>number)=>{
  g.accuracy=Math.min(cap,Math.pow(g.shots,power)/divisor+base);
  // The original checks differ in order: rifles test "moving" first, the MP5 tests "in the air" first.
  const k=airFirst?(s.air?kicks.air:s.speed>0?kicks.move:s.duck?kicks.duck:kicks.stand):(s.speed>0?kicks.move:s.air?kicks.air:s.duck?kicks.duck:kicks.stand);
  kickBack(g,k,rnd);
};
const pistol=(window:number,rate:number,max:number,min:number,punch=2)=>(g:CsGun,_s:CsStance,time:number)=>{
  if(g.lastFire>0){g.accuracy-=(window-(time-g.lastFire))*rate;g.accuracy=Math.min(max,Math.max(min,g.accuracy));}
  g.lastFire=time;g.punchX-=punch;
};

export const CS_WEAPONS:Partial<Record<WeaponKind,Spec>>={
  // AK-47
  rifle:{damage:36,rangeMod:.98,cycle:.0955,reload:2.45,maxSpeed:221,accuracy:.2,
    spread:(g,s)=>s.air?.04+.4*g.accuracy:s.speed>140?.04+.07*g.accuracy:.0275*g.accuracy,
    after:auto(200,3,.35,1.25,{move:[1.5,.45,.225,.05,6.5,2.5,7],air:[2,1,.5,.35,9,6,5],duck:[.9,.35,.15,.025,5.5,1.5,9],stand:[1,.375,.175,.0375,5.75,1.75,8]},false)},
  // M4A1 without silencer
  m4:{damage:32,rangeMod:.97,cycle:.0875,reload:3.05,maxSpeed:230,accuracy:.2,
    spread:(g,s)=>s.air?.035+.4*g.accuracy:s.speed>140?.035+.07*g.accuracy:.02*g.accuracy,
    after:auto(220,3,.3,1,{move:[1,.45,.28,.045,3.75,3,7],air:[1.2,.5,.23,.15,5.5,3.5,6],duck:[.6,.3,.2,.0125,3.25,2,7],stand:[.65,.35,.25,.015,3.5,2.25,7]},false)},
  // MP5 Navy
  smg:{damage:26,rangeMod:.84,cycle:.075,reload:2.63,maxSpeed:250,accuracy:0,
    spread:(g,s)=>s.air?.2*g.accuracy:.04*g.accuracy,
    after:auto(220.1,2,.45,.75,{air:[.9,.475,.35,.0425,5,3,6],move:[.5,.275,.2,.03,3,2,10],duck:[.225,.15,.1,.015,2,1,10],stand:[.25,.175,.125,.02,2.25,1.25,10]},true)},
  // USP without silencer
  pistol:{damage:34,rangeMod:.79,cycle:.225,reload:2.7,maxSpeed:250,accuracy:.92,
    spread:(g,s)=>(s.air?1.2:s.speed>0?.225:s.duck?.08:.1)*(1-g.accuracy),
    after:pistol(.3,.275,.92,.6)},
  // Desert Eagle
  deagle:{damage:54,rangeMod:.81,cycle:.3,reload:2.2,maxSpeed:250,accuracy:.9,
    spread:(g,s)=>(s.air?1.5:s.speed>0?.25:s.duck?.115:.13)*(1-g.accuracy),
    after:pistol(.4,.35,.9,.55)},
  // Glock 18, semi-automatic (wpn_glock18.cpp): GLOCK18Fire(spread, 0.2, FALSE) and then flCycleTime -= 0.05, so 0.15 s between shots.
  // It is the one pistol that does not touch the punch angle. The three-round burst (secondary attack) is not implemented.
  glock:{damage:25,rangeMod:.75,cycle:.15,reload:2.2,maxSpeed:250,accuracy:.9,
    spread:(g,s)=>(s.air?1:s.speed>0?.165:s.duck?.075:.1)*(1-g.accuracy),
    after:pistol(.325,.275,.9,.6,0)},
  // AWP (the unscoped +0.08 penalty is added by the caller, which knows about the scope)
  sniper:{damage:115,rangeMod:.99,cycle:1.45,reload:2.5,maxSpeed:210,accuracy:0,
    spread:(_g,s)=>s.air?.85:s.speed>140?.25:s.speed>10?.1:s.duck?0:.001,
    after:(g)=>{g.punchX-=2;}},
  // M3: nine pellets in a fixed cone
  shotgun:{damage:20,rangeMod:1,cycle:.875,reload:.45,maxSpeed:230,accuracy:0,
    spread:()=>.0675,
    after:(g,s,_t,rnd)=>{g.punchX-=s.air?8+Math.floor(rnd()*4):4+Math.floor(rnd()*3);}},
};

export function newCsGun(weapon:WeaponKind):CsGun{return {weapon,shots:0,accuracy:CS_WEAPONS[weapon]?.accuracy??0,dir:0,punchX:0,punchY:0,lastFire:0,decAt:0};}

/** Spread for the shot about to be fired, as the original PrimaryAttack computes it (with the accuracy left by the previous shot). */
export function csSpread(g:CsGun,stance:CsStance,scoped=false):number{
  const spec=CS_WEAPONS[g.weapon];if(!spec)return 0;
  return spec.spread(g,stance)+(g.weapon==='sniper'&&!scoped?.08:0);
}
/** Book-keeping after the bullet left the barrel. */
export function csAfterShot(g:CsGun,stance:CsStance,time:number,rnd:()=>number){
  const spec=CS_WEAPONS[g.weapon];if(!spec)return;g.shots++;spec.after(g,stance,time,rnd);
}
/** Two uniform samples summed, as FireBullets3 does: a triangular distribution in [-1, 1]. */
export const csScatter=(rnd:()=>number)=>rnd()+rnd()-1;
/** View punch in radians: pitch is positive upwards. */
export const csPunch=(g:CsGun|undefined)=>g?{pitch:-g.punchX*RAD,yaw:g.punchY*RAD}:{pitch:0,yaw:0};
/** Damage multiplier after `metres` of travel: rangeModifier ^ (distance / 500 units). */
export function csFalloff(weapon:WeaponKind,metres:number):number{const spec=CS_WEAPONS[weapon];return spec?Math.pow(spec.rangeMod,metres/UNIT/500):1;}

/** Kevlar: CBasePlayer::TakeDamage. ARMOR_RATIO and ARMOR_BONUS are both 0.5; the ratio is scaled per weapon. */
const ARMOR_PENETRATION:Partial<Record<WeaponKind,number>>={rifle:1.55,m4:1.4,sniper:1.95,deagle:1.5,glock:1.05,knife:1.7};
export function csArmor(damage:number,armor:number,weapon:WeaponKind|undefined):{damage:number;armor:number}{
  if(armor<=0)return {damage,armor:0};
  const ratio=.5*(weapon?ARMOR_PENETRATION[weapon]??1:1);
  let through=ratio*damage,absorbed=(damage-through)*.5;
  if(absorbed>armor){absorbed=armor*2;through=damage-absorbed;armor=0;}
  else armor-=absorbed<0?1:absorbed;
  return {damage:through,armor:Math.max(0,armor)};
}

/** Ground and air movement from pm_shared (PM_Friction, PM_Accelerate, PM_AirAccelerate) with the Counter-Strike server defaults:
 * sv_accelerate 5, sv_friction 4, sv_stopspeed 75, sv_airaccelerate 10. Speeds are metres per second here. */
const ACCELERATE=5,FRICTION=4,STOP_SPEED=75*UNIT,AIR_ACCELERATE=10,AIR_WISH_CAP=30*UNIT;
export function csMove(vel:{x:number;z:number},wishX:number,wishZ:number,wishSpeed:number,dt:number,onGround:boolean){
  if(onGround){
    const speed=Math.hypot(vel.x,vel.z);
    if(speed<.1*UNIT){vel.x=0;vel.z=0;}
    else{const control=speed<STOP_SPEED?STOP_SPEED:speed,next=Math.max(0,speed-control*FRICTION*dt)/speed;vel.x*=next;vel.z*=next;}
  }
  const length=Math.hypot(wishX,wishZ);if(length<1e-6||wishSpeed<=0)return;
  const dx=wishX/length,dz=wishZ/length,cap=onGround?wishSpeed:Math.min(wishSpeed,AIR_WISH_CAP);
  const add=cap-(vel.x*dx+vel.z*dz);if(add<=0)return;
  const accel=Math.min(add,(onGround?ACCELERATE:AIR_ACCELERATE)*dt*wishSpeed);
  vel.x+=accel*dx;vel.z+=accel*dz;
}

/** Per-tick recovery. The punch angle decays as in PM_DropPunchAngle; the shot counter runs down while the trigger is released. */
export function csTick(g:CsGun,dt:number,time:number,triggerHeld:boolean){
  const len=Math.hypot(g.punchX,g.punchY);
  if(len>0){const next=Math.max(0,len-(10+len*.5)*dt),k=next/len;g.punchX*=k;g.punchY*=k;}
  if(triggerHeld)return;
  if(isHandgun(g.weapon)){g.shots=0;return;}
  if(g.shots>0&&time>=g.decAt){g.decAt=time+.0225;g.shots--;if(g.shots===0)g.accuracy=CS_WEAPONS[g.weapon]?.accuracy??0;}
}
