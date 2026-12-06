import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createCloisterGeometry,installCloisterGeometry,CLOISTER_PATROL} from '../src/game/cloister';
import type {MeshCollision,MeshMapMeta} from '../src/game/meshCollision';
import {MAPS,setActiveMap} from '../src/game/map';
import {mapPlayableModes,modeForMap} from '../src/game/offlineModes';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT} from '../src/game/types';

// 原创地图「回廊」（tools/maps/cloister.py 生成）。用户的要求是「对战双方完全平衡」，所以这里逐条核对：
// 整张图绕中心转 180 度和自己重合——碰撞、出生点、能走的路、视线，蓝队怎样红队就怎样。
const dir='public/assets/maps/cloister/',ready=['fw-collision.bin','fw-map.json','navigation.json'].every(name=>existsSync(dir+name));
const skip=!ready&&'地图文件还没有生成（tools/maps/cloister.py、tools/maps/build-nav.ts）';
let triangles=new Float32Array(0),meta=null as unknown as MeshMapMeta,g=null as unknown as MeshCollision;
if(ready){
 const bin=readFileSync(dir+'fw-collision.bin');
 triangles=new Float32Array(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer);
 meta=JSON.parse(readFileSync(dir+'fw-map.json','utf8')) as MeshMapMeta;
 g=createCloisterGeometry(triangles.buffer as ArrayBuffer,meta,JSON.parse(readFileSync(dir+'navigation.json','utf8')));
}
const EYE=1.6;
const forward=(yaw:number):[number,number]=>[-Math.sin(yaw),-Math.cos(yaw)];
const routeLength=(from:{x:number;y:number;z:number},to:{x:number;y:number;z:number}):number=>{
 const route=g.path(from.x,from.z,to.x,to.z,from.y,to.y);if(route.length<2)return NaN;
 let total=0;for(let i=1;i<route.length;i++)total+=Math.hypot(route[i].x-route[i-1].x,route[i].z-route[i-1].z);return total;
};
/** 从 a 的眼睛能不能直接看到 b 的眼睛 */
const sees=(a:{x:number;y:number;z:number},b:{x:number;y:number;z:number}):boolean=>{
 const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z,d=Math.hypot(dx,dy,dz);
 return g.ray(a.x,a.y+EYE,a.z,dx/d,dy/d,dz/d)>=d-.05;
};

test('碰撞数据绕中心转 180 度和自己完全重合（每一块面都有一块转过去的对应）',{skip},()=>{
 // 一块长方形的面切成两个三角形有两种切法，转过去以后切法可能不同，但面还是那块面。
 // 所以不比三角形的顶点，比「这个三角形占的范围 + 面积」：同一块长方形不管怎么切，两个三角形的范围和面积都一样。
 const keys=(sign:number):string[]=>{
  const list:string[]=[];
  for(let i=0;i<triangles.length;i+=9){
   const p=[0,3,6].map(o=>[triangles[i+o]*sign,triangles[i+o+1],triangles[i+o+2]*sign]);
   const lo=[0,1,2].map(k=>Math.min(p[0][k],p[1][k],p[2][k])),hi=[0,1,2].map(k=>Math.max(p[0][k],p[1][k],p[2][k]));
   const u=[0,1,2].map(k=>p[1][k]-p[0][k]),v=[0,1,2].map(k=>p[2][k]-p[0][k]);
   const area=Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])/2;
   list.push([...lo,...hi,area].map(n=>(Math.round(n*1000)/1000+0).toFixed(3)).join(','));
  }
  return list.sort();
 };
 assert.ok(triangles.length/9>500);
 assert.deepEqual(keys(-1),keys(1));
});

test('出生点：红队的每一个都是蓝队对应那个转 180 度；都站得住、不卡、往前走得动',{skip},()=>{
 const {blue,red}=meta.spawns;
 assert.equal(blue.length,12);assert.equal(red.length,12);
 blue.forEach((b,i)=>{
  const r=red[i];
  assert.ok(Math.abs(r.x+b.x)<1e-6&&Math.abs(r.z+b.z)<1e-6,`第 ${i} 个出生点的位置对称`);
  const [bx,bz]=forward(b.yaw),[rx,rz]=forward(r.yaw);
  assert.ok(Math.abs(bx+rx)<1e-3&&Math.abs(bz+rz)<1e-3,`第 ${i} 个出生点的朝向对称`);
 });
 for(const spawn of [...g.spawns.blue,...g.spawns.red]){
  assert.ok(Math.abs(spawn.y)<.01,'出生点在回廊地面上');assert.equal(g.blocked(spawn.x,spawn.z,spawn.y),false);
  const [fx,fz]=forward(spawn.yaw),to=g.move(spawn.x,spawn.z,fx*3,fz*3,spawn.y);
  assert.ok(Math.hypot(to.x-spawn.x,to.z-spawn.z)>1.5,'往前走得动');
 }
});

