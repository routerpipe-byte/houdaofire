/**
 * 给三角网格地图（回廊）生成机器人寻路用的格点，顺便检查碰撞数据能不能用。
 *
 *   npx tsx tools/maps/build-nav.ts [地图目录，默认 public/assets/maps/cloister] [--centered]
 *
 * --centered：格点关于地图中心对称（对称的地图用；回廊要带上它）。
 *
 * 读 fw-collision.bin、fw-map.json，写 navigation.json。检查的几件事不过就报错退出：
 * 每个出生点底下有地、不卡在东西里、从出生点能走出去、两队的出生点之间走得通。
 */
import {readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {createCloisterGeometry} from '../../src/game/cloister';
import type {MeshMapMeta} from '../../src/game/meshCollision';

const dir=path.resolve(process.argv[2]&&!process.argv[2].startsWith('--')?process.argv[2]:'public/assets/maps/cloister');
const bin=readFileSync(path.join(dir,'fw-collision.bin')),meta=JSON.parse(readFileSync(path.join(dir,'fw-map.json'),'utf8')) as MeshMapMeta;
const started=Date.now();
const geometry=createCloisterGeometry(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer,meta);
console.log('triangles',geometry.triangleCount,'bounds',JSON.stringify(geometry.bounds));

const problems:string[]=[];
for(const [team,list] of Object.entries(geometry.spawns))list.forEach((spawn,i)=>{
 const floor=geometry.ground(spawn.x,spawn.z,spawn.y+.3);
 if(floor===null)problems.push(`${team} 出生点 ${i} 底下没有地`);
 else if(Math.abs(floor-spawn.y)>.05)problems.push(`${team} 出生点 ${i} 没落在地面上（差 ${(floor-spawn.y).toFixed(2)} 米）`);
 if(geometry.blocked(spawn.x,spawn.z,spawn.y))problems.push(`${team} 出生点 ${i} 卡在东西里`);
});
const nav=process.argv.includes('--centered')?geometry.buildNavigation(undefined,.5):geometry.buildNavigation();
const edges=nav.edges.reduce((sum,list)=>sum+list.length,0)/2;
console.log('navigation points',nav.points.length,'edges',edges,'seconds',((Date.now()-started)/1000).toFixed(1));
if(nav.points.length<50)problems.push('寻路点太少：'+nav.points.length);
// 从每个出生点往它面朝的方向走 3 米，应该走得动
for(const [team,list] of Object.entries(geometry.spawns))list.forEach((spawn,i)=>{
 const to=geometry.move(spawn.x,spawn.z,-Math.sin(spawn.yaw)*3,-Math.cos(spawn.yaw)*3,spawn.y);
 if(Math.hypot(to.x-spawn.x,to.z-spawn.z)<1)problems.push(`${team} 出生点 ${i} 往前走不动（只走了 ${Math.hypot(to.x-spawn.x,to.z-spawn.z).toFixed(2)} 米）`);
});
const a=geometry.spawns.blue[0],b=geometry.spawns.red[0],route=geometry.path(a.x,a.z,b.x,b.z,a.y,b.y);
console.log('route blue→red',route.length,'points');
if(route.length<2)problems.push('两队的出生点之间走不通');
const levels=[...new Set(nav.points.map(p=>p.y.toFixed(1)))].sort((x,y)=>Number(x)-Number(y));
console.log('floor heights',levels.join(' '));
if(problems.length){console.error('有问题：\n  '+problems.join('\n  '));process.exit(1);}
writeFileSync(path.join(dir,'navigation.json'),JSON.stringify(nav));
console.log('written',path.join(dir,'navigation.json'));
