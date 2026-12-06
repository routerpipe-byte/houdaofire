import {prepareBountyRound} from './bountyRounds';
import {rayActorHit,hitRegionDamage,actorHitHeight} from './hitRegions';
import type {HitRegion} from './types';
import {playerMovementSpeed,WALK_SPEED} from './playerMovement';
import {objectiveInteraction,objectiveReachable,insideBombSite,PLANT_SECONDS,BOMB_SECONDS,DEFUSE_SECONDS,KIT_DEFUSE_SECONDS,RESCUE_ROUND_SECONDS,DEMOLITION_ROUND_SECONDS} from './objectiveInteraction';
import {modeForMap,restrictedWeapon,isTeamDeathmatch,hasRespawns,hasUnlimitedReserve,allowsPickups,allowsWeapon,areEnemies,RACE_LADDER,RACE_KILLS_PER_STAGE,createDefense,defenseWave,DEFENSE_WAVE_SECONDS,type PlayableMode,type DefenseUpgrade} from './offlineModes';
import {AimAssist} from './aimAssist';
import {newCsGun,csSpread,csAfterShot,csScatter,csPunch,csFalloff,csTick,csArmor,csMove,UNIT,CS_WEAPONS} from './csWeapons';
import {DEFAULT_BOT_COUNTS,MAX_TEAM_SIZE,validBotCounts} from './botRoster';
import {advanceJump,actorBaseY,isAirborne} from './jump';
import {setEquippedWeapon} from './weaponSelection';
import {advanceWeaponSwitch,resetWeaponSwitch,weaponReady,drawWeapon} from './weaponSwitch';
import {RESPAWN_DELAY,SPAWN_PROTECTION,chooseRespawn} from './deathmatch';
import { BLUE_SPAWNS,RED_SPAWNS,MAP_BOXES,getActiveMap } from './map';
import {findPath,walkSegmentClear,moveBody,rayBox,wallDistance} from './collision';
import {DEFAULT_SETTINGS,EMPTY_INPUT,WEAPON_KINDS,weaponSlot,type HeldItem,type Actor,type GameEvent,type GameSnapshot,type Gun,type PlayerInput,type Settings,type Team,type WeaponKind,type ObjectiveSite,type GameMode} from './types';
import {avoidActors,type Avoidance} from './botAvoidance';
import {advanceBotMotion,turnBot,type BotMotion} from './botMotion';
import {botObjective,findBotCover,findBotAngle,findBotAdvance,patrolPoint,friendlyBlocksShot,tacticalLineClear,findDefenseFireLane,DEFENSE_CHASE_RADIUS,type TacticalPoint,type CoverPoint} from './botTactics';
import {squadOrder,chooseCombatAction,preferredRange,type SquadRole,type CombatAction} from './botCombat';
import {sampleBlast,sampleBombBlast} from './blast';
import {advanceGrenade,grenadeThrow,GRENADE} from './grenades';
import {RULES} from './rules';
import {LOADOUTS,AMMO_CLIPS} from './loadouts';
import {MELEE_ATTACKS} from './melee';
import type {MeleeAttack} from './types';
import {createMapPickups,nearestPickup,takePickup,dropWeapon,addGroundWeapon} from './pickups';
import {buy as buyItem,resetEconomy,roundReward,STARTING_MONEY,killEconomy,purchaseWindow} from './economy';
export const WEAPONS=LOADOUTS;
export const MELEE_REACH=MELEE_ATTACKS.slash.range, MELEE_CONTACT_DELAY=MELEE_ATTACKS.slash.contactDelay;
export const OBJECTIVE_SITES:ObjectiveSite[]=[{id:'A',x:-10,z:-5,radius:2.6},{id:'B',x:10,z:-5,radius:2.6}];
interface Brain {/** 上一次想事情时手上有没有任务（有任务的不听电台指令） */onMission?:boolean;senseAt:number;sensedId:number;pressure:number;exposedFor:number;tactic:CombatAction;squadRole:SquadRole;tacticAt:number;coverUntil:number;shelterUntil:number;supportId:number|null;walkTurn?:{point:TacticalPoint;center:TacticalPoint;until:number;guard:boolean}|null;walkTurnAt?:number;smoothAt?:number;motion:BotMotion;attacker:{id:number;x:number;z:number;y?:number;until:number;turnUntil:number}|null;patrolStep:number;patrolPause:number;pace:number;alertness:number;reposition:TacticalPoint|null;moveUntil:number;nextAngle:number;seenAt:number;avoidance:Avoidance;progressAt:{x:number;z:number};stalled:number;target:number;react:number;repath:number;path:Array<{x:number;z:number;y?:number;crouched?:boolean;ladder?:number}>;strafe:number;memory:{x:number;z:number;y?:number;until:number}|null;cover:CoverPoint|null;decision:number;burst:number;rest:number;goal:string;}
/** 机器人难度（bot_difficulty 0 简单 / 1 普通 / 2 困难 / 3 专家）：瞄准的偏差和反应时间各乘上这个数。1 是原来的样子 */
const BOT_AIM=[1.9,1,.6,.35],BOT_REACT=[1.7,1,.7,.45];
export const eyeHeight=(a:Actor)=>actorBaseY(a)+(a.crouched?(getActiveMap().geometry?.crouchEyeHeight??1.08):1.62);
export const MAX_LOOK_PITCH=80*Math.PI/180;
export const direction=(yaw:number,pitch:number)=>({x:-Math.sin(yaw)*Math.cos(pitch),y:Math.sin(pitch),z:-Math.cos(yaw)*Math.cos(pitch)});
const wrap=(v:number)=>Math.atan2(Math.sin(v),Math.cos(v));
function impactSurface(x:number,y:number,z:number): 'wall'|'crate'|'metal' {
 for(const box of MAP_BOXES){
  const inside=x>=box.x-box.w/2-.08&&x<=box.x+box.w/2+.08&&z>=box.z-box.d/2-.08&&z<=box.z+box.d/2+.08;
  if(!inside)continue;
  const face=Math.min(Math.abs(x-(box.x-box.w/2)),Math.abs(x-(box.x+box.w/2)),Math.abs(z-(box.z-box.d/2)),Math.abs(z-(box.z+box.d/2)),Math.abs(y-box.h));
  if(face<.16)return box.kind==='crate'?'crate':box.kind==='container'?'metal':'wall';
 }
 return 'wall';
}
/** 一个真人自己的那份操作状态（联网时每人一份，见 Simulation.humanSteps） */
interface HumanCtl {lastHeld:WeaponKind|HeldItem|null;dropGuard:{id:number;until:number}|null;fireBlocked:boolean;queuedStab:{actor:Actor;shotTime:number}|null;pickupInteractHeld:boolean;footTimer:number;weaponSelect:GameSnapshot['weaponSelect'];}
export class Simulation {
 state:GameSnapshot;
 events:GameEvent[]=[];
 private rngState:number;
 private brains:Brain[]=[];
 private footTimer=0;
 private botFootTimers=new Float32Array(64);
 private teammateBots=DEFAULT_BOT_COUNTS.teammates;
 private enemyBots=DEFAULT_BOT_COUNTS.enemies;
 private teamReports=new Map<Team,{x:number;z:number;y?:number;until:number;targetId?:number;reportedAt?:number;availableAt?:number}>();
 setBotCounts(teammates:number,enemies:number):boolean{
  if(this.state.phase!=="menu"||!validBotCounts(teammates,enemies))return false;
  this.teammateBots=teammates;this.enemyBots=enemies;this.refreshMap();return true;
 }
 private grenadeId=0;
 private supplyAt=20;
 private pickupInteractHeld=false;
 /** 玩家在菜单里选的玩法；null 是还没选过，用地图默认的（offlineModes.ts 的 MAP_MODES） */
 private preferredMode:PlayableMode|null=null;
 private interactionActors=new Set<number>();
 private hostageActors=new Map<number,{actor:Actor;brain:Brain}>();
 private nextPickupId=1000;
 // CS 1.6 的换枪：记住上一次手里拿的（Q 换回去）；刚丢出去的枪和 C4，短时间内不会被自己又捡回来
 private lastHeld:WeaponKind|HeldItem|null=null;
 private dropGuard:{id:number;until:number}|null=null;
 private bombGuard:{id:number;until:number}|null=null;
 // 点左键确认换武器的那一下不算开火，要等松开左键
 private fireBlocked=false;
 // 电台指令：队友机器人照做，直到过期、换了指令或者回合结束（跟着我 / 守在原地 / 撤回出生点）
 private squadOrder:{kind:'follow'|'hold'|'fallback';until:number;posts:Map<number,{x:number;z:number;y?:number}>}|null=null;
 /** 控制台的 hud_fastswitch 1：栏位里只有一件时，按数字键直接换，不用再点左键。原版默认是 0；本游戏在键盘鼠标上默认开（src/cs16.ts），这里的初始值留着 0 给测试和触屏用 */
 fastSwitch=false;
 private readonly touchAssist=new AimAssist();
 private meleePending=new Map<number,{at:number;startedAt:number;attack:MeleeAttack}>();
 private queuedStab:{actor:Actor;shotTime:number}|null=null;
  constructor(seed=20260915,settings:Settings={...DEFAULT_SETTINGS}){
  this.rngState=seed>>>0;const actors=this.makeActors();
  this.state={phase:'menu',paused:false,time:0,round:1,roundTime:15,blueScore:0,redScore:0,winner:null,actors,pickups:createMapPickups(),grenades:[],player:actors[0],spectating:null,settings,feed:[],hitMarker:0,damageAngle:0,totalKills:0,totalDeaths:0,mode:modeForMap(null),bomb:{status:'carried',carrierId:0,x:0,z:0,site:null,timer:40,progress:0,defuserId:null},sites:[]};
 }
 /** Set by the client while the sniper scope is up; the unscoped AWP is far less accurate. */
 scoped=false;
 random(){let t=this.rngState+=0x6D2B79F5;t=Math.imul(t^t>>>15,t|1);t^=t+Math.imul(t^t>>>7,t|61);return ((t^t>>>14)>>>0)/4294967296;}
 seed(seed:number){this.rngState=seed>>>0;}
 private gun(kind:WeaponKind):Gun {return {ammo:WEAPONS[kind].magazine,reserve:WEAPONS[kind].reserve,cooldown:0,reloadLeft:0};}
 private makeActors(defense=false):Actor[]{const net=defense?0:this.netSlots,teammates=defense?2:net?Math.ceil(net/2)-1:this.teammateBots,enemies=defense?10:net?net>>1:this.enemyBots;return Array.from({length:1+teammates+enemies},(_,id)=>{const blueCount=1+teammates,team=id<blueCount?'blue':'red',faction=id<blueCount?'ct':'t',slot=team==='blue'?id:id-blueCount;const spawnList=team==='blue'?BLUE_SPAWNS:RED_SPAWNS,spawnBase=spawnList[slot%spawnList.length],lap=Math.floor(slot/spawnList.length),p=lap?{...spawnBase,x:spawnBase.x+lap*.9,z:spawnBase.z+lap*.9}:spawnBase;const weapon='rifle';const actor={id,name:id===0?'你':`${team==='blue'?'队友':'对手'} ${team==='blue'?slot:slot+1}`,team,faction,player:id===0||net>0,x:p.x,z:p.z,y:p.y??0,groundY:p.y??0,yaw:p.yaw??(team==='blue'?0:Math.PI),pitch:0,health:100,armor:0,money:RULES.startMoney,crouched:false,moving:false,weapon,inventory:['rifle','pistol','knife'],guns:Object.fromEntries(WEAPON_KINDS.map(kind=>[kind,this.gun(kind)])) as Record<WeaponKind,Gun>,grenades:0,throwTime:-10,kills:0,deaths:0,shotTime:-10,hurtTime:-10,spread:0,hasBomb:false,defuseKit:false} as Actor;if(net)this.seatActor(actor);return actor;});}
 refreshMap(){if(this.state.phase!=='menu')return;this.state.mode=modeForMap(this.preferredMode);this.state.rescue=undefined;this.state.roundReason=undefined;this.state.sites=[];this.state.actors=this.makeActors();this.state.player=this.state.actors[0];this.state.spectating=null;this.state.grenades=[];this.state.pickups=allowsPickups(this.state.mode)?createMapPickups():[];for(const a of this.state.actors)this.equipRestricted(a);this.teamReports.clear();}
 start(mode:GameMode=modeForMap(this.state.mode)){this.supplyAt=20;this.state.mode=mode;this.state.race=undefined;this.state.defense=undefined;this.state.sites=this.state.mode==='demolition'?(getActiveMap().bombSites??OBJECTIVE_SITES):[];this.state.blueScore=0;this.state.redScore=0;this.state.round=1;this.state.totalKills=0;this.state.totalDeaths=0;this.state.feed=[];this.state.time=0;this.events=[];this.tkPending.clear();this.resetRound();}
 resetRound(allBots=false){this.netCtl.clear();this.squadOrder=null;this.state.weaponSelect=undefined;this.fireBlocked=false;this.lastHeld=null;this.dropGuard=null;this.bombGuard=null;this.queuedStab=null;this.interactionActors.clear();this.hostageActors.clear();this.state.roundReason=undefined;this.touchAssist.reset();this.meleePending.clear();this.pickupInteractHeld=false;this.nextPickupId=1000;this.teamReports.clear();this.footTimer=0;this.botFootTimers.forEach((_,id)=>{this.botFootTimers[id]=.07+id*.063;});const s=this.state;const previous=s.actors;const stats=s.actors.map(a=>({kills:a.kills,deaths:a.deaths,money:a.money,teamKills:a.teamKills,nightVision:a.health>0?a.nightVision:undefined}));s.actors=this.makeActors(s.mode==='defense');s.grenades=[];s.pickups=createMapPickups();s.actors.forEach((a,i)=>{if(s.round>1)Object.assign(a,stats[i]);resetEconomy(a,a.money);a.spawnedAt=s.time;a.respawnAt=0;a.spawnProtectionUntil=0;});const carrier=s.actors.find(a=>a.faction==='t'&&a.active!==false);if(carrier&&s.mode==='demolition')carrier.hasBomb=true;s.player=s.actors[0];s.spectating=null;s.phase='playing';s.freezeUntil=!hasRespawns(s.mode)&&RULES.freezeSeconds>0?s.time+RULES.freezeSeconds:0;s.roundTime=isTeamDeathmatch(s.mode)?0:s.mode==='hostageRescue'?RESCUE_ROUND_SECONDS:s.mode==='demolition'?RULES.roundSeconds:105;s.paused=false;s.winner=null;s.hitMarker=0;s.bomb={status:'carried',carrierId:carrier?.id??3,x:0,z:0,site:null,y:0,timer:RULES.c4Seconds,progress:0,defuserId:null,planterId:null,plantProgress:0,plantSite:null};s.rescue=s.mode==='hostageRescue'?{hostages:(getActiveMap().hostageSpawns??[]).map(h=>({...h})),zones:(getActiveMap().rescueZones??[]).map(z=>({...z})),rescued:0,total:getActiveMap().hostageSpawns?.length??0}:undefined;this.brains=s.actors.map(a=>this.newBrain(a));this.events.push({type:'round'});this.setupOfflineMode(previous,allBots);for(const a of s.actors)resetWeaponSwitch(a);}
 private setupOfflineMode(previous:readonly Actor[],allBots=false){
  const s=this.state;
  if(s.mode==='bounty'){
   prepareBountyRound(s,previous,this.events,allBots);
  }else if(restrictedWeapon(s.mode)){
   s.pickups=[];for(const a of s.actors)this.equipRestricted(a);
  }else if(s.mode==='armsRace'){
   s.race={winnerId:null,alert:'',alertUntil:0};s.roundTime=0;s.pickups=[];
   // Reserve unplaced slots so the initial FFA uses both sides of the arena.
   for(const a of s.actors){a.health=0;a.raceStage=0;a.raceKills=0;}
   for(const a of s.actors){const point=chooseRespawn(a,s.actors,s.mode);Object.assign(a,point,{y:point.y??0,groundY:point.y??0,health:100,armor:0,money:0,grenades:0,spawnProtectionUntil:SPAWN_PROTECTION});a.name=a.player?'你':`竞赛者 ${a.id}`;this.equipRaceStage(a);this.brains[a.id]=this.newBrain(a);}
  }else if(s.mode==='defense'){
   s.defense=createDefense();s.pickups=[];
   for(const a of s.actors){a.active=a.team==='blue';if(!a.active)a.health=0;else {a.money=2000;a.armor=50;}}
   this.prepareDefenseIntermission(false);
  }
 }
 private equipRestricted(a:Actor){
  const kind=restrictedWeapon(this.state.mode);if(!kind)return;
  a.inventory=[kind];setEquippedWeapon(a,kind);a.guns[kind]=this.gun(kind);a.grenades=0;a.grenadePurchases=0;
  this.meleePending.delete(a.id);
 }
 private equipRaceStage(a:Actor){
  const kind=RACE_LADDER[a.raceStage??0];a.inventory=[kind];setEquippedWeapon(a,kind);a.guns[kind]=this.gun(kind);a.grenades=0;
  this.meleePending.delete(a.id);
 }
 private raceKill(a:Actor){
  const s=this.state;if(!s.race||s.race.winnerId!==null||a.weapon!==RACE_LADDER[a.raceStage??0])return;
  a.raceKills=(a.raceKills??0)+1;
  if(a.weapon==='knife'){
   s.race.winnerId=a.id;s.phase='matchEnd';s.winner=a.player?'blue':'red';s.actors.forEach(v=>v.moving=false);this.meleePending.clear();this.events.push({type:'round'});return;
  }
  if(a.raceKills>=RACE_KILLS_PER_STAGE){
   a.raceStage=(a.raceStage??0)+1;a.raceKills=0;this.equipRaceStage(a);
   if(a.raceStage===RACE_LADDER.length-1){s.race.alert=`${a.name}已进入匕首决胜`;s.race.alertUntil=s.time+8;}
   this.events.push({type:'weaponPickup',actorId:a.id,weapon:a.weapon});
  }
 }
 private prepareDefenseIntermission(reward:boolean){
  const s=this.state,d=s.defense!;s.phase='intermission';s.paused=false;s.spectating=null;s.grenades=[];s.pickups=[];this.meleePending.clear();this.teamReports.clear();
  d.attackers=0;d.remaining=0;d.upgradePending=reward&&d.completed%2===0&&d.completed<d.total;
  if(reward)d.health=Math.min(d.maxHealth,d.health+12);
  for(const a of s.actors){
   a.moving=false;if(a.team==='red'){a.active=false;a.health=0;continue;}
   const point=BLUE_SPAWNS[a.id];Object.assign(a,point,{y:point.y??0,groundY:point.y??0,verticalSpeed:0,climbing:false,health:100,armor:Math.max(a.armor,50+d.upgrades.armor*15),crouched:false,spread:0,shotTime:-10,hurtTime:-10,grenades:Math.max(1,a.grenades),grenadePurchases:0});
   if(reward)a.money=Math.min(16000,a.money+650);
   for(const kind of WEAPON_KINDS)a.guns[kind]=this.gun(kind);resetWeaponSwitch(a);
   this.brains[a.id]=this.newBrain(a);this.events.push({type:'respawn',actorId:a.id});
  }
 }
 chooseDefenseUpgrade(upgrade:DefenseUpgrade):boolean{
  const s=this.state,d=s.defense;
  if(s.mode!=='defense'||s.phase!=='intermission'||s.paused||!d?.upgradePending||!Object.hasOwn(d.upgrades,upgrade)||d.upgrades[upgrade]>=3)return false;
  d.upgrades[upgrade]++;d.upgradePending=false;
  if(upgrade==='armor')for(const a of s.actors)if(a.team==='blue')a.armor=Math.max(a.armor,50+d.upgrades.armor*15);
  return true;
 }
 startDefenseWave():boolean{
  const s=this.state,d=s.defense;
  if(s.mode!=='defense'||s.phase!=='intermission'||s.paused||!d||d.upgradePending||d.completed>=d.total)return false;
  d.wave=d.completed+1;s.round=d.wave;d.timeLeft=DEFENSE_WAVE_SECONDS;s.roundTime=d.timeLeft;
  const wave=defenseWave(d.wave);d.enemiesTotal=wave.length;d.remaining=wave.length;d.attackers=0;
  const enemies=s.actors.filter(a=>a.team==='red');
  enemies.forEach((a,i)=>{
   a.active=i<wave.length;a.health=a.active?100:0;if(!a.active)return;
   const point=RED_SPAWNS[(i+d.wave-1)%RED_SPAWNS.length],spec=wave[i];
   Object.assign(a,point,{y:point.y??0,groundY:point.y??0,verticalSpeed:0,climbing:false,yaw:point.yaw??Math.PI,pitch:0,armor:spec.armor,grenades:d.wave>=5&&i%4===0?1:0,crouched:false,moving:false,spread:0,shotTime:-10,hurtTime:-10,throwTime:-10,spawnedAt:s.time,spawnProtectionUntil:0});
   a.inventory=[spec.weapon,'pistol','knife'];setEquippedWeapon(a,spec.weapon);for(const kind of WEAPON_KINDS)a.guns[kind]=this.gun(kind);resetWeaponSwitch(a);
   this.brains[a.id]=this.newBrain(a);this.events.push({type:'respawn',actorId:a.id});
  });
  for(const a of s.actors.filter(v=>v.team==='blue')){a.spawnProtectionUntil=s.time+1;this.brains[a.id]=this.newBrain(a);}
  s.phase='playing';s.pickups=[];s.grenades=[];this.events.push({type:'round'});return true;
 }
 private finishDefense(won:boolean,reason:string){
  const s=this.state;s.defense!.reason=reason;s.winner=won?'blue':'red';s.phase='matchEnd';s.actors.forEach(a=>a.moving=false);this.meleePending.clear();this.events.push({type:'round'});
 }
 private updateDefense(dt:number){
  const s=this.state,d=s.defense;if(!d||s.phase!=='playing')return;
  const enemies=s.actors.filter(a=>a.team==='red'&&a.health>0),site=d.site;d.remaining=enemies.length;d.timeLeft=Math.max(0,d.timeLeft-dt);s.roundTime=d.timeLeft;
  d.attackers=enemies.filter(a=>{
   const dx=site.x-a.x,dz=site.z-a.z,distance=Math.hypot(dx,dz),dy=site.y+.9-eyeHeight(a),n=Math.hypot(distance,dy);
   return distance<=site.radius&&Math.abs(actorBaseY(a)-site.y)<1.2&&(n<.01||wallDistance(a.x,eyeHeight(a),a.z,dx/n,dy/n,dz/n)>=n-.05);
  }).length;
  d.health=Math.max(0,d.health-Math.min(3,d.attackers)*3*dt);
  if(d.health<=0){this.finishDefense(false,'据点耐久耗尽');return;}
  if(!s.actors.some(a=>a.team==='blue'&&a.health>0)){this.finishDefense(false,'防守小队全员阵亡');return;}
  if(!enemies.length){d.completed=d.wave;s.blueScore=d.completed;if(d.completed===d.total)this.finishDefense(true,'八波攻势全部击退');else this.prepareDefenseIntermission(true);return;}
  if(d.timeLeft<=0)this.finishDefense(false,'未能在 210 秒内击退本波攻势');
 }
 private newBrain(a:Actor):Brain {
  return {senseAt:0,sensedId:-1,pressure:0,exposedFor:0,tactic:'search',squadRole:'solo',tacticAt:0,coverUntil:0,shelterUntil:0,supportId:null,motion:{speed:0,heading:null},attacker:null,avoidance:{side:a.id%2?1:-1,hold:0},progressAt:{x:a.x,z:a.z},stalled:0,target:-1,react:.5,repath:0,path:[],strafe:a.id%2?1:-1,memory:null,cover:null,decision:0,burst:0,rest:0,goal:'',patrolStep:0,patrolPause:0,pace:2.4+this.random()*.65,alertness:this.random(),reposition:null,moveUntil:0,nextAngle:1.5+this.random()*1.5,seenAt:-10};
 }
 purchase(item:Parameters<typeof buyItem>[1],actor=this.state.player):boolean{
  const s=this.state;if(!purchaseWindow(s,actor,item).allowed)return false;
  const before=[...actor.inventory];if(!buyItem(actor,item,this.events))return false;
  // CS 1.6：主武器、手枪各只能带一把，买了新的，原来那把掉在脚边
  const bought=actor.inventory.find(kind=>!before.includes(kind));
  if(bought)for(const old of before)if(weaponSlot(old)===weaponSlot(bought)){
   actor.inventory=actor.inventory.filter(kind=>kind!==old);
   if(allowsPickups(s.mode))s.pickups.push({id:this.nextPickupId++,weapon:old,x:actor.x,y:actor.y,z:actor.z,ammo:actor.guns[old].ammo,reserve:actor.guns[old].reserve,...(s.mode==='deathmatch'?{expiresAt:s.time+45}:{})});
  }
  if(actor.item&&item in LOADOUTS){actor.item=undefined;drawWeapon(actor,actor.weapon);}
  return true;
 }
 selectMode(mode:PlayableMode|null){if(this.state.phase!=='menu')return false;this.preferredMode=mode;this.state.mode=modeForMap(mode);this.state.race=undefined;this.state.defense=undefined;this.refreshMap();return true;}
 menu(){this.queuedStab=null;this.state.phase='menu';this.state.paused=false;this.state.race=undefined;this.state.defense=undefined;this.refreshMap();this.events=[];}
 setPaused(paused:boolean){if(paused)this.queuedStab=null;if(this.state.phase!=='menu'&&this.state.phase!=='matchEnd')this.state.paused=paused;}
 reload(a:Actor){if(!weaponReady(a))return false;if(a.weapon==='knife'||!allowsWeapon(this.state.mode,a.weapon))return false;const g=a.guns[a.weapon],w=WEAPONS[a.weapon];if(hasUnlimitedReserve(this.state.mode))g.reserve=w.reserve;if(!a.inventory.includes(a.weapon)||a.health<=0||g.reloadLeft>0||g.ammo===w.magazine||g.reserve<=0)return false;g.reloadLeft=w.reload*(this.state.mode==='defense'&&a.player?1-(this.state.defense?.upgrades.reload??0)*.1:1);this.events.push({type:'reload',actorId:a.id,weapon:a.weapon,shells:a.weapon==='shotgun'?Math.min(g.reserve,w.magazine-g.ammo):undefined});return true;}
 private finishRound(winner:Team|'draw',reason=''){const s=this.state;if(s.phase==='roundEnd'||s.phase==='matchEnd')return;s.roundReason=reason;s.winner=winner;if(winner==='blue')s.blueScore++;if(winner==='red')s.redScore++;s.actors.forEach(a=>{const won=(winner==='blue'&&a.team==='blue')||(winner==='red'&&a.team==='red');if(s.mode!=='bounty'){const amount=roundReward(a,won,Math.max(0,s.round-1));this.events.push({type:'roundReward',actorId:a.id,amount});}a.moving=false;});const lastRound=RULES.maxRounds>0&&s.round>=RULES.maxRounds&&s.mode!=='bounty',won=s.blueScore>=RULES.winLimit||s.redScore>=RULES.winLimit;s.phase=won||lastRound?'matchEnd':'roundEnd';/* 回合数打满了（mp_maxrounds）：比分高的一队赢，一样就是平局 */if(lastRound&&!won)s.winner=s.blueScore>s.redScore?'blue':s.redScore>s.blueScore?'red':'draw';s.roundTime=4;this.events.push({type:'round'});}
 private checkBounty(){
  const s=this.state;if(s.phase!=='playing')return;
  const blue=s.actors.some(a=>a.team==='blue'&&a.health>0),red=s.actors.some(a=>a.team==='red'&&a.health>0);
  if(blue&&red)return;
  this.finishRound(blue?'blue':red?'red':'draw',blue?'红方已被全歼':red?'蓝方已被全歼':'双方同时全灭，本回合平局');
  this.queuedStab=null;this.meleePending.clear();
 }
 private checkRound(){
  const s=this.state,blue=s.actors.filter(a=>a.team==='blue'&&a.health>0),red=s.actors.filter(a=>a.team==='red'&&a.health>0);
  if(s.mode==='hostageRescue'){
   if(s.rescue&&s.rescue.total>0&&s.rescue.rescued===s.rescue.total){this.finishRound('blue','全部人质已安全抵达救援区');return;}
   if(!blue.length){this.finishRound('red','反恐部队全员阵亡，救援失败');return;}
   if(s.roundTime<=0)this.finishRound('red','救援时间耗尽，人质未全部获救');
   return;
  }
  if(s.mode==='demolition'){
   const tTeam='red',ctTeam='blue',tAlive=red,ctAlive=blue;
   if(s.bomb.status==='exploded'){this.finishRound(tTeam,'C4 成功引爆');return;}
   if(s.bomb.status==='defused'){this.finishRound(ctTeam,'C4 已成功拆除');return;}
   // Once planted, only the bomb outcome resolves the round, even if T die.
   if(s.bomb.status==='planted')return;
   if(!tAlive.length){this.finishRound(ctTeam,'恐怖分子全部被消灭');return;}
   if(!ctAlive.length){this.finishRound(tTeam,'反恐部队全部被消灭');return;}
   if(s.roundTime<=0)this.finishRound(ctTeam,'时间耗尽，恐怖分子未能安放炸弹');
   return;
  }
  if(!blue.length||!red.length){this.finishRound(blue.length?'blue':red.length?'red':'draw');return;}
  if(s.roundTime<=0){const delta=blue.length-red.length||blue.reduce((n,a)=>n+a.health,0)-red.reduce((n,a)=>n+a.health,0);this.finishRound(delta>0?'blue':delta<0?'red':'draw');}
 }

