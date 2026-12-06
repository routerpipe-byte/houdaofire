import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {MeshCollision,type MeshMapMeta} from '../src/game/meshCollision';
import {createCloisterGeometry} from '../src/game/cloister';

// 三角网格地图的碰撞。先用一间手搭的小屋子测基本动作，再拿真的地图数据（回廊）测一遍。
/** 一个轴对齐的盒子 → 12 个三角形 */
function box(minX:number,minY:number,minZ:number,maxX:number,maxY:number,maxZ:number):number[] {
 const p=[[minX,minY,minZ],[minX,minY,maxZ],[minX,maxY,minZ],[minX,maxY,maxZ],[maxX,minY,minZ],[maxX,minY,maxZ],[maxX,maxY,minZ],[maxX,maxY,maxZ]],out:number[]=[];
 for(const [a,b,c,d] of [[0,1,3,2],[4,6,7,5],[0,4,5,1],[2,3,7,6],[0,2,6,4],[1,5,7,3]])out.push(...p[a],...p[b],...p[c],...p[a],...p[c],...p[d]);
 return out;
}
/**
 * 一间 20×20 米的屋子：地面在 y=0，四面墙，屋顶在 4 米；
 * 东边一堵隔墙（x=4～4.3，z=-10～2），一个 0.3 米高的台阶（x=-6～-4），一个 1 米高的箱子（x=-2～-1，z=-1～0），一条从 0 升到 1 米的斜坡（z=4～8）
 */
function room():MeshCollision {
 const tris=[
  ...box(-10,-1,-10,10,0,10),...box(-10.5,0,-10.5,-10,4,10.5),...box(10,0,-10.5,10.5,4,10.5),...box(-10.5,0,-10.5,10.5,4,-10),...box(-10.5,0,10,10.5,4,10.5),...box(-10,4,-10,10,4.5,10),
  ...box(4,0,-10,4.3,4,2),...box(-6,0,-3,-4,.3,3),...box(-2,0,-1,-1,1,0),
  // 斜坡：一个斜面，两个三角形
  6,0,4, 9,0,4, 9,1,8,  6,0,4, 9,1,8, 6,1,8,
 ];
 return new MeshCollision({triangles:new Float32Array(tris),bounds:{min:[-10.5,-1,-10.5],max:[10.5,4.5,10.5]},spawns:{blue:[{x:0,y:1,z:5,yaw:0}],red:[{x:0,y:1,z:-5,yaw:Math.PI}]}});
}
const near=(actual:number,expected:number,tolerance=.02,message='')=>assert.ok(Math.abs(actual-expected)<=tolerance,`${message} 得到 ${actual}，应该是 ${expected}`);

test('地面：站得住的地方返回地面高度，屋外没有地；出生点自动落到地面上',()=>{
 const g=room();
 near(g.ground(0,5,1)!,0,.01,'屋子中间');near(g.ground(-5,0,2)!,.3,.01,'台阶上');near(g.ground(-1.5,-.5,1.5)!,1,.01,'箱子上');assert.equal(g.ground(-1.5,-.5,3),null,'从 3 米高往下找：人的头已经顶进 4 米的屋顶里了，不算');
 near(g.ground(7.5,6,1.5)!,.6,.02,'斜坡中间：身体是个盒子，靠上坡那一侧的边（往前 0.41 米）先着地，所以比中心点底下的坡面高一点，原版也是这样');
 assert.equal(g.ground(30,30,2),null,'屋子外面');
 near(g.spawns.blue[0].y,0,.01,'出生点落地');
 assert.equal(g.blocked(0,5,0),false);assert.equal(g.blocked(-1.5,-.5,0),true,'箱子里面站不了人');assert.equal(g.blocked(9.9,0,0),true,'贴着墙里面站不了人');
});

