import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,WEAPON_KINDS,FIREARM_KINDS,isHandgun,weaponSlot,type PlayerInput} from '../src/game/types';
import {AMMO_CLIPS,LOADOUTS} from '../src/game/loadouts';
import {CS_WEAPONS,UNIT,csAfterShot,csArmor,csFalloff,csSpread,newCsGun} from '../src/game/csWeapons';
import {playerMovementSpeed} from '../src/game/playerMovement';

// Glock 18：CS 1.6 里 T 的默认手枪，购买菜单 B-1-1，$400，弹匣 20 发，备弹 120。
// 数值照 ReGameDLL_CS 的 wpn_glock18.cpp / weapons.h。
const desk:PlayerInput={...EMPTY_INPUT,inputSource:'mouse'};
function setup(){
 const sim=new Simulation(42);sim.start('deathmatch');const s=sim.state,p=s.player;
 for(const other of s.actors)if(other!==p){other.player=true;other.hasBomb=false;} // 关掉机器人，免得测试中途被打死
 s.pickups=[];
 const step=(input:Partial<PlayerInput>={},frames=1)=>{for(let i=0;i<frames;i++){p.health=100;sim.update(1/60,{...desk,...(i===0?input:{})});}};
 return {sim,s,p,step};
}

test('Glock 18 joins the catalog as a slot 2 handgun with the Counter-Strike 1.6 numbers',()=>{
 assert.deepEqual(WEAPON_KINDS.slice(0,8),['rifle','pistol','smg','shotgun','m4','sniper','knife','deagle'],'existing guns keep their places');
 assert.equal(WEAPON_KINDS[8],'glock');assert.ok(FIREARM_KINDS.includes('glock'));
 assert.equal(isHandgun('glock'),true);assert.equal(weaponSlot('glock'),2);
 const gun=LOADOUTS.glock;
 assert.deepEqual([gun.name,gun.family,gun.price,gun.magazine,gun.reserve,gun.damage,gun.pellets],['雨燕手枪','pistol',400,20,120,25,1]);
 const cs=CS_WEAPONS.glock!;
 // GLOCK18_DAMAGE 25, GLOCK18_RANGE_MODIFER 0.75, GLOCK18_RELOAD_TIME 2.2, GLOCK18_MAX_SPEED 250; semi-automatic cycle 0.2 - 0.05.
 assert.deepEqual([cs.damage,cs.rangeMod,cs.reload,cs.maxSpeed,cs.accuracy],[25,.75,2.2,250,.9]);
 assert.ok(Math.abs(cs.cycle-.15)<1e-9);
 assert.equal(gun.interval,cs.cycle);assert.equal(gun.reload,cs.reload);assert.equal(gun.damage,cs.damage);
 assert.deepEqual(AMMO_CLIPS.glock,{rounds:30,price:20},'9mm: thirty rounds for $20');
});

test('buying the Glock swaps it into the handgun slot and leaves the USP on the ground',()=>{
 const {sim,s,p,step}=setup();
 assert.deepEqual(p.inventory,['rifle','pistol','knife']);
 p.money=800;assert.equal(sim.purchase('glock'),true);
 assert.equal(p.money,400);assert.equal(sim.gunInSlot(2),'glock');assert.equal(p.inventory.includes('pistol'),false);
 assert.deepEqual(s.pickups.map(pickup=>pickup.weapon),['pistol']);
 assert.deepEqual([p.guns.glock.ammo,p.guns.glock.reserve],[20,120]);
 step({},90);assert.equal(p.weapon,'glock');
 p.money=399;assert.equal(sim.purchase('glock'),false,'$400, not a dollar less');
 // 再买 USP：Glock 掉在脚边，手枪栏位里还是只有一把
 p.money=500;assert.equal(sim.purchase('pistol'),true);
 assert.equal(sim.gunInSlot(2),'pistol');assert.equal(p.inventory.includes('glock'),false);
 assert.ok(s.pickups.some(pickup=>pickup.weapon==='glock'));
});

