import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,type PlayerInput,type Actor} from '../src/game/types';
import {RULES,setRules,resetRules} from '../src/game/rules';
import {Host,type FileStore,type Link} from '../server/host';
import {Room} from '../server/room';
import {Predictor} from '../src/net/predictor';
import {makeCmd,type Cmd,type ServerMsg,type SnapshotMsg} from '../server/protocol';

// 2026-11-25 做的那批原版选项：mp_freezetime、mp_friendlyfire、mp_tkpunish、mp_maxrounds、bot_difficulty、mp_footsteps、
// mp_timelimit、mp_autokick、rcon_password，以及客户端上报帧率。mp_forcecamera、mp_fadetoblack 是画面上的事，这里只测规则有没有发到。
const input=(patch:Partial<PlayerInput>):PlayerInput=>({...EMPTY_INPUT,inputSource:'mouse',...patch});
/** 三个真人的房间：甲、丙同队，乙在对面 */
function trio(mode:'deathmatch'|'demolition'='deathmatch'){
 const sim=new Simulation(7);sim.netSlots=4;sim.fastSwitch=true;sim.start(mode);sim.events=[];
 const a=sim.netJoin('甲')!,b=sim.netJoin('乙')!,c=sim.netJoin('丙')!;
 const run=(seconds:number,inputs:Record<number,PlayerInput>={})=>{for(let i=0;i<Math.round(seconds*60);i++){sim.netInputs.clear();for(const [id,value] of Object.entries(inputs))sim.netInputs.set(Number(id),value);sim.update(1/60);}};
 run(.1);
 // 回合制的模式：人是开局以后才进来的，中途有一队空着的那一下已经判过一回合了（真的房间里由 server/room.ts 等人齐了重新开局）。
 // 这里也从头开一局，比分清零
 if(mode==='demolition'){const s=sim.state;s.blueScore=0;s.redScore=0;s.round=1;sim.resetRound();run(.05);}
 return {sim,get a(){return sim.state.actors[a.id];},get b(){return sim.state.actors[b.id];},get c(){return sim.state.actors[c.id];},run};
}
/** 甲对着三米外的丙站好 */
function faceOff(sim:Simulation,a:Actor,c:Actor){
 Object.assign(c,{x:a.x,z:a.z,y:a.y,groundY:a.groundY});Object.assign(a,{z:a.z+3});
 a.spawnProtectionUntil=0;c.spawnProtectionUntil=0;
 return ()=>{a.yaw=Math.atan2(-(c.x-a.x),-(c.z-a.z));a.pitch=0;};
}

test('规则表：新加的几项有范围，默认值就是没开',()=>{
 resetRules();
 assert.deepEqual([RULES.freezeSeconds,RULES.friendlyFire,RULES.maxRounds,RULES.tkPunish,RULES.botSkill,RULES.footsteps,RULES.forceCamera,RULES.fadeToBlack],[0,0,0,0,1,1,0,0]);
 setRules({freezeSeconds:999,friendlyFire:7,botSkill:9,forceCamera:2.4,maxRounds:-3});
 assert.deepEqual([RULES.freezeSeconds,RULES.friendlyFire,RULES.botSkill,RULES.forceCamera,RULES.maxRounds],[60,1,3,2,0]);
 resetRules();
});

test('mp_friendlyfire：关着打不伤队友；打开以后打得伤，伤害只有打敌人的三成五',()=>{
 resetRules();
 {const {sim,a,c}=trio();assert.equal(a.team,c.team);const face=faceOff(sim,a,c);
  for(let i=0;i<90;i++){face();sim.netInputs.set(a.id,input({fire:true,fireHeld:true}));sim.update(1/60);}
  assert.equal(c.health,100,'没开友军伤害，队友不掉血');}
 setRules({friendlyFire:1});
 {const {sim,a,c}=trio();const face=faceOff(sim,a,c);
  let first=0;for(let i=0;i<120&&!first;i++){face();sim.netInputs.set(a.id,input({fire:true,fireHeld:true}));sim.update(1/60);if(c.health<100)first=100-c.health;}
  assert.ok(first>0,'开了友军伤害，队友掉血');
  // 同样一枪打在敌人身上（同样的距离、同样打在身上）要疼得多
  const enemy=trio(),faceEnemy=faceOff(enemy.sim,enemy.a,enemy.b);
  let full=0;for(let i=0;i<120&&!full;i++){faceEnemy();enemy.sim.netInputs.set(enemy.a.id,input({fire:true,fireHeld:true}));enemy.sim.update(1/60);if(enemy.b.health<100)full=100-enemy.b.health;}
  assert.ok(first<full*.6,`打队友 ${first}，打敌人 ${full}`);}
 resetRules();
});

