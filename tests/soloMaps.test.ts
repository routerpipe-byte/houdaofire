import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {MAPS,SELECTABLE_MAPS,isSelectableMap,setActiveMap,getActiveMap,type MapId} from '../src/game/map';
import {mapPlayableModes,modeForMap,parseMapModes,PLAYABLE_MODES,SOLO_DEFAULT_MAP,SOLO_DEFAULT_MODES,SOLO_DEFAULT_BOTS,type PlayableMode} from '../src/game/offlineModes';
import {validBotCounts} from '../src/game/botRoster';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT} from '../src/game/types';
import {createCloisterGeometry,installCloisterGeometry} from '../src/game/cloister';

// 单机版「选地图、选对战玩法」：菜单里列哪几张图、每张图能打哪些玩法、每个组合真的打得起来。
// 对玩家只开放回廊；沙漠旧城、雪地竞技场是几何体拼的，不开放，但规则层面还认得它们（别的测试拿它们当场地）。
const file=(map:string,name:string):Buffer=>readFileSync(`public/assets/maps/${map}/${name}`);
const bytes=(b:Buffer):ArrayBuffer=>b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength) as ArrayBuffer;
const has=(map:string,names:string[]):boolean=>names.every(name=>existsSync(`public/assets/maps/${map}/${name}`));
const ready:Record<MapId,boolean>={desert:true,snow:true,
 cloister:has('cloister',['fw-collision.bin','fw-map.json','navigation.json'])};
if(ready.cloister)installCloisterGeometry(createCloisterGeometry(bytes(file('cloister','fw-collision.bin')),JSON.parse(file('cloister','fw-map.json').toString('utf8')),JSON.parse(file('cloister','navigation.json').toString('utf8'))));

test('菜单里只列回廊；每张图第一个玩法是它默认的',()=>{
 assert.deepEqual([...SELECTABLE_MAPS],['cloister']);
 assert.ok(SELECTABLE_MAPS.every(id=>Object.hasOwn(MAPS,id)));
 assert.equal(isSelectableMap('cloister'),true);assert.equal(isSelectableMap('desert'),false);assert.equal(isSelectableMap('snow'),false);
 for(const bad of [null,undefined,'','constructor','toString','CLOISTER'])assert.equal(isSelectableMap(bad),false);
 assert.deepEqual(mapPlayableModes('desert'),['deathmatch','demolition','bounty','knifeOnly','pistolOnly','armsRace','defense']);
 assert.deepEqual(mapPlayableModes('snow'),['deathmatch','bounty','knifeOnly','pistolOnly','armsRace','defense']);
 assert.deepEqual(mapPlayableModes('cloister'),['deathmatch','bounty','knifeOnly','pistolOnly','armsRace']);
 for(const id of Object.keys(MAPS) as MapId[]){
  const modes=mapPlayableModes(id);
  assert.ok(modes.every(mode=>Object.hasOwn(PLAYABLE_MODES,mode)),id);assert.equal(new Set(modes).size,modes.length,id);
  // 自由交火这几种对战，每张图上都有
  for(const mode of ['deathmatch','knifeOnly','pistolOnly','armsRace'] as const)assert.ok(modes.includes(mode),`${id} 缺 ${mode}`);
  // 解救人质要地图给出人质位置和救援区，现在没有哪张图带
  assert.ok(!modes.includes('hostageRescue'),id);
  assert.equal(modeForMap(null,id),modes[0]);
  for(const mode of Object.keys(PLAYABLE_MODES) as PlayableMode[])assert.equal(modeForMap(mode,id),modes.includes(mode)?mode:modes[0],`${id} ${mode}`);
  // 内部用的歼灭模式不是菜单里的玩法，按「没选过」算
  assert.equal(modeForMap('elimination',id),modes[0]);
 }
 // 拿回来的是副本，改它不影响下一次
 mapPlayableModes('cloister').length=0;assert.equal(mapPlayableModes('cloister').length,5);
});

test('爆破只在有包点的图上：雪地、回廊上想打爆破会退回默认玩法',()=>{
 for(const id of ['snow','cloister'] as const)assert.ok(!mapPlayableModes(id).includes('demolition'),id);
 assert.equal(modeForMap('demolition','snow'),'deathmatch');assert.equal(modeForMap('demolition','cloister'),'deathmatch');
 assert.equal(modeForMap('defense','cloister'),'deathmatch');
});

test('每张地图各记一个上次选的玩法：存坏了、不认识的地图和玩法、那张图打不了的都丢掉',()=>{
 assert.deepEqual(parseMapModes(null),{});assert.deepEqual(parseMapModes(''),{});assert.deepEqual(parseMapModes('{oops'),{});
 for(const bad of ['null','42','"cloister"','[]','true'])assert.deepEqual(parseMapModes(bad),{},bad);
 assert.deepEqual(parseMapModes(JSON.stringify({cloister:'bounty',snow:'knifeOnly',desert:'demolition'})),{cloister:'bounty',snow:'knifeOnly',desert:'demolition'});
 assert.deepEqual(parseMapModes(JSON.stringify({cloister:'defense',snow:'demolition',moon:'deathmatch',desert:7,__proto__:'deathmatch',constructor:'deathmatch'})),{});
 assert.deepEqual(parseMapModes(JSON.stringify({cloister:'armsRace',snow:'toString'})),{cloister:'armsRace'});
 // 改了规则以后旧的记录不会让人卡在打不了的玩法上
 assert.equal(parseMapModes(JSON.stringify({snow:'hostageRescue'})).snow,undefined);
});

