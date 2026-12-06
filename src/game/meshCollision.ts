import type {MapGeometry} from './mapGeometry';

/**
 * 三角网格地图的碰撞。
 *
 * 地图的碰撞体只是一堆三角形，没有「里外」之分。这里用三角形实现 MapGeometry 那套接口：
 *  - 最底下两个基本动作：一个点沿直线走（子弹、视线），一个盒子沿直线扫过去（人的身体：站着 / 蹲着两种高度），
 *    碰到哪个三角形、在路程的百分之几碰到、碰到的面朝哪边；
 *  - 上面的落地、走路、滑墙、上台阶、寻路只用到那两个基本动作。
 * 服务器和客户端用的是同一份代码、同一份三角形，算出来的结果一样（联网的移动预测靠这个）。
 *
 * 盒子扫三角形用的是分离轴的办法（13 根轴：盒子的 3 根、三角形的法线、3×3 根边的叉乘），
 * 每根轴上算出「什么时候开始重叠、什么时候不再重叠」，全部轴都重叠的那一段里最早的时刻就是碰到的时刻。
 * 三角形用一棵包围盒的树（BVH）装着，每次只查扫过的那一小片。
 */
/** 人物尺寸、台阶高度这些数沿用老式射击游戏的英寸单位（1 单位 = 2.54 厘米），乘它换成米 */
export const MAP_UNIT=.0254;
export const BODY_HALF_HEIGHT=36*MAP_UNIT;
export const BODY_CROUCH_HALF_HEIGHT=18*MAP_UNIT;
export type NavPoint={x:number;y:number;z:number;crouched?:boolean;ladder?:number};
/** 机器人寻路用的格点（navigation.json）：points 是能站人的点，edges[i] 是从第 i 个点能直接走到的点 */
export type MapNavigation={points:NavPoint[];edges:number[][]};
/** 地图清单（fw-map.json）。format 是数据格式的标记，现在只有 firewill-mesh-v1 一种 */
export interface MeshMapMeta {
 format:string;
 bounds:{min:number[];max:number[]};
 spawns:{blue:MeshSpawn[];red:MeshSpawn[];free?:MeshSpawn[]};
 collisionTriangles:number;
 settings?:{fog?:boolean;fogColor?:number[];fogDensity?:number;ambient?:number[]};
}
type Vec=NavPoint;
type Trace={fraction:number;normal:Vec;startSolid:boolean};
export type MeshSpawn=Vec&{yaw:number};
export interface MeshMapData {
 /** 每个三角形 9 个数：x y z × 3 */
 triangles:Float32Array;
 bounds:{min:number[];max:number[]};
 spawns:{blue:MeshSpawn[];red:MeshSpawn[]};
}
const STEP=18*MAP_UNIT,EPS=.001,HALF_WIDTH=16*MAP_UNIT;
/** 盒子和三角形已经贴着、陷进去不到这么深时不算「卡在里面」：正在离开就放行，正在往里走就挡住 */
const SKIN=.004;
interface BvhNode {minX:number;minY:number;minZ:number;maxX:number;maxY:number;maxZ:number;left:number;right:number;start:number;count:number}

export class MeshCollision implements MapGeometry {
 jumpSpeed?:number;
 crouchEyeHeight?:number;
 airDuckLift?:number;
 readonly spawns:{blue:MeshSpawn[];red:MeshSpawn[]};
 readonly bounds:{min:Vec;max:Vec};
 navigation:MapNavigation={points:[],edges:[]};
 /** 按树的顺序排好的三角形 */
 private readonly tris:Float32Array;
 private readonly nodes:BvhNode[]=[];
 /** 每个三角形自己的包围盒（6 个数：小的三个、大的三个），用来在做精确计算之前先粗筛一遍 */
 private readonly triBounds:Float32Array;
 readonly triangleCount:number;
 // 一次扫描里用的临时量，放在对象上免得每次都新建
 private hitFraction=1;private hitX=0;private hitY=0;private hitZ=0;private hitSolid=false;

