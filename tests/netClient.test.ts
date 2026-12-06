import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT} from '../src/game/types';
import {Room} from '../server/room';
import {NetGame,isLocalUrl} from '../src/net/client';
import type {ServerMsg,SnapshotMsg} from '../server/protocol';

// 客户端收状态的那一半（src/net/client.ts），不经过浏览器的连接：把真的房间发出来的消息直接喂给它。
// 这里查的是「服务器重新开局、游戏时间回到 0」的那一下——真实浏览器里查出来过的毛病：排着队的事件按旧钟点等，晚好几秒才生效。
type Wire={reliable:ServerMsg[];state:SnapshotMsg[]};
function client(){
 const sim=new Simulation(1),wire:Wire={reliable:[],state:[]};
 const net=new NetGame(sim,{url:'',room:'t',name:'甲',near:false,onRoster(){},onChat(){},onStatus(){}});
 const inner=net as unknown as {myId:number;mode:string;online:boolean;onSnapshot(msg:SnapshotMsg):void;onReliable(msg:ServerMsg):void};
 // 一帧：先收消息（可靠的在前），再走一步
 const frame=()=>{for(const msg of wire.reliable.splice(0)){if(msg.t==='welcome'){inner.myId=msg.id;inner.mode=msg.mode;}else inner.onReliable(msg);}for(const msg of wire.state.splice(0))inner.onSnapshot(msg);net.step(1/60,EMPTY_INPUT);};
 return {sim,net,inner,wire,frame};
}

test('服务器重新开局（时间回到 0）时，「回合开始、出生」这些事件马上生效，不会按旧钟点晚好几秒；之后的状态也跟着新钟点走',()=>{
 const a=client(),sent=(to:string)=>to==='a'?a.wire:null;
 const room=new Room('t',{send:(to,msg)=>sent(to)?.reliable.push(msg),sendState:(to,msg)=>sent(to)?.state.push(msg)},()=>{},{seed:3,mode:'demolition',bots:0});
 const peer=room.join('a','甲','ta')!;
 // 进房间：先收到 welcome，再接管本机状态
 a.frame();a.inner.online=true;a.net.begin();
 const seen:{at:number;type:string;actor:number|undefined}[]=[];let ticks=0;
 const run=(n:number)=>{for(let i=0;i<n;i++){room.step();a.frame();ticks++;for(const e of a.sim.events)seen.push({at:ticks,type:e.type,actor:e.actorId});a.sim.events=[];}};
 // 一个人等着（对面没人，不开打），过 6 秒
 run(360);
 assert.ok(room.sim.state.time>5.5);assert.ok(Math.abs(a.sim.state.time-room.sim.state.time)<.3,'本机的时间跟着服务器');
 seen.length=0;
 // 对面来人了：服务器重新开局，时间回到 0
 room.join('b','乙','tb');const restartedAt=ticks;
 run(90);
 assert.ok(room.sim.state.time<2,'服务器的时间从 0 重新算了');
 assert.ok(Math.abs(a.sim.state.time-room.sim.state.time)<.3,`本机的时间也回来了（本机 ${a.sim.state.time.toFixed(2)}，服务器 ${room.sim.state.time.toFixed(2)}）`);
 const respawn=seen.find(e=>e.type==='respawn'&&e.actor===0);
 assert.ok(respawn,'收到了自己出生的事件');
 assert.ok(respawn!.at-restartedAt<=20,`重新开局后 ${((respawn!.at-restartedAt)/60).toFixed(2)} 秒就生效了`);
 assert.ok(seen.some(e=>e.type==='round'),'回合开始的事件也到了');
 // 之后不会再冒出迟到的出生事件
 seen.length=0;run(600);
 assert.equal(seen.filter(e=>e.type==='respawn'&&e.actor===0).length,0,'后面十秒里没有迟到的出生事件');
 // 画面上别人的位置用的是新钟点下的快照
 const other=a.sim.state.actors[1],theirs=room.sim.state.actors.find(x=>x.name==='乙')!;
 assert.ok(other&&Math.hypot(other.x-theirs.x,other.z-theirs.z)<.5,'看到的对方在他现在的位置上');void peer;
});

