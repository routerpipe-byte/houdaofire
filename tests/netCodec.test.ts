import test from 'node:test';
import assert from 'node:assert/strict';
import {Room} from '../server/room';
import {DICT,WIRE_VERSION,decodeSnapshot,encodeSnapshot,peekSnapshot} from '../server/codec';
import type {SnapshotMsg} from '../server/protocol';

// 快照的二进制加增量编码（server/codec.ts）。最要紧的一条：解出来的东西和原来发 JSON 时一模一样。
const viaJson=<T>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
const snap=(tick:number,rest:Record<string,unknown>):SnapshotMsg=>({t:'snap',tick,...rest}) as unknown as SnapshotMsg;

/** 一个收二进制快照的假客户端：按第几步留着解出来的快照；loss 是丢包率，ackDelay 是「确认」晚几个快照才到服务器 */
function wireClient(room:Room,id:string,options:{loss?:number;ackDelay?:number;rnd?:()=>number}={}){
 const kept=new Map<number,SnapshotMsg>(),pending:number[]=[];
 const stats={snaps:0,lost:0,binary:0,json:0,full:0,biggest:0,undecodable:0};
 let seq=0;
 return {stats,kept,
  receive(msg:SnapshotMsg,bytes?:Uint8Array){
   assert.ok(bytes,'报了版本的人收到的是二进制');
   stats.snaps++;stats.binary+=bytes.length;stats.json+=JSON.stringify(msg).length;stats.biggest=Math.max(stats.biggest,bytes.length);
   if(peekSnapshot(bytes)?.baseTick===null)stats.full++;
   if((options.rnd?.()??1)<(options.loss??0)){stats.lost++;return;}
   const got=decodeSnapshot(bytes,tick=>kept.get(tick));
   if(!got){stats.undecodable++;return;}
   assert.deepEqual(got,viaJson(msg),`第 ${msg.tick} 步的快照解出来和原来一样`);
   kept.set(got.tick,got);pending.push(got.tick);
  },
  /** 每一步调一次：发一条操作，带上（晚到的）确认 */
  input(held=4,mx=0){
   const a=pending.length>(options.ackDelay??0)?pending.splice(0,pending.length-(options.ackDelay??0)).pop():undefined;
   room.receiveInput(id,{t:'in',c:[[++seq,seq*.01,0,mx,1,held,0,0,0,0]],a});
  }};
}
/** 能重复的随机数 */
function lcg(seed:number){let s=seed>>>0;return()=>{s=(Math.imul(s,1664525)+1013904223)>>>0;return s/2**32;};}

test('真的对局（12 个人，机器人补位，一直打）：每个二进制快照解出来都和 JSON 的一模一样；丢包、确认晚到也一样；流量不到 JSON 的四分之一',()=>{
 const clients=new Map<string,ReturnType<typeof wireClient>>(),plain:{msg:SnapshotMsg;bytes?:Uint8Array}[]=[];
 const room=new Room('t',{send(){},sendState(to,msg,bytes){if(to==='old')plain.push({msg,bytes});else clients.get(to)!.receive(msg,bytes);}},()=>{},{seed:7,mode:'deathmatch',bots:6});
 const rnd=lcg(42);
 clients.set('a',wireClient(room,'a'));
 clients.set('b',wireClient(room,'b',{loss:.2,ackDelay:3,rnd}));
 assert.ok(room.join('a','甲','ta',{wire:WIRE_VERSION}));assert.ok(room.join('b','乙','tb',{wire:WIRE_VERSION}));assert.ok(room.join('old','旧页面','tc'));
 for(let i=0;i<60*40;i++){
  const fire=Math.floor(i/90)%2?1:0;
  clients.get('a')!.input(4|fire,Math.floor(i/120)%2?1:-1);clients.get('b')!.input(4|fire,0);
  room.receiveInput('old',{t:'in',c:[[i+1,0,0,0,1,4,0,0,0,0]]});
  room.step();
 }
 const a=clients.get('a')!.stats,b=clients.get('b')!.stats;
 assert.ok(a.snaps>700,`收到了 ${a.snaps} 个快照`);
 assert.equal(a.undecodable,0);assert.equal(b.undecodable,0,'丢了五分之一的包、确认晚 3 个快照，剩下的也都解得出来');
 assert.ok(b.lost>100,`乙丢了 ${b.lost} 个`);
 assert.equal(a.full,1,'不丢包时只有第一个快照是写全的');
 assert.ok(a.binary<a.json*.25,`甲：二进制 ${a.binary} 字节，JSON ${a.json} 字节（${(a.binary/a.json*100).toFixed(1)}%）`);
 assert.ok(b.binary<b.json*.3,`乙（丢包）：二进制 ${b.binary} 字节，JSON ${b.json} 字节（${(b.binary/b.json*100).toFixed(1)}%）`);
 // 没报版本的人照旧：没有二进制，地上的枪不是每个快照都带
 assert.ok(plain.length>700);assert.ok(plain.every(row=>row.bytes===undefined),'没报版本的人收到的是 JSON');
 assert.ok(plain.some(row=>!row.msg.pickups)&&plain.some(row=>row.msg.pickups),'JSON 的快照里地上的枪只是有变化和每秒一次才带');
 console.log(`    甲：平均 ${(a.binary/a.snaps).toFixed(0)} 字节一个（JSON ${(a.json/a.snaps).toFixed(0)}），最大 ${a.biggest}；乙（丢 20%）：平均 ${(b.binary/b.snaps).toFixed(0)}，写全的 ${b.full} 个`);
});