 constructor(data:MeshMapData){
  const source=data.triangles,count=Math.floor(source.length/9);
  this.triangleCount=count;
  const order=new Int32Array(count),centers=new Float32Array(count*3);
  for(let i=0;i<count;i++){order[i]=i;const o=i*9;for(let k=0;k<3;k++)centers[i*3+k]=(source[o+k]+source[o+3+k]+source[o+6+k])/3;}
  const build=(start:number,end:number):number=>{
   const node:BvhNode={minX:Infinity,minY:Infinity,minZ:Infinity,maxX:-Infinity,maxY:-Infinity,maxZ:-Infinity,left:-1,right:-1,start,count:end-start};
   let cMinX=Infinity,cMinY=Infinity,cMinZ=Infinity,cMaxX=-Infinity,cMaxY=-Infinity,cMaxZ=-Infinity;
   for(let i=start;i<end;i++){
    const t=order[i],o=t*9;
    for(let v=0;v<3;v++){const x=source[o+v*3],y=source[o+v*3+1],z=source[o+v*3+2];
     if(x<node.minX)node.minX=x;if(x>node.maxX)node.maxX=x;if(y<node.minY)node.minY=y;if(y>node.maxY)node.maxY=y;if(z<node.minZ)node.minZ=z;if(z>node.maxZ)node.maxZ=z;}
    const cx=centers[t*3],cy=centers[t*3+1],cz=centers[t*3+2];
    if(cx<cMinX)cMinX=cx;if(cx>cMaxX)cMaxX=cx;if(cy<cMinY)cMinY=cy;if(cy>cMaxY)cMaxY=cy;if(cz<cMinZ)cMinZ=cz;if(cz>cMaxZ)cMaxZ=cz;
   }
   const index=this.nodes.length;this.nodes.push(node);
   if(end-start>6){
    const sx=cMaxX-cMinX,sy=cMaxY-cMinY,sz=cMaxZ-cMinZ,axis=sx>=sy&&sx>=sz?0:sy>=sz?1:2;
    // 按中心点在最长的那根轴上排序，从中间分开（编号小的排前面，保证每次建出来的树一样）
    const slice=Array.from(order.subarray(start,end)).sort((a,b)=>centers[a*3+axis]-centers[b*3+axis]||a-b);
    order.set(slice,start);
    const middle=start+(slice.length>>1);
    node.count=0;node.left=build(start,middle);node.right=build(middle,end);
   }
   return index;
  };
  if(count)build(0,count);
  this.tris=new Float32Array(count*9);
  this.triBounds=new Float32Array(count*6);
  for(let i=0;i<count;i++){
   this.tris.set(source.subarray(order[i]*9,order[i]*9+9),i*9);
   const T=this.tris,o=i*9,B=this.triBounds,q=i*6;
   for(let k=0;k<3;k++){B[q+k]=Math.min(T[o+k],T[o+3+k],T[o+6+k]);B[q+3+k]=Math.max(T[o+k],T[o+3+k],T[o+6+k]);}
  }
  const b=data.bounds;
  this.bounds={min:{x:b.min[0],y:b.min[1],z:b.min[2]},max:{x:b.max[0],y:b.max[1],z:b.max[2]}};
  // 出生点落到地面上（原来的点悬在半空）
  const drop=(p:MeshSpawn):MeshSpawn=>({...p,y:this.ground(p.x,p.z,p.y+.5)??p.y});
  this.spawns={blue:data.spawns.blue.map(drop),red:data.spawns.red.map(drop)};
 }

 // ── 两个基本动作 ──────────────────────────────────────

