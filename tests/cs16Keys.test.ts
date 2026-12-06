import test from 'node:test';
import assert from 'node:assert/strict';
import {Simulation} from '../src/game/simulation';
import {EMPTY_INPUT,type PlayerInput} from '../src/game/types';

// 键盘鼠标的操作照 CS 1.6：1 主武器、2 手枪、3 匕首、4 手雷、5 C4；滚轮挨个换；Q 上一把；G 丢枪；
// 按数字键、滚轮只是在武器栏里选中，点左键才换（hud_fastswitch 0）；手雷按住左键拉环、松开才扔；
// 枪是走过去自动捡（栏位空着才捡），C4 是拿在手里按住左键安放，E 只管拆弹和人质。
const desk:PlayerInput={...EMPTY_INPUT,inputSource:'mouse'};
function setup(mode:'deathmatch'|'demolition'='deathmatch'){
 const sim=new Simulation(42);sim.start(mode);const s=sim.state,p=s.player;
 for(const other of s.actors)if(other!==p){other.player=true;other.hasBomb=false;} // 关掉机器人，免得测试中途被打死
 s.pickups=[];
 // 第一帧带上按键，后面的帧不带
 const step=(input:Partial<PlayerInput>={},frames=1,hold=false)=>{for(let i=0;i<frames;i++){p.health=100;sim.update(1/60,{...desk,...(i===0||hold?input:{})});}};
 // 选中以后点一下左键确认，再松开
 const pick=(input:Partial<PlayerInput>)=>{step(input);step({fire:true});step();};
 return {sim,s,p,step,pick};
}
const held=(p:{item?:string;weapon:string})=>p.item??p.weapon;

test('number keys and the wheel only highlight a weapon; primary fire confirms without firing, Q switches at once',()=>{
 const {sim,s,p,step,pick}=setup();
 assert.deepEqual(p.inventory,['rifle','pistol','knife']);assert.equal(p.grenades,1);
 step({slot:2});assert.equal(held(p),'rifle');assert.deepEqual(s.weaponSelect,{slot:2,choice:'pistol'});
 const rifle=p.guns.rifle.ammo,pistol=p.guns.pistol.ammo;
 step({fire:true,fireHeld:true},120,true);
 assert.equal(held(p),'pistol');assert.equal(s.weaponSelect,undefined);
 assert.equal(p.guns.rifle.ammo,rifle);assert.equal(p.guns.pistol.ammo,pistol); // 确认的那一下不开枪，按住也要先松开
 step();step({fire:true});assert.equal(p.guns.pistol.ammo,pistol-1);step();
 pick({slot:3});assert.equal(held(p),'knife');
 step({lastWeapon:true});assert.equal(held(p),'pistol');
 step({lastWeapon:true});assert.equal(held(p),'knife');
 pick({slot:1});assert.equal(held(p),'rifle');
 step({slot:5});assert.equal(s.weaponSelect,undefined); // 身上没有 C4，按 5 没反应
 step({slot:6});assert.equal(s.weaponSelect,undefined);
 // 滚轮从手里拿的那件往后选，再滚接着往后；往回滚退一件
 const choice=()=>sim.state.weaponSelect?.choice;
 for(const expected of ['pistol','knife','grenade','rifle']){step({cycle:1});assert.equal(choice(),expected);assert.equal(held(p),'rifle');}
 for(const expected of ['grenade','knife']){step({cycle:-1});assert.equal(choice(),expected);}
 step({fire:true});step();assert.equal(held(p),'knife');
 // 正选着的时候按 Q：不选了，直接换回上一把
 step({slot:2});step({lastWeapon:true});assert.equal(s.weaponSelect,undefined);assert.equal(held(p),'rifle');
});

test('switching away cancels a reload without adding ammunition',()=>{
 const {p,step,pick}=setup();
 p.guns.rifle.ammo=5;step({reload:true});assert.ok(p.guns.rifle.reloadLeft>0);
 pick({slot:2});assert.equal(held(p),'pistol');assert.equal(p.guns.rifle.reloadLeft,0);
 step({},240);assert.equal(p.guns.rifle.ammo,5);
});

