import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,type PlayerInput} from '../src/game/types';
import {EDGE,HELD,addEdges,heldOf,makeCmd,cleanCmd,carryEdges,cmdInput,packActor,unpackActor,packSelf,unpackSelf,isCosmetic,type Edges} from '../server/protocol';

// 联网：多个真人，各有一份输入（服务器上的用法，见 server/room.ts）
const input=(patch:Partial<PlayerInput>):PlayerInput=>({...EMPTY_INPUT,inputSource:'mouse',...patch});
function room(){
 const sim=new Simulation(7);sim.netSlots=4;sim.fastSwitch=true;sim.start('deathmatch');sim.events=[];
 const a=sim.netJoin('甲')!,b=sim.netJoin('乙')!;
 const run=(seconds:number,inputs:Record<number,PlayerInput>={})=>{for(let i=0;i<Math.round(seconds*60);i++){sim.netInputs.clear();for(const [id,value] of Object.entries(inputs))sim.netInputs.set(Number(id),value);sim.update(1/60);}};
 run(.1);
 return {sim,a,b,run};
}

test('联网房间没有机器人：空位不在场、不复活，进来的人分到两队并出生',()=>{
 const {sim,a,b}=room(),s=sim.state;
 assert.equal(s.actors.length,4);assert.ok(s.actors.every(actor=>actor.player));
 assert.notEqual(a.team,b.team);assert.equal(a.health,100);assert.equal(b.health,100);
 const empty=s.actors.filter(actor=>actor!==a&&actor!==b);
 assert.ok(empty.every(actor=>actor.active===false&&actor.health===0));
 for(let i=0;i<300;i++)sim.update(1/60);
 assert.ok(empty.every(actor=>actor.health===0),'空位过了复活时间也不出生');
 assert.equal(sim.netJoin('丙')!.active,true);assert.ok(sim.netJoin('丁'));assert.equal(sim.netJoin('戊'),null,'满了');
});

test('每个真人只听自己的输入：一个往前走，另一个不动',()=>{
 const {a,b,run}=room(),a0={x:a.x,z:a.z},b0={x:b.x,z:b.z};
 run(1,{[a.id]:input({moveZ:1,sprint:true})});
 assert.ok(Math.hypot(a.x-a0.x,a.z-a0.z)>2,'甲走出去了');
 assert.ok(Math.hypot(b.x-b0.x,b.z-b0.z)<.05,'乙没动');
 const a1={x:a.x,z:a.z};
 run(1,{[b.id]:input({moveZ:1,sprint:true})});
 assert.ok(Math.hypot(b.x-b0.x,b.z-b0.z)>2,'乙走出去了');
 assert.ok(Math.hypot(a.x-a1.x,a.z-a1.z)<1.5,'甲松开键以后滑一小段就停（CS 的摩擦，全速时一米出头）');
});

test('换枪、上一把武器各记各的',()=>{
 const {sim,a,b,run}=room();
 run(.02,{[a.id]:input({slot:2})});run(1);
 assert.equal(a.weapon,'pistol');assert.equal(b.weapon,'rifle');
 run(.02,{[b.id]:input({slot:3})});run(1);
 assert.equal(b.weapon,'knife');assert.equal(a.weapon,'pistol');
 // Q：各自换回自己的上一把
 run(.02,{[a.id]:input({lastWeapon:true}),[b.id]:input({lastWeapon:true})});run(1);
 assert.equal(a.weapon,'rifle');assert.equal(b.weapon,'rifle');
 // 滚轮只是选中，不换；各人选中的各记各的
 run(.02,{[a.id]:input({cycle:1})});
 assert.ok(sim.netSelect(a.id));assert.equal(sim.netSelect(b.id),undefined);assert.equal(a.weapon,'rifle');
});

test('一个真人开枪打另一个：掉血、打死、三秒后复活，比分记在开枪的那一队',()=>{
 const {sim,a,b,run}=room(),s=sim.state;
 // 面对面站在甲的出生点附近的空地上
 Object.assign(b,{x:a.x,z:a.z,y:a.y,groundY:a.groundY});Object.assign(a,{x:a.x,z:a.z+3});
 a.yaw=Math.atan2(-(b.x-a.x),-(b.z-a.z));a.pitch=0;a.spawnProtectionUntil=0;b.spawnProtectionUntil=0;
 const face=()=>{a.yaw=Math.atan2(-(b.x-a.x),-(b.z-a.z));a.pitch=0;};
 let hurt=false,steps=0;
 while(b.health>0&&steps++<600){face();sim.netInputs.set(a.id,input({fire:true,fireHeld:true}));sim.update(1/60);if(b.health<100)hurt=true;}
 assert.ok(hurt);assert.equal(b.health,0);assert.equal(a.kills,1);assert.equal(b.deaths,1);
 assert.equal(a.team==='blue'?s.blueScore:s.redScore,1);
 assert.ok(sim.events.some(e=>e.type==='kill'&&e.actorId===a.id&&e.targetId===b.id));
 sim.netInputs.clear();for(let i=0;i<200;i++)sim.update(1/60);
 assert.equal(b.health,100,'复活了');
});

