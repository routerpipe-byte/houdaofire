import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,type PlayerInput} from '../src/game/types';
import {Room} from '../server/room';
import {Predictor} from '../src/net/predictor';
import {ACTOR,CMD,EDGE,makeCmd,type Cmd,type InputMsg,type SnapshotMsg} from '../server/protocol';
import {WEAPON_KINDS} from '../src/game/types';

// 联网的移动预测：客户端先走，服务器后算，两边要对得上；对不上时校正要收得回来，画面不能跳。
// 这里把「客户端」（Predictor）和真的房间（server/room.ts）放在一个进程里对着跑，中间隔着可以调的延迟和丢包。
type Script=(tick:number)=>{input:Partial<PlayerInput>;yaw?:number;jump?:boolean};
function run(script:Script,ticks:number,net:{latency:(rng:()=>number)=>number;loss:number;seed?:number},second=false){
 let state=(net.seed??7)>>>0;const rng=()=>{state=Math.imul(state^state>>>15,state|1)+0x6D2B79F5>>>0;return (state>>>8)/16777216;};
 const outbox:SnapshotMsg[]=[];
 const room=new Room('t',{send(){},sendState(id,msg){if(id==='p')outbox.push(msg);}},()=>{},{seed:11});
 const peer=room.join('p','甲')!;
 if(second){const other=room.join('q','乙')!;for(let i=0;i<8;i++)room.step();
  // 乙站在甲正前方 3 米处挡路（客户端的预测不知道有这个人）
  const a=room.sim.state.actors[peer.actorId],b=room.sim.state.actors[other.actorId];Object.assign(b,{x:a.x,z:a.z-3,y:a.y,groundY:a.groundY});
 }
 for(let i=0;i<8;i++)room.step();outbox.length=0;
 const actor=room.sim.state.actors[peer.actorId];
 const clientSim=new Simulation(3);clientSim.start('deathmatch');
 const predictor=new Predictor(clientSim,structuredClone(actor));
 const toServer:{at:number;msg:InputMsg}[]=[],toClient:{at:number;msg:SnapshotMsg}[]=[];
 const predicted=new Map<number,{x:number;y:number;z:number}>(),served=new Map<number,{x:number;y:number;z:number}>();
 let seq=0,unacked:Cmd[]=[],yaw=actor.yaw,biggestViewStep=0,lastView:{x:number;z:number}|null=null,peakY=actor.y??0;
 for(let tick=0;tick<ticks;tick++){
  // 客户端：出一条操作，先在本机走一步，再发出去
  const now=script(tick);if(now.yaw!==undefined)yaw=now.yaw;
  const input={...EMPTY_INPUT,inputSource:'mouse' as const,sprint:true,...now.input};
  const cmd=makeCmd(++seq,yaw,0,input,false,[now.jump?EDGE.jump:0,0,0,0]);
  unacked.push(cmd);if(unacked.length>16)unacked.shift();
  predictor.advance(cmd);
  if(predictor.ready)predicted.set(seq,{x:predictor.body.x,y:predictor.body.y??0,z:predictor.body.z});
  if(rng()>=net.loss)toServer.push({at:tick+net.latency(rng),msg:{t:'in',c:unacked.map(c=>[...c] as Cmd)}});
  // 服务器：收到点了的包，走一步
  for(const packet of toServer.filter(p=>p.at<=tick))room.receiveInput('p',packet.msg);
  for(let i=toServer.length-1;i>=0;i--)if(toServer[i].at<=tick)toServer.splice(i,1);
  room.step();
  served.set(peer.last[CMD.seq],{x:actor.x,y:actor.y??0,z:actor.z});
  for(const msg of outbox.splice(0))if(rng()>=net.loss)toClient.push({at:tick+net.latency(rng),msg});
  // 客户端：收到点了的快照，对一下
  for(const packet of toClient.filter(p=>p.at<=tick).sort((p,q)=>p.msg.tick-q.msg.tick)){
   const msg=packet.msg,row=msg.actors.find(r=>r[ACTOR.id]===peer.actorId)!;
   unacked=unacked.filter(c=>c[CMD.seq]>msg.seq);
   predictor.reconcile(msg.seq,msg.you.move,{weapon:WEAPON_KINDS[row[ACTOR.weapon]],spawnedAt:row[ACTOR.spawnedAt]});
  }
  for(let i=toClient.length-1;i>=0;i--)if(toClient[i].at<=tick)toClient.splice(i,1);
  if(predictor.ready){const view=predictor.view(1,1/60);if(lastView)biggestViewStep=Math.max(biggestViewStep,Math.hypot(view.x-lastView.x,view.z-lastView.z));lastView=view;peakY=Math.max(peakY,view.y);}
 }
 let worstMatch=0;for(const [n,p] of predicted){const s=served.get(n);if(s)worstMatch=Math.max(worstMatch,Math.hypot(p.x-s.x,p.y-s.y,p.z-s.z));}
 const finalError=Math.hypot(predictor.body.x-actor.x,(predictor.body.y??0)-(actor.y??0),predictor.body.z-actor.z);
 return {predictor,actor,worstMatch,finalError,biggestViewStep,peakY,start:{x:0,z:16}};
}
// 一套像真人的走法：往前跑、斜着跑、A/D 来回晃、跳一下、蹲着走、转身跑，最后站住
const walkabout:Script=tick=>{
 if(tick<50)return {input:{moveZ:1}};
 if(tick<90)return {input:{moveZ:1,moveX:1}};
 if(tick<170)return {input:{moveX:Math.floor(tick/12)%2?1:-1}};
 if(tick<175)return {input:{moveZ:1},jump:tick===170};
 if(tick<220)return {input:{moveZ:1}};
 if(tick<260)return {input:{moveX:-1,crouch:true}};
 if(tick<330)return {input:{moveZ:1},yaw:Math.PI/2+(tick-260)*.03};
 return {input:{}};
};