test('一整场爆破比赛打完并重开：每个阶段服务器都按时发快照（回合之间、比赛打完等重开的那 8 秒也一样），客户端的阶段和比分跟得上',()=>{
 const a=client();let lastTick=0,worstGap=0,snapshots=0,withPickups=0;
 const room=new Room('t',{send:(to,msg)=>{if(to==='a')a.wire.reliable.push(msg);},sendState:(to,msg)=>{if(to!=='a')return;if(lastTick)worstGap=Math.max(worstGap,msg.tick-lastTick);lastTick=msg.tick;snapshots++;if(msg.pickups)withPickups++;a.wire.state.push(msg);}},()=>{},{seed:9,mode:'demolition',bots:3});
 room.join('a','甲','ta');a.frame();a.inner.online=true;a.net.begin();
 const phases:string[]=[];let matchEnds=0,again=false,ticks=0,sawMatchEndScore=0;
 while(ticks<1500*60&&!again){
  room.step();a.frame();a.sim.events=[];ticks++;
  const s=a.sim.state,key=s.phase+' '+s.round+' '+s.blueScore+':'+s.redScore;
  if(phases[phases.length-1]!==key){phases.push(key);if(s.phase==='matchEnd'){matchEnds++;if(!sawMatchEndScore)sawMatchEndScore=Math.max(s.blueScore,s.redScore);}}
  if(matchEnds&&s.phase==='playing'&&s.round===1&&s.blueScore+s.redScore===0)again=true;
 }
 assert.ok(again,'比赛打完并且重新开了一场：'+phases.slice(-6).join(' → '));
 assert.equal(sawMatchEndScore,3,'「比赛结束」亮出来的第一下就是 3 回合的终局比分，不是先亮旧比分再跳');
 assert.ok(!phases.some((p,i)=>i>0&&p.split(' ')[0]===phases[i-1].split(' ')[0]&&p.split(' ')[1]===phases[i-1].split(' ')[1]&&phases.indexOf(p)<i),'同一回合同一阶段里比分没有来回跳：'+phases.slice(-8).join(' → '));
 assert.ok(phases.some(p=>p.startsWith('roundEnd')),'客户端看到了回合结束');
 assert.equal(worstGap,3,`全程每 3 步一个快照，最长间隔 ${worstGap} 步`);
 assert.ok(Math.abs(snapshots-ticks/3)<=2,'快照一个不少');
 // 地上的枪只在有变化时和每秒一次带上，不是每个快照都带
 assert.ok(withPickups<snapshots*.2,`${snapshots} 个快照里只有 ${withPickups} 个带着地上的枪`);
 assert.ok(withPickups>=ticks/60-2,'每秒至少带一次');
 assert.equal(JSON.stringify(a.sim.state.pickups.map(p=>p.id).sort()),JSON.stringify(room.sim.state.pickups.map(p=>p.id).sort()),'客户端手里的那份和服务器一致');
 assert.equal(a.net.diagnostics().reconnects,0);
});

test('服务器就在这台电脑上（网址是 127.0.0.1 / localhost）时客户端会告诉服务器走本机回环；别的网址不会',()=>{
 for(const url of ['http://127.0.0.1:8080','http://localhost:8080/','http://LOCALHOST:8081','http://[::1]:8080'])assert.equal(isLocalUrl(url),true,url);
 for(const url of ['http://192.168.1.207:8080','https://game.example.com','http://127.0.0.1.example.com:8080','http://8.8.8.8:8080','不是网址',''])assert.equal(isLocalUrl(url),false,url);
});

