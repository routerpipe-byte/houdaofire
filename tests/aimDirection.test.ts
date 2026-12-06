import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {FirstPersonController} from '../src/render/firstPersonController';
import {Simulation,direction,eyeHeight,MAX_LOOK_PITCH} from '../src/game/simulation';
import {EMPTY_INPUT} from '../src/game/types';
import {csPunch,UNIT} from '../src/game/csWeapons';

test('centre screen ray shares hitscan eye pose during movement, swipe, recoil and extreme pitch',async()=>{
 const camera=new THREE.PerspectiveCamera(62,844/390,.08,240);
 const controller=await FirstPersonController.create(camera,[]);
 try{
  const sim=new Simulation(42);sim.start();sim.state.phase='playing';sim.state.settings.aimAssist=false;
  const p=sim.state.player;sim.state.actors.slice(1).forEach(a=>a.health=0);
  for(const pitch of [-10,-1.2,0,1.2,10]){
   sim.update(1/60,{...EMPTY_INPUT,lookDX:.3,lookDY:pitch,moveX:1});
   assert.ok(Math.abs(p.pitch)<=MAX_LOOK_PITCH);
   // Counter-Strike 1.6 recoil: the punch angle left by earlier shots moves the view, and the next bullet leaves along view + punch.
   // The client hands the camera the same sum (src/main.ts), so the centre of the screen stays on the bore line.
   const punch=csPunch(p.cs);if(p.cs?.shots)assert.ok(punch.pitch>0,'earlier shots leave an upward punch');
   controller.update({x:p.x,y:eyeHeight(p),z:p.z,yaw:p.yaw+punch.yaw,pitch:p.pitch+punch.pitch,moving:true,speed:3.9,lookDX:.3,lookDY:.2,cameraKick:.18},1/60);
   camera.updateMatrixWorld(true);
   const ray=new THREE.Raycaster();ray.setFromCamera(new THREE.Vector2(0,0),camera);
   const expected=new THREE.Vector3(...Object.values(direction(p.yaw+punch.yaw,p.pitch+punch.pitch)));
   assert.ok(ray.ray.direction.distanceTo(expected)<1e-10,'centre ray must not inherit cosmetic kick/sway');
   assert.ok(ray.ray.origin.distanceTo(new THREE.Vector3(p.x,eyeHeight(p),p.z))<1e-10,'eye origin must not inherit bob');
   p.guns[p.weapon].cooldown=0;p.guns[p.weapon].ammo=30;p.spread=0;
   // AK-47 on the ground below 140 units/s: spread 0.0275 x accuracy, applied to yaw and pitch separately (FireBullets3).
   assert.equal(p.weapon,'rifle');assert.ok((p.moveSpeed??0)/UNIT<140);const cone=.0275*(p.cs?.accuracy??.2);assert.ok(cone<=.0275*1.25);
   sim.events=[];sim.fire(p);const shot=sim.events.find(e=>e.type==='shot')!;assert.ok(shot);
   const shotDirection=new THREE.Vector3(shot.endX!-shot.x!,shot.endY!-shot.y!,shot.endZ!-shot.z!).normalize();
   // Preserve the weapon's intended spread around the optical centre ray.
   assert.ok(shotDirection.angleTo(ray.ray.direction)<=cone*Math.SQRT2+1e-9,`${shotDirection.angleTo(ray.ray.direction)} > ${cone*Math.SQRT2}`);
  }
  assert.equal(MAX_LOOK_PITCH,80*Math.PI/180);
 }finally{controller.world.free();}
});