test('真的对局里出现的键名和字符串值都在词典里（不在也能传，只是多占字节——新加了字段就把它加到 DICT 末尾）',()=>{
 const words=new Set<string>();
 const collect=(value:unknown,key=''):void=>{
  if(typeof value==='string'){if(key!=='reason')words.add(value);return;}
  if(Array.isArray(value)){for(const item of value)collect(item,key);return;}
  if(value&&typeof value==='object')for(const [name,item] of Object.entries(value)){words.add(name);collect(item,name);}
 };
 for(const mode of ['deathmatch','demolition'] as const){
  const room=new Room('t',{send(){},sendState(_to,msg){collect(viaJson(msg));}},()=>{},{seed:3,mode,bots:5});
  room.join('a','甲','ta');
  for(let i=0;i<60*45;i++){room.receiveInput('a',{t:'in',c:[[i+1,i*.02,0,0,1,4|(i%200<100?1:0),i%300===0?4:0,i%600===0?2:0,0,0]]});room.step();}
 }
 const missing=[...words].filter(word=>!DICT.includes(word));
 assert.deepEqual(missing,[],'这些字不在词典里：'+missing.join('、'));
 assert.equal(new Set(DICT).size,DICT.length,'词典里没有重复的字');
});

test('各种形状的值来回都不变：小数、大数、负数、中文、嵌套、键没了、数组变长变短、类型变了',()=>{
 const before=snap(30,{time:1.5,score:[0,0],you:{money:800,guns:{rifle:[30,90,0,0],knife:[0,0,0,0]},cs:{punchX:-3.1627540072547626,weapon:'rifle'},gone:1,same:{deep:[1,2,{x:1}]}},
  actors:[[0,1.5,2.25,-3.125,0,0,100],[1,10,0,10,0,0,100],[2,0,0,0,0,0,0]],fx:[{type:'shot',x:1.001,weapon:'rifle'}],list:[1,2,3],text:'你好',flag:true,nothing:null,big:2**40,tiny:1e-9,neg:-7});
 const after=snap(33,{time:1.55,score:[1,0],you:{money:650,guns:{rifle:[29,90,0,.1],pistol:[12,24,0,0]},cs:{punchX:-2.9,weapon:'rifle'},same:{deep:[1,2,{x:1}]},added:'新来的'},
  actors:[[0,1.6,2.25,-3.2,.1,0,87],[2,0,0,0,0,0,0]],fx:[],list:[1,2,3,4,'五',null,[6]],text:'再见 👋',flag:false,nothing:0,big:2**52+1,tiny:-1e-9,neg:-7.5,odd:[undefined,NaN,Infinity,()=>1]});
 const full=decodeSnapshot(encodeSnapshot(before),()=>undefined);
 assert.deepEqual(full,viaJson(before));
 const bytes=encodeSnapshot(after,full!),delta=decodeSnapshot(bytes,tick=>tick===30?full!:undefined);
 assert.deepEqual(delta,viaJson(after));
 assert.deepEqual(full,viaJson(before),'解后面的不会改动前面那一份');
 assert.deepEqual(peekSnapshot(bytes),{tick:33,baseTick:30});
 assert.ok(encodeSnapshot(after,full!).length<encodeSnapshot(after).length,'对着旧的写比写全的短');
 // 一点没变：只剩包头和「第几步」
 const again={...viaJson(after),tick:36};
 assert.ok(encodeSnapshot(again,delta!).length<=8,`没变的快照只有 ${encodeSnapshot(again,delta!).length} 字节`);
});

