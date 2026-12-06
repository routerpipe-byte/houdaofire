import {MAPS} from './map';
import {MAX_TEAM_SIZE} from './botRoster';
import {JUMP_GRAVITY} from './jump';
import {MAP_UNIT,MeshCollision,type MapNavigation,type MeshMapMeta} from './meshCollision';

/**
 * 回廊（fy_cloister）：本项目原创的小地图，2026-11-26 做的。整张图由 tools/maps/cloister.py 生成（Blender 烘焙光照），
 * 文件在 public/assets/maps/cloister/（fw-map.glb、fw-lightmap.png、fw-collision.bin、fw-map.json、navigation.json；navigation.json 由 tools/maps/build-nav.ts 生成）。
 * 布局：一圈带屋顶的回廊围着下沉 1.5 米的露天中庭，蓝队出生在西廊、红队在东廊。
 * **整张图绕中心转 180 度和自己重合**，两队的出生点、路线、掩体完全一样（tests/cloister.test.ts 里逐条核对）。
 */
/** 用碰撞三角形和出生点造出地图的几何（浏览器、服务器、离线生成寻路都走这里）。navigation 不给就是还没生成 */
export function createCloisterGeometry(triangles:ArrayBuffer,meta:MeshMapMeta,navigation?:MapNavigation):MeshCollision {
 if(meta.format!=='firewill-mesh-v1')throw new Error('回廊地图数据的格式不对');
 const data=new Float32Array(triangles);
 if(data.length!==meta.collisionTriangles*9)throw new Error('回廊的碰撞数据和清单对不上');
 const geometry=new MeshCollision({triangles:data,bounds:meta.bounds,spawns:{blue:meta.spawns.blue,red:meta.spawns.red}});
 if(navigation)geometry.navigation=navigation;
 return geometry;
}

/**
 * 机器人巡逻的一圈：北廊正中 → 中庭东北 → 东门台阶下 → 中庭东南 → 南廊正中 → 中庭西南 → 西门台阶下 → 中庭西北。
 * 后四个点就是前四个点转 180 度；蓝队顺着走、红队倒着走，两队在北廊、南廊和中庭里碰头。
 */
export const CLOISTER_PATROL:readonly {x:number;y:number;z:number}[]=[
 {x:.4,y:0,z:11.8},{x:8.5,y:-1.5,z:6.1},{x:12.6,y:-1.5,z:-.4},{x:8.5,y:-1.5,z:-6.1},
 {x:-.4,y:0,z:-11.8},{x:-8.5,y:-1.5,z:-6.1},{x:-12.6,y:-1.5,z:.4},{x:-8.5,y:-1.5,z:6.1},
];
// 这些坐标都贴着寻路的格点取（格点间隔 0.8128 米、关于中心对称）：正好取在两个格点中间的话，「最近的格点」两边会挑到不对称的一对

export function installCloisterGeometry(geometry:MeshCollision):void {
 // 跳跃、蹲跳、蹲下的视线高度：照 CS 1.6 的数（单位是英寸，乘 MAP_UNIT 换成米）
 geometry.jumpSpeed=Math.sqrt(2*JUMP_GRAVITY*47*MAP_UNIT);
 geometry.airDuckLift=18*MAP_UNIT;
 geometry.crouchEyeHeight=30*MAP_UNIT;
 const map=MAPS.cloister;
 map.geometry=geometry;
 map.blueSpawns=geometry.spawns.blue.slice(0,MAX_TEAM_SIZE);
 map.redSpawns=geometry.spawns.red.slice(0,MAX_TEAM_SIZE);
 const halfX=Math.max(Math.abs(geometry.bounds.min.x),Math.abs(geometry.bounds.max.x)),halfZ=Math.max(Math.abs(geometry.bounds.min.z),Math.abs(geometry.bounds.max.z));
 map.size={width:2*halfX,depth:2*halfZ};
 map.patrol=CLOISTER_PATROL.map(p=>geometry.nearest(p.x,p.z,p.y)).filter((p):p is NonNullable<typeof p>=>!!p).map(p=>({...p}));
}

let preparing:Promise<void>|undefined;
export function prepareCloister():Promise<void>{
 if(MAPS.cloister.geometry)return Promise.resolve();
 return preparing??=(async()=>{
  const base=`${import.meta.env.BASE_URL}assets/maps/cloister/`;
  const [collision,meta,nav]=await Promise.all([fetch(base+'fw-collision.bin'),fetch(base+'fw-map.json'),fetch(base+'navigation.json')]);
  if(!collision.ok||!meta.ok||!nav.ok)throw new Error('回廊地图资源下载失败');
  const geometry=createCloisterGeometry(await collision.arrayBuffer(),await meta.json() as MeshMapMeta,await nav.json() as MapNavigation);
  if(!geometry.navigation.points.length||geometry.navigation.edges.length!==geometry.navigation.points.length||geometry.spawns.blue.length<MAX_TEAM_SIZE||geometry.spawns.red.length<MAX_TEAM_SIZE)throw new Error('回廊地图数据不完整');
  installCloisterGeometry(geometry);
 })().catch(error=>{preparing=undefined;throw error;});
}
