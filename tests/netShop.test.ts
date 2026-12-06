import test from 'node:test';
import assert from 'node:assert/strict';
import {Room} from '../server/room';
import {ACTOR,FLAG,HELD,type Cmd,type ServerMsg,type SnapshotMsg} from '../server/protocol';

// 联网时的购买、电台、喷漆、手电：买不买得成由服务器判定；电台只有队友听得到；喷漆和手电别人看得见
function make(){
 const sent:{to:string;msg:ServerMsg}[]=[],snaps:{to:string;msg:SnapshotMsg}[]=[];
 const room=new Room('t',{send:(to,msg)=>sent.push({to,msg}),sendState:(to,msg)=>snaps.push({to,msg})},()=>{},{seed:5});
 const steps=(n:number)=>{for(let i=0;i<n;i++)room.step();};
 const got=<T extends ServerMsg['t']>(to:string,t:T)=>sent.filter(m=>m.to===to&&m.msg.t===t).map(m=>m.msg as Extract<ServerMsg,{t:T}>);
 const a=room.join('a','甲','ta')!,b=room.join('b','乙','tb')!,c=room.join('c','丙','tc')!;steps(8);
 const actor=(peer:{actorId:number})=>room.sim.state.actors[peer.actorId];
 return {room,sent,snaps,steps,got,a,b,c,actor};
}

test('买东西由服务器判定：买得起、在购买时间里、在出生区才成；成了钱扣掉、东西到手、旧的那把掉在地上',()=>{
 const {room,steps,a,actor}=make(),me=actor(a);
 me.money=5000;
 assert.equal(room.buy('a','deagle'),true);
 assert.ok(me.inventory.includes('deagle'));assert.ok(!me.inventory.includes('pistol'),'手枪栏只能带一把');assert.equal(me.money,5000-650);
 assert.ok(room.sim.state.pickups.some(p=>p.weapon==='pistol'),'原来的手枪留在地上');
 assert.equal(room.buy('a','armor'),true);assert.equal(me.armor,100);
 assert.equal(room.buy('a','armor'),false,'护甲满了');
 assert.equal(room.buy('a','he'),true);assert.equal(room.buy('a','he'),false,'手雷带满了');
 assert.equal(room.buy('a','rocket-launcher'),false,'没有这种东西');assert.equal(room.buy('a','__proto__'),false);
 assert.equal(room.buy('nobody','rifle'),false);
 me.money=100;assert.equal(room.buy('a','sniper'),false,'钱不够');
 // 夜视仪、子弹
 me.money=3000;assert.equal(room.buyNightVision('a'),true);assert.equal(me.nightVision,true);assert.equal(room.buyNightVision('a'),false);
 me.guns.rifle.reserve=0;const before=me.money;
 assert.equal(room.buyAmmo('a',1,false),80,'一个 AK 弹匣 $80');assert.equal(me.guns.rifle.reserve,30);assert.equal(me.money,before-80);
 assert.ok(room.buyAmmo('a',1,true)>0);assert.equal(me.guns.rifle.reserve,90);
 assert.equal(room.buyAmmo('a',3,false),0);
 // 走出出生区、或者过了购买时间：不能买
 me.money=5000;const z=me.z;me.z=0;assert.equal(room.buy('a','smg'),false,'离出生区太远');me.z=z;
 steps(21*60);assert.equal(room.buy('a','smg'),false,'复活 20 秒以后不能买');
 me.health=0;assert.equal(room.buy('a','smg'),false,'死了不能买');
});

test('电台只发给说话的人的队友；自己和对面都收不到',()=>{
 const {room,got,a,b,c,actor}=make();
 const mates=[b,c].filter(p=>actor(p).team===actor(a).team),foes=[b,c].filter(p=>actor(p).team!==actor(a).team);
 assert.equal(mates.length,1);assert.equal(foes.length,1);
 room.radio('a','Go go go!','com_go');
 assert.deepEqual(got(mates[0].id,'radio'),[{t:'radio',id:a.actorId,text:'Go go go!',file:'com_go'}]);
 assert.equal(got(foes[0].id,'radio').length,0);assert.equal(got('a','radio').length,0);
 room.radio('a','x'.repeat(500),'../../etc/passwd');
 const last=got(mates[0].id,'radio').at(-1)!;assert.equal(last.text.length,60);assert.equal(last.file,'','录音名字不合规矩就不带');
 actor(a).health=0;room.radio('a','Need backup','backup');assert.equal(got(mates[0].id,'radio').length,2,'死人不能用电台');
});

test('喷漆：其他人都看得到，后进来的人也看得到；30 秒只能喷一次；不能喷到离自己很远的地方',()=>{
 const {room,got,steps,a,actor}=make(),me=actor(a);
 const spot=[me.x+1,(me.y??0)+1.2,me.z-1.5],turn=[0,0,0,1];
 assert.equal(room.spray('a',spot,turn),true);
 for(const other of ['b','c'])assert.equal(got(other,'spray').length,1);
 assert.equal(got('a','spray').length,0,'自己不用再收一遍');
 assert.equal(room.spray('a',spot,turn),false,'30 秒里不能再喷');
 steps(31*60);assert.equal(room.spray('a',[me.x+60,1,me.z],turn),false,'太远');
 assert.equal(room.spray('a',[NaN,1,2],turn),false);assert.equal(room.spray('a',spot,[0,0,1]),false);
 assert.equal(room.spray('a',spot,turn),true);
 room.join('d','丁','td');
 assert.equal(got('d','spray').length,1,'后进来的人收到现有的喷漆');
});

test('手电：开关随操作发到服务器，快照里别人看得到这个人开着手电',()=>{
 const {room,snaps,steps,a,actor}=make();
 const cmd=(seq:number,held:number):Cmd=>[seq,0,0,0,0,held,0,0,0,0];
 let seq=0;const flag=()=>{const row=snaps.filter(s=>s.to==='b').at(-1)!.msg.actors.find(r=>r[ACTOR.id]===a.actorId)!;return !!(row[ACTOR.flags]&FLAG.light);};
 for(let i=0;i<6;i++){room.receiveInput('a',{t:'in',c:[cmd(++seq,HELD.light)]});steps(1);}
 assert.equal(actor(a).flashlight,true);assert.equal(flag(),true);
 for(let i=0;i<6;i++){room.receiveInput('a',{t:'in',c:[cmd(++seq,0)]});steps(1);}
 assert.equal(flag(),false);
 for(let i=0;i<6;i++){room.receiveInput('a',{t:'in',c:[cmd(++seq,HELD.light)]});steps(1);}
 actor(a).health=0;room.receiveInput('a',{t:'in',c:[cmd(++seq,HELD.light)]});steps(3);
 assert.equal(flag(),false,'死了手电就灭了');
});
