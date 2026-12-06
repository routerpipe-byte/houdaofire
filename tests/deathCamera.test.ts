import test from 'node:test';
import assert from 'node:assert/strict';
import type * as THREE from 'three';
import {Simulation} from '../src/game/simulation';
import {DeathCamera,DEATH_VIEW_SECONDS} from '../src/render/deathCamera';

// 死后的观战镜头：照 CS 1.6，鼠标能转，回合制里过两秒去看队友，点左键换人
const fakeCamera=()=>{const c={x:0,y:0,z:0,pitch:0,yaw:0,position:{set(x:number,y:number,z:number){c.x=x;c.y=y;c.z=z;}},rotation:{set(pitch:number,yaw:number){c.pitch=pitch;c.yaw=yaw;}}};return c;};
const asCamera=(c:ReturnType<typeof fakeCamera>)=>c as unknown as THREE.PerspectiveCamera;

test('活着时不接管镜头；死了镜头退到身后看着自己倒下的地方，鼠标能转',()=>{
 const sim=new Simulation(5);sim.start('deathmatch');const s=sim.state,p=s.player,cam=fakeCamera(),death=new DeathCamera();
 assert.equal(death.update(s,asCamera(cam),0,0,false),null);
 p.health=0;p.yaw=.4;p.pitch=0;
 assert.equal(death.update(s,asCamera(cam),0,0,false),p);
 const distance=Math.hypot(cam.x-p.x,cam.z-p.z);
 assert.ok(distance>.2&&distance<3,`镜头在身后 ${distance.toFixed(2)} 米`);
 assert.ok(Math.abs(cam.yaw-.4)<1e-9,'从死的那一刻的朝向开始');assert.ok(cam.pitch<0,'稍微往下看');
 const before={x:cam.x,z:cam.z};
 death.update(s,asCamera(cam),.8,.1,false);
 assert.ok(Math.abs(cam.yaw-1.2)<1e-9,'鼠标往左转了 0.8 弧度');assert.ok(Math.hypot(cam.x-before.x,cam.z-before.z)>.5,'镜头绕着转过去了');
 for(let i=0;i<50;i++)death.update(s,asCamera(cam),0,1,false);
 assert.ok(cam.pitch<=80*Math.PI/180+1e-9,'抬头有上限');
 // 团队死斗几秒后就复活：一直看自己，不跳去看队友
 s.time+=DEATH_VIEW_SECONDS+.5;assert.equal(death.update(s,asCamera(cam),0,0,false),p);
 p.health=100;assert.equal(death.update(s,asCamera(cam),0,0,false),null,'复活后交还镜头');
});

test('回合制：先看自己两秒，再看活着的队友；点左键换下一个，转一圈回来',()=>{
 const sim=new Simulation(5);sim.start('elimination');const s=sim.state,p=s.player,cam=fakeCamera(),death=new DeathCamera();
 const mates=s.actors.filter(a=>a!==p&&a.team===p.team);assert.ok(mates.length>=2);
 p.health=0;
 assert.equal(death.update(s,asCamera(cam),0,0,false),p);
 s.time+=DEATH_VIEW_SECONDS+.1;
 const first=death.update(s,asCamera(cam),0,0,false)!;assert.ok(mates.includes(first));
 assert.ok(Math.hypot(cam.x-first.x,cam.z-first.z)<3.01,'镜头跟着队友');
 const second=death.update(s,asCamera(cam),0,0,true)!;assert.notEqual(second,first);assert.ok(mates.includes(second));
 assert.equal(death.update(s,asCamera(cam),0,0,false),second,'不点就不换');
 let back=second;for(let i=1;i<mates.length;i++)back=death.update(s,asCamera(cam),0,0,true)!;
 assert.equal(back,first,'转一圈回到第一个');
 // 正在看的队友也死了：换到还活着的
 first.health=0;const other=death.update(s,asCamera(cam),0,0,false)!;assert.notEqual(other,first);assert.ok(other.health>0);
 // 队友全死了：回到自己
 for(const mate of mates)mate.health=0;assert.equal(death.update(s,asCamera(cam),0,0,false),p);
});

test('镜头不会穿到墙外面',()=>{
 const sim=new Simulation(5);sim.start('deathmatch');const s=sim.state,p=s.player,cam=fakeCamera(),death=new DeathCamera();
 // 沙漠旧城的北墙在 z=20：背对着墙站在墙根死掉，镜头应该被挡在墙里面
 Object.assign(p,{x:0,z:18.9,yaw:0,pitch:0,health:0});
 death.update(s,asCamera(cam),0,0,false);
 assert.ok(cam.z<19.5,`镜头 z=${cam.z.toFixed(2)}，墙面在 19.5`);assert.ok(cam.z>p.z,'还是在身后');
});