 /** 一个真人这一步的移动（走、跑、爬梯子、撞墙）。update 里每个真人都调它；联网的客户端预测也调它（predictMove），所以两边走出来的结果一样。 */
 private movePlayer(player:Actor,input:PlayerInput,dt:number){
  // Counter-Strike movement: the keys set a wish direction and speed; friction and acceleration turn that into velocity,
  // so starting, stopping and counter-strafing have the original inertia, and in the air there is almost no control.
  const wishSpeed=playerMovementSpeed(player,input,dt)*Math.min(1,Math.hypot(input.moveX,input.moveZ));
  const wishX=Math.cos(player.yaw)*input.moveX-Math.sin(player.yaw)*input.moveZ,wishZ=-Math.sin(player.yaw)*input.moveX-Math.cos(player.yaw)*input.moveZ;
  const vel={x:player.velX??0,z:player.velZ??0};
  if(player.climbing){const n=Math.max(1,Math.hypot(input.moveX,input.moveZ));vel.x=wishX/n*wishSpeed;vel.z=wishZ/n*wishSpeed;}
  else csMove(vel,wishX,wishZ,wishSpeed,dt,!isAirborne(player));
  const dx=vel.x*dt,dz=vel.z*dt;
  const climb=!input.jump?getActiveMap().geometry?.climb?.(player.x,player.z,actorBaseY(player),dx,dz,dt):null;
  const pos=climb??moveBody(player.x,player.z,dx,dz,undefined,player.y,player.crouched);player.climbing=!!climb||!!(!input.jump&&player.climbing&&getActiveMap().geometry?.ladderAt?.(pos.x,pos.z,pos.y??actorBaseY(player))&&(getActiveMap().geometry!.ground(pos.x,pos.z,(pos.y??actorBaseY(player))+.04,player.crouched)??-Infinity)<(pos.y??actorBaseY(player))-.015);
  player.moving=Math.hypot(pos.x-player.x,pos.z-player.z,(pos.y??player.y??0)-actorBaseY(player))>Math.min(.001,.06*dt);  // 按速度判断，见 predictMove 上面那一处的说明
  // Walls take away the part of the velocity that ran into them.
  if(dt>0){player.velX=(pos.x-player.x)/dt;player.velZ=(pos.z-player.z)/dt;player.moveSpeed=Math.hypot(player.velX,player.velZ);}
  player.x=pos.x;player.z=pos.z;if(pos.y!==undefined)player.y=pos.y;
  player.sprinting=!!player.sprinting&&player.moving&&!player.climbing;
  if(climb){player.verticalSpeed=0;player.crouched=player.crouched||!!climb.crouched;}
 }
 /** 联网的客户端预测用：只算这个人这一步的蹲、跳、移动，顺序和 update 里一样。不碰武器，不产生事件，不管别人。 */
 predictMove(actor:Actor,input:PlayerInput,dt:number){
  actor.crouched=input.crouch||!!getActiveMap().geometry?.needsCrouch?.(actor.x,actor.z,actorBaseY(actor));
  advanceJump(actor,dt,input.jump);
  if(actor.health>0)this.movePlayer(actor,input,dt);
 }