test('走了的人位置空出来，下一个人可以用',()=>{
 const {sim,a,run}=room();
 sim.netLeave(a.id);run(4);
 assert.equal(a.active,false);assert.equal(a.health,0);
 const again=sim.netJoin('新来的')!;run(.1);
 assert.equal(again.id,a.id);assert.equal(again.health,100);assert.equal(again.kills,0);
});

test('协议：输入拆成「一直按着」和「按一下」，再还原成同样的操作',()=>{
 const pressed=input({moveX:.5,moveZ:1,fire:true,fireHeld:true,crouch:true,sprint:true,jump:true,reload:true,slot:2,lastWeapon:true});
 const held=heldOf(pressed,true),edges=addEdges([0,0,0,0],pressed);
 assert.equal(held,HELD.fire|HELD.crouch|HELD.sprint|HELD.scoped);
 assert.deepEqual(edges,[EDGE.jump|EDGE.reload|EDGE.lastWeapon,2,0,0]);
 const cmd=makeCmd(9,1.5,-.2,pressed,true,edges);
 assert.deepEqual(cmd,[9,1.5,-.2,.5,1,held,EDGE.jump|EDGE.reload|EDGE.lastWeapon,2,0,0]);
 const back=cmdInput(cleanCmd(cmd)!);
 assert.ok(back.fire&&back.fireHeld&&back.crouch&&back.sprint&&back.jump&&back.reload&&back.lastWeapon&&back.aiming);
 assert.equal(back.slot,2);assert.ok(Math.hypot(back.moveX,back.moveZ)<=1+1e-9,'移动方向不超过 1');
 assert.deepEqual(addEdges([0,0,0,0],input({moveZ:1,fire:true,fireHeld:true})),[0,0,0,0],'只是按着不算「按一下」');
 assert.deepEqual(addEdges([0,0,0,0],input({fire:true})),[EDGE.fire,0,0,0],'点了一下又松开的那一枪不能丢');
 // 同一步里先后按的键攒在一起
 const both:Edges=[0,0,0,0];addEdges(both,input({jump:true}));addEdges(both,input({cycle:-1}));assert.deepEqual(both,[EDGE.jump,0,-1,0]);
 // 被跳过的操作里「按一下」的键并到下一条
 const next=makeCmd(10,0,0,input({}),false,[0,0,0,0]);carryEdges(cmd,next);assert.equal(next[6],EDGE.jump|EDGE.reload|EDGE.lastWeapon);assert.equal(next[7],2);
 // 乱来的数据不会让服务器出错
 assert.equal(cleanCmd('x'),null);assert.equal(cleanCmd([0,0,0,0,0,0,0,0,0,0]),null,'编号要大于 0');
 const junk=cmdInput(cleanCmd([3,'a',99,NaN,1e9,-1,4095,99,7,99])!);
 assert.equal(junk.moveX,0);assert.equal(junk.moveZ,1);assert.equal(junk.slot,undefined);assert.equal(junk.switchWeapon,null);
});

test('协议：角色状态打包再解开，画面要用的量都还在',()=>{
 const {sim,a,b}=room(),s=sim.state;
 s.time=2;Object.assign(a,{crouched:true,moving:true,weapon:'pistol',shotTime:1.25,kills:3,deaths:2,health:64});a.guns.pistol.reloadLeft=1.4;
 const copy=structuredClone(b);unpackActor(packActor(a,s.time,false),copy,s.time);
 for(const key of ['crouched','moving','weapon','shotTime','kills','deaths','health'] as const)assert.equal(copy[key],a[key],key);
 assert.equal(copy.guns.pistol.reloadLeft,1.4,'别人换弹换到哪了');
 // 画面比快照晚：快照里的开枪时刻比画面时间还新时，最晚只算到现在，后坐不会超过满幅
 unpackActor(packActor(a,s.time,false),copy,1.2);assert.equal(copy.shotTime,1.2);
 a.armor=50;a.guns.pistol.ammo=7;const self=structuredClone(b);unpackSelf(packSelf(a,undefined),self);
 assert.equal(self.armor,50);assert.equal(self.guns.pistol.ammo,7);assert.deepEqual(self.inventory,a.inventory);
 assert.equal(isCosmetic({type:'shot'}),true);assert.equal(isCosmetic({type:'kill'}),false);assert.equal(isCosmetic({type:'respawn'}),false);
});