test('随便往哪儿走、往哪儿看，蓝队在某处的结果和红队在对称位置的结果一样',{skip},()=>{
 let seed=20261126;const random=()=>{seed=Math.imul(seed,1664525)+1013904223>>>0;return seed/4294967296;};
 let grounded=0;
 for(let i=0;i<1500;i++){
  // 从 1.45 米高往下找地面：比所有箱子都高，头又顶不到 3.4 米的天花板。起点本身卡在墙、柱子、碉堡里的不算（那不是人能到的地方）
  const x=(random()*2-1)*20.5,z=(random()*2-1)*13.5,from=1.45;
  assert.equal(g.blocked(x,z,from),g.blocked(-x,-z,from),`(${x.toFixed(2)},${z.toFixed(2)}) 是不是实心`);
  if(g.blocked(x,z,from))continue;
  const a=g.ground(x,z,from),b=g.ground(-x,-z,from);
  if(a===null||b===null){assert.equal(a,b,`(${x.toFixed(2)},${z.toFixed(2)}) 有没有地`);continue;}
  grounded++;
  assert.ok(Math.abs(a-b)<1e-4,`地面高度：(${x.toFixed(2)},${z.toFixed(2)}) ${a} 对 ${b}`);
  const angle=random()*Math.PI*2,dx=Math.cos(angle)*2.5,dz=Math.sin(angle)*2.5;
  const p=g.move(x,z,dx,dz,a),q=g.move(-x,-z,-dx,-dz,b);
  assert.ok(Math.abs(p.x+q.x)<1e-3&&Math.abs(p.z+q.z)<1e-3&&Math.abs(p.y-q.y)<1e-3,`走 2.5 米：(${x.toFixed(2)},${z.toFixed(2)}) → ${JSON.stringify(p)} 对 ${JSON.stringify(q)}`);
  const pitch=(random()-.5)*.6,rx=Math.cos(angle)*Math.cos(pitch),ry=Math.sin(pitch),rz=Math.sin(angle)*Math.cos(pitch);
  const d1=g.ray(x,a+EYE,z,rx,ry,rz),d2=g.ray(-x,b+EYE,-z,-rx,ry,-rz);
  assert.ok(d1===d2||Math.abs(d1-d2)<1e-3,`视线距离：(${x.toFixed(2)},${z.toFixed(2)}) ${d1} 对 ${d2}`);
 }
 assert.ok(grounded>800,`抽到的能站人的点够多：${grounded}`);
});

test('从出生点到各处的路，两队一样长；最近的交火点 5 秒左右就到',{skip},()=>{
 installCloisterGeometry(g);
 const patrol=MAPS.cloister.patrol!.map(p=>({x:p.x,y:p.y??0,z:p.z}));assert.equal(patrol.length,8,'巡逻的八个点都落在寻路点上');
 const rows:string[]=[];
 for(let k=0;k<8;k++){
  const twin=(k+4)%8;
  assert.ok(Math.abs(patrol[k].x+patrol[twin].x)<.01&&Math.abs(patrol[k].z+patrol[twin].z)<.01&&Math.abs(patrol[k].y-patrol[twin].y)<.01,`第 ${k} 个点和第 ${twin} 个点对称`);
  for(let i=0;i<10;i++){
   const blue=routeLength(g.spawns.blue[i],patrol[k]),red=routeLength(g.spawns.red[i],patrol[twin]);
   assert.ok(Number.isFinite(blue)&&Number.isFinite(red),`出生点 ${i} 到第 ${k} 个点有路`);
   assert.ok(Math.abs(blue-red)<.01,`出生点 ${i} 到第 ${k} 个点：蓝 ${blue.toFixed(2)} 米，红 ${red.toFixed(2)} 米`);
   if(i===0)rows.push(`${k}:${blue.toFixed(1)}`);
  }
 }
 console.log('CLOISTER_ROUTES 第一个出生点到八个点的路程（米）',rows.join(' '));
 // 北廊正中、南廊正中是两队同时到的地方：按原版跑速（每秒 250 个单位 = 6.35 米）算不到 6 秒
 for(const k of [0,4]){const d=routeLength(g.spawns.blue[0],patrol[k]);assert.ok(d>20&&d<38,`到回廊正中 ${d.toFixed(1)} 米`);}
});

test('出生点互相看不见；站在自己的正门口也看不见对面的正门里面',{skip},()=>{
 for(const b of g.spawns.blue)for(const r of g.spawns.red)assert.equal(sees(b,r),false,`蓝 ${b.x},${b.z} 看得见红 ${r.x},${r.z}`);
 for(const z of [-1.2,0,1.2])for(const z2 of [-1.2,0,1.2]){
  assert.equal(sees({x:-16.7,y:0,z},{x:16.7,y:0,z:z2}),false,'两个正门之间被碉堡挡住');
  assert.equal(sees({x:-16.7,y:0,z},{x:19,y:0,z:z2}),false);
 }
});