test('twenty rounds, one shot every 0.15 s, then a 2.2 s reload that takes twenty from the 120 in reserve',()=>{
 const {sim,p,step}=setup();
 p.money=800;assert.ok(sim.purchase('glock'));step({},90);
 const gun=p.guns.glock;Object.assign(p,{yaw:Math.PI,pitch:0});
 for(let shot=0;shot<20;shot++){
  assert.equal(sim.fire(p),true);assert.equal(gun.ammo,19-shot);
  assert.equal(sim.fire(p),false,'cannot beat the cycle time');
  step({},8);assert.equal(sim.fire(p),false,'0.133 s is still too soon');step({},2);
 }
 assert.equal(gun.ammo,0);assert.equal(sim.fire(p),false);assert.ok(gun.reloadLeft>0,'an empty magazine reloads on the next pull');
 step({},Math.round(2.2*60)-6);assert.equal(gun.ammo,0);assert.equal(sim.fire(p),false);
 step({},12);assert.deepEqual([gun.ammo,gun.reserve],[20,100]);
 assert.equal(sim.fire(p),true);assert.equal(gun.ammo,19);
});

test('handgun ammunition: the full stop key buys thirty 9mm rounds for $20, capped at 120',()=>{
 const {sim,p,step}=setup();
 p.money=800;assert.ok(sim.purchase('glock'));step({},90);
 p.guns.glock.reserve=70;assert.equal(sim.purchaseAmmo(2),20);assert.equal(p.guns.glock.reserve,100);assert.equal(p.money,380);
 assert.equal(sim.purchaseAmmo(2),20);assert.equal(p.guns.glock.reserve,120);
 assert.equal(sim.purchaseAmmo(2),0);assert.equal(p.money,360);
});

test('accuracy, spread and recoil follow GLOCK18Fire: no view punch, 0.9 falling to 0.6 under rapid fire',()=>{
 const stand={air:false,speed:0,duck:false},gun=newCsGun('glock');
 assert.equal(gun.accuracy,.9);
 assert.ok(Math.abs(csSpread(gun,stand)-.1*.1)<1e-12);
 assert.ok(Math.abs(csSpread(gun,{...stand,duck:true})-.075*.1)<1e-12);
 assert.ok(Math.abs(csSpread(gun,{...stand,speed:250})-.165*.1)<1e-12);
 assert.ok(Math.abs(csSpread(gun,{...stand,air:true})-1*.1)<1e-12);
 const rnd=()=>.5;
 csAfterShot(gun,stand,10,rnd);assert.equal(gun.accuracy,.9,'the first shot has nothing to compare against');
 csAfterShot(gun,stand,10.15,rnd);assert.ok(Math.abs(gun.accuracy-(.9-(.325-.15)*.275))<1e-12);
 for(let i=2;i<12;i++)csAfterShot(gun,stand,10+i*.15,rnd);
 assert.equal(gun.accuracy,.6);
 csAfterShot(gun,stand,20,rnd);assert.equal(gun.accuracy,.9,'a pause restores it');
 assert.equal(gun.punchX,0);assert.equal(gun.punchY,0);
 const usp=newCsGun('pistol');csAfterShot(usp,stand,10,rnd);assert.equal(usp.punchX,-2,'the USP still kicks');
 // 在游戏里开一枪也一样：视角不上抬
 const {sim,p,step}=setup();p.money=800;assert.ok(sim.purchase('glock'));step({},90);
 assert.ok(sim.fire(p));assert.equal(p.cs?.weapon,'glock');assert.equal(p.cs?.punchX,0);
});

test('25 damage with a 0.75 range modifier, weak against kevlar, and the handgun running speed',()=>{
 assert.equal(csFalloff('glock',0),1);
 assert.ok(Math.abs(csFalloff('glock',500*UNIT)-.75)<1e-12);
 assert.ok(csFalloff('glock',20)<csFalloff('pistol',20),'falls off faster than the USP');
 // ARMOR_RATIO 0.5 × 1.05 for the Glock
 const hit=csArmor(25,100,'glock');
 assert.ok(Math.abs(hit.damage-25*.525)<1e-12);assert.ok(Math.abs(hit.armor-(100-(25-25*.525)*.5))<1e-12);
 assert.ok(hit.damage<csArmor(25,100,'deagle').damage);
 const {sim,p,step}=setup();p.money=800;assert.ok(sim.purchase('glock'));step({},90);
 assert.ok(Math.abs(playerMovementSpeed(p,{...desk,sprint:true},1/60)-250*UNIT)<1e-9);
});

test('the buy menu sells it as the first pistol (B-1-1) and the HUD has a name for it',()=>{
 const menu=fs.readFileSync('src/cs16.ts','utf8'),page=menu.split("if(page==='pistol')")[1].split('\n')[0];
 assert.match(page,/\[this\.item\(1,'glock'\),this\.item\(2,'pistol'\)/);
 assert.doesNotMatch(page,/none\(1,/);
 assert.match(fs.readFileSync('src/ui/ui.ts','utf8'),/glock: \{ name: '雨燕手枪'/);
});