 // 盒子扫一个三角形时用的临时量（放在对象上，不在每次调用里新建函数和对象：这段代码每一步要跑几万次）
 private ax=0;private ay=0;private az=0;private bx=0;private by=0;private bz=0;private gx=0;private gy=0;private gz=0;
 private mx=0;private my=0;private mz=0;private hx=0;private hy=0;private hz=0;
 private enter=0;private exit=0;private nx=0;private ny=0;private nz=0;private overlapping=true;private depth=0;private sx=0;private sy=0;private sz=0;
 /** 一根分离轴。返回 false 表示这根轴上永远碰不到，这个三角形不用再看了 */
 private axis(x:number,y:number,z:number):boolean {
  const length2=x*x+y*y+z*z;if(length2<1e-12)return true;
  const p0=this.ax*x+this.ay*y+this.az*z,p1=this.bx*x+this.by*y+this.bz*z,p2=this.gx*x+this.gy*y+this.gz*z;
  const low=p0<p1?(p0<p2?p0:p2):(p1<p2?p1:p2),high=p0>p1?(p0>p2?p0:p2):(p1>p2?p1:p2);
  const r=this.hx*(x<0?-x:x)+this.hy*(y<0?-y:y)+this.hz*(z<0?-z:z),speed=this.mx*x+this.my*y+this.mz*z;
  const before=r-low,after=high+r;   // 两个都不小于 0 才是这根轴上现在就重叠
  if(before<0||after<0){this.overlapping=false;if(speed===0)return false;}
  else if(this.overlapping){const length=Math.sqrt(length2),d=(before<after?before:after)/length;
   if(d<this.depth){this.depth=d;const sign=before<after?-1/length:1/length;this.sx=x*sign;this.sy=y*sign;this.sz=z*sign;}}
  if(speed!==0){
   const first=speed>0?(low-r)/speed:(high+r)/speed,last=speed>0?(high+r)/speed:(low-r)/speed;
   if(first>this.enter){this.enter=first;const length=Math.sqrt(length2),sign=speed>0?-1/length:1/length;this.nx=x*sign;this.ny=y*sign;this.nz=z*sign;}
   if(last<this.exit)this.exit=last;
   if(this.enter>this.exit||this.enter>this.hitFraction)return false;
  }
  return true;
 }
 /** 一个盒子（中心在 c，三个方向的半边长在 this.hx / hy / hz，这一下要走 this.mx / my / mz）和第 o/9 个三角形比 */
 private sweepTriangle(o:number,cx:number,cy:number,cz:number):void {
  const T=this.tris;
  const ax=this.ax=T[o]-cx,ay=this.ay=T[o+1]-cy,az=this.az=T[o+2]-cz,bx=this.bx=T[o+3]-cx,by=this.by=T[o+4]-cy,bz=this.bz=T[o+5]-cz,gx=this.gx=T[o+6]-cx,gy=this.gy=T[o+7]-cy,gz=this.gz=T[o+8]-cz;
  this.enter=-Infinity;this.exit=Infinity;this.overlapping=true;this.depth=Infinity;
  if(!this.axis(1,0,0)||!this.axis(0,1,0)||!this.axis(0,0,1))return;
  const e0x=bx-ax,e0y=by-ay,e0z=bz-az,e1x=gx-bx,e1y=gy-by,e1z=gz-bz,e2x=ax-gx,e2y=ay-gy,e2z=az-gz;
  if(!this.axis(e0y*e1z-e0z*e1y,e0z*e1x-e0x*e1z,e0x*e1y-e0y*e1x))return;
  if(!this.axis(0,-e0z,e0y)||!this.axis(0,-e1z,e1y)||!this.axis(0,-e2z,e2y))return;
  if(!this.axis(e0z,0,-e0x)||!this.axis(e1z,0,-e1x)||!this.axis(e2z,0,-e2x))return;
  if(!this.axis(-e0y,e0x,0)||!this.axis(-e1y,e1x,0)||!this.axis(-e2y,e2x,0))return;
  if(this.overlapping){
   // 一开始就挨着 / 陷在里面
   if(this.depth>SKIN){if(!this.hitSolid||this.hitFraction>0){this.hitSolid=true;this.hitFraction=0;this.hitX=this.sx;this.hitY=this.sy;this.hitZ=this.sz;}return;}
   if(this.mx*this.sx+this.my*this.sy+this.mz*this.sz>=-1e-9)return;   // 贴着，正在离开或者沿着面走：放行
   if(this.hitFraction>0){this.hitFraction=0;this.hitX=this.sx;this.hitY=this.sy;this.hitZ=this.sz;}
   return;
  }
  if(this.enter>=0&&this.enter<=1&&this.enter<this.hitFraction){this.hitFraction=this.enter;this.hitX=this.nx;this.hitY=this.ny;this.hitZ=this.nz;}
 }

