import * as THREE from 'three';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * 三角网格地图（回廊）的画面。文件由 tools/maps/cloister.py 生成：
 *   fw-map.glb       模型，按材质合并；第一套贴图坐标是贴图的，第二套是光照图的
 *   fw-lightmap.png  烘焙好的光照（存的是「亮度 ÷ 清单里的 lightmapGain」）
 *   fw-map.json      雾、环境光这些设置
 * 光照是烘焙好的，不吃场景里的灯，所以用不打光的材质，贴图 × 光照图。
 */
interface MeshMapManifest {format:string;lightmap:string|null;renderTriangles:number;settings?:{fogColor?:number[];ambient?:number[];/** 天空的颜色（sRGB），露天的图用 */sky?:number[];/** 光照图里存的是「亮度 ÷ 这个数」。不写就是存的一半亮度 */lightmapGain?:number}}

export function createMeshWorld(mapId:string,sourceName:string):THREE.Group {
 const root=new THREE.Group();
 root.name=`Houdao / ${sourceName}`;
 root.userData.mapId=mapId;
 root.userData.bakedLighting=true;
 root.userData.assetsReady=load(root,mapId,sourceName);
 return root;
}

async function load(root:THREE.Group,mapId:string,sourceName:string):Promise<void> {
 const base=`${import.meta.env.BASE_URL}assets/maps/${mapId}/`;
 const response=await fetch(base+'fw-map.json');
 if(!response.ok)throw new Error(`${sourceName} 的清单下载失败：HTTP ${response.status}`);
 const manifest=await response.json() as MeshMapManifest;
 if(manifest.format!=='firewill-mesh-v1')throw new Error(`${sourceName} 的地图格式不认识`);
 const [gltf,lightmap]=await Promise.all([
  new GLTFLoader().loadAsync(base+'fw-map.glb'),
  manifest.lightmap?new THREE.TextureLoader().loadAsync(base+manifest.lightmap):Promise.resolve(null),
 ]);
 if(lightmap){
  lightmap.name=`${sourceName} / baked lightmap`;
  lightmap.flipY=false;lightmap.channel=1;
  // 光照图是在显示用的颜色空间里直接「贴图 × 光照」烘出来的；这里标成 sRGB，算出来的结果才对得上
  lightmap.colorSpace=THREE.SRGBColorSpace;
  lightmap.minFilter=THREE.LinearFilter;lightmap.magFilter=THREE.LinearFilter;lightmap.generateMipmaps=false;
 }
 // 清单里没写倍数时按「存的是一半的亮度」算（×2 还原），因为是在 sRGB 里标的，2 倍要写成 2 的 2.2 次方
 const gain=manifest.settings?.lightmapGain??Math.pow(2,2.2);
 gltf.scene.traverse(object=>{
  if(!(object instanceof THREE.Mesh))return;
  const source=object.material as THREE.MeshStandardMaterial,extras=(source.userData??{}) as {lightmapped?:boolean;additive?:boolean;shader?:string};
  if(source.map){source.map.anisotropy=4;source.map.colorSpace=THREE.SRGBColorSpace;}
  // 自发光的东西（灯）不乘光照图，本来多亮就多亮
  const lit=!!lightmap&&extras.lightmapped===true&&!/illumin/i.test(extras.shader??'')&&!extras.additive;
  const material=new THREE.MeshBasicMaterial({
   name:`${sourceName} / ${source.name}`,
   map:source.map,color:source.color,
   lightMap:lit?lightmap:null,
   // 还原亮度，再补上不打光材质自己除掉的 π
   lightMapIntensity:Math.PI*gain,
   toneMapped:false,fog:false,
   transparent:source.transparent,opacity:source.opacity,alphaTest:source.alphaTest,side:source.side,
   depthWrite:!source.transparent,
   blending:extras.additive?THREE.AdditiveBlending:THREE.NormalBlending,
  });
  object.material=material;source.dispose();
  object.castShadow=false;object.receiveShadow=false;
  object.name=`${sourceName} / ${source.name}`;
 });
 root.add(gltf.scene);
 root.userData.triangles=manifest.renderTriangles;
 // 室内图没有天空：用雾的颜色压暗一点当背景，万一从缝里看出去不至于是亮蓝色
 const fog=manifest.settings?.fogColor,sky=manifest.settings?.sky;
 root.userData.sky=sky?new THREE.Color().setRGB(sky[0],sky[1],sky[2],THREE.SRGBColorSpace):new THREE.Color(fog?fog[0]*.22:.1,fog?fog[1]*.22:.1,fog?fog[2]*.22:.1);
 root.userData.assetsLoaded=true;
}
