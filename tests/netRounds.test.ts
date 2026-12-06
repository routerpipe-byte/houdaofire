import {ROOM_SLOTS} from '../server/protocol';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Room} from '../server/room';
import type {ServerMsg,SnapshotMsg} from '../server/protocol';

// 联网的爆破模式、机器人补位、换队。这里用默认的沙漠旧城（它自带包点），规则是同一套。
function make(options:{mode?:'deathmatch'|'demolition';bots?:number;holdMs?:number}={}){
 const sent:{to:string;msg:ServerMsg}[]=[],snaps:{to:string;msg:SnapshotMsg}[]=[];
 const room=new Room('t',{send:(to,msg)=>sent.push({to,msg}),sendState:(to,msg)=>snaps.push({to,msg})},()=>{},{seed:9,...options});
 const s=()=>room.sim.state;
 const steps=(n:number)=>{for(let i=0;i<n;i++)room.step();};
 const until=(done:()=>boolean,seconds:number)=>{for(let i=0;i<seconds*60&&!done();i++)room.step();return done();};
 const seats=()=>room.sim.netSeats.slice(0,s().actors.length).map(seat=>seat??'empty');
 const count=(kind:string,team?:string)=>s().actors.filter(a=>(room.sim.netSeats[a.id]??'empty')===kind&&(!team||a.team===team)).length;
 const got=<T extends ServerMsg['t']>(to:string,t:T)=>sent.filter(m=>m.to===to&&m.msg.t===t).map(m=>m.msg as Extract<ServerMsg,{t:T}>);
 return {room,sent,snaps,s,steps,until,seats,count,got};
}

test('爆破房间带机器人：开房间时每队补满机器人，匪徒带着 C4；真人进来顶掉一个机器人并马上开局',()=>{
 const {room,s,steps,count,got}=make({mode:'demolition',bots:3});
 assert.equal(s().mode,'demolition');assert.equal(count('bot','blue'),3);assert.equal(count('bot','red'),3);
 assert.equal(s().actors.filter(a=>a.active!==false&&a.health>0).length,6,'第一回合机器人就在场上');
 const carrier=s().actors.find(a=>a.hasBomb)!;assert.equal(carrier.faction,'t');assert.notEqual(carrier.active,false);
 steps(120);
 const a=room.join('a','甲','ta')!,me=s().actors[a.actorId];
 assert.equal(got('a','welcome')[0].mode,'demolition');assert.equal(got('a','welcome')[0].bots,3);
 assert.equal(room.sim.netSeats[a.actorId],'human');assert.equal(me.player,true);assert.equal(me.name,'甲');
 assert.equal(count('bot',me.team),2,'这一队少了一个机器人');assert.equal(count('bot'),5);
 assert.equal(s().round,1);assert.ok(s().time<.5,'第一个真人进来，重新开局');
 steps(2);assert.equal(me.health,100);
 const roster=got('a','peers').at(-1)!.peers;
 assert.equal(roster.length,6);assert.equal(roster.filter(p=>p.bot).length,5);assert.equal(roster.find(p=>p.id===a.actorId)!.bot,undefined);
});

test('回合打完进下一回合：位置不变（真人还是真人、机器人还是机器人），所有人回到出生点并收到出生的朝向；有一队赢够 3 回合后自动再开一场',()=>{
 const {room,s,until,seats,got,sent}=make({mode:'demolition',bots:3});
 const a=room.join('a','甲','ta')!,me=s().actors[a.actorId];
 const before=seats().join(',');
 assert.ok(until(()=>s().phase==='roundEnd'||s().phase==='matchEnd',200),'一回合在三分多钟里打完');
 assert.ok(s().winner==='blue'||s().winner==='red'||s().winner==='draw');assert.equal(s().blueScore+s().redScore<=1,true);
 const respawnsBefore=got('a','events').flatMap(m=>m.ev).filter(e=>e.type==='respawn').length;
 assert.ok(until(()=>s().round===2&&s().phase==='playing',10),'几秒后进第二回合');
 assert.equal(seats().join(','),before);assert.equal(room.sim.netSeats[a.actorId],'human');assert.equal(s().actors[a.actorId].player,true);assert.equal(s().actors[a.actorId].name,'甲');
 assert.equal(s().actors.filter(x=>x.active!==false).every(x=>x.health===100),true,'所有在场的人满血回来');
 const respawns=got('a','events').flatMap(m=>m.ev).filter(e=>e.type==='respawn').slice(respawnsBefore);
 assert.equal(respawns.length,6);assert.ok(respawns.every(e=>typeof e.yaw==='number'));
 assert.ok(s().actors.some(x=>x.hasBomb&&x.faction==='t'),'新回合 C4 又发给了匪徒');
 // 一直打到有一队赢 3 回合
 assert.ok(until(()=>s().phase==='matchEnd',1200),'比赛打完');
 assert.equal(Math.max(s().blueScore,s().redScore),3);
 assert.ok(until(()=>s().phase==='playing'&&s().round===1,12),'几秒后自动再开一场');
 assert.equal(s().blueScore+s().redScore,0);assert.equal(seats().join(','),before);void me;void sent;
});

