import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT} from '../src/game/types';
import {setActiveMap} from '../src/game/map';
import {FirstPersonMotion} from '../src/render/firstPersonMotion';

// 「在不在走」（actor.moving）不能跟着一步的长短变。
// 主循环把一帧切成不超过 1/60 秒的小步：一帧是 16.9 毫秒时，就是一个 16.67 毫秒的步加一个 0.2 毫秒的步。
// 以前按「这一步走了不到 1 毫米」判断没在走，那个 0.2 毫秒的小步永远走不到 1 毫米——单机版 60 帧的屏幕上大约一半的帧
// 显示成「没在走」，手的摆动被清零重来，实际只有设计值的三分之一（联机版没有这个毛病，两边手感差很多，2026-11-26 用户反馈）。
test('按住前进时，不管这一帧被切成多短的小步，都算在走；松开以后不算',()=>{
 setActiveMap('snow');const sim=new Simulation(7);sim.start();
 const player=sim.state.player,forward={...EMPTY_INPUT,moveZ:1};
 for(let i=0;i<20;i++)sim.update(1/60,forward);                       // 先跑起来
 assert.equal(player.moving,true);
 let flips=0,checked=0;
 for(let i=0;i<60;i++){
  sim.update(1/60,forward);if(!player.moving)break;                    // 撞到墙就不比了
  sim.update(i%2?.0002:.00003,forward);checked++;if(!player.moving)flips++;     // 一帧里多出来的那个极短的小步
 }
 assert.ok(checked>=20,'至少比了 20 帧（只比了 '+checked+' 帧）');
 assert.equal(flips,0,'极短的小步不能把「在走」变成「没在走」');
 for(let i=0;i<120;i++)sim.update(1/60,EMPTY_INPUT);
 assert.equal(player.moving,false,'松开以后停下来就不算在走');
});

test('手的摆动：同样的跑速，画面每帧取一次样（单机）和每帧多一个极短小步（原来会被清零）得到同样的摆动速度',()=>{
 const run=(extraStep:boolean):number=>{
  const motion=new FirstPersonMotion();let z=0,time=0;
  const frame=()=>({x:0,y:1.65,z,yaw:0,pitch:0,speed:5.6,moving:true,weapon:'rifle' as const,actorId:0,spawnTime:0,time});
  motion.update(frame(),0);
  for(let i=0;i<240;i++){const dt=1/60+(extraStep?.0002:0);z-=5.6*dt;time+=dt;motion.update(frame(),dt);}
  return motion.diagnostics().speed;
 };
 assert.ok(Math.abs(run(false)-5.6)<.05);assert.ok(Math.abs(run(true)-5.6)<.05);
});