test('解不了的包返回 null、不会出错：要对比的那个不在了、版本不对、截断的、乱写的',()=>{
 const one=snap(3,{time:.05,actors:[[0,1,2,3]],you:{money:800}}),two=snap(6,{time:.1,actors:[[0,1.1,2,3]],you:{money:800}});
 const base=decodeSnapshot(encodeSnapshot(one),()=>undefined)!,bytes=encodeSnapshot(two,base);
 assert.equal(decodeSnapshot(bytes,()=>undefined),null,'要对比的那个不在了');
 const wrong=bytes.slice();wrong[0]=WIRE_VERSION+1;assert.equal(decodeSnapshot(wrong,()=>base),null,'版本不对');
 for(let cut=0;cut<bytes.length;cut++)assert.equal(decodeSnapshot(bytes.subarray(0,cut),()=>base),null,`截到 ${cut} 字节`);
 assert.equal(decodeSnapshot(new Uint8Array([...bytes,0]),()=>base),null,'后面多出来东西');
 const rnd=lcg(9);
 for(let round=0;round<3000;round++){
  const junk=bytes.slice();for(let n=0;n<1+Math.floor(rnd()*4);n++)junk[1+Math.floor(rnd()*(junk.length-1))]=Math.floor(rnd()*256);
  const got=decodeSnapshot(junk,()=>base);
  assert.ok(got===null||got.t==='snap','乱改过的包要么解不了，要么解出一个快照，不会出错');
 }
 for(let round=0;round<2000;round++){const junk=Uint8Array.from({length:1+Math.floor(rnd()*60)},(_,i)=>i?Math.floor(rnd()*256):WIRE_VERSION);decodeSnapshot(junk,()=>base);}
 assert.equal(decodeSnapshot(encodeSnapshot(snap(9,{'__proto__x':1})),()=>undefined)?.tick,9);
});

test('确认的那个快照太旧（超过 2 秒）就改成写全的；没确认过的不拿来对比',()=>{
 let last:Uint8Array|undefined;const ticks:number[]=[];
 const room=new Room('t',{send(){},sendState(_to,msg,bytes){last=bytes;ticks.push(msg.tick);}},()=>{},{seed:5,mode:'deathmatch',bots:0});
 room.join('a','甲','ta',{wire:WIRE_VERSION});
 const run=(steps:number,a?:number)=>{for(let i=0;i<steps;i++){room.receiveInput('a',{t:'in',c:[[ticks.length*100+i+1,0,0,0,0,0,0,0,0,0]],a});room.step();}};
 run(30);assert.equal(peekSnapshot(last!)?.baseTick,null,'什么都没确认过：写全');
 const first=ticks[2];run(6,first);assert.equal(peekSnapshot(last!)?.baseTick,first,'确认了就对着它写');
 run(6,999999);assert.equal(peekSnapshot(last!)?.baseTick,first,'报一个没发过的不算');
 run(6,first-3);assert.equal(peekSnapshot(last!)?.baseTick,first,'报一个更旧的不往回退');
 run(150);assert.equal(peekSnapshot(last!)?.baseTick,null,'确认的那个超过 2 秒了：写全');
});