test('第二个真人半路进来：优先去真人少的那一队，接手一个活着的机器人，不用等；没有活的机器人就等下一回合',()=>{
 const {room,s,steps,count}=make({mode:'demolition',bots:3});
 const a=room.join('a','甲','ta')!;steps(60);
 const teamA=s().actors[a.actorId].team,other=teamA==='blue'?'red':'blue';
 const live=s().actors.filter(x=>x.team===other&&x.health>0).length;assert.ok(live>0);
 const b=room.join('b','乙','tb')!,second=s().actors[b.actorId];
 assert.equal(second.team,other);assert.ok(second.health>0,'接手了活着的机器人');assert.equal(second.player,true);assert.equal(second.name,'乙');
 assert.equal(count('bot',other),2);assert.ok(s().time>.9,'没有重新开局');
 // 这一队的机器人都死了：第三个人坐下来等下一回合
 for(const x of s().actors)if(x.team===teamA&&room.sim.netSeats[x.id]==='bot')x.health=0;
 const c=room.join('c','丙','tc')!,third=s().actors[c.actorId];
 assert.equal(third.team,teamA);assert.equal(third.health,0);assert.equal(room.sim.netSeats[c.actorId],'human');
});

test('换队：换到另一队顶掉一个机器人，战绩和钱带过去，等下一回合上场；原来的位置由机器人补上；那一队坐满真人就换不了',()=>{
 const {room,s,steps,count,got}=make({mode:'demolition',bots:2});
 const a=room.join('a','甲','ta')!;steps(30);
 const from=s().actors[a.actorId],team=from.team,other=team==='blue'?'red':'blue';
 Object.assign(from,{kills:5,deaths:1,money:2600});const old=a.actorId;
 assert.equal(room.switchTeam('a',other),true);
 const now=s().actors[a.actorId];
 assert.notEqual(a.actorId,old);assert.equal(now.team,other);assert.equal(got('a','seat').at(-1)!.id,a.actorId);
 assert.deepEqual([now.kills,now.deaths,now.money,now.name],[5,1,2600,'甲']);assert.equal(now.health,0,'这一回合不上场');
 assert.equal(room.sim.netSeats[old],'bot','原来的位置补了机器人');assert.equal(count('bot',team),2);assert.equal(count('bot',other),1);assert.equal(count('human',other),1);
 assert.equal(room.switchTeam('a',other),false,'已经在这一队了');
 assert.equal(room.switchTeam('a','green' as never),false);
 // 另一队坐满真人
 const {room:full,s:fs}=make({mode:'deathmatch',bots:0});
 const first=full.join('p0','一','t0')!;const mine=fs().actors[first.actorId].team,theirs=mine==='blue'?'red':'blue';
 for(let i=1;i<ROOM_SLOTS;i++)full.join('p'+i,'人'+i,'t'+i);
 assert.equal(fs().actors.filter(x=>x.team===theirs&&full.sim.netSeats[x.id]==='human').length,ROOM_SLOTS/2);
 assert.equal(full.switchTeam('p0',theirs),false);assert.ok(got('a','chat').length>=1);
});