test('页面在后台时：每收到一个快照就看一眼要不要补发「我还在」，一秒最多一条——不靠定时器（后台超过 5 分钟浏览器会把定时器压到一分钟一次）',async()=>{
 const g=globalThis as {document?:{hidden:boolean}},before=g.document;
 try{
  const a=client(),sent=(to:string)=>to==='a'?a.wire:null;
  const room=new Room('t',{send:(to,msg)=>sent(to)?.reliable.push(msg),sendState:(to,msg)=>sent(to)?.state.push(msg)},()=>{},{seed:3,mode:'deathmatch',bots:0});
  room.join('a','甲','ta');
  a.frame();a.inner.online=true;a.net.begin();
  let sends=0;(a.net as unknown as {send():void}).send=()=>{sends++;};
  const feed=async(ms:number)=>{const until=Date.now()+ms;while(Date.now()<until){room.step();for(const msg of a.wire.reliable.splice(0))a.inner.onReliable(msg);for(const msg of a.wire.state.splice(0))a.inner.onSnapshot(msg);await new Promise(resolve=>setTimeout(resolve,16));}};
  // 页面在前台：快照来了不补发（操作由每一帧自己发）
  g.document={hidden:false};await feed(1300);assert.equal(sends,0);
  // 页面到了后台：只靠收到的快照，2.6 秒里补发两到三条
  g.document={hidden:true};await feed(2600);
  assert.ok(sends>=2&&sends<=4,`后台 2.6 秒补发了 ${sends} 条`);
  // 不在线（正在重连）时不发
  a.inner.online=false;const was=sends;await feed(1300);assert.equal(sends,was);
 }finally{if(before===undefined)delete g.document;else g.document=before;}
});

test('计分板上的延迟（原版 Tab 最右边那一列）：服务器每秒把量到的每个真人的延迟发给所有人；机器人标成 bot，还没量到的是 -1',()=>{
 const a=client(),b=client(),wires:Record<string,Wire>={a:a.wire,b:b.wire};let withPings=0,snapshots=0;
 const room=new Room('t',{send:(to,msg)=>wires[to]?.reliable.push(msg),sendState:(to,msg)=>{wires[to]?.state.push(msg);if(to==='a'){snapshots++;if(msg.pings)withPings++;}}},()=>{},{seed:5,mode:'deathmatch',bots:2});
 room.join('a','甲','ta');room.join('b','乙','tb');
 for(const c of [a,b]){c.frame();c.inner.online=true;c.net.begin();}
 const mine=a.sim.state.player,other=a.sim.state.actors.find(x=>x.name==='乙')!,bots=a.sim.state.actors.filter(x=>x.ping==='bot');
 assert.equal(mine.ping,-1,'刚进来还没量到');assert.equal(other.ping,-1);assert.ok(bots.length>=2,'机器人标出来了');
 // 只有甲在回话（带着它收到的最新快照是第几步的），乙一声不吭：甲量得到，乙一直量不到
 let seq=0,last=0;
 for(let i=0;i<150;i++){
  room.step();
  for(const msg of a.wire.state)last=Math.max(last,msg.tick);
  a.frame();b.frame();
  if(last)room.receiveInput('a',{t:'in',c:[[++seq,0,0,0,0,0,0,0,0,0]],a:last});
 }
 assert.ok(withPings>=2&&withPings<=3,`2.5 秒里 ${snapshots} 个快照有 ${withPings} 个带着延迟（每秒一次）`);
 assert.ok(typeof mine.ping==='number'&&mine.ping>=0&&mine.ping<1000,'甲的延迟量到了：'+mine.ping);
 assert.equal(other.ping,-1,'乙没回过话，还是没量到');
 const seenByB=b.sim.state.actors.find(x=>x.name==='甲')!;
 assert.equal(seenByB.ping,mine.ping,'乙那边看到的甲的延迟和甲自己看到的一样');
 assert.ok(a.sim.state.actors.filter(x=>x.ping==='bot').length===bots.length,'机器人还是机器人');
 // 单机没有这一项
 assert.equal(new Simulation(1).state.actors.every(x=>x.ping===undefined),true);
});
