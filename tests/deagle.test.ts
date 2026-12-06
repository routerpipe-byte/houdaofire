import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation,WEAPONS} from '../src/game/simulation';
import {setActiveMap} from '../src/game/map';
import {EMPTY_INPUT,WEAPON_KINDS,type Actor,type GameMode,type WeaponKind} from '../src/game/types';
import {RACE_LADDER,restrictedWeapon} from '../src/game/offlineModes';
import {RESPAWN_DELAY} from '../src/game/deathmatch';

const step=1/60;
function tick(sim:Simulation,seconds:number){for(let i=0;i<Math.ceil(seconds/step);i++)sim.update(step);}
/** A stationary firing range isolates weapon rules from AI navigation/return
 * fire. Shots, damage, armor, money, kills, reloads and respawns stay real. */
function range(mode:GameMode='deathmatch'){
 setActiveMap('desert');const sim=new Simulation(78);if(mode==='bounty')sim.setBotCounts(2,5);sim.start(mode);
 if(mode==='bounty'){sim.state.round=2;sim.resetRound();}
 (sim as unknown as {bot:()=>void}).bot=()=>{};
 return sim;
}
function lane(sim:Simulation,shooter:Actor,target:Actor,head=false){
 for(const other of sim.state.actors)if(other!==shooter&&other!==target){other.x=-15;other.z=18-other.id;}
 Object.assign(shooter,{x:head?3:3.15,z:14,y:0,groundY:0,yaw:0,pitch:head?0:Math.atan2(-.30,3.75),spread:0,crouched:false,moving:false,spawnProtectionUntil:0});
 Object.assign(target,{x:3,z:10,y:0,groundY:0,yaw:Math.PI,crouched:false,spawnProtectionUntil:0});
}
function buyForRange(sim:Simulation,kind:WeaponKind){
 sim.state.player.money=16000;assert.ok(sim.purchase(kind));tick(sim,1.1);return sim.state.player;
}
function shootWall(sim:Simulation){
 const p=sim.state.player;Object.assign(p,{x:0,z:17,yaw:Math.PI,pitch:0,spread:0});
 return sim.fire(p);
}
function shootTarget(sim:Simulation,shooter:Actor,target:Actor,head=false){
 lane(sim,shooter,target,head);assert.ok(sim.fire(shooter));
 return sim.events.filter(event=>event.type==='hit'&&event.targetId===target.id).at(-1);
}

test('Desert Eagle extends the catalog without moving existing keyboard slots or restricted loadouts',()=>{
 assert.deepEqual(WEAPON_KINDS.slice(0,7),['rifle','pistol','smg','shotgun','m4','sniper','knife']);
 assert.equal(WEAPON_KINDS[7],'deagle');assert.equal(WEAPONS.deagle.family,'pistol');
 assert.equal(WEAPONS.deagle.magazine,7);assert.equal(WEAPONS.sniper.magazine,10);
 assert.equal(restrictedWeapon('pistolOnly'),'pistol');assert.equal(restrictedWeapon('knifeOnly'),'knife');
 assert.deepEqual(RACE_LADDER,['rifle','m4','smg','shotgun','sniper','pistol','knife']);
});

// Magazine and reserve follow Counter-Strike 1.6 (src/game/loadouts.ts): Desert Eagle 7 / 35, AWP 10 / 30.
test('Desert Eagle fires exactly seven rounds, waits for its cadence, then reloads before an eighth shot',()=>{
 const sim=range(),p=buyForRange(sim,'deagle'),gun=p.guns.deagle;
 for(let shot=0;shot<7;shot++){
  assert.ok(shootWall(sim));assert.equal(gun.ammo,6-shot);
  assert.equal(sim.fire(p),false,'cannot bypass the fire interval');
  tick(sim,WEAPONS.deagle.interval+.02);
 }
 assert.equal(sim.events.filter(e=>e.type==='shot'&&e.weapon==='deagle').length,7);
 assert.equal(shootWall(sim),false);assert.ok(gun.reloadLeft>0);assert.equal(gun.ammo,0);
 const rounds=gun.ammo+gun.reserve;
 tick(sim,WEAPONS.deagle.reload-.1);assert.equal(gun.ammo,0);assert.equal(sim.fire(p),false);
 tick(sim,.12);assert.equal(gun.ammo,7);assert.equal(gun.reserve,28);assert.equal(gun.ammo+gun.reserve,rounds);
 assert.ok(shootWall(sim));assert.equal(gun.ammo,6);
});