test('杀了队友：扣一个击杀、罚 3300、记一次；开了 mp_tkpunish 的团队死斗当场处决',()=>{
 resetRules();setRules({friendlyFire:1});
 {const {sim,a,c}=trio();const face=faceOff(sim,a,c);a.money=5000;
  for(let i=0;i<900&&c.health>0;i++){face();sim.netInputs.set(a.id,input({fire:true,fireHeld:true}));sim.update(1/60);}
  assert.equal(c.health,0);assert.equal(a.kills,-1);assert.equal(a.money,1700);assert.equal(a.teamKills,1);assert.ok(a.health>0,'没开处罚，人还活着');
  assert.deepEqual([sim.state.blueScore,sim.state.redScore],[0,0],'杀队友不给哪一队加分');}
 setRules({tkPunish:1});
 {const {sim,a,c}=trio();const face=faceOff(sim,a,c);sim.events=[];
  for(let i=0;i<900&&c.health>0;i++){face();sim.netInputs.set(a.id,input({fire:true,fireHeld:true}));sim.update(1/60);}
  assert.equal(c.health,0);assert.equal(a.health,0,'当场处决');assert.equal(a.deaths,1);
  assert.ok(sim.events.some(e=>e.type==='kill'&&e.actorId===a.id&&e.targetId===a.id&&e.punish),'有一条「处罚」的击杀消息');}
 resetRules();
});

test('mp_tkpunish 在爆破模式：下一回合开始时处决',()=>{
 resetRules();setRules({friendlyFire:1,tkPunish:1});
 const room=trio('demolition'),{sim,run}=room,s=sim.state,a=room.a,c=room.c;const face=faceOff(sim,a,c);
 for(let i=0;i<900&&c.health>0;i++){face();sim.netInputs.set(a.id,input({fire:true,fireHeld:true}));sim.update(1/60);}
 assert.equal(c.health,0);assert.ok(a.health>0,'这一回合里还活着');assert.equal(s.phase,'playing');
 // 打完这一回合，进下一回合
 const round=s.round;(sim as unknown as {finishRound(winner:string,reason:string):void}).finishRound(a.team,'测试');
 run(5);
 assert.equal(s.round,round+1);const again=s.actors[a.id];
 assert.equal(again.health,0,'新回合一开始就被处决');assert.ok(s.actors[c.id].health>0,'被杀的队友照常出生');
 run(.5);const next=s.round;(sim as unknown as {finishRound(winner:string,reason:string):void}).finishRound(a.team,'测试');run(5);
 if((s.phase as string)!=='matchEnd'){assert.equal(s.round,next+1);assert.ok(s.actors[a.id].health>0,'只罚一回合');}
 resetRules();
});

test('mp_maxrounds：回合数打满就结束比赛，比分高的一队赢',()=>{
 resetRules();setRules({maxRounds:2,winLimit:30});
 const {sim,run}=trio('demolition'),s=sim.state,finish=(winner:string)=>(sim as unknown as {finishRound(winner:string,reason:string):void}).finishRound(winner,'测试');
 finish('red');assert.equal(s.phase,'roundEnd');run(5);assert.equal(s.round,2);
 finish('draw');assert.equal(s.phase,'matchEnd','第二回合打完，比赛结束');assert.equal(s.winner,'red','1 比 0，红方赢');
 resetRules();
});

test('mp_freezetime：回合开始时走不动、开不了枪、钟不走；时间到了才放开',()=>{
 resetRules();setRules({freezeSeconds:3});
 const room=trio('demolition'),{sim,run}=room,s=sim.state,a=room.a,b=room.b;
 const me=s.actors[a.id],start={x:me.x,z:me.z},clock=s.roundTime,ammo=me.guns[me.weapon].ammo;
 assert.ok(sim.roundFrozen());assert.equal(sim.netMoves(),false);
 run(1.9,{[a.id]:input({moveZ:1,sprint:true,fire:true,fireHeld:true,jump:true})});
 assert.ok(Math.hypot(me.x-start.x,me.z-start.z)<.01,'冻结时间里走不动');assert.equal(me.guns[me.weapon].ammo,ammo,'也开不了枪');
 assert.ok(Math.abs(s.roundTime-clock)<.01,'回合的钟没有走');
 run(1.5,{[a.id]:input({moveZ:1,sprint:true})});
 assert.equal(sim.roundFrozen(),false);assert.ok(Math.hypot(me.x-start.x,me.z-start.z)>.5,'时间到了能走了');assert.ok(s.roundTime<clock-.2,'钟开始走了');
 assert.ok(s.actors[b.id].health>0);
 // 团队死斗没有回合，不冻结
 const dm=trio('deathmatch');dm.sim.resetRound();assert.equal(dm.sim.roundFrozen(),false);
 resetRules();
});