test('the grenade is held in slot 4, primed by holding primary fire, thrown on release, and the best gun comes back afterwards',()=>{
 const {s,p,step,pick}=setup();
 pick({slot:4});assert.equal(p.item,'grenade');
 const ammo=p.guns.rifle.ammo;
 step({fire:true});step();assert.equal(s.grenades.length,0);assert.equal(p.grenades,1); // 刚拿出来还拉不了环
 step({},30);
 step({fire:true,fireHeld:true},40,true);assert.equal(p.itemPrimed,true);assert.equal(s.grenades.length,0); // 按住不放，雷还在手里
 step();
 assert.equal(s.grenades.length,1);assert.equal(p.grenades,0);assert.equal(p.item,undefined);assert.equal(p.weapon,'rifle');
 assert.equal(p.guns.rifle.ammo,ammo); // 拿着手雷按左键不会开枪
 step({slot:4});assert.equal(s.weaponSelect,undefined); // 没有手雷了
});

test('switching away from a primed grenade keeps it',()=>{
 const {s,p,step}=setup();
 step({slot:4});step({fire:true});step({},30);
 step({fire:true,fireHeld:true},10,true);assert.equal(p.itemPrimed,true);
 step({lastWeapon:true,fire:true,fireHeld:true});step({},5);
 assert.equal(held(p),'rifle');assert.equal(p.grenades,1);assert.equal(s.grenades.length,0);assert.ok(!p.itemPrimed);
});

test('G drops the held gun in front; knife and grenade cannot be dropped; walking over it picks it up again',()=>{
 const {s,p,step,pick}=setup();
 pick({slot:3});step({drop:true});assert.deepEqual(p.inventory,['rifle','pistol','knife']);
 pick({slot:4});step({drop:true});assert.equal(p.grenades,1);assert.equal(s.pickups.length,0);
 pick({slot:1});p.guns.rifle.ammo=17;step({drop:true});
 assert.deepEqual(p.inventory,['pistol','knife']);assert.equal(held(p),'pistol');
 assert.equal(s.pickups.length,1);const gun=s.pickups[0];
 assert.equal(gun.weapon,'rifle');assert.equal(gun.ammo,17);
 step({slot:1});assert.equal(s.weaponSelect,undefined);assert.equal(held(p),'pistol'); // 主武器栏位空了
 // 枪就在脚下：刚丢的一小会儿不会捡回来，过后自动捡起并换上
 gun.x=p.x;gun.z=p.z;gun.y=p.y;step({},30);assert.equal(s.pickups.length,1);
 step({},60);assert.equal(s.pickups.length,0);assert.ok(p.inventory.includes('rifle'));assert.equal(held(p),'rifle');assert.equal(p.guns.rifle.ammo,17);
});

test('each slot carries one gun: an occupied slot is not picked up by walking over it or by pressing E',()=>{
 const {s,p,step}=setup();
 s.pickups.push({id:5000,weapon:'smg',x:p.x,z:p.z,y:p.y,ammo:30,reserve:60});
 step({},20);step({interact:true},2,true);
 assert.equal(s.pickups.length,1);assert.ok(!p.inventory.includes('smg'));
});

test('touch pickup button swaps the gun in that slot and leaves the old one on the ground',()=>{
 const {sim,s,p}=setup();
 s.pickups.push({id:5000,weapon:'smg',x:p.x,z:p.z,y:p.y,ammo:30,reserve:60});
 sim.update(1/60,{...EMPTY_INPUT,inputSource:'touch',interact:true});
 assert.ok(p.inventory.includes('smg'));assert.ok(!p.inventory.includes('rifle'));assert.equal(p.weapon,'smg');
 assert.equal(s.pickups.length,1);assert.equal(s.pickups[0].weapon,'rifle');
});

test('buying a second primary leaves the old one at the feet',()=>{
 const {sim,s,p}=setup();
 p.money=16000;assert.equal(sim.purchase('sniper'),true);
 assert.ok(p.inventory.includes('sniper'));assert.ok(!p.inventory.includes('rifle'));
 assert.equal(s.pickups.filter(g=>g.weapon==='rifle').length,1);
});

function bombSetup(){
 const fixture=setup('demolition'),{s,p}=fixture;
 p.faction='t';p.hasBomb=true;p.x=-10;p.z=-7.2;s.bomb.carrierId=p.id;s.bomb.status='carried';
 return fixture;
}
test('C4 is planted from slot 5 by holding primary fire; E and gunfire do not plant on keyboard',()=>{
 const {s,p,step,pick}=bombSetup();
 step({interact:true},120,true);assert.equal(s.bomb.status,'carried');assert.ok(!(s.bomb.plantProgress??0));
 pick({slot:5});assert.equal(p.item,'c4');
 const ammo=p.guns.rifle.ammo;
 step({fire:true,fireHeld:true},90,true);assert.ok((s.bomb.plantProgress??0)>.3);
 step({},2);assert.ok(!(s.bomb.plantProgress??0)); // 松开左键，进度清零
 step({fire:true,fireHeld:true},185,true);
 assert.equal(s.bomb.status,'planted');assert.equal(p.item,undefined);assert.equal(p.weapon,'rifle');
 assert.ok(p.guns.rifle.ammo>=ammo-10);
});