 /** 一个点从 start 走到 start+d，和第 t 个三角形比（两面都算） */
 private rayTriangle(o:number,x:number,y:number,z:number,dx:number,dy:number,dz:number):void {
  const T=this.tris;
  const e1x=T[o+3]-T[o],e1y=T[o+4]-T[o+1],e1z=T[o+5]-T[o+2],e2x=T[o+6]-T[o],e2y=T[o+7]-T[o+1],e2z=T[o+8]-T[o+2];
  const px=dy*e2z-dz*e2y,py=dz*e2x-dx*e2z,pz=dx*e2y-dy*e2x,det=e1x*px+e1y*py+e1z*pz;
  if(det>-1e-12&&det<1e-12)return;
  const inv=1/det,tx=x-T[o],ty=y-T[o+1],tz=z-T[o+2],u=(tx*px+ty*py+tz*pz)*inv;
  if(u<0||u>1)return;
  const qx=ty*e1z-tz*e1y,qy=tz*e1x-tx*e1z,qz=tx*e1y-ty*e1x,v=(dx*qx+dy*qy+dz*qz)*inv;
  if(v<0||u+v>1)return;
  const t=(e2x*qx+e2y*qy+e2z*qz)*inv;
  if(t<0||t>=this.hitFraction)return;
  let nx=e1y*e2z-e1z*e2y,ny=e1z*e2x-e1x*e2z,nz=e1x*e2y-e1y*e2x;const length=Math.hypot(nx,ny,nz)||1;
  if(nx*dx+ny*dy+nz*dz>0){nx=-nx;ny=-ny;nz=-nz;}
  this.hitFraction=t;this.hitX=nx/length;this.hitY=ny/length;this.hitZ=nz/length;
 }