test('冻结时间里客户端的预测也不走；服务器说放开了才走',()=>{
 resetRules();
 const sim=new Simulation(3);sim.start('deathmatch');
 const body=structuredClone(sim.state.actors[0]),predictor=new Predictor(sim,body);
 const move=(flags:number):[number,number,number,number,number,number,number,number]=>[body.x,body.y??0,body.z,0,0,0,body.groundY??0,flags];
 const spawnedAt=body.spawnedAt??0;
 const cmd=(seq:number):Cmd=>makeCmd(seq,body.yaw,0,input({moveZ:1,sprint:true}),false,[0,0,0,0]);
 predictor.reconcile(0,move(4),{weapon:'rifle',spawnedAt});
 assert.ok(predictor.frozen);
 for(let seq=1;seq<=30;seq++)predictor.advance(cmd(seq));
 assert.ok(Math.hypot(predictor.body.x-body.x,predictor.body.z-body.z)<1e-6,'冻结时不走');
 predictor.reconcile(30,move(0),{weapon:'rifle',spawnedAt});
 for(let seq=31;seq<=60;seq++)predictor.advance(cmd(seq));
 assert.ok(Math.hypot(predictor.body.x-body.x,predictor.body.z-body.z)>.5,'放开以后走');
});

// ── 下面几条要经过房间和服务器核心 ──
function memory(initial:Record<string,string>={}):FileStore&{data:Map<string,string>}{
 const data=new Map(Object.entries(initial));
 return {data,read:name=>data.get(name)??null,write:(name,text)=>{data.set(name,text);},append:(name,text)=>{data.set(name,(data.get(name)??'')+text);}};
}
function fakeLink(){const events:ServerMsg[]=[];let closed=false;const link:Link={sendEvents:text=>{events.push(JSON.parse(text));},sendState:()=>{},close:()=>{closed=true;}};return {link,events,isClosed:()=>closed};}
function started(cfg=''){resetRules();const host=new Host(memory(cfg?{'server.cfg':cfg}:{}),{seed:7});host.start({port:8093});return host;}
const errors=(events:ServerMsg[])=>events.filter(m=>m.t==='error').map(m=>(m as Extract<ServerMsg,{t:'error'}>).code);
const steps=(host:Host,n:number)=>{for(let i=0;i<n;i++)host.tick();};
const walk=(seq:number):Cmd=>makeCmd(seq,0,0,input({moveZ:1,sprint:true}),false,[0,0,0,0]);

test('这批选项在 server.cfg / 控制台里改了就进规则表，并发给在线的人',()=>{
 const host=started('mp_freezetime 6\nmp_friendlyfire 1\nmp_maxrounds 12\nmp_tkpunish 1\nbot_difficulty 3\nmp_footsteps 0\nmp_forcecamera 2\nmp_fadetoblack 1\n');
 assert.deepEqual([RULES.freezeSeconds,RULES.friendlyFire,RULES.maxRounds,RULES.tkPunish,RULES.botSkill,RULES.footsteps,RULES.forceCamera,RULES.fadeToBlack],[6,1,12,1,3,0,2,1]);
 const a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,3);
 const welcome=a.events.find(m=>m.t==='welcome') as Extract<ServerMsg,{t:'welcome'}>;assert.equal(welcome.rules!.forceCamera,2);assert.equal(welcome.rules!.fadeToBlack,1);
 host.command('mp_fadetoblack 0');host.command('bot_difficulty 0');
 assert.equal(RULES.fadeToBlack,0);assert.equal(RULES.botSkill,0);
 const pushed=a.events.filter(m=>m.t==='rules') as Extract<ServerMsg,{t:'rules'}>[];assert.ok(pushed.length>=2);assert.equal(pushed.at(-1)!.rules.botSkill,0);
 assert.deepEqual(host.command('mp_friendlyfire'),['"mp_friendlyfire" is "1"'],'不再标「本游戏还不起作用」');
 assert.ok(host.command('mp_hostagepenalty')[0].includes('还不起作用'),'人质那一项联机用不上，如实标着');
 resetRules();
});

