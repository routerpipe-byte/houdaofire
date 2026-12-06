import test from 'node:test';
import assert from 'node:assert/strict';
import {advanceGait,createGait} from '../src/render/locomotion';

// 真人的走法和机器人不一样：全速 5.6～6.35 米每秒，A / D 一秒换好几次方向。联机以后别人看得见，人物的腿要跟得上。
const HZ=60;

test('左右横走来回换向：胯不跟着甩，同一套步子倒着走',()=>{
 const gait=createGait(0,0),speed=5.6;
 // 往一边横走半秒
 for(let i=0;i<30;i++)advanceGait(gait,speed/HZ,0,0,1/HZ,true);
 const side=Math.sign(gait.heading),facing=gait.heading,wasBackward=gait.backward;
 assert.ok(Math.abs(facing)>.9,'胯转向了走的那一边');
 // 换向四次，每次半秒；中间经过一小段减速
 let widest=0;
 for(let turn=1;turn<=4;turn++){
  const direction=turn%2?-1:1;
  for(let i=0;i<30;i++){
   const ramp=Math.min(1,(i+1)/10); // 换向时速度先掉下来再起来
   advanceGait(gait,direction*speed*ramp/HZ,0,0,1/HZ,true);
   widest=Math.max(widest,Math.abs(gait.heading-facing));
  }
  assert.equal(Math.sign(gait.heading),side,`第 ${turn} 次换向后胯还朝着原来那一边`);
  assert.equal(gait.backward,turn%2?!wasBackward:wasBackward,`第 ${turn} 次换向后步子的方向反过来`);
 }
 assert.ok(widest<.5,`换向过程中胯的朝向变化不大（${widest.toFixed(2)} 弧度；改之前是来回甩 2.4 弧度）`);
});

test('从站着开始横走，和原来一样：步子正着走，胯转向走的那一边',()=>{
 const left=createGait(0,0);for(let i=0;i<60;i++)advanceGait(left,.02,Math.sin(i)*.001,0,1/HZ,true);
 assert.ok(left.heading<-.9);assert.equal(left.backward,false);
 const right=createGait(0,0);for(let i=0;i<60;i++)advanceGait(right,-.02,Math.sin(i)*.001,0,1/HZ,true);
 assert.ok(right.heading>.9);assert.equal(right.backward,false);
});

test('步子跟得上真人的全速（6.35 米每秒），不再封顶在 5',()=>{
 const gait=createGait(0,0);for(let i=0;i<120;i++)advanceGait(gait,0,-6.35/HZ,0,1/HZ,true);
 assert.ok(Math.abs(gait.speed-6.35)<.05,`量到的速度 ${gait.speed.toFixed(2)}`);
 // 一秒走过的步态周期数 = 速度 / 步幅，和身体实际走的距离对得上
 const before=gait.phase;let cycles=0,last=before;
 for(let i=0;i<HZ;i++){advanceGait(gait,0,-6.35/HZ,0,1/HZ,true);cycles+=((gait.phase-last)%1+1)%1;last=gait.phase;}
 assert.ok(Math.abs(cycles-6.35/3.1)<.05,`一秒 ${cycles.toFixed(2)} 个周期`);
 // 瞬移那样的大位移仍然被挡住
 const jump=createGait(0,0);advanceGait(jump,0,-3,0,1/HZ,true);assert.ok(jump.speed<7.01);
});