 /** body=false 是一个点，true 是站着的身体，'crouch' 是蹲着的身体。start / end 是盒子的中心 */
 trace(start:Vec,end:Vec,body:boolean|'crouch'=false):Trace {
  return this.sweep(start,end,body?HALF_WIDTH:0,body==='crouch'?BODY_CROUCH_HALF_HEIGHT:body?BODY_HALF_HEIGHT:0);
 }
 /** 一个半宽 hx、半高 hy 的盒子从 start 扫到 end（都是 0 就是一个点） */
 private sweep(start:Vec,end:Vec,hx:number,hy:number):Trace {
  const body=hx>0||hy>0;
  const sx=start.x,sy=start.y,sz=start.z,dx=end.x-sx,dy=end.y-sy,dz=end.z-sz;
  // 树上每个包围盒按身体的大小放大一圈，再看「中心点走的这条线」穿不穿过它：比拿整段路程的包围盒去比要准得多，
  // 一条 500 米长的视线只会碰到沿途的几个盒子，不会把整张图的三角形都查一遍
  const px=hx+SKIN,py=hy+SKIN,pz=hx+SKIN;
  const ix=dx!==0?1/dx:0,iy=dy!==0?1/dy:0,iz=dz!==0?1/dz:0;
  this.hitFraction=1;this.hitX=this.hitY=this.hitZ=0;this.hitSolid=false;
  this.mx=dx;this.my=dy;this.mz=dz;this.hx=hx;this.hy=hy;this.hz=hx;
  // 整段路程扫过的范围：叶子里的三角形先拿自己的包围盒和它比一下，不沾边的直接跳过
  const qMinX=(dx<0?sx+dx:sx)-px,qMaxX=(dx>0?sx+dx:sx)+px,qMinY=(dy<0?sy+dy:sy)-py,qMaxY=(dy>0?sy+dy:sy)+py,qMinZ=(dz<0?sz+dz:sz)-pz,qMaxZ=(dz>0?sz+dz:sz)+pz;
  const nodes=this.nodes,stack=TRACE_STACK,times=TRACE_TIMES,B=this.triBounds;let top=0;
  /** 中心点走的线什么时候进这个（放大过的）包围盒；进不去返回 -1 */
  const entry=(node:BvhNode):number=>{
   let t0=0,t1=this.hitFraction;
   if(dx!==0){let a=(node.minX-px-sx)*ix,b=(node.maxX+px-sx)*ix;if(a>b){const c=a;a=b;b=c;}if(a>t0)t0=a;if(b<t1)t1=b;if(t0>t1)return -1;}else if(sx<node.minX-px||sx>node.maxX+px)return -1;
   if(dy!==0){let a=(node.minY-py-sy)*iy,b=(node.maxY+py-sy)*iy;if(a>b){const c=a;a=b;b=c;}if(a>t0)t0=a;if(b<t1)t1=b;if(t0>t1)return -1;}else if(sy<node.minY-py||sy>node.maxY+py)return -1;
   if(dz!==0){let a=(node.minZ-pz-sz)*iz,b=(node.maxZ+pz-sz)*iz;if(a>b){const c=a;a=b;b=c;}if(a>t0)t0=a;if(b<t1)t1=b;if(t0>t1)return -1;}else if(sz<node.minZ-pz||sz>node.maxZ+pz)return -1;
   return t0;
  };
  if(nodes.length&&entry(nodes[0])>=0){stack[top]=0;times[top++]=0;}
  while(top>0){
   const at=times[--top],node=nodes[stack[top]];
   if(at>this.hitFraction)continue;   // 排队的时候还可能碰到，现在已经有更近的了
   if(node.left>=0){
    // 两个孩子：先看近的那个（后放进去的先拿出来），近的碰到了，远的多半就不用看了
    const a=entry(nodes[node.left]),b=entry(nodes[node.right]);
    if(a>=0&&b>=0){if(a<=b){stack[top]=node.right;times[top++]=b;stack[top]=node.left;times[top++]=a;}else{stack[top]=node.left;times[top++]=a;stack[top]=node.right;times[top++]=b;}}
    else if(a>=0){stack[top]=node.left;times[top++]=a;}
    else if(b>=0){stack[top]=node.right;times[top++]=b;}
    continue;
   }
   for(let i=node.start,last=node.start+node.count;i<last;i++){
    if(!body){this.rayTriangle(i*9,sx,sy,sz,dx,dy,dz);continue;}
    const q=i*6;
    if(B[q]>qMaxX||B[q+3]<qMinX||B[q+1]>qMaxY||B[q+4]<qMinY||B[q+2]>qMaxZ||B[q+5]<qMinZ)continue;
    this.sweepTriangle(i*9,sx,sy,sz);
   }
  }
  return {fraction:this.hitFraction,normal:{x:this.hitX,y:this.hitY,z:this.hitZ},startSolid:this.hitSolid};
 }
 /** 身体的盒子放在这儿（中心点）会不会卡在三角形里 */
 private solid(center:Vec,crouched:boolean):boolean {return this.trace(center,center,crouched?'crouch':true).startSolid;}

 // ── 下面的落地、走路、寻路都建在上面的 trace 上 ──