test('mp_footsteps 0：脚步声的事件不发给客户端',()=>{
 const count=(footsteps:number)=>{
  resetRules();setRules({footsteps});
  let stepsSent=0;const snaps:SnapshotMsg[]=[];
  const room=new Room('t',{send(_id,msg){if(msg.t==='events')stepsSent+=msg.ev.filter(e=>e.type==='step').length;},sendState(_id,msg){snaps.push(msg);}},()=>{},{seed:11});
  room.join('p','甲');for(let i=0;i<8;i++)room.step();
  let seq=0;for(let i=0;i<240;i++){room.receiveInput('p',{t:'in',c:[walk(++seq)]});room.step();}
  for(const snap of snaps)stepsSent+=snap.fx.filter(e=>e.type==='step').length;
  return stepsSent;
 };
 assert.ok(count(1)>0,'开着的时候有脚步声');assert.equal(count(0),0,'关掉以后一声都没有');
 resetRules();
});

test('客户端报的帧率记在玩家名单里',()=>{
 const host=started(),a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,3);
 assert.equal(host.players()[0].fps,null);
 host.receiveState('c1',JSON.stringify({t:'in',c:[walk(1)],f:57.6}));
 assert.equal(host.players()[0].fps,58);
});

test('rcon：没设密码不开；密码不对被拒绝并记日志，连错 5 次要等；密码对了指令照常执行',()=>{
 const host=started(),a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,3);
 const ask=(password:string,line:string)=>{const before=a.events.length;host.receiveEvent('c1',JSON.stringify({t:'rcon',password,line}));return (a.events.slice(before).find(m=>m.t==='rcon') as Extract<ServerMsg,{t:'rcon'}>).out;};
 assert.ok(ask('x','status')[0].includes('没有开'));
 host.command('rcon_password "s3cret"');
 assert.deepEqual(ask('wrong','status'),['Bad rcon_password.']);
 const status=ask('s3cret','status');assert.ok(status.some(line=>line.startsWith('hostname')));assert.ok(status.includes('1 users'));
 ask('s3cret','mp_friendlyfire 1');assert.equal(RULES.friendlyFire,1,'rcon 改的参数生效');assert.deepEqual(ask('s3cret','mp_friendlyfire'),['"mp_friendlyfire" is "1"']);
 assert.ok(host.logSince(0).some(line=>line.text.includes('rcon 来自 "甲<1>"')));
 assert.ok(!host.logSince(0).some(line=>line.text.includes('s3cret')),'密码不进日志');
 for(let i=0;i<5;i++)assert.deepEqual(ask('nope','status'),['Bad rcon_password.']);
 assert.ok(ask('s3cret','status')[0].includes('错得太多'),'连错 5 次以后，对的密码也要等');
 resetRules();
});

test('mp_timelimit：有人在线的时间到了，报比分、重新开一场；没有人时不算',()=>{
 const host=started('mp_timelimit 1\n'),now=Date.now();
 host.sweep(now+5*60000);assert.equal(Math.round(host.timeLeft(now+5*60000)!),60,'没有人在线，时间不走');
 const a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,3);
 host.receiveState('c1',JSON.stringify({t:'in',c:[walk(1)]}));
 const t0=now+5*60000;host.sweep(t0+30000);assert.ok(!a.events.some(m=>m.t==='chat'&&m.text.includes('时间到')));
 assert.ok(host.command('timeleft')[0].includes('还剩'));
 host.room!.peers.get('c1')!.lastSeen=t0+61000;host.sweep(t0+61000);
 assert.ok(a.events.some(m=>m.t==='chat'&&m.text.includes('时间到（1 分钟）')),'到点了报比分');
 assert.deepEqual(started().command('timeleft'),['没有设时间限制（mp_timelimit 0）']);
});

test('mp_autokick：活着却三分钟没有任何操作的踢出；有操作的不踢；没开这一项的不踢',()=>{
 const idle=(cfg:string,act:boolean)=>{
  const host=started(cfg),a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,3);
  host.receiveState('c1',JSON.stringify({t:'in',c:[walk(1)]}));steps(host,2);
  const peer=host.room!.peers.get('c1')!,later=Date.now()+4*60000;
  assert.ok(host.room!.sim.state.actors[peer.actorId].health>0);
  peer.lastSeen=later;if(act)peer.activeAt=later-1000;
  host.sweep(later);return errors(a.events);
 };
 assert.deepEqual(idle('mp_autokick 1\n',false),['kicked']);
 assert.deepEqual(idle('mp_autokick 1\n',true),[]);
 assert.deepEqual(idle('',false),[]);
});