// Counter-Strike 1.6: one pistol slot (buying the Desert Eagle drops the USP), and switching weapons interrupts
// a reload (Simulation.hold) — the magazine only fills when the reload runs to its end.
test('Desert Eagle partial reload conserves ammunition; switching interrupts the reload without filling the magazine',()=>{
 const sim=range(),p=buyForRange(sim,'deagle'),gun=p.guns.deagle;
 for(let shot=0;shot<3;shot++){assert.ok(shootWall(sim));tick(sim,WEAPONS.deagle.interval+.02);}
 assert.equal(gun.ammo,4);assert.equal(gun.reserve,35);assert.ok(sim.reload(p));
 assert.equal(p.inventory.includes('pistol'),false);sim.update(step,{...EMPTY_INPUT,switchWeapon:'pistol'});assert.equal(p.weapon,'deagle');assert.ok(gun.reloadLeft>0);
 tick(sim,WEAPONS.deagle.reload/2);sim.update(step,{...EMPTY_INPUT,switchWeapon:'knife'});assert.equal(p.weapon,'knife');
 assert.equal(gun.reloadLeft,0);tick(sim,WEAPONS.deagle.reload);assert.deepEqual([gun.ammo,gun.reserve],[4,35]);
 sim.update(step,{...EMPTY_INPUT,switchWeapon:'deagle'});assert.equal(p.weapon,'deagle');tick(sim,1.1);assert.deepEqual([gun.ammo,gun.reserve],[4,35]);
 assert.ok(sim.reload(p));tick(sim,WEAPONS.deagle.reload+.02);assert.equal(gun.ammo,7);assert.equal(gun.reserve,32);
 sim.update(step,{...EMPTY_INPUT,switchWeapon:'knife'});assert.equal(p.weapon,'knife');
 sim.update(step,{...EMPTY_INPUT,switchWeapon:'deagle'});assert.equal(p.weapon,'deagle');
 assert.deepEqual([gun.ammo,gun.reserve],[7,32]);
});

// Counter-Strike 1.6 numbers (src/game/csWeapons.ts): USP 34 and Desert Eagle 54 base damage, range falloff
// rangeMod^(distance/500 units) over the 4 m lane (.79^.315 and .81^.315), chest x1. Kevlar lets through
// 0.5 x the weapon's armor ratio (USP 1, Desert Eagle 1.5) and loses half of what it stopped.
test('real Desert Eagle body hits deal about 1.6 times USP damage and armor reduces both',()=>{
 const results:Record<string,{damage:number;armor:number}>={};
 for(const kind of ['pistol','deagle'] as const)for(const armored of [false,true]){
  const sim=range(),p=buyForRange(sim,kind),target=sim.state.actors.find(a=>a.team==='red')!;
  target.armor=armored?100:0;const hit=shootTarget(sim,p,target);
  assert.ok(hit);assert.equal(hit.weapon,kind);assert.equal(hit.headshot,false);assert.equal(hit.hitRegion,'chest');
  results[`${kind}/${armored}`]={damage:100-target.health,armor:target.armor};
 }
 assert.equal(results['pistol/false'].damage,32);assert.equal(results['deagle/false'].damage,51);
 assert.ok(results['deagle/false'].damage>results['pistol/false'].damage*1.5);
 assert.deepEqual(results['deagle/true'],{damage:38,armor:94});
 assert.deepEqual(results['pistol/true'],{damage:16,armor:92});
 assert.ok(results['deagle/true'].damage>results['pistol/true'].damage*2);
});

// Counter-Strike 1.6: the head takes four times the base damage (USP 136, Desert Eagle 216), so both pistols kill
// a full-health target with one headshot. There is no helmet item: Kevlar does not cover the head and is not spent.
test('a real Desert Eagle or USP headshot kills a full-health target and leaves body armor untouched',()=>{
 for(const kind of ['pistol','deagle'] as const){
  const sim=range(),p=buyForRange(sim,kind),target=sim.state.actors.find(a=>a.team==='red')!;
  const hit=shootTarget(sim,p,target,true);assert.ok(hit);assert.equal(hit.headshot,true);
  assert.equal(target.health,0);assert.equal(p.kills,1);
 }
 const sim=range(),p=buyForRange(sim,'deagle'),target=sim.state.actors.find(a=>a.team==='red')!;
 target.armor=100;assert.ok(shootTarget(sim,p,target,true));
 assert.equal(target.health,0);assert.equal(target.armor,100,'Kevlar does not cover the head');
 assert.equal(p.kills,1);assert.equal(target.deaths,1);
});

