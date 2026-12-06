import {readFileSync} from 'node:fs';
import {createCloisterGeometry,installCloisterGeometry} from '../src/game/cloister';
import type {MapNavigation,MeshCollision,MeshMapMeta} from '../src/game/meshCollision';

let installed:MeshCollision|undefined;
/** 把回廊（唯一带地图文件的图）装进 MAPS，给拿它当场地的测试用；装过了就返回同一份碰撞 */
export function installCloister():MeshCollision{
 if(installed)return installed;
 const file=(name:string)=>readFileSync('public/assets/maps/cloister/'+name);
 const bin=file('fw-collision.bin');
 installed=createCloisterGeometry(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer,JSON.parse(file('fw-map.json').toString('utf8')) as MeshMapMeta,JSON.parse(file('navigation.json').toString('utf8')) as MapNavigation);
 installCloisterGeometry(installed);
 return installed;
}
