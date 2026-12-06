import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,type PlayerInput} from '../src/game/types';
import {setActiveMap} from '../src/game/map';
import {CS_WALK_FACTOR,CS_DUCK_FACTOR} from '../src/game/playerMovement';

// Counter-Strike 1.6 movement (src/game/playerMovement.ts, csMove in csWeapons.ts): the held weapon sets the top speed
// (AK-47: 221 units/s, one unit = 0.0254 m), running is the default pace in every direction, walking is 52 % and
// ducking one third of it. `sprint` in PlayerInput is "running" (the keyboard sends it unless Shift is held).
// Speed builds up with sv_accelerate and dies away with sv_friction instead of switching instantly.
const TOP=221*.0254,near=(a:number,b:number,eps=.001)=>Math.abs(a-b)<eps;
function fixture(yaw=0){setActiveMap('desert');const sim=new Simulation(42);sim.start();const p=sim.state.player;sim.state.actors.forEach((a,i)=>{a.player=true;a.x=-15;a.z=18-i;});Object.assign(p,{x:3,z:18,y:0,groundY:0,yaw});return {sim,p};}
function travel(input:Partial<PlayerInput>,hz=60,yaw=0){const {sim,p}=fixture(yaw);for(let i=0;i<hz;i++)sim.update(1/hz,{...EMPTY_INPUT,moveZ:1,...input});return {sim,p,distance:Math.hypot(p.x-3,p.z-18)};}
test('running reaches the weapon top speed with the same diagonal cap, walking is 52 % of it, at 30/60/120 Hz',()=>{
 assert.equal(fixture().p.weapon,'rifle');const reference=travel({sprint:true}).distance;
 for(const hz of [30,60,120]){
  const walk=travel({},hz),run=travel({sprint:true},hz),diagonal=travel({sprint:true,moveX:1},hz);
  assert.ok(near(run.p.moveSpeed!,TOP),`run ${run.p.moveSpeed}`);assert.equal(run.p.sprinting,true);
  assert.ok(near(walk.p.moveSpeed!,TOP*CS_WALK_FACTOR),`walk ${walk.p.moveSpeed}`);assert.equal(walk.p.sprinting,false);assert.equal(CS_WALK_FACTOR,.52);
  assert.ok(run.distance>walk.distance*1.35);assert.ok(run.distance<TOP,'the first second includes the acceleration from rest');assert.ok(run.distance>TOP*.8);
  assert.ok(near(diagonal.distance,run.distance));assert.ok(near(diagonal.p.moveSpeed!,TOP));
  assert.ok(Math.abs(run.distance-reference)<.15,`${hz} Hz travelled ${run.distance}, 60 Hz ${reference}`);
 }
});
test('aiming, shooting, reloading, throwing and backward travel keep the running pace; ducking overrides it',()=>{
 for(const extra of [{aiming:true},{fire:true},{secondaryFire:true},{reload:true},{grenade:true}]){const run=travel({sprint:true,...extra});assert.equal(run.p.sprinting,true,JSON.stringify(extra));assert.ok(near(run.p.moveSpeed!,TOP),JSON.stringify(extra));}
 const forward=travel({sprint:true}),back=travel({sprint:true,moveZ:-1},60,Math.PI);assert.ok(near(back.distance,forward.distance));assert.ok(near(back.p.moveSpeed!,TOP));assert.ok(near(back.p.z,forward.p.z));
 for(const input of [{crouch:true},{sprint:true,crouch:true}]){const {sim,p}=travel(input);for(let i=0;i<60;i++)sim.update(1/60,{...EMPTY_INPUT,moveZ:1,...input});assert.equal(p.sprinting,false);assert.ok(near(p.moveSpeed!,TOP*CS_DUCK_FACTOR),`duck ${p.moveSpeed}`);assert.equal(CS_DUCK_FACTOR,1/3);}
 const {sim,p}=travel({sprint:true});const ammo=p.guns.rifle.ammo;sim.update(1/60,{...EMPTY_INPUT,moveZ:1,sprint:true,fire:true});assert.equal(p.guns.rifle.ammo,ammo-1);assert.equal(p.sprinting,true);assert.ok(near(p.moveSpeed!,TOP));
});
test('run produces audible footfalls and walking none, pause freezes travel, releasing the keys coasts to a stop and respawn clears speed',()=>{
 const steps=(sim:Simulation)=>sim.events.filter(e=>e.type==='step'&&e.actorId===0).length;
 const walk=travel({}),run=travel({sprint:true});assert.ok(steps(run.sim)>0);assert.equal(steps(walk.sim),0,'walking (Shift) is silent');
 const {sim,p}=run;sim.setPaused(true);const before=JSON.stringify(p);sim.update(.2,{...EMPTY_INPUT,sprint:true,moveZ:1});assert.equal(JSON.stringify(p),before);
 sim.setPaused(false);sim.update(1/60,EMPTY_INPUT);assert.equal(p.sprinting,false);assert.ok(p.moveSpeed!<TOP&&p.moveSpeed!>TOP*.8,`friction, not an instant stop: ${p.moveSpeed}`);
 for(let i=0;i<60;i++)sim.update(1/60,EMPTY_INPUT);assert.equal(p.moveSpeed,0);assert.equal(p.moving,false);
 for(let i=0;i<30;i++)sim.update(1/60,{...EMPTY_INPUT,sprint:true,moveZ:1});assert.equal(p.sprinting,true);
 p.health=0;p.respawnAt=sim.state.time+.01;sim.update(1/60);assert.equal(p.health,100);assert.equal(p.sprinting,false);assert.equal(p.moving,false);
 sim.update(1/60,EMPTY_INPUT);assert.equal(p.moveSpeed,0,'no velocity is carried through a respawn');
});