// Prices follow Counter-Strike 1.6: Desert Eagle $650, AWP $4750; a bounty kill pays $600.
test('bounty income from real kills pays for Desert Eagle and its rebuy; unaffordable purchases change nothing',()=>{
 const sim=range('bounty'),p=sim.state.player,first=sim.state.actors.find(a=>a.team==='red')!;
 assert.equal(p.money,800);assert.equal(sim.purchase('sniper'),false);assert.equal(p.money,800);
 assert.equal(p.inventory.includes('sniper'),false);assert.equal(p.inventory.includes('deagle'),false);
 while(first.health>0){shootTarget(sim,p,first);tick(sim,WEAPONS.pistol.interval+.02);}
 assert.equal(p.kills,1);assert.equal(p.money,1400);assert.ok(sim.purchase('deagle'));tick(sim,1.1);
 assert.equal(p.money,750);assert.equal(p.weapon,'deagle');assert.deepEqual([p.guns.deagle.ammo,p.guns.deagle.reserve],[7,35]);
 const before=JSON.stringify(p);assert.equal(sim.purchase('sniper'),false);assert.equal(JSON.stringify(p),before);
 for(const target of sim.state.actors.filter(a=>a.team==='red').slice(1,3)){
  for(let shot=0;shot<2;shot++){shootTarget(sim,p,target);tick(sim,WEAPONS.deagle.interval+.02);}
  assert.equal(target.health,0);
 }
 assert.equal(p.kills,3);assert.equal(p.money,1950);assert.equal(p.guns.deagle.ammo,3);
 assert.ok(sim.reload(p));tick(sim,WEAPONS.deagle.reload+.02);assert.equal(p.guns.deagle.reserve,31);
 assert.ok(sim.purchase('deagle'));assert.equal(p.money,1300);assert.deepEqual([p.guns.deagle.ammo,p.guns.deagle.reserve],[7,35]);
 assert.equal(p.inventory.filter(k=>k==='deagle').length,1);assert.equal(p.inventory.includes('pistol'),false,'the Desert Eagle took the pistol slot');
 sim.update(step,{...EMPTY_INPUT,switchWeapon:'knife'});assert.equal(p.weapon,'knife');
 sim.update(step,{...EMPTY_INPUT,switchWeapon:'deagle'});assert.equal(p.weapon,'deagle');
 assert.equal(sim.state.totalKills,3);assert.equal(sim.state.phase,'playing');
});

test('defense permits Desert Eagle between waves and refuses purchases during combat',()=>{
 const sim=range('defense'),p=sim.state.player;assert.equal(sim.state.phase,'intermission');
 assert.equal(p.money,2000);assert.ok(sim.purchase('deagle'));assert.equal(p.money,1350);assert.equal(p.weapon,'deagle');
 assert.ok(sim.startDefenseWave());const before=JSON.stringify(p);
 assert.equal(sim.purchase('pistol'),false);assert.equal(JSON.stringify(p),before);
});

test('AWP buying, ten actual shots, timed reload and rebuy use the ten-round magazine',()=>{
 const sim=range('bounty'),p=buyForRange(sim,'sniper'),gun=p.guns.sniper;
 assert.deepEqual([gun.ammo,gun.reserve],[10,30]);
 for(let shot=0;shot<10;shot++){assert.ok(shootWall(sim));tick(sim,WEAPONS.sniper.interval+.02);assert.equal(gun.ammo,9-shot);}
 assert.equal(shootWall(sim),false);assert.equal(sim.events.filter(e=>e.type==='shot'&&e.weapon==='sniper').length,10);
 assert.ok(gun.reloadLeft>0);tick(sim,WEAPONS.sniper.reload+.02);
 assert.deepEqual([gun.ammo,gun.reserve],[10,20]);assert.ok(shootWall(sim));
 assert.ok(sim.purchase('sniper'));assert.deepEqual([gun.ammo,gun.reserve],[10,30]);
 assert.equal(p.inventory.filter(k=>k==='sniper').length,1);
});

test('an actual death and timed respawn restore owned AWP and Desert Eagle magazines to ten and seven',()=>{
 const sim=range(),p=buyForRange(sim,'sniper');assert.ok(sim.purchase('deagle'));tick(sim,1.1);
 assert.ok(shootWall(sim));tick(sim,WEAPONS.deagle.interval+.02);
 sim.update(step,{...EMPTY_INPUT,switchWeapon:'sniper'});tick(sim,1.1);assert.ok(shootWall(sim));
 const enemy=sim.state.actors.find(a=>a.team==='red')!;
 while(p.health>0){shootTarget(sim,enemy,p,true);tick(sim,WEAPONS[enemy.weapon].interval+.02);}
 assert.equal(p.deaths,1);assert.equal(p.health,0);assert.equal(p.guns.sniper.ammo,9);assert.equal(p.guns.deagle.ammo,6);
 tick(sim,RESPAWN_DELAY+.05);assert.equal(p.health,100);assert.equal(p.weapon,'sniper');
 assert.deepEqual([p.guns.sniper.ammo,p.guns.sniper.reserve],[10,30]);
 assert.deepEqual([p.guns.deagle.ammo,p.guns.deagle.reserve],[7,35]);
 assert.ok(p.inventory.includes('deagle'));assert.ok(p.inventory.includes('sniper'));
 assert.equal(sim.events.filter(event=>event.type==='respawn'&&event.actorId===p.id).length,1);
});