test('走路：空地上走多少是多少；撞墙停在墙前（身体半宽 0.41 米）；斜着撞墙会沿墙滑',()=>{
 const g=room();
 const free=g.move(0,5,2,1,0);near(free.x,2);near(free.z,6);near(free.y,0,.01);
 const wall=g.move(0,5,0,20,0);near(wall.z,10-.4064,.02,'北墙前');near(wall.x,0);
 const slide=g.move(0,5,3,20,0);near(slide.z,10-.4064,.02,'还是停在墙前');assert.ok(slide.x>2.5,`沿墙滑过去了：x=${slide.x.toFixed(2)}`);
 const partition=g.move(0,-5,10,0,0);near(partition.x,4-.4064,.02,'隔墙前');
 const around=g.move(0,5,10,0,0);near(around.x,10-.4064,.02,'隔墙只到 z=2，这边能走到东墙');
});

test('台阶和落差：0.3 米的台阶能走上去再走下来；1 米的箱子走不上去；斜坡走得上去',()=>{
 const g=room();
 const up=g.move(-2.5,2,-2.5,0,0);near(up.x,-5,.02);near(up.y,.3,.01,'上了台阶');
 const down=g.move(up.x,2,-3,0,up.y);near(down.x,-8,.02);near(down.y,0,.01,'又走下来了');
 const crate=g.move(.5,-.5,-3,0,0);near(crate.x,-1+.4064,.02,'被箱子挡住');near(crate.y,0,.01);
 const ramp=g.move(7.5,3,0,4,0);assert.ok(ramp.z>6.5&&ramp.y>.5,`走上斜坡：z=${ramp.z.toFixed(2)} y=${ramp.y.toFixed(2)}`);
 assert.equal(g.segment(0,5,2,6,0,0),true);assert.equal(g.segment(0,-5,8,-5,0,0),false,'隔着隔墙走不过去');
});

test('子弹和视线：打到墙的距离对；被隔墙挡住；上下方向的活动空间到屋顶为止',()=>{
 const g=room();
 near(g.ray(0,1.5,0,1,0,0),4,.001,'往东打到隔墙');near(g.ray(0,1.5,5,1,0,0),10,.001,'隔墙以北打到东墙');
 near(g.ray(0,1.5,0,0,-1,0),1.5,.001,'往下打到地面');near(g.ray(0,1.5,0,0,1,0),2.5,.001,'往上打到屋顶');
 assert.equal(g.ray(30,50,30,0,1,0),Infinity,'屋外朝天打不到东西');
 const head=g.vertical(0,5,0,10);near(head,4-2*.9144,.01,'跳起来脚最高到「屋顶 - 身高」');
 near(g.vertical(0,5,2,-5),0,.01,'落下来落在地面上');
});

test('同样的三角形、同样的操作，每次算出来的结果一模一样（联网的预测靠这个）',()=>{
 const walk=()=>{const g=room();let p={x:0,y:0,z:5};const trail:number[]=[];for(let i=0;i<400;i++){const a=i*.37;p=g.move(p.x,p.z,Math.cos(a)*.11,Math.sin(a*1.3)*.11,p.y) as typeof p;trail.push(p.x,p.y,p.z);}return trail;};
 assert.deepEqual(walk(),walk());
});