test('网络稳定（来回各晚 3 步、不丢包）：本机先走的和服务器后算的每一步都对得上，一次都不用校正',()=>{
 const r=run(walkabout,400,{latency:()=>3,loss:0});
 assert.ok(Math.hypot(r.actor.x-0,r.actor.z-16)>5,'确实走出去了');
 assert.ok(r.worstMatch<.02,`同一条操作两边算出来最多差 ${r.worstMatch.toFixed(4)} 米`);
 assert.equal(r.predictor.corrections,0,'没有校正');
 assert.ok(r.finalError<.02,`最后停下来的位置差 ${r.finalError.toFixed(4)} 米`);
 assert.ok(r.peakY>(r.actor.y??0)+.3,'跳起来也是本机先跳');
});

test('网络不好（延迟 1～6 步乱跳、来回各丢一成的包）：会有校正，但每次都收得回来，画面不跳',()=>{
 for(const seed of [7,21,99]){
  const r=run(walkabout,460,{latency:rng=>1+Math.floor(rng()*6),loss:.1,seed});
  assert.ok(r.finalError<.03,`种子 ${seed}：停下来以后和服务器差 ${r.finalError.toFixed(3)} 米`);
  assert.ok(r.predictor.worstError<.8,`种子 ${seed}：最大的一次差 ${r.predictor.worstError.toFixed(2)} 米`);
  // 全速一步走 0.106 米。校正的偏移每步只收掉两成，所以画面上一步是「正常的一步 + 没收完的偏移的两成」，最多也就两三步的量，不会一下子跳过去
  if(process.env.PREDICT_STATS)console.log(`seed ${seed}: corrections ${r.predictor.corrections}, worst ${r.predictor.worstError.toFixed(3)} m, biggest view step ${r.biggestViewStep.toFixed(3)} m, final ${r.finalError.toFixed(4)} m`);
  assert.ok(r.biggestViewStep<.2,`种子 ${seed}：画面上一步最多挪了 ${r.biggestViewStep.toFixed(3)} 米`);
  assert.equal(r.predictor.snaps,1,`种子 ${seed}：除了一开始对位置，没有硬跳`);
 }
});

test('预测不知道的事（前面站着另一个人）：服务器把人挡住，本机校正回来，不会穿过去',()=>{
 const r=run(tick=>tick<120?{input:{moveZ:1}}:{input:{}},200,{latency:()=>3,loss:0},true);
 assert.ok(r.predictor.corrections>0,'被挡住的那一段有校正');
 assert.ok(r.finalError<.03,`最后和服务器差 ${r.finalError.toFixed(3)} 米`);
 assert.ok(r.biggestViewStep<.2,`画面上一步最多挪了 ${r.biggestViewStep.toFixed(3)} 米`);
});

test('操作到得有早有晚（延迟 1～4 步乱跳、不丢包）：服务器等操作、到了再补走，本机一次都不用校正',()=>{
 // 2026-11-25 以前：这一步的操作没到，服务器就照上一条再走一步，客户端并没有走那一步，每断一次粮校正一次，跑起来一顿一顿的
 for(const seed of [7,21,99]){
  const r=run(walkabout,460,{latency:rng=>1+Math.floor(rng()*4),loss:0,seed});
  assert.ok(Math.hypot(r.actor.x-0,r.actor.z-16)>5,'确实走出去了');
  assert.ok(r.worstMatch<.02,`种子 ${seed}：同一条操作两边算出来最多差 ${r.worstMatch.toFixed(4)} 米`);
  assert.equal(r.predictor.corrections,0,`种子 ${seed}：没有校正`);
  assert.ok(r.finalError<.02,`种子 ${seed}：最后停下来的位置差 ${r.finalError.toFixed(4)} 米`);
 }
});