test('团队死斗带机器人：机器人照常复活；真人掉线时他的位置留着，由机器人在别的位置上顶班；真人回来坐回原位，顶班的机器人撤掉',()=>{
 const {room,s,steps,count}=make({mode:'deathmatch',bots:2});
 assert.equal(count('bot'),4);
 // 房间里没有真人的时候不走（空房间会被关掉），所以先进来一个人
 const a=room.join('a','甲','ta')!;steps(5);assert.equal(count('bot'),3);
 const team=s().actors[a.actorId].team;
 const bot=s().actors.find(x=>room.sim.netSeats[x.id]==='bot')!;bot.health=0;steps(4*60);assert.equal(bot.health,100,'机器人复活了');
 room.join('b','乙','tb');steps(5);assert.equal(count('bot'),2);
 room.disconnect('a');steps(2);
 assert.equal(room.sim.netSeats[a.actorId],'empty','他的位置空着留给他');assert.equal(count('bot',team),2,'这一队由机器人顶班，还是两个人');
 const again=room.join('a2','甲','ta')!;steps(5);
 assert.equal(again.actorId,a.actorId);assert.equal(room.sim.netSeats[again.actorId],'human');assert.equal(count('bot',team),1,'顶班的机器人撤掉了');assert.equal(count('bot'),2);
});

test('真人安放和拆除 C4：匪徒按 5 拿出 C4、在包点按住左键 3 秒放下；反恐队员走到 C4 旁按住 E 拆掉，这一回合反恐部队赢',()=>{
 const {room,s,steps,until}=make({mode:'demolition',bots:0});
 const a=room.join('a','甲','ta')!,b=room.join('b','乙','tb')!;steps(5);
 const [ct,t]=[a,b].sort((p,q)=>(s().actors[p.actorId].faction==='ct'?0:1)-(s().actors[q.actorId].faction==='ct'?0:1));
 // 沙漠旧城自带的两个包点坐标落在墙体里（它本来不是爆破图），测试里换一个空地上的包点
 s().sites=[{id:'A',x:0,z:11,radius:2.6}];
 const bandit=s().actors[t.actorId],cop=s().actors[ct.actorId],site=s().sites[0];
 assert.equal(bandit.faction,'t');assert.equal(bandit.hasBomb,true,'房间里唯一的匪徒拿着 C4');
 // 把两个人都摆到包点上（走过去的那一段和单机一样，不在这里测）
 Object.assign(bandit,{x:site.x,z:site.z,y:site.y??0,groundY:site.y??0,velX:0,velZ:0});
 Object.assign(cop,{x:site.x+1.2,z:site.z,y:site.y??0,groundY:site.y??0,velX:0,velZ:0,yaw:Math.PI/2});
 let seqT=0,seqC=0;
 // 视角随操作发给服务器：反恐队员要面朝 C4（它在 -x 方向，也就是 yaw = π/2）
 const send=(peer:string,seq:number,held:number,edge=0,slot=0,yaw=0)=>room.receiveInput(peer,{t:'in',c:[[seq,yaw,-.4,0,0,held,edge,slot,0,0]]});
 // 按 5 拿出 C4（快速切换开着，直接换）
 send(t.id,++seqT,0,0,5);steps(3);
 assert.equal(bandit.item,'c4');
 // 按住左键
 assert.ok(until(()=>{send(t.id,++seqT,1);send(ct.id,++seqC,0,0,0,Math.PI/2);return s().bomb.status==='planted';},5),'3 秒左右放下');
 assert.equal(s().phase,'planted');assert.equal(bandit.hasBomb,false);
 // 反恐队员按住 E 拆（没有拆弹器要 10 秒）
 assert.ok(until(()=>{send(t.id,++seqT,0);send(ct.id,++seqC,8,0,0,Math.PI/2);return s().bomb.status==='defused';},12),'拆掉了');
 steps(2);
 assert.equal(s().phase,'roundEnd');assert.equal(s().winner,cop.team);
 const snapshot=room.sim.state;assert.equal(cop.team==='blue'?snapshot.blueScore:snapshot.redScore,1);
});

test('回合结束到下一回合开始隔 4 秒，和单机是同一个数（游戏逻辑里的同一行）',()=>{
 const {room,s,until}=make({mode:'demolition',bots:3});
 room.join('a','甲','ta');
 assert.ok(until(()=>s().phase==='roundEnd',200));
 let ticks=0;while(s().phase==='roundEnd'&&ticks<600){room.step();ticks++;}
 assert.equal(s().round,2);assert.ok(Math.abs(ticks/60-4)<.1,`隔了 ${(ticks/60).toFixed(2)} 秒`);
});