const dir='public/assets/maps/cloister/',ready=['fw-collision.bin','fw-map.json','navigation.json'].every(name=>existsSync(dir+name));
test('回廊的真数据：出生点都站得住、往前走得动、两队之间走得通，乱走几千步不会掉出地图',{skip:!ready&&'地图文件还没有生成（tools/maps/cloister.py、build-nav.ts）'},()=>{
 const bin=readFileSync(dir+'fw-collision.bin'),meta=JSON.parse(readFileSync(dir+'fw-map.json','utf8')) as MeshMapMeta;
 const g=createCloisterGeometry(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer,meta,JSON.parse(readFileSync(dir+'navigation.json','utf8')));
 assert.ok(g.triangleCount>1000);assert.ok(g.spawns.blue.length>=10&&g.spawns.red.length>=10);
 for(const spawn of [...g.spawns.blue,...g.spawns.red]){
  assert.equal(g.blocked(spawn.x,spawn.z,spawn.y),false,'出生点不卡');near(g.ground(spawn.x,spawn.z,spawn.y+.2)!,spawn.y,.02,'出生点在地面上');
  const to=g.move(spawn.x,spawn.z,-Math.sin(spawn.yaw)*3,-Math.cos(spawn.yaw)*3,spawn.y);assert.ok(Math.hypot(to.x-spawn.x,to.z-spawn.z)>1,'出生点往前走得动');
 }
 const a=g.spawns.blue[0],b=g.spawns.red[0];assert.ok(g.path(a.x,a.z,b.x,b.z,a.y,b.y).length>10,'两队之间有路');
 // 乱走：每一步之后脚下都有地、人不卡在东西里、始终在地图范围以内
 let p={x:a.x,y:a.y,z:a.z},seed=12345;const random=()=>{seed=Math.imul(seed,1664525)+1013904223>>>0;return seed/4294967296;};
 let heading=0;
 for(let i=0;i<3000;i++){
  if(i%40===0)heading=random()*Math.PI*2;
  const next=g.move(p.x,p.z,Math.cos(heading)*.11,Math.sin(heading)*.11,p.y);
  const floor=g.ground(next.x,next.z,next.y+.05);
  assert.ok(floor!==null&&next.y-floor<1.2,`第 ${i} 步脚下没有地：${JSON.stringify(next)}`);
  // 走出台阶边缘时人是悬空的（游戏里由重力接手），这里直接落到地面上接着走
  p={x:next.x,y:floor!,z:next.z};
  assert.ok(p.x>g.bounds.min.x&&p.x<g.bounds.max.x&&p.z>g.bounds.min.z&&p.z<g.bounds.max.z&&p.y>g.bounds.min.y-.01&&p.y<g.bounds.max.y,`第 ${i} 步出了地图：${JSON.stringify(p)}`);
  assert.equal(g.blocked(p.x,p.z,p.y),false,`第 ${i} 步卡进了东西里：${JSON.stringify(p)}`);
 }
});

test('「直线能不能走过去」的快办法和一步步走一遍的结果对照：说能走的，绝大多数真的能走',{skip:!ready&&'地图文件还没有生成'},()=>{
 const bin=readFileSync(dir+'fw-collision.bin'),meta=JSON.parse(readFileSync(dir+'fw-map.json','utf8')) as MeshMapMeta;
 const g=createCloisterGeometry(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer,meta,JSON.parse(readFileSync(dir+'navigation.json','utf8')));
 const points=g.navigation.points;let seed=99;const random=()=>{seed=Math.imul(seed,1664525)+1013904223>>>0;return seed/4294967296;};
 let both=0,neither=0,optimistic=0,cautious=0;
 for(let i=0;i<1500;i++){
  const a=points[Math.floor(random()*points.length)],b=points[Math.floor(random()*points.length)],d=Math.hypot(a.x-b.x,a.z-b.z);
  if(d<.5||d>9){i--;continue;}
  const fast=g.segment(a.x,a.z,b.x,b.z,a.y,b.y),exact=g.segmentExact(a.x,a.z,b.x,b.z,a.y,b.y);
  if(fast&&exact)both++;else if(!fast&&!exact)neither++;else if(fast)optimistic++;else cautious++;
 }
 // optimistic：快办法说能走、实际走不到（机器人会朝那儿走一下，被挡住后 0.25 秒内重新找路）；cautious：实际能走、快办法说不能（只是少抄一条近路）
 assert.ok(both>300,`能走的样本够多：${both}`);
 assert.ok(optimistic<=1500*.03,`说能走实际走不到的不超过 3%：${optimistic} / 1500（两边都说能走 ${both}，都说不能 ${neither}，偏保守 ${cautious}）`);
 assert.ok(cautious<=1500*.08,`偏保守的不超过 8%：${cautious} / 1500`);
});