 // ── 联网：多个真人（服务器用；单机不设 netSlots，下面这些都不起作用）──
 /** 大于 0 时没有机器人，一共这么多个真人位置：前一半蓝队、后一半红队，空位 active=false、不复活。开局前设。 */
 netSlots=0;
 /** 每个真人这一步的输入，按角色 id 存（联网时 0 号也放这里，update 的第二个参数留空）。 */
 netInputs=new Map<number,PlayerInput>();
 /**
  * 联网：这一步里不移动的真人（按角色 id）。服务器每一步清空再填：这一步该用的操作还没送到的人放进来，
  * 他这一步原地不动（不走、不跳、不下落），等操作到了再补走（见 server/room.ts 的 nextCmd）。
  * 这样服务器上「用完第 N 条操作之后的位置」永远是确切的，和客户端自己预测的对得上，不会因为网络、计时抖动就校正一次。
  */
 netFrozen=new Set<number>();
 /** 联网：现在这个阶段 update 会不会让人移动（暂停、回合结束、比赛结束时不动）。服务器补走欠的步数前先问一下 */
 netMoves(){const s=this.state;return !(s.paused||s.phase==='menu'||s.phase==='matchEnd'||s.phase==='intermission'||s.phase==='roundEnd'||this.roundFrozen());}
 /** 现在是不是回合开始的冻结时间（mp_freezetime）：所有人定在原地，能买东西、能转视角，不能走、不能跳、不能开枪 */
 roundFrozen(){const s=this.state;return s.phase==='playing'&&(s.freezeUntil??0)>s.time;}
 /** mp_tkpunish：杀了队友、等着下一回合开始时被处决的人（角色 id） */
 private tkPending=new Set<number>();
 /** 处决一个人（杀队友的处罚）。不算谁的击杀，掉的枪、C4 照常由别的逻辑处理 */
 private slay(a:Actor,suicide=false){const s=this.state;if(a.health<=0||a.active===false)return;a.health=0;a.deaths++;a.moving=false;if(a.player&&a===s.player)s.totalDeaths++;if(hasRespawns(s.mode))a.respawnAt=s.time+RESPAWN_DELAY;s.feed.push({killer:suicide?'自杀':'误杀队友的处罚',victim:a.name,team:a.team,headshot:false,at:s.time});this.events.push({type:'kill',actorId:a.id,targetId:a.id,headshot:false,punish:!suicide||undefined,suicide:suicide||undefined});}
 /** 联网：这个人在控制台里敲了 kill（原版的自杀指令）。照原版扣一个击杀 */
 netSuicide(id:number){const a=this.state.actors[id];if(!a||a.health<=0||a.active===false||!this.netMoves()&&!this.roundFrozen())return false;a.kills--;this.slay(a,true);return true;}
 private punishTeamKillers(){for(const id of this.tkPending){const a=this.state.actors[id];if(a)this.slay(a);}this.tkPending.clear();}
 /** 每个真人自己的那份状态：上一把武器、武器栏里选中的、刚丢的枪……单机时这些就是本类里的同名字段 */
 private netCtl=new Map<number,HumanCtl>();
 private humanSteps(input:PlayerInput,allBots:boolean):{actor:Actor;input:PlayerInput;enter():void;leave():void}[]{
  const s=this.state;
  if(!this.netSlots||allBots)return [{actor:s.player,input,enter(){},leave(){}}];
  return s.actors.filter(a=>a.player&&a.active!==false).map(actor=>{
   const mine=this.netCtl.get(actor.id)??{lastHeld:null,dropGuard:null,fireBlocked:false,queuedStab:null,pickupInteractHeld:false,footTimer:0,weaponSelect:undefined},own=this.netInputs.get(actor.id)??EMPTY_INPUT;
   let keep:HumanCtl;
   return {actor,input:own,
    enter:()=>{keep=this.swapCtl(mine);this.scoped=!!own.aiming;},
    leave:()=>{const now=this.swapCtl(keep);if(actor.health<=0)now.weaponSelect=undefined;this.netCtl.set(actor.id,now);}};
  });
 }
 /** 换上另一个人的那份状态，返回换下来的 */
 private swapCtl(next:HumanCtl):HumanCtl{
  const s=this.state,old:HumanCtl={lastHeld:this.lastHeld,dropGuard:this.dropGuard,fireBlocked:this.fireBlocked,queuedStab:this.queuedStab,pickupInteractHeld:this.pickupInteractHeld,footTimer:this.footTimer,weaponSelect:s.weaponSelect};
  this.lastHeld=next.lastHeld;this.dropGuard=next.dropGuard;this.fireBlocked=next.fireBlocked;this.queuedStab=next.queuedStab;this.pickupInteractHeld=next.pickupInteractHeld;this.footTimer=next.footTimer;s.weaponSelect=next.weaponSelect;
  return old;
 }
 /** 联网：这个人的武器栏里正选着哪一件（发给他自己的界面用） */
 netSelect(id:number){return this.netCtl.get(id)?.weaponSelect;}
 /**
  * 联网时每个位置是三种状态之一：空着、机器人、真人。跨回合保留（每回合重新摆人时照它来）。
  * netQuota 是每队想要几个人：真人不够的用机器人补上，真人来了顶掉机器人。0 就是不要机器人。
  */
 netSeats:Array<'empty'|'bot'|'human'>=[];
 /** 回合制的房间里有一队一个人都没有（真人和机器人都算）：这时候不判回合输赢 */
 netWaiting=false;
 netQuota=0;
 netNames:string[]=[];
 private seatActor(actor:Actor){
  const seat=this.netSeats[actor.id]??'empty';
  actor.player=seat!=='bot';actor.active=seat!=='empty';if(seat==='empty')actor.health=0;
  actor.name=this.netNames[actor.id]??(seat==='bot'?`机器人 ${actor.id+1}`:`玩家 ${actor.id+1}`);
 }
 /**
  * 联网：新来的人找个位置。优先去真人少的那一队（或者 team 指定的队）；那一队有机器人就顶掉机器人——机器人活着的话直接接手它（人在原地，血和枪照旧），
  * 否则坐空位。坐下的时候不是活着的，就等下一次复活（团队死斗）或者下一回合（爆破）。满了返回 null。
  * reserved 是给掉线的人留着的位置，别人不占；seat 是指定坐回哪个位置（掉线重连）。
  */
 netJoin(name:string,options:{reserved?:ReadonlySet<number>;seat?:number;team?:Team}={}):Actor|null{
  const s=this.state,seats=this.netSeats;if(!this.netSlots)return null;
  const humans=(team:Team)=>s.actors.filter(a=>a.team===team&&seats[a.id]==='human').length;
  let a:Actor|undefined;
  if(options.seat!==undefined){a=s.actors[options.seat];if(!a||seats[a.id]==='human')return null;}
  else{
   const team:Team=options.team??(humans('red')<humans('blue')?'red':'blue');
   const open=s.actors.filter(v=>seats[v.id]!=='human'&&!options.reserved?.has(v.id)&&(!options.team||v.team===team));if(!open.length)return null;
   const rank=(v:Actor)=>(v.team===team?0:10)+(seats[v.id]==='bot'?(v.health>0?0:1):2);
   a=open.sort((p,q)=>rank(p)-rank(q)||p.id-q.id)[0];
  }
  const alive=seats[a.id]==='bot'&&a.health>0&&options.seat===undefined;
  seats[a.id]='human';this.netNames[a.id]=name;
  Object.assign(a,{active:true,player:true,name,kills:0,deaths:0,money:RULES.startMoney,moving:false});
  if(!alive)Object.assign(a,{health:0,respawnAt:s.time+.001});
  this.netCtl.delete(a.id);this.netInputs.delete(a.id);return a;
 }
 /** 联网：这个人走了，位置空出来（要不要补机器人由 netFill 定）。 */
 netLeave(id:number){
  const a=this.state.actors[id];if(!this.netSlots||!a||(this.netSeats[id]??'empty')==='empty')return;
  this.netSeats[id]='empty';delete this.netNames[id];
  Object.assign(a,{active:false,player:true,health:0,moving:false,respawnAt:0});
  this.netCtl.delete(id);this.netInputs.delete(id);this.meleePending.delete(id);
 }
 /** 联网：按 netQuota 把每队的机器人补够、多的撤掉。新补的机器人等下一次复活或者下一回合才上场。reserved 是给掉线的人留着的位置。 */
 netFill(reserved?:ReadonlySet<number>){
  const s=this.state,seats=this.netSeats;if(!this.netSlots)return;
  for(const team of ['blue','red'] as const){
   const mine=s.actors.filter(a=>a.team===team);
   let want=Math.max(0,Math.min(this.netQuota,mine.length)-mine.filter(a=>seats[a.id]==='human').length);
   for(const a of mine)if(seats[a.id]==='bot'){
    if(want>0){want--;continue;}
    seats[a.id]='empty';Object.assign(a,{active:false,player:true,health:0,moving:false,respawnAt:0});this.meleePending.delete(a.id);
   }
   for(const a of mine){
    if(want<=0)break;if((seats[a.id]??'empty')!=='empty'||reserved?.has(a.id))continue;
    want--;seats[a.id]='bot';delete this.netNames[a.id];
    Object.assign(a,{active:true,player:false,name:`机器人 ${a.id+1}`,kills:0,deaths:0,money:RULES.startMoney,health:0,moving:false,respawnAt:s.time+.001});
    this.brains[a.id]=this.newBrain(a);
   }
  }
 }
 /**
  * 联网：换到另一队。照 CS 的规矩，换队的人要等下一次复活 / 下一回合才上场；战绩和钱带过去。
  * 那一队有机器人就顶掉一个机器人，否则坐空位；那一队坐满了真人就换不了，返回 null。
  */
 netSwitch(id:number,team:Team,reserved?:ReadonlySet<number>):Actor|null{
  const s=this.state,seats=this.netSeats,from=s.actors[id];
  if(!this.netSlots||!from||seats[id]!=='human'||from.team===team)return null;
  const open=s.actors.filter(v=>v.team===team&&seats[v.id]!=='human'&&!reserved?.has(v.id));if(!open.length)return null;
  const to=open.sort((p,q)=>(seats[p.id]==='bot'?0:1)-(seats[q.id]==='bot'?0:1)||p.health-q.health||p.id-q.id)[0];
  const carried={name:from.name,kills:from.kills,deaths:from.deaths,money:from.money};
  this.netLeave(id);
  seats[to.id]='human';this.netNames[to.id]=carried.name;
  Object.assign(to,{active:true,player:true,...carried,health:0,moving:false,respawnAt:s.time+.001});
  this.netCtl.delete(to.id);this.netInputs.delete(to.id);this.meleePending.delete(to.id);
  this.netFill(reserved);
  return to;
 }