test('换地图时玩法跟着走：选过的还能打就留着，打不了或没选过就用那张图默认的',()=>{
 try{
  setActiveMap('desert');const sim=new Simulation(42);
  assert.equal(sim.state.mode,'deathmatch');
  assert.ok(sim.selectMode('demolition'));assert.equal(sim.state.mode,'demolition');
  setActiveMap('snow');sim.refreshMap();assert.equal(sim.state.mode,'deathmatch','雪地没有包点');
  setActiveMap('desert');sim.refreshMap();assert.equal(sim.state.mode,'demolition','回到沙漠旧城还是刚才选的爆破');
  sim.start();assert.equal(sim.state.mode,'demolition');assert.equal(sim.state.sites.length,2);assert.ok(sim.state.actors.some(a=>a.hasBomb));
  // 对局里不能换玩法
  assert.equal(sim.selectMode('knifeOnly'),false);assert.equal(sim.state.mode,'demolition');
  sim.menu();assert.ok(sim.selectMode(null));assert.equal(sim.state.mode,'deathmatch');assert.deepEqual(sim.state.sites,[]);
  if(ready.cloister){setActiveMap('cloister');sim.selectMode('demolition');assert.equal(sim.state.mode,'deathmatch','回廊没有包点');sim.selectMode('bounty');assert.equal(sim.state.mode,'bounty');sim.start();assert.equal(sim.state.mode,'bounty');assert.equal(sim.state.player.weapon,'pistol');}
 }finally{setActiveMap('desert');}
});

test('第一次打开单机菜单：回廊、5 对 5、自由交火',()=>{
 assert.equal(SOLO_DEFAULT_MAP,'cloister');assert.ok(isSelectableMap(SOLO_DEFAULT_MAP));
 assert.equal(SOLO_DEFAULT_MODES[SOLO_DEFAULT_MAP],'deathmatch');
 for(const [id,mode] of Object.entries(SOLO_DEFAULT_MODES) as [MapId,PlayableMode][])assert.ok(mapPlayableModes(id).includes(mode),`${id} 打不了 ${mode}`);
 assert.deepEqual({...SOLO_DEFAULT_BOTS},{teammates:4,enemies:5});assert.ok(validBotCounts(SOLO_DEFAULT_BOTS.teammates,SOLO_DEFAULT_BOTS.enemies));
 if(ready.cloister)try{
  setActiveMap('cloister');const sim=new Simulation(42);
  assert.ok(sim.setBotCounts(SOLO_DEFAULT_BOTS.teammates,SOLO_DEFAULT_BOTS.enemies));assert.ok(sim.selectMode(SOLO_DEFAULT_MODES.cloister!));sim.start();
  assert.equal(sim.state.mode,'deathmatch');assert.equal(sim.state.actors.length,10);
  assert.equal(sim.state.actors.filter(a=>a.team==='blue').length,5);assert.equal(sim.state.actors.filter(a=>a.team==='red').length,5);
 }finally{setActiveMap('desert');}
});

/** 机器人 5 对 5 自己打：有人在走、有人打到人、没有人的坐标坏掉或跑到地图外面 */
function botMatch(id:MapId,mode:PlayableMode,seconds:number):void{
 setActiveMap(id);const map=getActiveMap(),half={x:map.size.width/2+3,z:map.size.depth/2+3};
 const sim=new Simulation(7);sim.setBotCounts(4,5);assert.ok(sim.selectMode(mode));assert.equal(sim.state.mode,mode,`${id} 上选得了 ${mode}`);sim.start();
 // 据点守卫开局先停在补给阶段，点「开始第 1 波」才打（下面的循环替玩家点）
 assert.equal(sim.state.mode,mode);assert.equal(sim.state.phase,mode==='defense'?'intermission':'playing');
 assert.equal(sim.state.sites.length,mode==='demolition'?2:0);
 const last=new Map<number,{x:number;z:number}>();let moved=0;
 for(let frame=0;frame<seconds*60;frame++){
  if(sim.state.defense?.upgradePending)sim.chooseDefenseUpgrade('armor');
  if(mode==='defense'&&sim.state.phase==='intermission')sim.startDefenseWave();
  sim.update(1/60,EMPTY_INPUT,true);sim.events=[];
  for(const a of sim.state.actors){
   assert.ok([a.x,a.y,a.z].every(Number.isFinite),`${id} ${mode}：第 ${frame} 帧 ${a.name} 的坐标坏了`);
   assert.ok(Math.abs(a.x)<half.x&&Math.abs(a.z)<half.z,`${id} ${mode}：${a.name} 跑到地图外面 (${a.x.toFixed(1)}, ${a.z.toFixed(1)})`);
   const p=last.get(a.id);if(p&&a.health>0){const d=Math.hypot(a.x-p.x,a.z-p.z);if(d<1)moved+=d;}last.set(a.id,{x:a.x,z:a.z});
  }
 }
 const kills=sim.state.actors.reduce((n,a)=>n+a.kills,0);
 assert.ok(moved>40,`${id} ${mode}：机器人一共只走了 ${moved.toFixed(0)} 米`);
 assert.ok(kills>0,`${id} ${mode}：${seconds} 秒里没有人打死人`);
}
for(const id of SELECTABLE_MAPS){
 const seconds=40;
 test(`${MAPS[id].name}：菜单里的每种玩法机器人都打得起来（各 ${seconds} 秒）`,{skip:!ready[id]&&'地图文件不在'},()=>{
  try{for(const mode of mapPlayableModes(id))botMatch(id,mode,seconds);}finally{setActiveMap('desert');}
 });
}
