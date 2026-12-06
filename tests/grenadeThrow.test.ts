import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation,eyeHeight,direction} from '../src/game/simulation.ts';
import {wallDistance} from '../src/game/collision.ts';
import {grenadeThrow,GRENADE} from '../src/game/grenades.ts';

const deg=Math.PI/180,UNIT=.0254;
const near=(a:number,b:number,eps=1e-6)=>assert.ok(Math.abs(a-b)<eps,`${a} != ${b}`);

test('grenade throw angle and speed follow the CS 1.6 formula',()=>{
 // 平视：比视线高 10 度，600 单位/秒
 near(grenadeThrow(0).pitch,10*deg);near(grenadeThrow(0).speed,600*UNIT);
 // 抬头 28.125 度：出手 35 度，正好到 750 单位/秒的上限；再抬头也不会更快
 near(grenadeThrow(28.125*deg).pitch,35*deg);near(grenadeThrow(28.125*deg).speed,750*UNIT);
 near(grenadeThrow(60*deg).speed,750*UNIT);near(grenadeThrow(60*deg).pitch,(10+60*80/90)*deg);
 // 低头 45 度：出手向下 40 度，300 单位/秒
 near(grenadeThrow(-45*deg).pitch,-40*deg);near(grenadeThrow(-45*deg).speed,300*UNIT);
 near(GRENADE.gravity,440*UNIT);assert.equal(GRENADE.fuse,1.6);
});

test('a thrown grenade leaves from just in front of the eyes, carries the thrower\'s velocity and explodes after 1.6 seconds',()=>{
 const sim=new Simulation(71);sim.start();sim.state.phase='playing';const s=sim.state,p=s.player;
 p.grenades=1;p.guns[p.weapon].cooldown=0;p.pitch=0;p.velX=1.5;p.velZ=-2;p.verticalSpeed=0;
 assert.ok(sim.throwGrenade(p));const g=s.grenades[0];
 assert.ok(Math.hypot(g.x-p.x,g.y-eyeHeight(p),g.z-p.z)<=GRENADE.forward+1e-9);
 const fx=-Math.sin(p.yaw),fz=-Math.cos(p.yaw),speed=600*UNIT;
 near(g.vx,fx*Math.cos(10*deg)*speed+1.5);near(g.vz,fz*Math.cos(10*deg)*speed-2);near(g.vy,Math.sin(10*deg)*speed);
 assert.equal(g.fuse,1.6);
 // 方向正对着视线的水平方向：不带人的速度时，雷的水平速度和视线同向
 near(Math.atan2(-(g.vx-1.5),-(g.vz+2)),Math.atan2(-fx,-fz));
 let exploded=-1;for(let i=0;i<120&&exploded<0;i++){sim.events=[];sim.update(1/60);if(sim.events.some(e=>e.type==='explosion'))exploded=(i+1)/60;}
 assert.ok(exploded>1.55&&exploded<1.66,`exploded after ${exploded}s`);
});

test('throwing with the face against a wall never starts the grenade inside or behind the wall',()=>{
 const sim=new Simulation(71);sim.start();sim.state.phase='playing';const s=sim.state,p=s.player;p.pitch=0;
 // 找一面墙：从出生点朝各个方向量，走到离墙 25 厘米处
 let found=false;
 for(let yaw=0;yaw<Math.PI*2&&!found;yaw+=Math.PI/8){
  const d=direction(yaw,0),far=wallDistance(p.x,eyeHeight(p),p.z,d.x,d.y,d.z);if(far>30)continue;
  p.x+=d.x*(far-.25);p.z+=d.z*(far-.25);p.yaw=yaw;found=true;
 }
 assert.ok(found);p.grenades=1;p.guns[p.weapon].cooldown=0;assert.ok(sim.throwGrenade(p));
 const g=s.grenades[0],ahead=Math.hypot(g.x-p.x,g.z-p.z);assert.ok(ahead<.25-.05,`grenade started ${ahead} m ahead with the wall at 0.25 m`);
 for(let i=0;i<30;i++)sim.update(1/60);
 const f=direction(p.yaw,0),g2=s.grenades[0];assert.ok((g2.x-p.x)*f.x+(g2.z-p.z)*f.z<.25,'grenade went through the wall');
});