 update(dt:number,input:PlayerInput=EMPTY_INPUT,allBots=false){
  const s=this.state;if(input.pause)this.setPaused(!s.paused);if(s.paused||s.phase==='menu'||s.phase==='matchEnd'||s.phase==='intermission')return;
  s.time+=dt;if(hasRespawns(s.mode))this.updateRespawns();s.hitMarker=Math.max(0,s.hitMarker-dt);s.feed=s.feed.filter(f=>s.time-f.at<10);const frozenRound=this.roundFrozen();if(!frozenRound)s.roundTime+=s.phase!=='roundEnd'&&(hasRespawns(s.mode)||s.mode==='bounty')?dt:-dt;
  if(s.phase==='roundEnd'){if(s.roundTime<=0){s.round++;this.resetRound(allBots);this.punishTeamKillers();}return;}
  this.interactionActors.clear();
  const player=s.player;const assisted=this.touchAssist.apply(player,s.actors,input,dt,s.settings.sensitivity,s.settings.aimAssist&&!allBots,s.mode);player.yaw=wrap(player.yaw+assisted.yaw);player.pitch=Math.max(-MAX_LOOK_PITCH,Math.min(MAX_LOOK_PITCH,player.pitch+assisted.pitch));player.crouched=input.crouch||!!(player.crouched&&getActiveMap().geometry?.needsCrouch?.(player.x,player.z,actorBaseY(player)));
  // 联网：其余真人的蹲下取各自的输入（视角由服务器直接写进 yaw / pitch）
  for(const [id,other] of this.netInputs){const a=s.actors[id];if(a?.player&&!this.netFrozen.has(id))a.crouched=other.crouch||!!(a.crouched&&getActiveMap().geometry?.needsCrouch?.(a.x,a.z,actorBaseY(a)));}
  for(const a of s.actors)if(a!==player||allBots)a.crouched=!!(a.crouched||getActiveMap().geometry?.needsCrouch?.(a.x,a.z,actorBaseY(a)));
  for(const a of s.actors){if(this.netFrozen.has(a.id))continue;const jump=advanceJump(a,dt,!frozenRound&&(a===player&&!allBots&&input.jump||!!this.netInputs.get(a.id)?.jump));if(jump.landed&&a.health>0)this.events.push({type:'step',actorId:a.id,crouched:a.crouched,stepSurface:getActiveMap().id==='snow'?'snow':'ground'});}
  this.separateActors();
  for(const a of s.actors){if(a.health<=0){a.moving=false;a.sprinting=false;a.moveSpeed=WALK_SPEED;continue;}advanceWeaponSwitch(a,dt,this.events);a.spread=Math.max(0,a.spread-dt*.09);if(a.cs)csTick(a.cs,dt,s.time,s.time-(a.triggerAt??-1)<.05);for(const kind of WEAPON_KINDS){const g=a.guns[kind];g.cooldown=Math.max(0,g.cooldown-dt);if(g.reloadLeft>0){g.reloadLeft=Math.max(0,g.reloadLeft-dt);if(g.reloadLeft===0){const n=Math.min(WEAPONS[kind].magazine-g.ammo,g.reserve);g.ammo+=n;g.reserve=hasUnlimitedReserve(s.mode)?WEAPONS[kind].reserve:g.reserve-n;}}}}
  // 下面这一段（到 pickupInteractHeld 那一行）是一个真人的换枪、移动、开火。单机只有 0 号，跑一遍，和原来一样；
  // 联网时每个真人各跑一遍，各用各的输入和各自的「上一把武器」这类状态（见 humanSteps）
  for(const step of this.humanSteps(input,allBots)){const player=step.actor;let input=step.input;step.enter();
  if(this.queuedStab&&(this.queuedStab.actor!==player||player.health<=0||player.weapon!=='knife'||player.shotTime!==this.queuedStab.shotTime||input.switchWeapon&&input.switchWeapon!=='knife'||input.grenade))this.queuedStab=null;
  if(player.health>0&&!allBots){
   // CS 1.6 的武器栏：1 主武器、2 手枪、3 匕首、4 手雷、5 C4；滚轮挨个换，Q 换回上一把，G 丢掉手里的
   if(player.item&&!this.carried(player).includes(player.item))this.putAway(player);
   if(input.switchWeapon&&allowsWeapon(s.mode,input.switchWeapon)&&player.inventory.includes(input.switchWeapon))this.hold(player,input.switchWeapon);
   // 原版默认（hud_fastswitch 0）：按数字键、滚轮只是在武器栏里选中，点一下左键才真的换；Q 和 G 立刻生效
   if(input.slot)this.selectSlot(player,input.slot);
   if(input.cycle)this.selectNext(player,input.cycle);
   if(s.weaponSelect&&!this.carried(player).includes(s.weaponSelect.choice))s.weaponSelect=undefined;
   if(s.weaponSelect&&input.fire){this.hold(player,s.weaponSelect.choice);s.weaponSelect=undefined;this.fireBlocked=true;}
   if(input.lastWeapon){s.weaponSelect=undefined;if(this.lastHeld&&this.carried(player).includes(this.lastHeld))this.hold(player,this.lastHeld);}
   if(input.drop){s.weaponSelect=undefined;this.dropHeld(player);}
   if(input.centerView)player.pitch=0;
   if(this.fireBlocked){if(input.fire||input.fireHeld)input={...input,fire:false,fireHeld:false};else this.fireBlocked=false;}
   this.autoPickup(player);
   if(frozenRound)input={...input,fire:false,fireHeld:false,secondaryFire:false,grenade:false,interact:false};
   if(!this.netFrozen.has(player.id)&&!frozenRound)this.movePlayer(player,input,dt);
   // 键盘鼠标照 CS 1.6：E 只管拆弹和人质；枪是走过去自动捡；C4 拿在手里按住左键安放。触屏没有这些键，仍用屏幕上的按钮
   const desk=input.inputSource==='mouse';
   if(input.reload&&!player.item)this.reload(player);
   if(input.grenade)this.throwGrenade(player);
   if(input.interact){const objective=objectiveInteraction(s,player);if(objective){if(!(desk&&objective.kind==='plant')&&(s.mode!=='hostageRescue'||!this.pickupInteractHeld))this.interact(player);}else if(!desk&&!this.pickupInteractHeld)this.pickupWeapon(player);}
   // A secondary press during a slash is a deliberate next attack. Retain one
   // intent through recovery instead of dropping it and repeating primary fire.
   if(player.item==='grenade'){
    // 原版：按住左键拉环，松开才扔出去
    const down=input.fire||!!input.fireHeld;
    if(down){if(s.time-(player.itemAt??0)>.35)player.itemPrimed=true;}
    else if(player.itemPrimed){player.itemPrimed=false;if(this.throwGrenade(player)){player.itemAt=s.time+.3;if(player.grenades<=0)this.putAway(player);}}
   }
   else if(player.item==='c4'){if((input.fire||input.fireHeld)&&objectiveInteraction(s,player)?.kind==='plant')this.interactionActors.add(player.id);}
   else{
   if(input.secondaryFire&&player.weapon==='knife'&&!input.grenade)this.queuedStab={actor:player,shotTime:player.shotTime};
   if(this.queuedStab){if(this.fire(player,'stab'))this.queuedStab=null;}
   else if(input.fire){this.fire(player);}}if(player.moving&&!isAirborne(player)&&player.sprinting){this.footTimer-=dt;if(this.footTimer<=0){this.footTimer=player.crouched?.62:.38*WALK_SPEED/Math.max(1.5,player.moveSpeed??WALK_SPEED);this.events.push({type:'step',actorId:player.id,crouched:player.crouched,stepSurface:getActiveMap().id==='snow'?'snow':'ground'});}}
  }
  this.pickupInteractHeld=input.interact;
  step.leave();}
  for(const a of s.actors)if((!a.player||allBots)&&a.health>0&&(s.phase==='playing'||s.phase==='planted')){
   if(frozenRound){a.moving=false;continue;}
   this.bot(a,dt,allBots);
   if(a.moving){this.botFootTimers[a.id]-=dt;if(this.botFootTimers[a.id]<=0){this.botFootTimers[a.id]=a.crouched?.62:.46;this.events.push({type:'step',actorId:a.id,crouched:a.crouched,stepSurface:getActiveMap().id==='snow'?'snow':'ground'});}}
   else this.botFootTimers[a.id]=.07+a.id*.031;
  }
  this.separateActors();
  this.updateMelee();this.updateBomb(dt);this.updateGrenades(dt);this.updateRescue(dt);
  if(player.health<=0){s.weaponSelect=undefined;s.spectating=s.mode==='armsRace'?null:s.actors.find(a=>a.team==='blue'&&a.health>0)||null;}
  if(s.mode==='defense')this.updateDefense(dt);
  else if(s.mode==='bounty')this.checkBounty();
  else if(this.netWaiting){/* 联网的回合制房间里有一队还没有人：先不判输赢，等人齐了由房间重新开局 */}
  else if(s.mode==='demolition'||s.mode==='hostageRescue'||s.mode==='elimination')this.checkRound();
 }
 private updateRespawns(){
  const s=this.state;
  for(const a of s.actors){
   if(a.health>0||this.netSlots>0&&a.active===false)continue;
   if(!a.respawnAt){a.respawnAt=s.time+RESPAWN_DELAY;continue;}
   if(s.time<a.respawnAt)continue;
   const point=chooseRespawn(a,s.actors,s.mode);
   Object.assign(a,point,{health:100,armor:0,y:point.y??0,groundY:point.y??0,verticalSpeed:0,velX:0,velZ:0,climbing:false,crouched:false,moving:false,sprinting:false,moveSpeed:WALK_SPEED,pitch:0,yaw:point.yaw??(point.z>0?0:Math.PI),grenades:1,grenadePurchases:0,throwTime:-10,shotTime:-10,hurtTime:-10,spread:0,hasBomb:false,defuseKit:false,respawnAt:0,spawnedAt:s.time,spawnProtectionUntil:s.time+SPAWN_PROTECTION});
   a.item=undefined;if(a.player){if(this.netSlots>0)this.netCtl.delete(a.id);else this.lastHeld=null;}
   for(const kind of WEAPON_KINDS)a.guns[kind]=this.gun(kind);
   if(s.mode==='armsRace'){a.grenades=0;this.equipRaceStage(a);}
   this.equipRestricted(a);resetWeaponSwitch(a);
   this.brains[a.id]=this.newBrain(a);
   if(a.player){s.spectating=null;s.hitMarker=0;this.pickupInteractHeld=false;}
   this.events.push({type:'respawn',actorId:a.id});
  }
  s.pickups=s.pickups.filter(p=>p.expiresAt===undefined||p.expiresAt>s.time);
  const drops=s.pickups.filter(p=>p.expiresAt!==undefined);
  if(drops.length>32){const remove=new Set(drops.slice(0,drops.length-32).map(p=>p.id));s.pickups=s.pickups.filter(p=>!remove.has(p.id));}
  if(s.mode==='deathmatch'&&s.time>=this.supplyAt){
   this.supplyAt=s.time+20;
   for(const p of createMapPickups())addGroundWeapon(s.pickups,p);
  }
 }
 /** 现在手里拿的：枪、刀，或者手雷、C4。 */
 heldOf(a:Actor):WeaponKind|HeldItem{return a.item??a.weapon;}
 slotOf(held:WeaponKind|HeldItem):number{return held==='grenade'?4:held==='c4'?5:weaponSlot(held);}
 /** 身上带着的东西，按 CS 1.6 的栏位顺序排：主武器、手枪、匕首、手雷、C4。 */
 carried(a:Actor):(WeaponKind|HeldItem)[]{
  const s=this.state,list:(WeaponKind|HeldItem)[]=WEAPON_KINDS.filter(kind=>a.inventory.includes(kind)&&allowsWeapon(s.mode,kind)).sort((p,q)=>weaponSlot(p)-weaponSlot(q));
  if(a.grenades>0&&s.mode!=='armsRace'&&!restrictedWeapon(s.mode))list.push('grenade');
  if(a.hasBomb&&s.mode==='demolition'&&s.bomb.status==='carried')list.push('c4');
  return list;
 }
 private hold(a:Actor,next:WeaponKind|HeldItem){
  const now=this.heldOf(a);if(next===now)return;
  a.guns[a.weapon].reloadLeft=0; // 换武器会打断换弹，和原版一样
  this.lastHeld=now;this.meleePending.delete(a.id);this.queuedStab=null;a.itemPrimed=false;
  if(next==='grenade'||next==='c4'){a.item=next;a.itemAt=this.state.time;}
  else if(a.item){a.item=undefined;drawWeapon(a,next);}
  else setEquippedWeapon(a,next);
 }
 /** 数字键：在武器栏里选中这个栏位的第一件；再按一次同一个键，选栏位里的下一件。 */
 private selectSlot(a:Actor,slot:number){
  const s=this.state,options=this.carried(a).filter(held=>this.slotOf(held)===slot);if(!options.length)return;
  const current=s.weaponSelect?.slot===slot?options.indexOf(s.weaponSelect.choice):-1;
  s.weaponSelect={slot,choice:options[(current+1)%options.length]};
  if(this.fastSwitch&&options.length===1){this.hold(a,options[0]);s.weaponSelect=undefined;}
 }
 /** 滚轮：从正选着的（没在选就从手里拿的）往下一件 / 上一件。 */
 private selectNext(a:Actor,step:number){
  const s=this.state,all=this.carried(a);if(!all.length)return;const index=all.indexOf(s.weaponSelect?.choice??this.heldOf(a));
  const choice=all[index<0?0:(index+(step>0?1:-1)+all.length)%all.length];s.weaponSelect={slot:this.slotOf(choice),choice};
 }
 /**
  * 电台指令（Z / X 菜单）：follow 跟着我，hold 守在现在站的地方，fallback 撤回出生点，go 取消前面的指令、各自去打。
  * 返回每个活着的队友听不听（手上有安包、拆弹这类任务的不听）。
  */
 radioOrder(kind:'follow'|'hold'|'fallback'|'go'):{id:number;obeys:boolean}[]{
  const s=this.state,me=s.player,mates=s.actors.filter(a=>a.team===me.team&&a!==me&&!a.player&&a.health>0&&a.active!==false);
  if(s.mode==='armsRace')return [];
  if(kind==='go')this.squadOrder=null;
  else{
   const spawns=me.team==='blue'?getActiveMap().blueSpawns:getActiveMap().redSpawns;
   this.squadOrder={kind,until:s.time+(kind==='fallback'?15:kind==='hold'?30:45),posts:new Map(mates.map(a=>{const p=kind==='fallback'&&spawns.length?spawns[a.id%spawns.length]:a;return [a.id,{x:p.x,z:p.z,y:kind==='fallback'?p.y??0:actorBaseY(a)}];}))};
  }
  return mates.map(a=>({id:a.id,obeys:kind==='go'||!this.brains[a.id]?.onMission}));
 }
 /** 这个栏位（1 主武器、2 手枪）里的枪 */
 gunInSlot(slot:1|2,actor=this.state.player):WeaponKind|undefined{return actor.inventory.find(kind=>kind!=='knife'&&weaponSlot(kind)===slot);}
 /** 买子弹，照原版：逗号键买一个主武器弹匣、句号键买一个手枪弹匣；菜单里的 6、7 是一直买到带满（full）。返回花了多少钱，0 是没买成。 */
 purchaseAmmo(slot:1|2,full=false,actor=this.state.player):number{
  if(!purchaseWindow(this.state,actor).allowed)return 0;
  const kind=this.gunInSlot(slot,actor),clip=kind&&AMMO_CLIPS[kind];if(!kind||!clip)return 0;
  const gun=actor.guns[kind],max=LOADOUTS[kind].reserve;let spent=0;
  while(gun.reserve<max&&actor.money>=clip.price){gun.reserve=Math.min(max,gun.reserve+clip.rounds);actor.money-=clip.price;spent+=clip.price;if(!full)break;}
  if(spent)this.events.push({type:'buy',actorId:actor.id,item:'ammo',amount:spent});
  return spent;
 }
 /** 夜视仪（购买菜单 B-8-7，$1250）：买了以后按 N 开关；活着进下一回合还带着。 */
 purchaseNightVision(actor=this.state.player):boolean{
  if(!purchaseWindow(this.state,actor).allowed||actor.nightVision||actor.money<1250)return false;
  actor.money-=1250;actor.nightVision=true;this.events.push({type:'buy',actorId:actor.id,item:'nightvision',amount:1250});return true;
 }
 /** 手雷扔完了、C4 放下了：换回最好的那把（主武器 > 手枪 > 匕首）。 */
 private putAway(a:Actor){
  const best=this.carried(a).find(held=>held!=='grenade'&&held!=='c4') as WeaponKind|undefined;
  a.item=undefined;a.itemPrimed=false;drawWeapon(a,best??a.weapon);
 }
 /** G：把手里的枪（或 C4）丢到面前的地上。匕首和手雷丢不掉，和原版一样。 */
 private dropHeld(a:Actor){
  const s=this.state,held=this.heldOf(a);if(held==='knife'||held==='grenade'||a.health<=0)return;
  if(held!=='c4'&&(!allowsPickups(s.mode)||!a.inventory.some(kind=>kind!==held&&allowsWeapon(s.mode,kind))))return;
  // 往前扔出一小段，被墙挡住就落在墙根
  let spot:{x:number;z:number;y?:number}={x:a.x,z:a.z,y:a.y};
  for(let i=0;i<6;i++)spot=moveBody(spot.x,spot.z,-Math.sin(a.yaw)*.3,-Math.cos(a.yaw)*.3,undefined,spot.y??a.y,false);
  if(held==='c4'){
   const b=s.bomb;a.hasBomb=false;b.status='dropped';b.carrierId=null;b.planterId=null;b.plantProgress=0;b.plantSite=null;b.x=spot.x;b.y=spot.y??actorBaseY(a);b.z=spot.z;
   this.bombGuard={id:a.id,until:s.time+1.5};this.events.push({type:'bombDrop',actorId:a.id,x:b.x,y:b.y,z:b.z});this.putAway(a);return;
  }
  const gun=a.guns[held];gun.reloadLeft=0;
  const id=this.nextPickupId++;s.pickups.push({id,weapon:held,x:spot.x,y:spot.y??a.y,z:spot.z,ammo:gun.ammo,reserve:gun.reserve,...(s.mode==='deathmatch'?{expiresAt:s.time+45}:{})});
  this.dropGuard={id,until:s.time+1.2};
  a.inventory=a.inventory.filter(kind=>kind!==held);
  const next=this.carried(a).find(other=>other!=='grenade'&&other!=='c4') as WeaponKind|undefined;
  if(next){this.lastHeld=null;this.meleePending.delete(a.id);this.queuedStab=null;setEquippedWeapon(a,next);}
 }
 /** CS 1.6：走到枪上，那个栏位空着就自动捡起来；栏位里已经有枪，得先按 G 丢掉。 */
 private autoPickup(a:Actor){
  const s=this.state;if(!allowsPickups(s.mode)||!s.pickups.length||a.health<=0)return;
  const pickup=s.pickups.find(p=>{
   if(this.dropGuard&&this.dropGuard.id===p.id&&s.time<this.dropGuard.until)return false;
   if(a.inventory.some(kind=>weaponSlot(kind)===weaponSlot(p.weapon)))return false;
   const dx=p.x-a.x,dz=p.z-a.z,d=Math.hypot(dx,dz);
   return d<1&&Math.abs((p.y??0)-(a.y??0))<1.2&&!(d>.001&&wallDistance(a.x,(p.y??0)+.25,a.z,dx/d,0,dz/d)<d-.04);
  });
  if(!pickup)return;
  const gun=a.guns[pickup.weapon];gun.ammo=pickup.ammo;gun.reserve=pickup.reserve;gun.reloadLeft=0;gun.cooldown=Math.max(gun.cooldown,.25);
  a.inventory.push(pickup.weapon);s.pickups.splice(s.pickups.indexOf(pickup),1);
  this.events.push({type:'weaponPickup',actorId:a.id,weapon:pickup.weapon,x:pickup.x,z:pickup.z});
  // 捡到主武器，或者手里只有刀，就直接换上
  if(!a.item&&(weaponSlot(pickup.weapon)===1||a.weapon==='knife'))this.hold(a,pickup.weapon);
 }
 pickupWeapon(actor=this.state.player):boolean{if(!allowsPickups(this.state.mode))return false;const pickup=nearestPickup(this.state,actor);if(!pickup)return false;return takePickup(this.state,actor,pickup,this.events);}
 private nearestSite(a:Actor):ObjectiveSite|null{return this.state.sites.find(site=>insideBombSite(a,site))??null;}
 private interact(a:Actor){
  const s=this.state,interaction=objectiveInteraction(s,a);if(!interaction)return false;
  if(s.mode==='hostageRescue'){
   const h=s.rescue!.hostages.find(h=>h.id===interaction.targetId)!;
   const following=h.leaderId!==a.id;h.leaderId=following?a.id:null;h.status=following?'following':'waiting';h.moving=false;
   this.events.push({type:following?'hostageFollow':'hostageWait',actorId:a.id,targetId:h.id,x:h.x,y:h.y,z:h.z});return true;
  }
  this.interactionActors.add(a.id);return true;
 }
 private updateBomb(dt:number){
  const s=this.state,b=s.bomb;if(s.mode!=='demolition')return;
  if(b.status==='carried'){
   const carrier=s.actors.find(a=>a.id===b.carrierId);
   if(carrier){b.x=carrier.x;b.y=actorBaseY(carrier);b.z=carrier.z;}
   if(!carrier||carrier.health<=0){if(carrier)carrier.hasBomb=false;b.status='dropped';b.carrierId=null;b.plantProgress=0;b.planterId=null;this.events.push({type:'bombDrop',actorId:carrier?.id,x:b.x,y:b.y,z:b.z});}
   else {
    const site=this.nearestSite(carrier),eligible=this.interactionActors.has(carrier.id)&&site&&!carrier.moving&&!isAirborne(carrier)&&s.time-carrier.shotTime>dt*.9;
    if(eligible){
     if(b.planterId!==carrier.id||b.plantSite!==site.id){b.planterId=carrier.id;b.plantSite=site.id;b.plantProgress=0;this.events.push({type:'plantStart',actorId:carrier.id,site:site.id});}
     b.plantProgress=Math.min(1,(b.plantProgress??0)+Math.min(dt,Math.max(0,s.roundTime+dt))/PLANT_SECONDS);
     if(b.plantProgress>=1-1e-8){carrier.hasBomb=false;b.status='planted';b.carrierId=null;b.site=site.id;b.timer=RULES.c4Seconds;b.progress=0;b.defuserId=null;b.planterId=null;b.plantProgress=0;s.phase='planted';this.events.push({type:'plantComplete',actorId:carrier.id,x:b.x,y:b.y,z:b.z,site:site.id});return;}
    }else {b.planterId=null;b.plantProgress=0;b.plantSite=null;}
   }
  }
  if(b.status==='dropped'){
   const pickup=s.actors.find(a=>a.faction==='t'&&a.health>0&&!a.hasBomb&&!(this.bombGuard&&this.bombGuard.id===a.id&&s.time<this.bombGuard.until)&&objectiveReachable(a,b,1.1));
   if(pickup){pickup.hasBomb=true;b.status='carried';b.carrierId=pickup.id;this.events.push({type:'bombPickup',actorId:pickup.id,x:b.x,y:b.y,z:b.z});}
  }
  if(b.status!=='planted')return;
  const candidates=s.actors.filter(a=>a.faction==='ct'&&a.health>0&&this.interactionActors.has(a.id)&&!a.moving&&!isAirborne(a)&&s.time-a.shotTime>dt*.9&&objectiveReachable(a,b,2.4));
  const defuser=candidates.find(a=>a.id===b.defuserId)??candidates[0];
  if(!defuser){b.defuserId=null;b.progress=0;}
  else{
   if(b.defuserId!==defuser.id){b.defuserId=defuser.id;b.progress=0;this.events.push({type:'defuseStart',actorId:defuser.id,x:b.x,y:b.y,z:b.z});}
   const seconds=defuser.defuseKit?KIT_DEFUSE_SECONDS:DEFUSE_SECONDS,remaining=(1-b.progress)*seconds;
   if(remaining<=dt+1e-8&&remaining<b.timer-1e-8){b.progress=1;b.status='defused';b.defuserId=null;this.events.push({type:'defuseComplete',actorId:defuser.id,site:b.site??undefined});return;}
   b.progress=Math.min(1,b.progress+Math.min(dt,b.timer)/seconds);
  }
  const before=b.timer;b.timer=b.timer-dt<=1e-8?0:b.timer-dt;
  if(Math.ceil(b.timer)!==Math.ceil(before))this.events.push({type:'bombTick',x:b.x,y:(b.y??0)+.12,z:b.z});
  if(b.timer<=0){
   b.status='exploded';b.defuserId=null;const origin={x:b.x,y:(b.y??0)+.12,z:b.z};this.events.push({type:'bombExplode',...origin,site:b.site??undefined});
   for(const target of s.actors){if(target.health<=0)continue;const blast=sampleBombBlast(origin,target);if(blast.damage>0)this.damage(target,target,blast.damage,false,undefined,origin,'bomb');}
  }
 }
 private updateRescue(dt:number){
  const s=this.state,rescue=s.rescue,geometry=getActiveMap().geometry;if(s.mode!=='hostageRescue'||!rescue||!geometry)return;
  for(const h of rescue.hostages){
   if(h.status==='rescued')continue;
   let follower=this.hostageActors.get(h.id);
   if(!follower){const actor={...s.player,...h,id:100+h.id,player:false,health:100,groundY:h.y,verticalSpeed:0,climbing:false} as Actor;follower={actor,brain:this.newBrain(actor)};this.hostageActors.set(h.id,follower);}
   const {actor,brain}=follower;Object.assign(actor,{x:h.x,y:h.y,z:h.z,yaw:h.yaw,crouched:h.crouched});actor.moving=false;
   const leader=s.actors.find(a=>a.id===h.leaderId&&a.health>0&&a.faction==='ct');
   if(!leader){h.status='waiting';h.leaderId=null;h.moving=false;continue;}
   actor.crouched=false;advanceJump(actor,dt);brain.repath-=dt;
   if(Math.hypot(actor.x-leader.x,actor.z-leader.z)>1.15||Math.abs(actorBaseY(actor)-actorBaseY(leader))>.6)this.botMove(actor,brain,leader,dt,3.65,true);
   Object.assign(h,{x:actor.x,y:actorBaseY(actor),z:actor.z,yaw:actor.yaw,moving:actor.moving,crouched:actor.crouched});
   const zone=rescue.zones.find(zone=>objectiveReachable(h,zone,zone.radius,1.2));
   if(zone){h.status='rescued';h.leaderId=null;h.moving=false;rescue.rescued++;leader.money=Math.min(16000,leader.money+300);this.events.push({type:'hostageRescued',actorId:leader.id,targetId:h.id,x:h.x,y:h.y,z:h.z});}
  }
 }

