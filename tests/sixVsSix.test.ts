import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {Room} from '../server/room';
import {ROOM_SLOTS} from '../server/protocol';
import {Host,type FileStore} from '../server/host';
import {isNewer,parseVersion,updateFrom,SERVER_VERSION} from '../server/version';
import {createCloisterGeometry,installCloisterGeometry} from '../src/game/cloister';
import type {MeshMapMeta} from '../src/game/meshCollision';
import {setActiveMap,MAPS} from '../src/game/map';

// 6 对 6（一个房间 12 个位置）、没人时休眠、检查新版本。常驻服务器要用到这三样（2026-11-26）。
const dir='public/assets/maps/cloister/',ready=['fw-collision.bin','fw-map.json','navigation.json'].every(name=>existsSync(dir+name));
function useCloister(){
 const bin=readFileSync(dir+'fw-collision.bin');
 installCloisterGeometry(createCloisterGeometry(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer,JSON.parse(readFileSync(dir+'fw-map.json','utf8')) as MeshMapMeta,JSON.parse(readFileSync(dir+'navigation.json','utf8'))));
 setActiveMap('cloister');
}
function memoryFiles():FileStore {const data=new Map<string,string>();return {read:name=>data.get(name)??null,write:(name,text)=>{data.set(name,text);},append:(name,text)=>{data.set(name,(data.get(name)??'')+text);}};}

test('回廊 6 对 6：12 个真人都进得来、两队各 6 个、出生点互不重叠；第 13 个进不来；机器人补位也能补到 12',{skip:!ready&&'回廊的地图文件还没有生成'},()=>{
 assert.equal(ROOM_SLOTS,12);
 useCloister();
 try{
  const room=new Room('t',{send(){},sendState(){}},()=>{},{seed:5,mode:'deathmatch',bots:0});
  const peers=Array.from({length:12},(_,i)=>room.join('p'+i,'玩家'+i,'t'+i));
  assert.ok(peers.every(Boolean),'12 个人都进来了');assert.equal(room.join('p12','多出来的','t12'),null,'第 13 个进不来');
  for(let i=0;i<120;i++)room.step();
  const humans=room.sim.state.actors.filter(a=>a.active!==false);
  assert.equal(humans.length,12);assert.equal(humans.filter(a=>a.team==='blue').length,6);assert.equal(humans.filter(a=>a.team==='red').length,6);
  const g=MAPS.cloister.geometry!;
  for(const a of humans)assert.equal(g.blocked(a.x,a.z,a.y),false,`${a.id} 号没有卡在东西里`);
  // 机器人补位：一个真人，每队补到 6 个
  const bots=new Room('b',{send(){},sendState(){}},()=>{},{seed:5,mode:'deathmatch',bots:6});
  bots.join('me','我','tm');for(let i=0;i<120;i++)bots.step();
  const all=bots.sim.state.actors.filter(a=>a.active!==false);
  assert.equal(all.length,12,'一个真人加 11 个机器人');assert.equal(all.filter(a=>a.team==='blue').length,6);assert.equal(all.filter(a=>a.team==='red').length,6);
 }finally{setActiveMap('desert');}
});

test('没有真人的时候对局不往前走（机器人也不动，不占处理器）；有人进来就接着走——常驻服务器靠这个在没人时省着',()=>{
 const host=new Host(memoryFiles(),{seed:1});
 host.start({map:'de_desert',port:8099});
 host.cvars.set('bot_quota','4');
 const room=host.room!,time=()=>room.sim.state.time;
 const before=time();for(let i=0;i<180;i++)host.tick();
 assert.equal(time(),before,'没人时游戏时间不动');
 room.join('p','甲','t');
 const withPlayer=time();for(let i=0;i<60;i++)host.tick();assert.ok(time()>withPlayer+.8,'有人在就照常走');
 host.stop('测试');
});

test('版本号怎么比、什么时候提醒有新版本',()=>{
 assert.deepEqual(parseVersion('1.2.3'),[1,2,3]);assert.deepEqual(parseVersion('v0.10'),[0,10,0]);assert.deepEqual(parseVersion('乱写'),[0,0,0]);
 assert.equal(isNewer('0.2.1','0.2.0'),true);assert.equal(isNewer('0.10.0','0.9.9'),true,'按数字比，不是按字符');assert.equal(isNewer('1.0.0','0.99.99'),true);
 assert.equal(isNewer('0.2.0','0.2.0'),false);assert.equal(isNewer('0.1.9','0.2.0'),false);
 assert.match(SERVER_VERSION,/^\d+\.\d+\.\d+$/);
 assert.equal(updateFrom({version:SERVER_VERSION}),null,'和自己一样新，不提醒');
 assert.equal(updateFrom({version:''}),null);assert.equal(updateFrom(null),null);assert.equal(updateFrom('0.9.0'),null);
 assert.deepEqual(updateFrom({version:'0.3.0',notes:'修了掉线',url:'https://gogogo.houdao.com/download'},'0.2.0'),{latest:'0.3.0',notes:'修了掉线',url:'https://gogogo.houdao.com/download'});
 assert.equal(updateFrom({version:'9.0.0',url:'javascript:alert(1)'},'0.2.0')!.url,'','不是 https 的下载地址不要');
 assert.equal(updateFrom({version:'9.0.0',notes:'x'.repeat(999)},'0.2.0')!.notes.length,300);
 // 牵线服务连上时说的那句话里也带版本号（字段叫 version）
 assert.equal(updateFrom({t:'hello',portal:'https://gogogo.houdao.com',version:'0.4.0'},'0.2.0')!.latest,'0.4.0');
});