test('中庭比回廊低 1.5 米：只能走台阶上来，四道台阶都走得通；矮墙能跳过去跳进中庭',{skip},()=>{
 // 西门的台阶：从门口往东走，一路降到中庭地面；再走回来能上去
 let p={x:-16.6,y:0,z:0};
 for(let i=0;i<40;i++){const n=g.move(p.x,p.z,.11,0,p.y),floor=g.ground(n.x,n.z,n.y+.05);assert.ok(floor!==null&&n.y-floor<.3,`下台阶第 ${i} 步脚下有地`);p={x:n.x,y:floor!,z:n.z};}
 assert.ok(Math.abs(p.y+1.5)<.01&&p.x>-13.5,`走到了中庭：${JSON.stringify(p)}`);
 for(let i=0;i<40;i++){const n=g.move(p.x,p.z,-.11,0,p.y);p={x:n.x,y:n.y,z:n.z};}
 assert.ok(Math.abs(p.y)<.01&&p.x<-16.4,`又走回了门口：${JSON.stringify(p)}`);
 // 北廊的台阶
 p={x:0,y:0,z:9.7};
 for(let i=0;i<40;i++){const n=g.move(p.x,p.z,0,-.11,p.y),floor=g.ground(n.x,n.z,n.y+.05);p={x:n.x,y:floor??n.y,z:n.z};}
 assert.ok(Math.abs(p.y+1.5)<.01&&p.z<6.8,`北台阶下到了中庭：${JSON.stringify(p)}`);
 // 中庭里顶着挡土墙走，上不去
 const wall=g.move(-8,8,0,3,-1.5);assert.ok(Math.abs(wall.y+1.5)<.01&&wall.z<9.2,`挡土墙爬不上去：${JSON.stringify(wall)}`);
 // 回廊里顶着矮墙走，过不去（矮墙 1 米，要跳）；矮墙顶上站得住人，说明跳得上去的高度是对的
 const parapet=g.move(-9,11,0,-3,0);assert.ok(parapet.z>9.8+.4,`矮墙挡住了：${JSON.stringify(parapet)}`);
 assert.ok(Math.abs(g.ground(-9,9.65,1.3)!-1)<.01,'矮墙顶是 1 米高');
});

test('回廊能玩的模式：自由交火（默认）、赏金回合、刀战、手枪战、军备竞赛；没有据点守卫和爆破',{skip},()=>{
 assert.deepEqual(mapPlayableModes('cloister'),['deathmatch','bounty','knifeOnly','pistolOnly','armsRace']);
 assert.equal(modeForMap('defense','cloister'),'deathmatch');assert.equal(modeForMap('demolition','cloister'),'deathmatch');assert.equal(modeForMap(null,'cloister'),'deathmatch');
 assert.equal(modeForMap('bounty','cloister'),'bounty');assert.equal(modeForMap('knifeOnly','cloister'),'knifeOnly');
});

test('机器人 5 对 5 在回廊打 90 秒：都在动、有交火有击杀、没人掉出地图或卡进东西里，两队都拿到分',{skip},()=>{
 installCloisterGeometry(g);
 const before=MAPS.cloister.geometry;
 try{
  setActiveMap('cloister');
  const sim=new Simulation(7);sim.setBotCounts(4,5);sim.selectMode('deathmatch');sim.start();
  assert.equal(sim.state.mode,'deathmatch');
  const starts=sim.state.actors.map(a=>({x:a.x,z:a.z}));let shots=0,kills=0;const moved=new Set<number>(),levels=new Set<string>();
  for(let frame=0;frame<90*60;frame++){
   sim.update(1/60,EMPTY_INPUT,true);
   for(const event of sim.events){if(event.type==='shot')shots++;if(event.type==='kill')kills++;}
   sim.events=[];
   if(frame%30===0)for(const a of sim.state.actors)if(a.health>0&&a.active!==false){
    assert.ok([a.x,a.y,a.z].every(Number.isFinite));
    assert.ok(Math.abs(a.x)<21.1&&Math.abs(a.z)<14.1&&(a.y??0)>-1.6&&(a.y??0)<2.7,`${a.id} 号出了地图：${a.x.toFixed(2)},${(a.y??0).toFixed(2)},${a.z.toFixed(2)}`);
    assert.equal(g.blocked(a.x,a.z,a.y),false,`${a.id} 号卡进了东西里：${a.x.toFixed(2)},${(a.y??0).toFixed(2)},${a.z.toFixed(2)}`);
    if(Math.hypot(a.x-starts[a.id].x,a.z-starts[a.id].z)>8)moved.add(a.id);
    levels.add((a.y??0)<-1?'yard':'corridor');
   }
  }
  const s=sim.state;
  console.log('CLOISTER_BOTS',JSON.stringify({seconds:90,score:[s.blueScore,s.redScore],shots,kills,moved:moved.size,levels:[...levels]}));
  assert.ok(moved.size>=8,`走动过的机器人：${moved.size}`);assert.ok(shots>50&&kills>=6,`交火 ${shots} 枪，击杀 ${kills}`);
  assert.ok(s.blueScore>0&&s.redScore>0,`两队都有得分：${s.blueScore}:${s.redScore}`);
  assert.deepEqual([...levels].sort(),['corridor','yard'],'回廊和中庭里都有人去');
 }finally{MAPS.cloister.geometry=before;setActiveMap('desert');}
});