test('G drops the C4 in front and the carrier can walk back over it',()=>{
 const {s,p,step,pick}=bombSetup();
 pick({slot:5});step({drop:true});
 assert.equal(s.bomb.status,'dropped');assert.equal(p.hasBomb,false);assert.equal(p.item,undefined);
 assert.ok(Math.hypot(s.bomb.x-p.x,s.bomb.z-p.z)>1.2);
 s.bomb.x=p.x;s.bomb.z=p.z;step({},30);assert.equal(s.bomb.status,'dropped'); // 刚丢的不会马上捡回来
 step({},90);assert.equal(s.bomb.status,'carried');assert.equal(p.hasBomb,true);
});

test('ammunition is bought one magazine at a time for the gun in that slot',()=>{
 const {sim,p}=setup('demolition');
 p.money=1000;p.guns.rifle.reserve=0;p.guns.pistol.reserve=95;
 assert.equal(sim.purchaseAmmo(1),80);assert.equal(p.guns.rifle.reserve,30);assert.equal(p.money,920); // AK：7.62 一个弹匣 30 发 $80
 assert.equal(sim.purchaseAmmo(2),25);assert.equal(p.guns.pistol.reserve,100);assert.equal(p.money,895); // USP：.45 一个弹匣 12 发 $25，带满为止
 assert.equal(sim.purchaseAmmo(2),0);assert.equal(p.money,895);                                           // 已经带满
 assert.equal(sim.purchaseAmmo(1,true),160);assert.equal(p.guns.rifle.reserve,90);assert.equal(p.money,735); // 菜单里的买到带满
 p.guns.rifle.reserve=0;p.money=100;assert.equal(sim.purchaseAmmo(1,true),80);assert.equal(p.guns.rifle.reserve,30); // 钱只够一个弹匣
 p.inventory=['pistol','knife'];p.weapon='pistol';assert.equal(sim.purchaseAmmo(1),0);                       // 没有主武器
});

test('hud_fastswitch 1 switches at once when the slot holds a single item',()=>{
 const {sim,s,p,step}=setup();
 sim.fastSwitch=true;step({slot:2});
 assert.equal(held(p),'pistol');assert.equal(s.weaponSelect,undefined);
});

test('radio orders: teammates follow the player, hold their position, and are released by go',()=>{
 const sim=new Simulation(42);sim.start('deathmatch');const s=sim.state,p=s.player;
 const mates=s.actors.filter(a=>a.team===p.team&&a!==p),enemies=s.actors.filter(a=>a.team!==p.team);
 assert.ok(mates.length>0);
 // 敌人一直是倒下的，免得打起来
 const run=(frames:number)=>{for(let i=0;i<frames;i++){p.health=100;for(const mate of mates)mate.health=100;for(const e of enemies)e.health=0;sim.update(1/60,{...desk});}};
 run(30);
 const answers=sim.radioOrder('follow');
 assert.deepEqual(answers.map(a=>a.id).sort(),mates.map(a=>a.id).sort());assert.ok(answers.every(a=>a.obeys));
 run(600);
 for(const mate of mates)assert.ok(Math.hypot(mate.x-p.x,mate.z-p.z)<4.5,`teammate ${mate.id} stays near the player`);
 sim.radioOrder('hold');const posts=mates.map(a=>({x:a.x,z:a.z}));
 run(300);
 mates.forEach((mate,i)=>assert.ok(Math.hypot(mate.x-posts[i].x,mate.z-posts[i].z)<1.2,`teammate ${mate.id} holds`));
 sim.radioOrder('go');run(600);
 assert.ok(mates.some((mate,i)=>Math.hypot(mate.x-posts[i].x,mate.z-posts[i].z)>3),'released teammates move out again');
});

test('End recentres the view and night vision is bought once inside the buy window',()=>{
 const {sim,p,step}=setup('demolition');
 p.pitch=.6;step({centerView:true});assert.equal(p.pitch,0);
 p.money=1000;assert.equal(sim.purchaseNightVision(),false);
 p.money=2000;assert.equal(sim.purchaseNightVision(),true);assert.equal(p.money,750);assert.equal(p.nightVision,true);
 assert.equal(sim.purchaseNightVision(),false);
});
