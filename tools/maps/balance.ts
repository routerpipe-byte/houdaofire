/**
 * 量回廊这张图两队的胜负是不是五五开：机器人 5 对 5 打团队死斗，换若干个随机种子各打一段时间，把两队的击杀数加起来比。
 * 地图本身是严格对称的（tests/cloister.test.ts 核对），这里量的是「机器人实际打出来」的结果，给人看个大概；
 * 机器人的打法两队并不完全一样（巡逻的方向相反），所以不会正好 50:50。
 *
 *   npx tsx tools/maps/balance.ts [几个种子，默认 12] [每个种子打多少秒，默认 120]
 */
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {createCloisterGeometry,installCloisterGeometry} from '../../src/game/cloister';
import type {MapNavigation,MeshMapMeta} from '../../src/game/meshCollision';
import {setActiveMap} from '../../src/game/map';
import {Simulation} from '../../src/game/simulation';
import {EMPTY_INPUT} from '../../src/game/types';

const seeds=Number(process.argv[2])||12,seconds=Number(process.argv[3])||120;
const file=(name:string)=>readFileSync(path.join('public','assets','maps','cloister',name));
const bin=file('fw-collision.bin');
installCloisterGeometry(createCloisterGeometry(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength) as ArrayBuffer,JSON.parse(file('fw-map.json').toString('utf8')) as MeshMapMeta,JSON.parse(file('navigation.json').toString('utf8')) as MapNavigation));
setActiveMap('cloister');
let blue=0,red=0,blueWins=0,redWins=0,first=0;
for(let seed=1;seed<=seeds;seed++){
 const sim=new Simulation(seed*7919);sim.setBotCounts(4,5);sim.selectMode('deathmatch');sim.start();
 let firstKill=0;
 for(let frame=0;frame<seconds*60;frame++){
  sim.update(1/60,EMPTY_INPUT,true);
  if(!firstKill&&sim.events.some(event=>event.type==='kill'))firstKill=sim.state.time;
  sim.events=[];
 }
 const s=sim.state;blue+=s.blueScore;red+=s.redScore;first+=firstKill;
 if(s.blueScore>s.redScore)blueWins++;else if(s.redScore>s.blueScore)redWins++;
 console.log('seed',seed,'blue',s.blueScore,'red',s.redScore,'first kill at',firstKill.toFixed(1)+'s');
}
const total=blue+red;
console.log(`total: blue ${blue} (${(blue/total*100).toFixed(1)}%)  red ${red} (${(red/total*100).toFixed(1)}%)  | games won: blue ${blueWins}, red ${redWins}, tied ${seeds-blueWins-redWins} | one kill every ${(seeds*seconds/total).toFixed(1)}s | first kill after ${(first/seeds).toFixed(1)}s on average`);