 ray(x:number,y:number,z:number,dx:number,dy:number,dz:number):number {const t=this.trace({x,y,z},{x:x+dx*512,y:y+dy*512,z:z+dz*512});return t.fraction<1?t.fraction*512:Infinity;}
 ground(x:number,z:number,below=this.bounds.max.y,crouched=false):number|null {
  const half=crouched?BODY_CROUCH_HALF_HEIGHT:BODY_HALF_HEIGHT;
  const bottom=this.bounds.min.y,t=this.trace({x,y:below+half+EPS,z},{x,y:bottom-1+half+EPS,z},crouched?'crouch':true);
  return t.fraction<1&&!t.startSolid&&t.normal.y>.65?below+(bottom-1-below)*t.fraction+EPS:null;
 }
 blocked(x:number,z:number,y?:number,crouched=false):boolean {
  const floor=y??this.nearest(x,z)?.y??this.ground(x,z,undefined,crouched);
  if(floor==null)return true;
  return this.solid({x,y:floor+(crouched?BODY_CROUCH_HALF_HEIGHT:BODY_HALF_HEIGHT)+EPS+SKIN,z},crouched);
 }
 needsCrouch(x:number,z:number,y:number):boolean {return this.blocked(x,z,y)&&!this.blocked(x,z,y,true);}
 private slide(start:Vec,dx:number,dz:number,crouched=false):Vec {
  let p={...start},delta={x:dx,y:0,z:dz};
  for(let i=0;i<3;i++){
   const length=Math.hypot(delta.x,delta.z);if(length<1e-7)break;
   const hit=this.trace(p,{x:p.x+delta.x,y:p.y,z:p.z+delta.z},crouched?'crouch':true);
   const f=hit.fraction===1?1:Math.max(0,hit.fraction-EPS/length);p={x:p.x+delta.x*f,y:p.y,z:p.z+delta.z*f};
   if(hit.fraction===1)break;
   const remaining=1-f,dot=delta.x*hit.normal.x+delta.z*hit.normal.z;
   delta={x:(delta.x-dot*hit.normal.x)*remaining,y:0,z:(delta.z-dot*hit.normal.z)*remaining};
  }return p;
 }
 move(x:number,z:number,dx:number,dz:number,y?:number,crouched=false):Vec {
  const half=crouched?BODY_CROUCH_HALF_HEIGHT:BODY_HALF_HEIGHT,body=crouched?'crouch':true;
  const feet=y??this.nearest(x,z)?.y??this.ground(x,z,undefined,crouched)??0;let p={x,y:feet+half+EPS,z};
  const steps=Math.max(1,Math.ceil(Math.hypot(dx,dz)/.2));
  for(let i=0;i<steps;i++){
   const surface=this.ground(p.x,p.z,p.y-half+.04,crouched),grounded=surface!=null&&Math.abs(p.y-half-EPS-surface)<.003;
   const sx=dx/steps,sz=dz/steps,plain=this.slide(p,sx,sz,crouched),travel=Math.hypot(plain.x-p.x,plain.z-p.z);
   let next=plain;
   if(grounded&&travel<Math.hypot(sx,sz)-.0001){
    const up={x:p.x,y:p.y+STEP,z:p.z};
    if(this.trace(p,up,body).fraction===1){const across=this.slide(up,sx,sz,crouched),down={...across,y:p.y-.04},hit=this.trace(across,down,body);
     if(hit.fraction<1&&hit.normal.y>.65&&Math.hypot(across.x-p.x,across.z-p.z)>travel+.0001)next={x:across.x,y:across.y+(down.y-across.y)*hit.fraction+EPS,z:across.z};
    }
   }
   // 小的落差跟着走下去；大的落差交给重力
   const down={...next,y:next.y-STEP-.04},ground=this.trace(next,down,body);
   if(grounded&&ground.fraction<1&&ground.normal.y>.65)next.y=next.y+(down.y-next.y)*ground.fraction+EPS;
   p=next;
  }
  return {x:p.x,y:p.y-half-EPS,z:p.z};
 }
 vertical(x:number,z:number,from:number,to:number,crouched=false):number {
  const half=crouched?BODY_CROUCH_HALF_HEIGHT:BODY_HALF_HEIGHT;
  const a={x,y:from+half+EPS,z},b={x,y:to+half+EPS,z},hit=this.trace(a,b,crouched?'crouch':true);
  return hit.fraction<1?from+(to-from)*hit.fraction+(to<from?EPS:-EPS):to;
 }
 nearest(x:number,z:number,y?:number):Vec|undefined {return this.navigation.points[this.nearestIndex(x,z,y)];}
 private nearestIndex(x:number,z:number,y?:number):number {let best=-1,distance=Infinity;this.navigation.points.forEach((p,i)=>{const d=(p.x-x)**2+(p.z-z)**2+(y==null?0:(p.y-y)**2*4);if(d<distance){best=i;distance=d;}});return best;}
 private connector(x:number,z:number,y:number|undefined,from:boolean):number {
  const candidates=this.navigation.points.map((p,i)=>({i,d:(p.x-x)**2+(p.z-z)**2+(y==null?0:(p.y-y)**2*4)})).sort((a,b)=>a.d-b.d).slice(0,12);
  for(const {i} of candidates){const p=this.navigation.points[i];if(from?this.segment(x,z,p.x,p.z,y,p.y):this.segment(p.x,p.z,x,z,p.y,y))return i;}
  return candidates[0]?.i??-1;
 }
 /** 精确的「能不能直线走过去」：真的一步步走一遍。慢，只在离线生成寻路点时用 */
 segmentExact(x:number,z:number,tx:number,tz:number,y?:number,ty?:number):boolean {
  const p=this.move(x,z,tx-x,tz-z,y);
  return Math.hypot(p.x-tx,p.z-tz)<.04&&(ty==null||Math.abs(p.y-ty)<.08);
 }
 /**
  * 「能不能直线走过去」的快办法，机器人每一步都要问好多次（抄近路、探前面有没有东西）：
  *  1. 沿线每 0.4 米看一下脚下：要有地，相邻两处的高差不能超过一个台阶；
  *  2. 把身体抬高一个台阶（台阶、矮坎本来就迈得过去），整条线扫一遍，中间不能碰到东西。
  * 一共十来次查询；一步步走一遍要一百多次。实测 10 个机器人时服务器每步从 5.8 毫秒降到 2 毫秒以内。
  * 它偏保守：要靠贴墙滑过去才到得了的不算能走（精确的那个也不算），所以只会少抄几条近路，不会让机器人往墙上撞。
  */
 segment(x:number,z:number,tx:number,tz:number,y?:number,ty?:number):boolean {
  const feet=y??this.nearest(x,z)?.y??this.ground(x,z)??0,dx=tx-x,dz=tz-z,length=Math.hypot(dx,dz);
  if(length<1e-6)return ty==null||Math.abs(feet-ty)<.08;
  const samples=Math.max(1,Math.ceil(length/.4));let floor=feet;
  for(let i=1;i<=samples;i++){
   const f=i/samples,g=this.ground(x+dx*f,z+dz*f,floor+STEP+.04);
   if(g===null||floor-g>STEP+.04)return false;
   floor=g;
  }
  if(ty!=null&&Math.abs(floor-ty)>=.08)return false;
  const hy=BODY_HALF_HEIGHT-STEP/2,lift=BODY_HALF_HEIGHT+STEP/2+EPS;
  const hit=this.sweep({x,y:feet+lift,z},{x:tx,y:floor+lift,z:tz},HALF_WIDTH,hy);
  return hit.fraction===1&&!hit.startSolid;
 }
 path(x:number,z:number,tx:number,tz:number,y?:number,ty?:number):Vec[]{
  const start=this.connector(x,z,y,true),end=this.connector(tx,tz,ty,false);if(start<0||end<0)return [];
  const parent=new Int32Array(this.navigation.points.length).fill(-1),queue=[start];parent[start]=start;
  for(let i=0;i<queue.length&&parent[end]<0;i++)for(const n of this.navigation.edges[queue[i]])if(parent[n]<0){parent[n]=queue[i];queue.push(n);}
  if(parent[end]<0)return [];
  const result:Vec[]=[];for(let i=end;i!==start;i=parent[i])result.push(this.navigation.points[i]);result.push(this.navigation.points[start]);return result.reverse();
 }
 /**
  * 离线生成寻路用的格点（tools/maps/build-nav.ts 调它，结果存成 navigation.json）：每隔 spacing 一个点，从下往上找能站人的地面，
  * 相邻两个点之间真的走得过去才连线。最后只留从出生点走得到的那些点——屋顶、墙头、墙外面的地面也「能站人」，但人到不了，机器人不该往那儿走。
  * offset：格点相对格线偏多少格。0.5 时格点关于地图中心对称（对称的地图用它，两队的路线才一样长）；老地图用的是 0.25。
  */
 buildNavigation(spacing=32*MAP_UNIT,offset=.25):MapNavigation {
  const points:Vec[]=[],cells=new Map<string,number[]>(),edges:number[][]=[];
  const minX=Math.ceil(this.bounds.min.x/spacing),maxX=Math.floor(this.bounds.max.x/spacing),minZ=Math.ceil(this.bounds.min.z/spacing),maxZ=Math.floor(this.bounds.max.z/spacing);
  for(let iz=minZ;iz<=maxZ;iz++)for(let ix=minX;ix<=maxX;ix++){
   const x=(ix+offset)*spacing,z=(iz+offset)*spacing,levels:number[]=[];
   let previous=-Infinity;
   for(let y=this.bounds.min.y;y<this.bounds.max.y;y+=.35){
    if(this.solid({x,y:y+BODY_HALF_HEIGHT+EPS,z},false))continue;
    const hit=this.trace({x,y:y+BODY_HALF_HEIGHT+EPS,z},{x,y:y+BODY_HALF_HEIGHT-1,z},true);
    if(hit.fraction===1||hit.startSolid||hit.normal.y<.65)continue;
    const floor=y-(1+EPS)*hit.fraction+EPS;if(Math.abs(floor-previous)<.15)continue;
    previous=floor;levels.push(points.length);points.push({x,y:floor,z});edges.push([]);
   }
   if(levels.length)cells.set(`${ix},${iz}`,levels);
  }
  for(const [key,ids] of cells){const [ix,iz]=key.split(',').map(Number);for(const [dx,dz] of [[1,0],[0,1]]){
   const others=cells.get(`${ix+dx},${iz+dz}`)??[];
   for(const i of ids)for(const j of others){const a=points[i],b=points[j];if(Math.abs(a.y-b.y)>STEP+.15)continue;
    if(this.segmentExact(a.x,a.z,b.x,b.z,a.y,b.y)&&this.segmentExact(b.x,b.z,a.x,a.z,b.y,a.y)){edges[i].push(j);edges[j].push(i);}
   }
  }}
  // 只留从出生点走得到的
  const reached=new Uint8Array(points.length),queue:number[]=[];
  for(const spawn of [...this.spawns.blue,...this.spawns.red]){
   let best=-1,distance=Infinity;points.forEach((p,i)=>{const d=(p.x-spawn.x)**2+(p.z-spawn.z)**2+(p.y-spawn.y)**2*4;if(d<distance){best=i;distance=d;}});
   if(best>=0&&!reached[best]){reached[best]=1;queue.push(best);}
  }
  for(let i=0;i<queue.length;i++)for(const n of edges[queue[i]])if(!reached[n]){reached[n]=1;queue.push(n);}
  const renumber=new Int32Array(points.length).fill(-1),kept:Vec[]=[];
  points.forEach((p,i)=>{if(reached[i]){renumber[i]=kept.length;kept.push({x:+p.x.toFixed(4),y:+p.y.toFixed(4),z:+p.z.toFixed(4)});}});
  this.navigation={points:kept,edges:kept.map(()=>[])};
  points.forEach((_,i)=>{if(reached[i])this.navigation.edges[renumber[i]]=edges[i].filter(n=>reached[n]).map(n=>renumber[n]);});
  return this.navigation;
 }
}
const TRACE_STACK=new Int32Array(128),TRACE_TIMES=new Float64Array(128);
