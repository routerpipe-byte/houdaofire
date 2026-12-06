import {ROOM_SLOTS} from '../server/protocol';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Room} from '../server/room';
import type {ServerMsg} from '../server/protocol';

// 掉线重连：服务器按「这个窗口的身份」给掉线的人留位置，回来时队伍、战绩、钱、枪、所在的地方都还给他
function make(holdMs=60000){
 const sent:{to:string;msg:ServerMsg}[]=[],replaced:string[]=[];let closed=false;
 const room=new Room('t',{send:(to,msg)=>sent.push({to,msg}),sendState(){},replaced:id=>replaced.push(id)},()=>{closed=true;},{seed:5,holdMs});
 const steps=(n:number)=>{for(let i=0;i<n;i++)room.step();};
 const welcome=(to:string)=>sent.filter(m=>m.to===to&&m.msg.t==='welcome').map(m=>m.msg).at(-1) as Extract<ServerMsg,{t:'welcome'}>;
 return {room,sent,replaced,steps,welcome,isClosed:()=>closed};
}

test('掉线后带着同一个身份再连：坐回原来的位置，队伍、战绩、钱、枪、血、所在的地方都在',()=>{
 const {room,steps,welcome}=make();
 const a=room.join('c1','甲','token-a')!,b=room.join('c2','乙','token-b')!;steps(10);
 const actor=room.sim.state.actors[a.actorId],team=actor.team;
 Object.assign(actor,{kills:4,deaths:2,money:3200,health:63,armor:40,x:actor.x+1.5,weapon:'pistol'});actor.guns.pistol.ammo=5;
 const where={x:actor.x,z:actor.z};
 room.disconnect('c1');steps(30);
 assert.equal(room.peers.size,1);assert.equal(room.held,1);
 assert.equal(actor.active,false,'掉线的人不在场上（别人看不见、打不着）');
 // 这时候来一个新人：不占留着的位置
 const c=room.join('c3','丙','token-c')!;assert.notEqual(c.actorId,a.actorId);steps(5);
 // 甲回来
 const again=room.join('c4','甲','token-a')!;steps(2);
 assert.equal(again.actorId,a.actorId);assert.equal(welcome('c4').resumed,true);assert.equal(room.held,0);
 assert.equal(actor.active,true);assert.equal(actor.team,team);
 assert.deepEqual([actor.kills,actor.deaths,actor.money,actor.health,actor.armor,actor.weapon,actor.guns.pistol.ammo],[4,2,3200,63,40,'pistol',5]);
 assert.ok(Math.hypot(actor.x-where.x,actor.z-where.z)<.2,'还在掉线时站的地方');
 assert.equal(welcome('c3').resumed,false);void b;
});

test('掉线时已经死了：回来照常等复活，战绩和钱还在',()=>{
 const {room,steps}=make();
 const a=room.join('c1','甲','token-a')!;room.join('c2','乙','token-b');steps(10);
 const actor=room.sim.state.actors[a.actorId];Object.assign(actor,{kills:1,deaths:3,money:900,health:0});
 room.disconnect('c1');steps(5);
 const again=room.join('c3','甲','token-a')!;assert.equal(again.actorId,a.actorId);
 steps(10);
 assert.equal(actor.health,100,'复活了');assert.deepEqual([actor.kills,actor.deaths,actor.money],[1,3,900]);
});

test('位置只留一段时间：过期以后别人可以坐，本人回来算新来的；房间里没人也没有留着的位置就关掉',()=>{
 const {room,steps,welcome,isClosed}=make(0);
 const a=room.join('c1','甲','token-a')!;steps(10);
 room.sim.state.actors[a.actorId].kills=7;
 room.disconnect('c1');
 assert.equal(isClosed(),false);
 steps(1);
 assert.equal(room.held,0,'留的时间到了');assert.equal(isClosed(),true,'没有人、没有留着的位置：房间关掉');
 const again=room.join('c2','甲','token-a')!;steps(3);
 assert.equal(welcome('c2').resumed,false);assert.equal(room.sim.state.actors[again.actorId].kills,0,'战绩从头算');
});

test('同一个身份的新连接顶替还没断干净的旧连接：人还在原地，旧连接被关掉',()=>{
 const {room,steps,replaced,welcome}=make();
 const a=room.join('old','甲','token-a')!;steps(10);
 const actor=room.sim.state.actors[a.actorId];actor.kills=2;const where={x:actor.x,z:actor.z};
 const fresh=room.join('new','甲','token-a')!;
 assert.deepEqual(replaced,['old']);assert.equal(fresh.actorId,a.actorId);assert.equal(welcome('new').resumed,true);
 assert.equal(room.peers.size,1);assert.ok(room.peers.has('new'));
 assert.equal(actor.kills,2);assert.equal(actor.active,true);assert.ok(Math.hypot(actor.x-where.x,actor.z-where.z)<.01);
});

test('没有身份的连接（旧客户端、假玩家）：掉线不留位置；房间满了时留得最久的位置让给新来的',()=>{
 const {room,steps}=make();
 const bot=room.join('b1','陪练')!;steps(5);room.disconnect('b1');assert.equal(room.held,0);
 // 坐满（一个房间 ROOM_SLOTS 个位置，2026-11-26 起是 12 个），其中 2 个掉线留着位置
 const ids=Array.from({length:ROOM_SLOTS},(_,i)=>room.join('p'+i,'玩家'+i,'t'+i)!.actorId);steps(5);
 assert.equal(new Set(ids).size,ROOM_SLOTS);assert.equal(room.join('extra','多余的','tx'),null,'满了');
 room.disconnect('p3');room.disconnect('p7');assert.equal(room.held,2);
 const first=room.join('n1','新人一','n1')!,second=room.join('n2','新人二','n2')!;
 assert.deepEqual([first.actorId,second.actorId].sort(),[ids[3],ids[7]].sort(),'两个留着的位置都让出来了');
 assert.equal(room.held,0);assert.equal(room.join('n3','新人三','n3'),null);void bot;
});

test('重连回来以后还能走：坐回原位（掉线后回来、顶替旧连接两种）之后，新连接发来的操作照样让人动',()=>{
 const forward=(room:Room,peer:string,from:number,count:number)=>{for(let i=1;i<=count;i++){room.receiveInput(peer,{t:'in',c:[[from+i,0,0,0,1,4,0,0,0,0]]});room.step();}};
 for(const how of ['掉线后回来','顶替旧连接'] as const){
  const {room,steps}=make();
  const a=room.join('c1','甲','token-a')!;steps(10);
  const actor=room.sim.state.actors[a.actorId];
  forward(room,'c1',0,40);const walked=Math.hypot(actor.x-0,actor.z-16);assert.ok(walked>1.5,how+'：掉线前能走');
  // 松开键站住，再断
  for(let i=41;i<=80;i++){room.receiveInput('c1',{t:'in',c:[[i,0,0,0,0,4,0,0,0,0]]});room.step();}
  if(how==='掉线后回来'){room.disconnect('c1');steps(20);}
  const again=room.join('c2','甲','token-a')!;assert.equal(again.actorId,a.actorId);
  steps(5);const before={x:actor.x,z:actor.z};
  // 客户端的操作编号接着原来的往下排（不从 1 重新开始），服务器照收
  forward(room,'c2',500,48);
  assert.ok(Math.hypot(actor.x-before.x,actor.z-before.z)>2,how+`：回来以后走了 ${Math.hypot(actor.x-before.x,actor.z-before.z).toFixed(2)} 米`);
 }
});