  fire(a:Actor,attack:MeleeAttack='slash'){
  const s=this.state,g=a.guns[a.weapon],w=WEAPONS[a.weapon];
  if(a.player&&a.weapon!=='knife')a.triggerAt=s.time;if(!weaponReady(a)||!allowsWeapon(s.mode,a.weapon)||!a.inventory.includes(a.weapon)||(s.phase!=='playing'&&s.phase!=='planted')||s.paused||a.health<=0||g.cooldown>0||g.reloadLeft>0)return false;
  if(a.weapon==='knife'){if(this.meleePending.has(a.id))return false;const spec=MELEE_ATTACKS[attack];a.spawnProtectionUntil=0;g.cooldown=spec.interval;a.shotTime=s.time;a.meleeAttack=attack;this.meleePending.set(a.id,{at:s.time+spec.contactDelay,startedAt:s.time,attack});this.events.push({type:'melee',actorId:a.id,weapon:'knife',meleeAttack:attack,x:a.x,y:eyeHeight(a),z:a.z});return true;}
  if(g.ammo<=0){this.reload(a);return false;}a.spawnProtectionUntil=0;g.ammo--;g.cooldown=w.interval;a.shotTime=s.time;
  const spread=(w.spread+a.spread+(a.moving?.026:0))*(a.crouched?.55:1)*(a.player?1:1.25);
  // The player's gun follows the Counter-Strike 1.6 rules: spread from stance and accuracy, bullets leave along view + punch angle.
  const cs=a.player&&CS_WEAPONS[a.weapon]?(a.cs&&a.cs.weapon===a.weapon?a.cs:(a.cs=newCsGun(a.weapon))):undefined;
  const stance={air:isAirborne(a),speed:a.moving?(a.moveSpeed??WALK_SPEED)/UNIT:0,duck:!!a.crouched};
  const csCone=cs?csSpread(cs,stance,this.scoped):0,punch=csPunch(cs);
  // CS 1.6 style tracers are readable accents, not a laser beam for every shot.
  const tracer=a.player?this.random()<.62:this.random()<.18;
  const firedWeapon=a.weapon;
  for(let pellet=0;pellet<w.pellets;pellet++){
   if(a.weapon!==firedWeapon||(s.phase as GameSnapshot['phase'])==='matchEnd')break;
   const dir=cs?direction(a.yaw+punch.yaw+csScatter(()=>this.random())*csCone,a.pitch+punch.pitch+csScatter(()=>this.random())*csCone):direction(a.yaw+(this.random()-.5)*spread,a.pitch+(this.random()-.5)*spread),oy=eyeHeight(a);
   const wall=wallDistance(a.x,oy,a.z,dir.x,dir.y,dir.z);let distance=Math.min(75,wall),victim:Actor|undefined,hitRegion:HitRegion='chest';
   for(const b of s.actors){if(b.id===a.id||b.health<=0)continue;const hit=rayActorHit(b,a.x,oy,a.z,dir.x,dir.y,dir.z);if(hit&&hit.distance<distance){distance=hit.distance;victim=b;hitRegion=hit.region;}}
   const end={x:a.x+dir.x*distance,y:oy+dir.y*distance,z:a.z+dir.z*distance};
   if(pellet===0)this.suppressNearShot(a,dir,oy,distance);
   if(pellet===0)this.events.push({type:'shot',actorId:a.id,weapon:a.weapon,x:a.x,y:oy,z:a.z,endX:end.x,endY:end.y,endZ:end.z,pelletCount:w.pellets,tracer});
   if(!victim&&wall<75)this.events.push({type:'impact',actorId:a.id,...end,weapon:a.weapon,surface:impactSurface(end.x,end.y,end.z)});
   if(victim&&(areEnemies(a,victim,s.mode)||RULES.friendlyFire&&victim!==a)){const falloff=(a.weapon==='shotgun'?Math.max(.25,1-distance/32):1)*csFalloff(a.weapon,distance);this.damage(a,victim,hitRegionDamage(w,hitRegion,falloff),hitRegion==='head',end,a,'combat',hitRegion);}
  }
  a.spread=Math.min(.09,a.spread+.011);
  if(cs)csAfterShot(cs,stance,s.time,()=>this.random());
  else if(a.player)a.pitch=Math.min(MAX_LOOK_PITCH,a.pitch+(a.weapon==='shotgun'?.035:a.weapon==='smg'?.004:a.weapon==='rifle'?.006:.012));
  return true;
 }
 /** Near misses only count along the unobstructed, actually travelled shot.
  * Pressure changes tactics, never weapon damage or accuracy. */
 private suppressNearShot(shooter:Actor,dir:{x:number;y:number;z:number},eye:number,distance:number){
  for(const target of this.state.actors){
   if(target.health<=0||!areEnemies(shooter,target,this.state.mode))continue;
   const b=this.brains[target.id];if(!b)continue;
   const dx=target.x-shooter.x,dy=actorBaseY(target)+(target.crouched?.8:1.25)-eye,dz=target.z-shooter.z;
   const along=dx*dir.x+dy*dir.y+dz*dir.z;
   if(along<=.5||along>distance)continue;
   if(Math.hypot(dx-dir.x*along,dy-dir.y*along,dz-dir.z*along)<1.15&&tacticalLineClear(shooter,target,eye-actorBaseY(shooter),target.crouched?.8:1.25))b.pressure=Math.min(1,b.pressure+.24);
  }
 }
 /** Small debug snapshot; the renderer only exposes it behind ?debug. */
 botDiagnostics(){return this.state.actors.filter(a=>a.health>0).map(a=>{
  const b=this.brains[a.id];return {id:a.id,role:b?.squadRole,action:b?.tactic,supportId:b?.supportId,pressure:+(b?.pressure??0).toFixed(2),cover:b?.cover??null,move:b?.reposition??null};
 });}
 /** Resolve one contact per attack, using the current pose and solid occlusion. */
 private updateMelee(){
  const s=this.state;
  for(const [id,pending] of this.meleePending){
   const {at,startedAt,attack}=pending,spec=MELEE_ATTACKS[attack];
   const a=s.actors.find(actor=>actor.id===id);
   if(!a||a.health<=0||a.weapon!=='knife'||a.shotTime!==startedAt){this.meleePending.delete(id);continue;}
   if(s.time+1e-8<at)continue;
   this.meleePending.delete(id);
   const oy=eyeHeight(a);let nearest=spec.range,victim:Actor|undefined,point:{x:number;y:number;z:number}|undefined;
   // Slash sweeps a wider arc; stab stays close to the crosshair. Each ray stops at cover or an ally.
   for(const offset of spec.yawOffsets){
    const d=direction(a.yaw+offset,a.pitch);let distance=Math.min(spec.range,wallDistance(a.x,oy,a.z,d.x,d.y,d.z)),hit:Actor|undefined;
    for(const b of s.actors){if(b===a||b.health<=0)continue;const base=actorBaseY(b),h=(b.crouched?1.2:1.8)+base;
     const t=rayBox(a.x,oy,a.z,d.x,d.y,d.z,b.x-.28,base+.08,b.z-.28,b.x+.28,h,b.z+.28);
     if(t<distance){distance=t;hit=b;}
    }
    if(hit&&distance<nearest){nearest=distance;victim=hit;point={x:a.x+d.x*distance,y:oy+d.y*distance,z:a.z+d.z*distance};}
   }
   if(victim&&(areEnemies(a,victim,s.mode)||RULES.friendlyFire&&victim!==a))this.damage(a,victim,spec.damage,false,point);
  }
 }
 private damage(a:Actor,victim:Actor,amount:number,headshot=false,point?:{x:number;y:number;z:number},origin:{x:number;z:number}=a,cause:'combat'|'bomb'='combat',hitRegion?:HitRegion){
  if(victim.health<=0||(victim.spawnProtectionUntil??0)>this.state.time)return;const s=this.state,healthBefore=victim.health;
   // 打在队友身上（开了 mp_friendlyfire 才会走到这儿）：伤害按原版算 35%。C4 爆炸不分敌我，不打折
   const teamAttack=a!==victim&&a.team===victim.team&&s.mode!=='armsRace'&&cause==='combat';if(teamAttack)amount*=.35;
  /* Kevlar covers chest, stomach and arms; there is no helmet item, so the head and legs are bare. Blast damage is absorbed everywhere. */const armored=victim.armor>0&&(cause==='bomb'||hitRegion===undefined||hitRegion==='chest'||hitRegion==='abdomen'||hitRegion==='arm');const kevlar=armored?csArmor(amount,victim.armor,cause==='combat'?a.weapon:undefined):{damage:amount,armor:victim.armor};const absorbed=victim.armor-Math.round(kevlar.armor);victim.armor=Math.round(kevlar.armor);victim.health=Math.max(0,victim.health-Math.round(kevlar.damage));victim.hurtTime=s.time;
  if(a.player&&a!==victim)s.hitMarker=.14;if(victim.player)s.damageAngle=Math.atan2(origin.x-victim.x,origin.z-victim.z)+victim.yaw;
  // Remember the hit's source once; unseen attackers are never tracked through walls.
  const brain=this.brains[victim.id];
  if(brain&&victim.health>0&&areEnemies(a,victim,s.mode)){
   const x=Math.round(origin.x),z=Math.round(origin.z);
   brain.pressure=Math.max(brain.pressure,.45);brain.senseAt=0;
   brain.attacker={id:origin===a?a.id:-1,x,z,until:s.time+3.5,turnUntil:s.time+1.2};
   brain.memory={x,z,until:s.time+3.5};brain.reposition=null;brain.patrolPause=0;brain.repath=0;
  }
  const impactLength=Math.hypot(victim.x-origin.x,victim.z-origin.z)||1;
  this.events.push({type:'hit',actorId:a.id,targetId:victim.id,hitRegion,healthDamage:healthBefore-victim.health,armorDamage:absorbed,meleeAttack:origin===a&&a.weapon==='knife'?a.meleeAttack:undefined,headshot,surface:'character',weapon:origin===a?a.weapon:undefined,normalX:(victim.x-origin.x)/impactLength,normalZ:(victim.z-origin.z)/impactLength,...point});
  if(victim.health===0){const dropped=allowsPickups(s.mode)?dropWeapon(victim,this.nextPickupId++):null;if(dropped){if(s.mode==='deathmatch')dropped.expiresAt=s.time+45;addGroundWeapon(s.pickups,dropped);}if(cause!=='bomb')killEconomy(a,victim,s.mode);if(a!==victim){if(teamAttack){a.kills--;a.money=Math.max(0,a.money-3300);a.teamKills=(a.teamKills??0)+1;if(RULES.tkPunish){if(hasRespawns(s.mode))this.slay(a);else this.tkPending.add(a.id);}}else{a.kills++;if(a.player)s.totalKills++;}}victim.deaths++;if(victim.player)s.totalDeaths++;
   if(hasRespawns(s.mode)){victim.respawnAt=s.time+RESPAWN_DELAY;if(isTeamDeathmatch(s.mode)&&areEnemies(a,victim,s.mode)){if(a.team==='blue')s.blueScore++;else s.redScore++;}}
   s.feed.push({killer:cause==='bomb'?'炸弹爆炸':a===victim?'自己的手雷':a.name,victim:victim.name,team:a.team,headshot,at:s.time});this.events.push({type:'kill',actorId:a.id,targetId:victim.id,headshot});
   if(s.mode==='armsRace'&&areEnemies(a,victim,s.mode)&&cause==='combat'&&origin===a)this.raceKill(a);
   if(s.mode==='defense'&&a.player&&areEnemies(a,victim,s.mode)&&a.health>0)a.health=Math.min(100,a.health+(s.defense?.upgrades.heal??0)*6);
  }
 }
 throwGrenade(a:Actor,lookPitch=a.pitch){
  const s=this.state;if(!(a.item==='grenade'||weaponReady(a))||s.mode==='armsRace'||restrictedWeapon(s.mode)||(s.phase!=='playing'&&s.phase!=='planted')||s.paused||a.health<=0||a.grenades===0||a.guns[a.weapon].reloadLeft>0)return false;
  this.meleePending.delete(a.id);if(a.player)this.queuedStab=null;if(a.weapon==='knife')a.shotTime=-10;
  a.spawnProtectionUntil=0;a.grenades--;a.throwTime=s.time;a.guns[a.weapon].cooldown=Math.max(.55,a.guns[a.weapon].cooldown);
  const g=this.grenadeLaunch(a,lookPitch);
  // 出手的位置、方向、速度照 CS 1.6（见 grenades.ts）；前面贴着墙时不会把雷放到墙里去
  s.grenades.push({id:++this.grenadeId,ownerId:a.id,...g,fuse:GRENADE.fuse,bounces:0});
  this.events.push({type:'grenadeThrow',actorId:a.id,x:a.x,y:eyeHeight(a),z:a.z});return true;
 }
 private grenadeLaunch(a:Actor,lookPitch:number){
  const t=grenadeThrow(lookPitch),d=direction(a.yaw,t.pitch),oy=eyeHeight(a);
  const reach=Math.max(0,Math.min(GRENADE.forward,wallDistance(a.x,oy,a.z,d.x,d.y,d.z)-.12));
  return {x:a.x+d.x*reach,y:oy+d.y*reach,z:a.z+d.z*reach,vx:d.x*t.speed+(a.velX??0),vy:d.y*t.speed+(a.verticalSpeed??0),vz:d.z*t.speed+(a.velZ??0)};
 }
 /** 机器人扔雷：试几个抬头 / 低头的角度，各自按真的弹道算到爆炸，挑炸点离目标最近的那个 */
 private botThrowPitch(a:Actor,target:Actor){
  const stride=getActiveMap().geometry?.15:.04,ty=actorBaseY(target)+.9;let best=a.pitch,miss=Infinity;
  for(let pitch=-1.2;pitch<=.5;pitch+=.1){
   const g={id:0,ownerId:a.id,...this.grenadeLaunch(a,pitch),fuse:GRENADE.fuse,bounces:0};
   for(let t=0;t<GRENADE.fuse;t+=1/30)advanceGrenade(g,1/30,stride);
   const d=Math.hypot(g.x-target.x,g.y-ty,g.z-target.z);if(d<miss){miss=d;best=pitch;}
  }
  return best;
 }
 private updateGrenades(dt:number){
  const s=this.state;for(let i=s.grenades.length-1;i>=0;i--){const g=s.grenades[i];advanceGrenade(g,dt);g.fuse-=dt;if(g.fuse>0)continue;
   const owner=s.actors[g.ownerId];this.events.push({type:'explosion',actorId:owner.id,x:g.x,y:g.y,z:g.z});
   for(const target of s.actors){if(target.health<=0||(target.team===owner.team&&target!==owner&&!RULES.friendlyFire))continue;
    const blast=sampleBlast(g,target);
    if(blast.damage>0)this.damage(owner,target,blast.damage,false,undefined,g);}
   s.grenades.splice(i,1);
  }
 }
 private separateActors(){const actors=this.state.actors;for(let pass=0;pass<3;pass++)for(let i=0;i<actors.length;i++)for(let j=i+1;j<actors.length;j++){const a=actors[i],b=actors[j];if(a.health<=0||b.health<=0||Math.abs(actorBaseY(a)-actorBaseY(b))>1.8)continue;let dx=b.x-a.x,dz=b.z-a.z,d=Math.hypot(dx,dz);if(d>=.65)continue;if(d<.001){dx=i%2?1:-1;dz=0;d=1;}const amount=(.65-Math.hypot(b.x-a.x,b.z-a.z))*.51;const pa=moveBody(a.x,a.z,-dx/d*amount,-dz/d*amount,undefined,a.y,a.crouched),pb=moveBody(b.x,b.z,dx/d*amount,dz/d*amount,undefined,b.y,b.crouched);a.x=pa.x;a.z=pa.z;if(pa.y!==undefined)a.y=pa.y;b.x=pb.x;b.z=pb.z;if(pb.y!==undefined)b.y=pb.y;}}
 private visibleHeight(a:Actor,target:Actor):number|null {const oy=eyeHeight(a),h=actorHitHeight(target);for(const ty of [h*.64+actorBaseY(target),h-.12+actorBaseY(target)]){const dx=target.x-a.x,dz=target.z-a.z,dy=ty-oy,n=Math.hypot(dx,dy,dz);if(n<.01||wallDistance(a.x,oy,a.z,dx/n,dy/n,dz/n)>n-.15)return ty;}return null;}
 /** 路线缓存：目标改变或路线失效才重算，避免每帧执行寻路。 */
 private botMove(a:Actor,b:Brain,goal:{x:number;z:number;y?:number},dt:number,speed=2.5,groundOnly=false){
  const geometry=getActiveMap().geometry;
  groundOnly ||= this.state.mode==='hostageRescue'&&!!this.state.rescue?.hostages.some(h=>h.status==='following'&&h.leaderId===a.id);
  const segment=(x:number,z:number,tx:number,tz:number,r=.4,y?:number,ty?:number)=>groundOnly&&geometry?.groundSegment?geometry.groundSegment(x,z,tx,tz,y,ty):walkSegmentClear(x,z,tx,tz,r,y,ty);
  const path=groundOnly&&geometry?.groundPath?geometry.groundPath.bind(geometry):findPath;
  if(groundOnly){a.crouched=false;a.climbing=false;}
  const key=`${groundOnly?'ground:':''}${Math.round(goal.x)},${Math.round(goal.z)},${Math.round((goal.y??a.y??0)*2)}`;
  if(b.repath<=0||b.goal!==key){
   b.path=segment(a.x,a.z,goal.x,goal.z,.4,a.y,goal.y)?[{...goal}]:path(a.x,a.z,goal.x,goal.z,a.y,goal.y);
   const end=b.path.at(-1);if(end&&segment(end.x,end.z,goal.x,goal.z,.4,end.y,goal.y)&&Math.hypot(end.x-goal.x,end.z-goal.z)>.01)b.path.push({...goal});
   b.goal=key;b.repath=1.1+this.random()*.4;
  }
  // Mesh-map sweeps are substantially richer than arena AABBs. Recheck
  // corner shortcuts at 4 Hz; movement itself still collides at every step.
  if(!getActiveMap().geometry||this.state.time>=(b.smoothAt??0)){
   b.smoothAt=this.state.time+.25;
   for(let i=Math.min(b.path.length-1,12);i>0;i--)if(segment(a.x,a.z,b.path[i].x,b.path[i].z,.4,a.y,b.path[i].y)){b.path.splice(0,i);break;}
  }
  // Ladder alignment converges gradually; require precise rung height, while
  // ground landings need a tighter horizontal arrival to clear sloped edges.
  let waypoint=b.path[0];while(waypoint&&Math.hypot(waypoint.x-a.x,waypoint.z-a.z)<(waypoint.ladder!==undefined?.23:getActiveMap().geometry?.climb?.1:.23)&&Math.abs((waypoint.y??a.y??0)-(a.y??0))<(waypoint.ladder!==undefined?.008:.5)){b.path.shift();waypoint=b.path[0];}
  a.moving=false;if(!waypoint){b.motion.speed=0;a.climbing=false;return;}
  a.crouched=!groundOnly&&(a.crouched||!!waypoint.crouched||!!geometry?.needsCrouch?.(a.x,a.z,actorBaseY(a)));
  if(!groundOnly&&waypoint.ladder!==undefined&&Math.hypot(waypoint.x-a.x,waypoint.z-a.z)<.6&&Math.abs((waypoint.y??0)-actorBaseY(a))>.005){
   const climbed=geometry?.climb?.(a.x,a.z,actorBaseY(a),0,0,dt,waypoint.y);
   if(climbed&&Math.hypot(climbed.x-a.x,climbed.z-a.z,(climbed.y??0)-actorBaseY(a))>.00001){a.x=climbed.x;a.z=climbed.z;a.y=climbed.y;a.climbing=true;a.verticalSpeed=0;a.moving=true;b.stalled=0;return;}
  }
  a.climbing=!!(a.climbing&&geometry?.ladderAt?.(a.x,a.z,actorBaseY(a))&&(geometry.ground(a.x,a.z,actorBaseY(a)+.04,a.crouched)??-Infinity)<actorBaseY(a)-.015);
  if(!groundOnly&&geometry?.botJumpSpeed&&waypoint.ladder===undefined&&(waypoint.y??0)-actorBaseY(a)>.5&&Math.hypot(waypoint.x-a.x,waypoint.z-a.z)<1.5&&!isAirborne(a))a.verticalSpeed=geometry.botJumpSpeed;
  const dx=waypoint.x-a.x,dz=waypoint.z-a.z;
  if(!groundOnly&&geometry?.needsCrouch){
   const distance=Math.hypot(dx,dz),probe=Math.min(distance,.7)/(distance||1);
   // A smoothed route can cross a low doorway before its next standing node.
   if(geometry.needsCrouch(a.x+dx*probe,a.z+dz*probe,actorBaseY(a)))a.crouched=true;
  }
  const move=advanceBotMotion(b.motion,dx,dz,dt,a.crouched?Math.min(speed,1.65):speed);
  // A rounded corner must still fit the body. Follow the proven path if it does not.
  const n=Math.hypot(move.x,move.z),probe=n>0?Math.max(n,.65)/n:0;
  const remaining=Math.hypot(dx,dz);
  let desired=n>0?{x:move.x/n*remaining,z:move.z/n*remaining}:{x:0,z:0};
  if(!segment(a.x,a.z,a.x+move.x*probe,a.z+move.z*probe,.32,a.y)){
   b.motion.heading=Math.atan2(dx,dz);desired={x:dx,z:dz};
  }
  const peers=a.id>=100?[...this.state.actors,...[...this.hostageActors.entries()].filter(([id])=>this.state.rescue?.hostages.find(h=>h.id===id)?.status!=='rescued').map(([,h])=>h.actor)]:this.state.actors;
  const p=avoidActors(a,desired,peers,dt,b.motion.speed,b.avoidance),mx=p.x-a.x,mz=p.z-a.z;
  a.moving=Math.hypot(mx,mz)>.00001;
  if(a.moving){a.x=p.x;a.z=p.z;if(p.y!==undefined)a.y=p.y;}
  else b.motion.speed=0;
  b.stalled+=dt;
  if(Math.hypot(a.x-b.progressAt.x,a.z-b.progressAt.z)>.45){b.progressAt={x:a.x,z:a.z};b.stalled=0;}
  if(b.stalled>1.2){b.repath=0;b.path=[];b.avoidance.hold=0;b.stalled=0;b.progressAt={x:a.x,z:a.z};}
  if(a.moving&&b.seenAt<this.state.time-.2&&!(b.attacker&&b.attacker.turnUntil>this.state.time))a.yaw=turnBot(a.yaw,Math.atan2(-mx,-mz),dt);
 }
 /** A guard changes its viewing angle by taking a few real, collision-tested
  * steps. Keep the destination until arrival so avoidance cannot jitter the
  * choice every frame, and stay within the assigned objective's small area. */
 private botWalkTurn(a:Actor,b:Brain,center:TacticalPoint,dt:number,guard:boolean){
  const now=this.state.time;
  if(b.walkTurn&&(now>b.walkTurn.until||Math.hypot(center.x-b.walkTurn.center.x,center.z-b.walkTurn.center.z)>.8||Math.abs((center.y??0)-(b.walkTurn.center.y??0))>.5))b.walkTurn=null;
  if(b.walkTurn&&Math.hypot(a.x-b.walkTurn.point.x,a.z-b.walkTurn.point.z)<.28){
   b.walkTurn=null;b.walkTurnAt=now+.12+(a.id%3)*.08;b.repath=0;
  }
  if(!b.walkTurn&&now>=(b.walkTurnAt??0)){
   b.walkTurnAt=now+.5;
   const side=a.id%2?1:-1,geometry=getActiveMap().geometry;
   candidates:for(const distance of [1.4,.85])for(const offset of [side*.65,side*1.15,0,-side*.65,side*1.9,-side*1.4,Math.PI]){
    const heading=a.yaw+offset,point={x:a.x-Math.sin(heading)*distance,z:a.z-Math.cos(heading)*distance,y:actorBaseY(a)};
    if(Math.hypot(point.x-center.x,point.z-center.z)>2.1)continue;
    if(geometry){const ground=geometry.ground(point.x,point.z,actorBaseY(a)+.45,a.crouched);if(ground===null||Math.abs(ground-actorBaseY(a))>.4)continue;point.y=ground;}
    if(!walkSegmentClear(a.x,a.z,point.x,point.z,.42,a.y,point.y))continue;
    if(this.state.actors.some(peer=>peer!==a&&peer.health>0&&Math.abs(actorBaseY(peer)-point.y)<1.5&&Math.hypot(peer.x-point.x,peer.z-point.z)<.8))continue;
    b.walkTurn={point,center:{...center},until:now+3.5,guard};b.repath=0;break candidates;
   }
  }
  if(b.walkTurn)this.botMove(a,b,b.walkTurn.point,dt,1.35);
 }
 private bot(a:Actor,dt:number,allBots=false){
  this.thinkBot(a,dt,allBots);
  if(getActiveMap().geometry?.needsCrouch?.(a.x,a.z,actorBaseY(a)))a.crouched=true;
  if(!a.moving)this.brains[a.id].motion.speed=0;
 }
 private thinkBot(a:Actor,dt:number,allBots=false){
  const s=this.state,b=this.brains[a.id];b.pressure=Math.max(0,b.pressure-dt*.38);b.repath-=dt;b.decision-=dt;b.rest=Math.max(0,b.rest-dt);b.patrolPause=Math.max(0,b.patrolPause-dt);a.moving=false;
  if(b.attacker&&b.attacker.until<=s.time)b.attacker=null;
  const shared=s.mode==='armsRace'?null:this.teamReports.get(a.team);
  let visible:Actor|undefined,vd=Infinity,aimHeight=1.1,bestThreat=Infinity;
  // Full perception runs at 8–10 Hz with staggered refreshes. Between scans,
  // revalidate the selected target's current LOS before remembering or firing.
  const scan=s.time>=b.senseAt;
  if(scan)b.senseAt=s.time+.1+(a.id%3)*.01;
  const contacts=scan?s.actors:s.actors.filter(v=>v.id===b.sensedId);
  for(const v of contacts){
   if(!areEnemies(a,v,s.mode)||v.health<=0)continue;
   const d=Math.hypot(v.x-a.x,v.z-a.z),angle=Math.atan2(-(v.x-a.x),-(v.z-a.z));
   // 210-degree peripheral vision; nearby awareness still requires an unobstructed ray.
   const inView=d<4||Math.abs(wrap(angle-a.yaw))<Math.PI*7/12;
   const priority=d-(v.id===b.target?6:0)-(v.id===b.attacker?.id?18:0)-(shared&&shared.until>s.time&&(shared.availableAt??0)<=s.time&&v.id===shared.targetId?3:0);
   if(d<38&&inView){const h=this.visibleHeight(a,v);if(h!==null&&priority<bestThreat){visible=v;vd=d;aimHeight=h;bestThreat=priority;}}
   if(!visible&&((d<14&&s.time-v.shotTime>=0&&s.time-v.shotTime<.12)||(d<6&&v.moving&&!v.crouched))&&!b.memory){b.memory={x:Math.round(v.x/2)*2,z:Math.round(v.z/2)*2,y:v.y,until:s.time+2};}
  }
  if(b.attacker&&b.attacker.turnUntil>s.time&&visible?.id!==b.attacker.id){
   const bearing=Math.atan2(-(b.attacker.x-a.x),-(b.attacker.z-a.z));
   if(Math.abs(wrap(bearing-a.yaw))>.25)visible=undefined;
  }
  b.sensedId=visible?.id??-1;
  if(visible){
   b.walkTurn=null;
   b.seenAt=s.time;b.memory={x:visible.x,z:visible.z,y:visible.y,until:s.time+3.5};
   if(s.mode!=='armsRace'&&(!shared||s.time-(shared.reportedAt??-10)>.5))this.teamReports.set(a.team,{x:Math.round(visible.x/2)*2,z:Math.round(visible.z/2)*2,y:visible.y,until:s.time+2.5,targetId:visible.id,reportedAt:s.time,availableAt:s.time+.2});
  }
  else if(b.memory&&b.memory.until<s.time)b.memory=null;
  const report=s.mode==='armsRace'?null:this.teamReports.get(a.team);if(!visible&&!b.memory&&report&&report.until>s.time&&(report.availableAt??0)<=s.time)b.memory={...report};
  a.crouched=!!getActiveMap().geometry?.needsCrouch?.(a.x,a.z,actorBaseY(a));
  let objective=botObjective(a,s,allBots,b.patrolStep);
  const defense=s.mode==='defense'?s.defense:undefined;
  const siteDistance=defense?Math.hypot(a.x-defense.site.x,a.z-defense.site.z):0;
  const baseAlarm=!!defense&&a.team==='blue'&&defense.attackers>0;
  const occupying=!!defense&&a.team==='red'&&siteDistance<defense.site.radius-.35&&Math.abs((a.y??0)-defense.site.y)<1.2;
  const holdingSite=occupying||baseAlarm&&siteDistance<defense!.site.radius-.35&&Math.abs((a.y??0)-defense!.site.y)<1.2;
  const recall=!!defense&&a.team==='blue'&&(siteDistance>DEFENSE_CHASE_RADIUS||baseAlarm&&siteDistance>defense.site.radius-.35);
  // An active alarm owns the objective until it ends, including after arrival.
  // A distance threshold alone alternated recall with an old outward sighting.
  const inDefenseRange=(point:TacticalPoint)=>!defense||a.team!=='blue'||Math.hypot(point.x-defense.site.x,point.z-defense.site.z)<=(baseAlarm?defense.site.radius-.35:DEFENSE_CHASE_RADIUS);
  if(defense&&a.team==='blue'&&!defense.attackers&&!visible&&!b.memory&&Math.hypot(a.x-objective.point.x,a.z-objective.point.z)<1){
   b.patrolStep++;b.repath=0;objective=botObjective(a,s,allBots,b.patrolStep);
  }
  if(s.mode!=='demolition'&&s.mode!=='hostageRescue'&&s.mode!=='defense'){
   let point=patrolPoint(a,b.patrolStep);
   if(Math.hypot(a.x-point.x,a.z-point.z)<1.1&&Math.abs((point.y??a.y??0)-(a.y??0))<.6){b.patrolStep++;b.patrolPause=.25+this.random()*.6;point=patrolPoint(a,b.patrolStep);}
   objective.point=point;
  }
  // 即使最后一名敌人已倒下，也要继续完成拆弹。
  if(objective.role==='defuse'&&objectiveReachable(a,s.bomb,2.4)){
   this.interact(a);a.crouched=true;return;
  }
  if(objective.role==='plant'&&this.nearestSite(a)){this.interact(a);return;}
  if(objective.role==='rescue'&&objectiveInteraction(s,a)?.kind==='rescue'){this.interact(a);return;}
  // 只躲避可见、距离较近且即将爆炸的手雷。
  for(const g of s.grenades){
   const dx=a.x-g.x,dz=a.z-g.z,d=Math.hypot(dx,dz),dy=eyeHeight(a)-g.y,n=Math.hypot(d,dy);
   if(d>6||g.fuse>1.25||n<.01||wallDistance(g.x,g.y,g.z,dx/n,dy/n,dz/n)<n-.05)continue;
   const away=d>.1?{x:dx/d,z:dz/d}:{x:Math.cos(a.yaw),z:-Math.sin(a.yaw)};
   this.botMove(a,b,{x:a.x+away.x*5,z:a.z+away.z*5},dt,3.5);return;
  }
  if(allowsPickups(s.mode)&&!visible&&a.guns[a.weapon].ammo+a.guns[a.weapon].reserve===0){const pickup=nearestPickup(s,a);if(pickup)takePickup(s,a,pickup,this.events);}
  let gun=a.guns[a.weapon];
  if(gun.ammo===0&&visible&&vd<9&&a.weapon!=='pistol'&&a.inventory.includes('pistol')&&a.guns.pistol.ammo>0){setEquippedWeapon(a,'pistol');gun=a.guns.pistol;}
  else if(!visible&&a.weapon==='pistol'){const primary=[...a.inventory].reverse().find(k=>k!=='pistol'&&a.guns[k].ammo>0);if(primary){setEquippedWeapon(a,primary);gun=a.guns[primary];}}
  if(gun.ammo===0){if(gun.reserve===0){const other=a.inventory.find(k=>a.guns[k].ammo>0||a.guns[k].reserve>0);if(other)setEquippedWeapon(a,other);gun=a.guns[a.weapon];}this.reload(a);}
  if(a.inventory.includes('knife')&&!a.inventory.some(k=>k!=='knife'&&a.guns[k].ammo+a.guns[k].reserve>0)){
   setEquippedWeapon(a,'knife');
   if(visible&&vd<MELEE_REACH+1){
    // Keep closing until contact is reliable; the old stop radius could leave
    // a stationary opponent outside every swing. Aim after pursuit movement.
    if(vd>1.15)this.botMove(a,b,visible,dt,3.9);
    const distance=Math.hypot(visible.x-a.x,visible.z-a.z),angle=Math.atan2(-(visible.x-a.x),-(visible.z-a.z));
    a.yaw=turnBot(a.yaw,angle,dt,9);a.pitch=Math.atan2(aimHeight-eyeHeight(a),distance);
    if(distance<MELEE_REACH&&Math.abs(wrap(angle-a.yaw))<.2){
     const attack:MeleeAttack=s.mode==='knifeOnly'&&distance<1.3&&visible.health>MELEE_ATTACKS.slash.damage?'stab':'slash';
     this.fire(a,attack);
    }
    return;
   }
   const nearby=nearestPickup(s,a);
   if(nearby&&takePickup(s,a,nearby,this.events))return;
   const supply=s.pickups.filter(p=>p.ammo+p.reserve>0).sort((p,q)=>Math.hypot(p.x-a.x,p.z-a.z)-Math.hypot(q.x-a.x,q.z-a.z))[0];
   this.botMove(a,b,baseAlarm||recall||['escort','rescue','plant','defuse','recover'].includes(objective.role)?objective.point:visible??b.memory??supply??objective.point,dt,3.9);return;
  }
  const threatened=visible??(baseAlarm?null:b.memory);
  const tacticalAllies=s.mode==='armsRace'?[]:s.actors;
  const urgent=objective.role==='defuse'&&s.bomb.timer<14||objective.role==='escort'||recall;
  const allyReloading=s.mode!=='armsRace'&&!!threatened&&s.actors.some(f=>f!==a&&f.team===a.team&&f.health>0&&Math.hypot(f.x-a.x,f.z-a.z)<12&&Math.abs((f.y??0)-(a.y??0))<2&&f.guns[f.weapon].reloadLeft>0);
  const wantsReload=!visible&&gun.reloadLeft===0&&gun.reserve>0&&gun.ammo<Math.max(2,Math.ceil(WEAPONS[a.weapon].magazine*.28))&&!(gun.ammo>=3&&allyReloading);
  b.exposedFor=visible&&!b.cover?b.exposedFor+dt:Math.max(0,b.exposedFor-dt*2);
  // Reserve positions until arrival/timeout. Only living allies share reservations.
  const reservations=()=>s.mode==='armsRace'?[]:s.actors.filter(f=>f!==a&&f.team===a.team&&f.health>0).flatMap(f=>{
   const brain=this.brains[f.id];return brain?.cover&&brain.coverUntil>s.time?[brain.cover]:brain?.reposition&&brain.moveUntil>s.time?[brain.reposition]:[];
  });
  if(threatened&&s.time>=b.tacticAt){
   const order=squadOrder(a,s.actors.map(f=>({actor:f,seeing:f===a?!!visible:(this.brains[f.id]?.seenAt??-10)>s.time-.35&&Math.hypot((this.brains[f.id]?.memory?.x??Infinity)-threatened.x,(this.brains[f.id]?.memory?.z??Infinity)-threatened.z)<4})),threatened,s.time,s.mode,allBots);
   if(order.role==='support'&&b.squadRole!=='support')b.reposition=null;
   b.squadRole=order.role;b.supportId=order.supportId;
   b.tactic=chooseCombatAction({visible:!!visible,health:a.health,reloading:gun.reloadLeft>0||wantsReload,pressure:b.pressure,range:Math.hypot(a.x-threatened.x,a.z-threatened.z),idealRange:preferredRange(a.weapon),role:order.role,covered:order.covered,opportunity:!!visible&&visible.guns[visible.weapon].reloadLeft>0,urgent,exposedFor:b.exposedFor});
   b.tacticAt=s.time+.55+(a.id%4)*.07;
   if(!holdingSite&&!b.cover&&s.time>=b.nextAngle&&(b.tactic==='advance'||b.tactic==='flank')){
    b.reposition=findBotAdvance(a,threatened,order.side,visible&&visible.guns[visible.weapon].reloadLeft>0&&b.squadRole!=='support'?Math.max(4,vd-4):preferredRange(a.weapon),b.tactic==='flank',tacticalAllies,reservations());
    b.moveUntil=s.time+2.2;b.nextAngle=s.time+2.8;b.exposedFor=0;
   }
  }
  if(threatened&&!urgent&&!b.cover&&b.decision<=0&&(b.tactic==='cover'||gun.reloadLeft>0||wantsReload)){
   b.cover=findBotCover(a,threatened,tacticalAllies,reservations());b.decision=2.2;
   if(b.cover){b.coverUntil=s.time+5;b.shelterUntil=0;b.reposition=null;b.tactic='cover';}
  }
  if(b.cover&&!inDefenseRange(b.cover))b.cover=null;
  if(b.cover&&!urgent&&s.time<b.coverUntil){
   const reached=Math.hypot(a.x-b.cover.x,a.z-b.cover.z)<.45&&Math.abs((a.y??0)-(b.cover.y??0))<.55;
   if(!reached){this.botMove(a,b,b.cover,dt,3.1);return;}
   a.crouched=true;
   if(wantsReload)this.reload(a);
   if(!b.shelterUntil)b.shelterUntil=s.time+.65+(a.id%3)*.15;
   if(gun.reloadLeft>0||s.time<b.shelterUntil)return;
   // Leave shelter on a finite schedule; injury must not cause endless camping.
   b.cover=null;b.decision=3;b.nextAngle=s.time;b.exposedFor=0;b.tacticAt=s.time;
   if(threatened){b.reposition=findBotAngle(a,threatened,b.strafe,tacticalAllies,reservations());b.moveUntil=s.time+2.1;b.nextAngle=s.time+2.7;}
   a.crouched=!!getActiveMap().geometry?.needsCrouch?.(a.x,a.z,actorBaseY(a));
  }else if(b.cover){b.cover=null;b.decision=2;b.tacticAt=s.time;}
  if(wantsReload&&!b.cover)this.reload(a);
  if(!threatened){b.tactic='search';b.squadRole='solo';b.supportId=null;}
  if(visible){
   if(b.target!==visible.id){b.target=visible.id;b.react=((b.attacker?.id===visible.id ? .18 : .28)+b.alertness*.18+this.random()*.08)*BOT_REACT[RULES.botSkill];b.burst=0;b.rest=0;if(!b.reposition)b.nextAngle=Math.min(b.nextAngle,s.time+1.2+this.random()*.8);}
   b.react-=dt;
   const angle=Math.atan2(-(visible.x-a.x),-(visible.z-a.z));a.yaw+=Math.max(-dt*3.7,Math.min(dt*3.7,wrap(angle-a.yaw)*(1-Math.exp(-dt*8))));
   const friendlyBlocking=s.mode!=='armsRace'&&s.actors.some(f=>friendlyBlocksShot(a,visible!,aimHeight,f));
   if(a.id%2===1&&a.grenades>0&&b.react<-.7&&vd>9&&vd<16&&gun.reloadLeft===0&&Math.abs(wrap(angle-a.yaw))<.12&&!s.actors.some(f=>f.team===a.team&&f!==a&&f.health>0&&Math.hypot(f.x-visible!.x,f.z-visible!.z)<7))this.throwGrenade(a,this.botThrowPitch(a,visible));
   // Occupiers and recalled defenders keep the base, while making space for shots.
   if(holdingSite){
    if(b.reposition&&(s.time>=b.moveUntil||Math.hypot(b.reposition.x-defense!.site.x,b.reposition.z-defense!.site.z)>defense!.site.radius-.35))b.reposition=null;
    if(friendlyBlocking&&!b.reposition&&s.time>=b.nextAngle){
     b.reposition=findDefenseFireLane(a,visible,aimHeight,s,reservations());
     b.moveUntil=s.time+1.5;b.nextAngle=s.time+.8;
    }
   }
   // Commit to a position for a short interval. Avoid synchronized left/right twitching.
   else if(s.time>=b.nextAngle&&!b.cover&&(friendlyBlocking||vd<5||b.rest>0&&b.squadRole==='solo'||s.time-a.hurtTime<.6)){
    b.reposition=findBotAngle(a,visible,b.strafe,tacticalAllies,reservations());b.moveUntil=s.time+1.5+this.random()*.7;
    b.nextAngle=s.time+2.5+this.random()*2;b.strafe*=-1;
   }
   if(b.reposition&&!inDefenseRange(b.reposition))b.reposition=null;
   if(urgent)this.botMove(a,b,objective.point,dt,3.2);
   else if(b.reposition&&s.time<b.moveUntil&&Math.hypot(a.x-b.reposition.x,a.z-b.reposition.z)>.45){
    this.botMove(a,b,b.reposition,dt,b.tactic==='advance'?3.1:2.7);
   }else{
    b.reposition=null;
    // Attackers advance between aimed bursts. Forcing continuous movement
    // prevented every long-range shot and overrode the squad's covering roles.
    if(defense&&a.team==='red'&&!occupying&&b.rest>0&&gun.reloadLeft===0)this.botMove(a,b,objective.point,dt,2.9);
   }
   if(!a.moving&&b.squadRole==='support'&&vd>7&&tacticalLineClear(a,visible,1.08,aimHeight-actorBaseY(visible))){
    a.crouched=true;
   }
   const targetPitch=Math.atan2(aimHeight-eyeHeight(a),vd);a.pitch+=(targetPitch-a.pitch)*Math.min(1,dt*7);
   // Plant feet for controlled bursts; only use moving fire at close range.
   const safeShot=tacticalLineClear(a,visible,eyeHeight(a)-actorBaseY(a),aimHeight-actorBaseY(visible))&&(s.mode==='armsRace'||!s.actors.some(f=>friendlyBlocksShot(a,visible!,aimHeight,f)));
   if(safeShot&&(!a.moving||vd<7)&&b.react<=0&&b.rest<=0&&Math.abs(wrap(angle-a.yaw))<.09&&Math.abs(Math.atan2(aimHeight-eyeHeight(a),vd)-a.pitch)<.1){
    const saveYaw=a.yaw,savePitch=a.pitch;
    const aimError=(.055+b.alertness*.035)*BOT_AIM[RULES.botSkill];
    a.yaw+=(this.random()-.5)*aimError;a.pitch+=(this.random()-.5)*aimError*.5;
    if(this.fire(a)&&++b.burst>=(vd>15?2:vd>8?3:5)){b.burst=0;b.rest=.3+this.random()*.3;}
    a.yaw=saveYaw;a.pitch=savePitch;
   }

  }else{
   if(s.time-b.seenAt>1)b.target=-1;a.pitch*=Math.max(0,1-dt*5);
   if(b.attacker&&b.attacker.turnUntil>s.time)a.yaw=turnBot(a.yaw,Math.atan2(-(b.attacker.x-a.x),-(b.attacker.z-a.z)),dt,5.5);
   const mission=objective.role==='escort'||objective.role==='rescue'||objective.role==='defuse'||objective.role==='plant'||objective.role==='recover'||recall||baseAlarm||!!defense&&a.team==='red';
   const remembered=b.memory&&inDefenseRange(b.memory)?b.memory:null;
   const goal=mission?objective.point:remembered??objective.point;
   b.onMission=mission;
   // 玩家用电台下的指令：手上没有任务（安包、拆弹、护送人质这些）的队友照做；看见敌人照样先打
   const order=!mission&&this.squadOrder&&s.time<this.squadOrder.until&&a.team===s.player.team&&s.player.health>0&&s.mode!=='armsRace'?this.squadOrder:null;
   if(order){
    const lead=s.player,follow=order.kind==='follow',post=follow?{x:lead.x,z:lead.z,y:actorBaseY(lead)}:order.posts.get(a.id);
    if(post){
     b.walkTurn=null;b.reposition=null;b.memory=null;
     if(Math.hypot(a.x-post.x,a.z-post.z)>(follow?2.2+(a.id%3)*.7:.9))this.botMove(a,b,post,dt,follow?Math.max(b.pace,3.2):b.pace);
     else if(follow)a.yaw=turnBot(a.yaw,lead.yaw,dt);
     return;
    }
   }
   const guardWalk=!defense&&!mission&&objective.role==='guard'&&!b.memory&&Math.hypot(a.x-goal.x,a.z-goal.z)<2.2&&Math.abs(actorBaseY(a)-(goal.y??actorBaseY(a)))<.6;
   if(guardWalk){this.botWalkTurn(a,b,goal,dt,true);return;}
   if(b.walkTurn?.guard||mission||b.memory)b.walkTurn=null;
   if(b.patrolPause>0&&!b.memory)return;
   if(b.walkTurn){this.botWalkTurn(a,b,b.walkTurn.center,dt,false);return;}
   // Search around the last observation instead of waiting forever at its exact point.
   if(b.memory&&s.time-b.seenAt>.7&&s.time>=b.nextAngle&&(!defense||Math.hypot(a.x-b.memory.x,a.z-b.memory.z)<5)){
    b.reposition=findBotAngle(a,b.memory,b.strafe,tacticalAllies,reservations());b.moveUntil=s.time+2;b.nextAngle=s.time+3;
   }
   if(b.reposition&&!inDefenseRange(b.reposition))b.reposition=null;
   // Slow, quiet movement approaching a remembered corner; stand for live combat.
   a.crouched=!!b.memory&&!mission&&Math.hypot(a.x-b.memory.x,a.z-b.memory.z)<7&&s.time-b.seenAt>1&&b.pressure<.25;
   this.botMove(a,b,!mission&&b.reposition&&s.time<b.moveUntil?b.reposition:goal,dt,b.pace);
   if(a.crouched&&b.memory)a.yaw=turnBot(a.yaw,Math.atan2(-(b.memory.x-a.x),-(b.memory.z-a.z)),dt);
   if(!a.moving&&b.memory&&Math.hypot(a.x-b.memory.x,a.z-b.memory.z)<1){b.memory=null;b.repath=0;}
   if(!a.moving&&!(b.attacker&&b.attacker.turnUntil>s.time)){
    if(defense){
     // Hold a meaningful approach bearing, never accumulate an idle spin.
     const watch=remembered??getActiveMap().redSpawns[(a.id+b.patrolStep)%getActiveMap().redSpawns.length];
     a.yaw=turnBot(a.yaw,Math.atan2(-(watch.x-a.x),-(watch.z-a.z)),dt);
    }else if(!mission&&!b.memory)this.botWalkTurn(a,b,{x:a.x,z:a.z,y:a.y},dt,false);
   }
  }
 }
}
