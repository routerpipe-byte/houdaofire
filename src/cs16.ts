/**
 * 键盘鼠标上照 CS 1.6 默认键位补齐的那些功能（标准是游戏目录里的 kb_def.lst）：
 *   武器选择栏（按数字键 / 滚轮选中，点左键确认）、B 购买菜单（B-4-2 这种分类按法）、`,` `.` 买子弹、F1 自动购买、F2 重新购买、O 装备菜单、
 *   Tab 计分板、Z / X / C 电台、Y / U 聊天、F 手电、T 喷漆、N 夜视仪、M 选队伍、H 指令菜单、I 任务简报、K 语音、~ 控制台。
 * 只在有键盘的设备上启用；手机上没有这些键。
 */
import {parseKeyName,normalizeCommand,FIXED_KEYS,keyLabel} from './ui/keybindTable';
import type {KeyBinds} from './ui/keybinds';
import * as THREE from 'three';
import type {Simulation} from './game/simulation';
import {eyeHeight,direction} from './game/simulation';
import {LOADOUTS,AMMO_CLIPS,type ArsenalItem} from './game/loadouts';
import {purchaseWindow,itemPrice,itemAvailability} from './game/economy';
import {wallDistance} from './game/collision';
import {PLAYABLE_MODES,hasRespawns} from './game/offlineModes';
import type {GameSnapshot,GameEvent,WeaponKind,HeldItem,Actor} from './game/types';

type Held=WeaponKind|HeldItem;
const heldName=(held:Held)=>held==='grenade'?'高爆手雷':held==='c4'?'C4 炸弹':LOADOUTS[held].name;
const escapeHtml=(text:string)=>text.replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]!));

const CSS=`
#cs16{position:fixed;inset:0;z-index:40;pointer-events:none;font-family:Verdana,"Microsoft YaHei","PingFang SC",sans-serif;color:#ffb000;text-shadow:0 1px 2px #000,0 0 3px #000}
#cs16 .bar{position:absolute;right:78px;top:12px;display:none;gap:6px;align-items:flex-start}
#cs16 .bar .slot{min-width:26px;padding:3px 7px;border:1px solid rgba(255,176,0,.45);background:rgba(0,0,0,.35);font-size:14px;font-weight:700;text-align:center;opacity:.55}
#cs16 .bar .slot.on{opacity:1;text-align:left;background:rgba(0,0,0,.55)}
#cs16 .bar .slot.empty{opacity:.25}
#cs16 .bar .slot div{font-weight:400;font-size:14px;margin-top:4px;padding:3px 8px;white-space:nowrap;color:#c88a00}
#cs16 .bar .slot div.pick{color:#fff;background:rgba(255,176,0,.38);outline:1px solid #ffb000}
#cs16 .bar small{display:block;font-size:11px;margin-top:5px;color:#ffd98a;font-weight:400;white-space:nowrap}
#cs16 .menu{position:absolute;left:26px;top:34%;display:none;font-size:16px;line-height:1.75;min-width:230px;padding:10px 16px;background:rgba(0,0,0,.42)}
#cs16 .menu b{display:block;color:#ffd24a;margin-bottom:4px}
#cs16 .menu div{color:#fff;white-space:nowrap}
#cs16 .menu div i{font-style:normal;color:#ffb000;display:inline-block;width:1.6em}
#cs16 .menu div em{font-style:normal;color:#ffd98a;margin-left:1.2em}
#cs16 .menu div.off{color:#8d8d8d}
#cs16 .menu div.off i,#cs16 .menu div.off em{color:#777}
#cs16 .scores{position:absolute;left:50%;top:15%;transform:translateX(-50%);display:none;width:min(640px,86vw);padding:14px 18px;background:rgba(0,0,0,.62);border:1px solid rgba(255,176,0,.5);font-size:14px}
#cs16 .scores h3{margin:0 0 8px;font-size:15px;color:#ffd24a;font-weight:700}
#cs16 .scores table{width:100%;border-collapse:collapse;margin-bottom:10px}
#cs16 .scores th{font-weight:400;text-align:left;border-bottom:1px solid currentColor;padding:2px 6px}
#cs16 .scores td{padding:2px 6px;color:inherit}
#cs16 .scores th.n,#cs16 .scores td.n{text-align:right;width:64px}
#cs16 .scores .t{color:#ff6a5a}#cs16 .scores .ct{color:#8cc4ff}
#cs16 .scores tr.me td{color:#fff}#cs16 .scores tr.dead td{opacity:.5}
#cs16 .chat{position:absolute;left:24px;bottom:150px;font-size:15px;line-height:1.6;color:#ffd24a;max-width:60vw}
#cs16 .chat div{transition:opacity .6s}
#cs16 .say{position:absolute;left:24px;bottom:116px;display:none;font-size:15px;color:#fff;pointer-events:auto}
#cs16 .say input{margin-left:8px;width:min(420px,50vw);background:rgba(0,0,0,.55);border:1px solid #ffb000;color:#fff;font:inherit;padding:3px 6px;outline:none}
#cs16 .con{position:absolute;left:0;right:0;top:0;height:46vh;display:none;flex-direction:column;background:rgba(22,26,22,.9);border-bottom:2px solid #ffb000;pointer-events:auto;font:14px/1.5 Consolas,"Courier New","Microsoft YaHei",monospace;color:#d8d8c8;text-shadow:none}
#cs16 .con .log{flex:1;overflow-y:auto;padding:8px 12px;white-space:pre-wrap;word-break:break-all}
#cs16 .con .log .in{color:#ffd24a}
#cs16 .con .row{display:flex;gap:6px;padding:6px 12px;border-top:1px solid rgba(255,176,0,.4);color:#ffd24a}
#cs16 .con .row input{flex:1;background:transparent;border:0;outline:none;color:#fff;font:inherit}
#cs16 .brief{position:absolute;left:50%;top:18%;transform:translateX(-50%);display:none;width:min(560px,84vw);padding:16px 20px;background:rgba(0,0,0,.72);border:1px solid rgba(255,176,0,.6);font-size:15px;line-height:1.8;color:#fff}
#cs16 .brief b{display:block;color:#ffd24a;font-size:17px;margin-bottom:6px}
#cs16 .brief small{display:block;margin-top:10px;color:#ffd98a;font-size:12px}
/* 帧率：照原版 cl_showfps 1，左上角一行小字 */
#cs16 .fps{position:absolute;left:4px;top:2px;display:none;font:bold 12px/1 Verdana,Tahoma,"Microsoft YaHei",sans-serif;color:#fff;text-shadow:1px 1px 0 #000,0 0 2px #000;white-space:nowrap}
#cs16 .voice{position:absolute;right:24px;bottom:210px;display:none;padding:4px 10px;background:rgba(0,0,0,.5);border:1px solid rgba(255,176,0,.6);font-size:14px;color:#fff}
#cs16 .hint{position:absolute;left:0;right:0;top:27%;text-align:center;font-size:16px;color:#fff;opacity:0;transition:opacity .4s}
`;

interface Entry{key:number;label:string;price?:number;off?:boolean;run?:()=>void}
type Order='follow'|'hold'|'fallback'|'go'|'report';
/** 默认键位（kb_def.lst）里归这个文件管的键：键 → 原版的指令名。控制台里敲同样的指令名也行。 */
const BINDINGS:Record<string,string>={KeyB:'buy',KeyO:'buyequip',Comma:'buyammo1',Period:'buyammo2',F1:'autobuy',F2:'rebuy',KeyZ:'radio1',KeyX:'radio2',KeyC:'radio3',KeyY:'messagemode',KeyU:'messagemode2',
  KeyF:'impulse 100',KeyT:'impulse 201',KeyN:'nightvision',KeyM:'chooseteam',KeyH:'commandmenu',KeyI:'showbriefing',Backquote:'toggleconsole'};
/** 控制台里能敲、实际由别处（src/ui/input.ts）的按键完成的指令：指令名 → 对应的默认键 */
const KEY_COMMANDS:Record<string,string>={slot1:'Digit1',slot2:'Digit2',slot3:'Digit3',slot4:'Digit4',slot5:'Digit5',invnext:'BracketRight',invprev:'BracketLeft',lastinv:'KeyQ',drop:'KeyG','+reload':'KeyR',centerview:'End','+jump':'Space'};
/** 电台三个菜单：文字、录音文件（sound/radio/ 里的名字）、队友听到后怎么做。排法照原版的 radio1 / radio2 / radio3。 */
const RADIO:[string,[string,string,Order?][]][]=[
  ['电台指令',[['Cover me!（掩护我）','ct_coverme','follow'],['You take the point.（你打头阵）','takepoint','go'],['Hold this position.（守住这里）','position','hold'],['Regroup team.（重新集合）','regroup','follow'],['Follow me.（跟我来）','followme','follow'],['Taking fire, need assistance!（遭到攻击，需要支援）','fireassis','follow']]],
  ['团队指令',[['Go go go!（冲冲冲）','com_go','go'],['Team, fall back!（全队撤退）','fallback','fallback'],['Stick together, team.（保持队形）','sticktog','follow'],['Get in position and wait for my go.（就位，等我命令）','com_getinpos','hold'],['Storm the front!（正面强攻）','stormfront','go'],['Report in, team.（报告情况）','com_reportin','report']]],
  ['电台回应',[['Affirmative. / Roger that.（收到）','ct_affirm'],['Enemy spotted.（发现敌人）','ct_enemys'],['Need backup.（需要支援）','ct_backup','follow'],['Sector clear.（区域安全）','clear'],["I'm in position.（我已就位）",'ct_inpos'],['Reporting in.（报告）','ct_reportingin'],["She's gonna blow!（要炸了）",'blow'],['Negative.（不行）','negative'],['Enemy down.（敌人倒下）','enemydown']]],
];
/** adjust_crosshair 轮着换的准星颜色，和原版一样五种；再按一次回到本游戏原来的颜色 */
const CROSSHAIR_COLORS=['#32fa32','#fa3232','#3232fa','#fafa32','#32fafa'];
export interface Cs16Deps{
  simulation:Simulation;camera:THREE.Camera;scene:THREE.Scene;canvas:HTMLCanvasElement;
  /** 买一件东西（带音效、刷新界面），返回买没买成 */
  buy:(item:ArsenalItem)=>boolean;
  /** 买成 / 没买成的提示音，并刷新界面 */
  sound:(okay:boolean)=>void;
  /** 图形商店是不是开着：开着的时候这里的按键都让给它 */
  shopOpen:()=>boolean;
  /** 联网时：把聊天发给服务器（返回 true 表示已经发了，不用在本机直接显示） */
  chat?:(text:string)=>boolean;
  /** 联网时：自己用了电台、喷了漆，告诉房间里的其他人 */
  net?:{radio(text:string,file:string):void;spray(position:number[],quaternion:number[]):void;team(team:'blue'|'red'):void;name?(name:string):void;rcon?(password:string,line:string):void;kill?():void};
  /** 自定义键位（控制台的 bind / unbind / unbindall 改的就是它） */
  binds?:KeyBinds;
}

export class Cs16{
  private box=document.createElement('div');
  private rconPassword='';
  /** 服务器执行完 rcon 指令，把输出打在控制台里 */
  rconReply(lines:string[]){for(const line of lines)this.print(line);if(!this.conOpen&&lines.length)this.hint(lines[lines.length-1]);}
  private fpsBox=this.make('fps');private showFps=true;private fpsFrames=0;private fpsSince=performance.now();
  private bar=this.make('bar');private menuBox=this.make('menu');private scoreBox=this.make('scores');private chatBox=this.make('chat');private sayBox=this.make('say');private hintBox=this.make('hint');
  private briefBox=this.make('brief');private voiceBox=this.make('voice');private conBox=this.make('con');private conLog=document.createElement('div');private conInput=document.createElement('input');
  private briefing=false;private talking=false;private talkHinted=false;private conOpen=false;private history:string[]=[];private historyAt=0;private crosshair=-1;
  private sayLabel=document.createElement('span');private sayInput=document.createElement('input');private sayTeam=false;
  private menu:{title:string;entries:Entry[];buy:boolean;tag:string}|null=null;private menuKey='';private barKey='';
  private scores=false;private hintUntil=0;private clock=0;
  private lines:{el:HTMLElement;until:number}[]=[];private pending:{at:number;run:()=>void}[]=[];
  private bought:ArsenalItem[]=[];private rebuy:ArsenalItem[]=[];private boughtAmmo:Record<number,boolean>={};private rebuyAmmo:Record<number,boolean>={};
  private flashlight=false;private beam:THREE.Sprite|null=null;
  private spray:THREE.Mesh|null=null;private sprayAt=-1e9;private sprayTexture:THREE.CanvasTexture|null=null;
  private nightVision=false;

  constructor(private deps:Cs16Deps){
    const style=document.createElement('style');style.textContent=CSS;document.head.appendChild(style);
    this.box.id='cs16';document.body.appendChild(this.box);
    this.sayInput.maxLength=120;this.sayInput.autocomplete='off';this.sayBox.append(this.sayLabel,this.sayInput);
    window.addEventListener('keydown',this.onKeyDown,{capture:true});
    this.conLog.className='log';const row=document.createElement('div');row.className='row';row.append(']',this.conInput);this.conInput.maxLength=200;this.conInput.autocomplete='off';this.conInput.spellcheck=false;this.conBox.append(this.conLog,row);
    this.print('猴岛行动 控制台。敲 help 看能用的指令，按 ~ 或 Esc 关闭。');
    // 用户定的：默认开着快速切换（hud_fastswitch 1），按数字键直接换枪；原版默认是 0，想改回去在控制台敲 hud_fastswitch 0
    this.deps.simulation.fastSwitch=true;
    try{this.deps.simulation.fastSwitch=localStorage.getItem('cs16.fastswitch')!=='0';this.showFps=localStorage.getItem('cs16.showfps')!=='0';this.setCrosshair(Number(localStorage.getItem('cs16.crosshair')??-1));}catch{/* 存不了就用默认 */}
    window.addEventListener('keyup',event=>{if(event.code==='Tab')this.scores=false;if(event.code==='KeyK')this.talking=false;},{capture:true});
    window.addEventListener('blur',()=>{this.scores=false;this.talking=false;});
  }
  private make(name:string){const el=document.createElement('div');el.className=name;this.box.appendChild(el);return el;}
  private get state(){return this.deps.simulation.state;}
  private live(){const s=this.state;return !s.paused&&(s.phase==='playing'||s.phase==='planted'||s.phase==='roundEnd')&&!this.deps.shopOpen();}

  // ---------- 按键 ----------
  private onKeyDown=(event:KeyboardEvent):void=>{
    const target=event.target as HTMLElement|null;
    if(target===this.sayInput){
      // 正在打字：回车发出去，Esc 取消；别的键都只是打字，不能传给游戏
      if(event.code==='Enter'||event.code==='NumpadEnter'){event.preventDefault();this.sendChat();}
      else if(event.code==='Escape'){event.preventDefault();this.closeChat();}
      event.stopImmediatePropagation();return;
    }
    if(target===this.conInput){
      // 控制台里打字：回车执行，~ 或 Esc 关掉，上下键翻以前敲过的
      if(event.code==='Enter'||event.code==='NumpadEnter'){event.preventDefault();const line=this.conInput.value.trim();this.conInput.value='';if(line)this.exec(line);}
      else if(event.code==='Escape'||event.code==='Backquote'){event.preventDefault();this.closeConsole();}
      else if(event.code==='ArrowUp'||event.code==='ArrowDown'){event.preventDefault();this.historyAt=Math.max(0,Math.min(this.history.length,this.historyAt+(event.code==='ArrowUp'?-1:1)));this.conInput.value=this.history[this.historyAt]??'';}
      event.stopImmediatePropagation();return;
    }
    if(target?.matches?.('input,select,textarea,[contenteditable="true"]'))return;
    if(event.ctrlKey||event.metaKey||!this.live())return;
    const alive=this.alive();
    const stop=()=>{event.preventDefault();event.stopImmediatePropagation();};
    if(event.code==='Tab'){stop();this.scores=true;return;}           // +showscores
    if(event.code==='KeyK'){stop();this.talking=alive;return;}        // +voicerecord：按住说话
    if(this.briefing&&['Escape','Enter','NumpadEnter','KeyI'].includes(event.code)){stop();this.briefing=false;return;}
    if(this.menu){
      const digit=/^Digit([0-9])$/.exec(event.code);
      if(digit){stop();if(!event.repeat)this.pick(Number(digit[1]));return;}
      if(event.code==='Escape'){stop();this.closeMenu();return;}
    }
    const command=BINDINGS[event.code];if(!command)return;
    stop();if(!event.repeat)this.run(command);
  };
  private alive(){const s=this.state;return s.player.health>0&&s.phase!=='roundEnd';}
  /** 执行一条原版的指令（按键和控制台共用）。不认识的返回 false。 */
  private run(line:string):boolean{
    const s=this.state,alive=this.alive(),[name,...rest]=line.trim().split(/\s+/),arg=rest.join(' ');
    switch(name.toLowerCase()){
      case 'buy':if(this.menu?.buy)this.closeMenu();else if(alive)this.openBuy('main');return true;
      case 'buyequip':if(alive)this.openBuy('equip');return true;
      case 'buyammo1':if(alive&&this.canBuy())this.buyAmmo(1,false);return true;                 // 一个主武器弹匣
      case 'buyammo2':if(alive&&this.canBuy())this.buyAmmo(2,false);return true;                 // 一个手枪弹匣
      case 'autobuy':if(alive&&this.canBuy())this.autoBuy();return true;
      case 'rebuy':if(alive&&this.canBuy()){for(const item of this.rebuy)this.buy(item);if(this.rebuyAmmo[1])this.buyAmmo(1,true);if(this.rebuyAmmo[2])this.buyAmmo(2,true);}return true;
      case 'radio1':case 'radio2':case 'radio3':if(alive)this.openRadio(Number(name.slice(-1))-1);return true;
      case 'messagemode':this.openChat(false);return true;
      case 'messagemode2':this.openChat(true);return true;
      case 'say':case 'say_team':if(arg)this.say(`${name==='say_team'?'（队伍）':''}${s.player.name}：${arg.replace(/^"|"$/g,'')}`);return true;
      case 'impulse':
        if(arg==='100'){if(alive)this.flashlight=!this.flashlight;return true;}                  // 手电
        if(arg==='201'){if(alive)this.sprayLogo();return true;}                                  // 喷漆
        return false;
      case 'nightvision':if(alive&&s.player.nightVision)this.nightVision=!this.nightVision;else if(alive)this.out(`还没有夜视仪，购买时间里按 ${keyLabel('buy','B')}-${keyLabel('slot8','8')}-${keyLabel('slot7','7')} 买`);return true;
      case 'chooseteam':this.openTeam();return true;
      case 'commandmenu':case '+commandmenu':if(this.menu?.tag==='command')this.closeMenu();else this.openCommand('main');return true;
      case 'showbriefing':this.briefing=!this.briefing;return true;
      case 'toggleconsole':if(this.conOpen)this.closeConsole();else this.openConsole();return true;
      case 'timeleft':this.out(s.roundTime>0&&!hasRespawns(s.mode)&&s.mode!=='bounty'?`本回合还剩 ${Math.floor(s.roundTime/60)} 分 ${String(Math.floor(s.roundTime%60)).padStart(2,'0')} 秒`:'这个模式不限时间');return true;
      case 'adjust_crosshair':this.setCrosshair(this.crosshair+1>=CROSSHAIR_COLORS.length?-1:this.crosshair+1);return true;
    }
    return false;
  }
  /** 执行一条指令，不往控制台里写东西（给自定义键位用：一个键绑了没有默认键的指令，比如 say 一句话） */
  command(line:string):boolean{
    const name=line.trim().split(/\s+/)[0].toLowerCase(),key=KEY_COMMANDS[name];
    if(key){this.press(key);return true;}
    return this.run(line);
  }
  /** 控制台的 bind / unbind / unbindall，写法和原版一样：bind 键 指令、bind 键（查看）、unbind 键、unbindall */
  private bindCommand(name:string,line:string){
    const binds=this.deps.binds;if(!binds){this.print('这里不能改键');return;}
    // 引号里的空格不拆：bind f "say 大家好"
    const words=(line.match(/"[^"]*"|\S+/g)??[]).slice(1).map(word=>word.replace(/^"(.*)"$/,'$1'));
    if(name==='unbindall'){binds.table.unbindAll();binds.save();this.print('所有键都取消了绑定（Esc 和 ~ 不受影响）。要恢复：暂停菜单 → 键盘 → 使用默认值');return;}
    if(!words.length){this.print(name==='bind'?'用法：bind 键 指令　例：bind f buy　　只写键名是查看：bind f':'用法：unbind 键');return;}
    const key=parseKeyName(words[0]);
    if(!key){this.print(`"${words[0]}" isn't a valid key`);return;}
    if(FIXED_KEYS.has(key)){this.print(key==='`'?'~ 键固定用来开控制台，不能改':'Esc 固定用来开暂停菜单，不能改');return;}
    if(name==='unbind'){binds.table.unbind(key);binds.save();this.print(`"${key}" 已取消绑定`);return;}
    if(words.length===1){const bound=binds.table.get(key);this.print(bound?`"${key}" = "${bound}"`:`"${key}" is not bound`);return;}
    const command=normalizeCommand(words.slice(1).join(' '));
    binds.table.bind(key,command);binds.save();this.print(`"${key}" = "${command}"`);
  }
  private press(code:string){document.body.dispatchEvent(new KeyboardEvent('keydown',{code,bubbles:true,cancelable:true}));document.body.dispatchEvent(new KeyboardEvent('keyup',{code,bubbles:true,cancelable:true}));}
  /** 提示一句话：控制台开着就写进控制台，不然显示在屏幕中间 */
  private out(text:string){if(this.conOpen)this.print(text);else this.hint(text);}
  private setCrosshair(index:number){
    this.crosshair=Number.isInteger(index)&&index>=0&&index<CROSSHAIR_COLORS.length?index:-1;
    const el=document.getElementById('crosshair');if(el)el.style.color=this.crosshair<0?'':CROSSHAIR_COLORS[this.crosshair];
    try{localStorage.setItem('cs16.crosshair',String(this.crosshair));}catch{/* 存不了不要紧 */}
  }

  // ---------- 控制台（~） ----------
  private openConsole(){this.conOpen=true;this.closeMenu();this.conBox.style.display='flex';this.conInput.value='';this.conInput.focus();this.conLog.scrollTop=this.conLog.scrollHeight;}
  private closeConsole(){this.conOpen=false;this.conBox.style.display='none';this.conInput.blur();}
  private print(text:string,typed=false){
    const el=document.createElement('div');if(typed)el.className='in';el.textContent=text;this.conLog.appendChild(el);
    while(this.conLog.childElementCount>200)this.conLog.firstElementChild!.remove();
    this.conLog.scrollTop=this.conLog.scrollHeight;
  }
  private exec(line:string){
    this.print(`] ${line}`,true);this.history.push(line);if(this.history.length>50)this.history.shift();this.historyAt=this.history.length;
    const [raw,...rest]=line.split(/\s+/),name=raw.toLowerCase(),arg=rest.join(' ');
    if(name==='help'||name==='cmdlist'){
      this.print('武器：slot1 … slot5、invnext、invprev、lastinv、drop、+reload、centerview\n购买：buy、buyequip、buyammo1、buyammo2、autobuy、rebuy\n电台和说话：radio1、radio2、radio3、say 一句话、say_team 一句话、messagemode、messagemode2\n'
        +'其它：impulse 100（手电）、impulse 201（喷漆）、nightvision、chooseteam、commandmenu、showbriefing、timeleft、adjust_crosshair、hud_fastswitch 0/1、cl_showfps 0/1（左上角的帧率）、rcon_password 密码 和 rcon 指令（远程管理服务器）、kill（自杀）、clear、echo、version\n改键：bind 键 指令、bind 键（查看）、unbind 键、unbindall；也可以在 暂停菜单 → 键盘 里改');
      return;
    }
    if(name==='clear'){this.conLog.textContent='';return;}
    if(name==='echo'){this.print(arg);return;}
    // 原版的 name：改自己的名字。存在浏览器里，下次进服还用它；联网时马上告诉服务器
    if(name==='name'){
      const wanted=arg.replace(/^"|"$/g,'').trim().slice(0,24);
      if(!wanted){this.print(`"name" is "${this.state.player.name}"`);return;}
      try{localStorage.setItem('cs16.name',wanted);}catch{/* 存不了不要紧 */}
      if(this.deps.net?.name)this.deps.net.name(wanted);else this.print('名字已记下，联网进服时会用它');
      return;
    }
    if(name==='version'){this.print('猴岛行动（浏览器版）· 键位和指令照经典射击游戏的默认');return;}
    if(name==='hud_fastswitch'){
      const sim=this.deps.simulation;
      if(arg==='0'||arg==='1'){sim.fastSwitch=arg==='1';try{localStorage.setItem('cs16.fastswitch',arg);}catch{/* 存不了不要紧 */}}
      this.print(`"hud_fastswitch" 是 "${sim.fastSwitch?1:0}"　（0：按数字键后点左键确认；1：栏位里只有一件时直接换）`);return;
    }
    // 原版的 cl_showfps：左上角显示帧率。用户要求默认开着（原版默认是 0），想关掉敲 cl_showfps 0
    if(name==='cl_showfps'){
      if(arg==='0'||arg==='1'){this.showFps=arg==='1';try{localStorage.setItem('cs16.showfps',arg);}catch{/* 存不了不要紧 */}}
      this.print(`"cl_showfps" 是 "${this.showFps?1:0}"`);return;
    }
    // 原版的 rcon：先敲 rcon_password 密码（只记在这个页面里，不存盘），再敲 rcon 指令，指令在服务器上执行，结果显示在这里
    // 原版的 kill：自杀。联网时由服务器执行，照原版扣一个击杀
    if(name==='kill'){if(this.deps.net?.kill)this.deps.net.kill();else this.print('kill 只有联网时才有');return;}
    if(name==='rcon_password'){
      if(!arg){this.print(this.rconPassword?'"rcon_password" 已经设了（不显示）':'"rcon_password" 还没有设。用法：rcon_password 密码');return;}
      this.rconPassword=arg.replace(/^"|"$/g,'');this.print('rcon 密码已记下（只在这个页面里有效）。现在可以敲 rcon 指令，例如 rcon status');return;
    }
    if(name==='rcon'){
      if(!this.deps.net?.rcon){this.print('rcon 只有联网时才有');return;}
      if(!this.rconPassword){this.print('先敲 rcon_password 密码');return;}
      if(!arg){this.print('用法：rcon 指令　例如 rcon status、rcon kick 名字、rcon mp_friendlyfire 1');return;}
      this.deps.net.rcon(this.rconPassword,arg);return;
    }
    if(name==='cl_righthand'){this.print('本游戏只有右手持枪，换不了左手');return;}
    if(name==='bind'||name==='unbind'||name==='unbindall'){this.bindCommand(name,line);return;}
    if(name==='quit'||name==='exit'){this.print('关掉浏览器的这个标签页就退出了');return;}
    const key=KEY_COMMANDS[name];
    if(key){this.press(key);return;}
    if(!this.run(line)){this.print(`Unknown command: ${raw}`);return;}
    // 这条指令打开了菜单、聊天框或者简报：把控制台让开
    if(name!=='toggleconsole'&&(this.menu||this.briefing||this.sayBox.style.display==='block'))this.closeConsole();
  }

  // ---------- M 选队伍、H 指令菜单、I 任务简报、K 语音 ----------
  private openTeam(){
    const mine=this.state.player.faction;
    const pick=(faction:'t'|'ct'|null)=>()=>{
      if(!faction||faction===mine)return;
      // 联网：向服务器申请换队（反恐部队是蓝队，恐怖分子是红队）。照原版，换过去以后下一次复活 / 下一回合才上场
      if(this.deps.net){this.deps.net.team(faction==='ct'?'blue':'red');this.out('已申请换队：换成了的话，下一次复活（爆破模式是下一回合）上场');}
      else this.out('单机对战里队伍是固定的，联网以后才能换队');
    };
    this.openMenu('选择队伍',[{key:1,label:`恐怖分子${mine==='t'?'（现在）':''}`,run:pick('t')},{key:2,label:`反恐部队${mine==='ct'?'（现在）':''}`,run:pick('ct')},{key:5,label:'自动选择',run:pick(null)},{key:6,label:'观察者（本游戏没有）',off:true}],false,'team');
  }
  /** 照原版 commandmenu.txt 的内容排：1 帮助、2 更换队伍、3 队伍信息、4 丢弃当前物品。原版是按住 H 用鼠标点的面板，这里是数字键菜单。 */
  private openCommand(page:'main'|'help'|'team'){
    const go=(next:Parameters<Cs16['openCommand']>[0])=>()=>this.openCommand(next),tell=(text:string)=>()=>{this.run(`say_team ${text}`);};
    if(page==='main')this.openMenu('指令菜单',[{key:1,label:'帮助',run:go('help')},{key:2,label:'更换队伍',run:()=>this.openTeam()},{key:3,label:'队伍信息',run:go('team')},{key:4,label:'丢弃当前物品',run:()=>this.press('KeyG')}],false,'command');
    if(page==='help')this.openMenu('帮助',[{key:1,label:'地图简介',run:()=>{this.briefing=true;}},{key:2,label:'剩余时间',run:()=>{this.run('timeleft');}},{key:3,label:'调整准星',run:()=>{this.run('adjust_crosshair');}},{key:4,label:'使用左手（本游戏没有）',off:true},{key:5,label:'使用右手（现在）',off:true}],false,'command');
    if(page==='team')this.openMenu('队伍信息',[{key:2,label:'Acknowledged（明白）',run:tell('Acknowledged')},{key:3,label:'Negative（不行）',run:tell('Negative')},{key:4,label:'Go Go Go!（冲）',run:tell('Go Go Go!')},{key:5,label:'On my way（马上到）',run:tell('On my way')},{key:6,label:'Need backup!（需要支援）',run:tell('Need backup!')}],false,'command');
  }
  private drawBriefing(s:GameSnapshot){
    if(!this.briefing||!this.live()){this.briefing=false;this.briefBox.style.display='none';return;}
    const mode=PLAYABLE_MODES[s.mode as keyof typeof PLAYABLE_MODES],side=s.player.faction==='t'?'恐怖分子':'反恐部队';
    const title=`猴岛行动 · ${mode?.name??''}`;
    const body=s.mode==='demolition'?`你是${side}。恐怖分子：把 C4 安放在 A 点或 B 点并守到爆炸。反恐部队：不让他们安放，或者在爆炸前拆掉。先赢 3 回合的一方获胜。`
      :s.mode==='hostageRescue'?`你是${side}。反恐部队：把人质护送到救援区。恐怖分子：不让他们救走。先赢 3 回合的一方获胜。`
      :mode?.description??'';
    const html=`<b>${escapeHtml(title)}</b>${escapeHtml(body)}<small>按 I、回车或 Esc 关闭</small>`;
    if(this.briefKey!==html){this.briefBox.innerHTML=html;this.briefKey=html;}this.briefBox.style.display='block';
  }
  private briefKey='';
  private drawVoice(s:GameSnapshot){
    if(!this.talking||!this.alive()||!this.live()){this.talking=false;this.voiceBox.style.display='none';return;}
    this.voiceBox.textContent=`🔊 ${s.player.name}`;this.voiceBox.style.display='block';
    if(!this.talkHinted){this.talkHinted=true;this.hint(`按住 ${keyLabel('+voicerecord','K')} 是语音：现在是单机，联网以后队友才听得见`);}
  }

  // ---------- 文字菜单（购买、电台共用，样子照原版的旧式菜单） ----------
  private openMenu(title:string,entries:Entry[],buy:boolean,tag=''){this.menu={title,entries,buy,tag};this.menuKey='';}
  private closeMenu(){this.menu=null;}
  private pick(key:number){
    const menu=this.menu;if(!menu)return;
    if(key===0){this.closeMenu();return;}
    const entry=menu.entries.find(e=>e.key===key);if(!entry||entry.off||!entry.run)return;
    this.closeMenu();entry.run();
  }
  private drawMenu(){
    const menu=this.menu;
    if(!menu){if(this.menuKey!=='-'){this.menuBox.style.display='none';this.menuKey='-';}return;}
    const html=`<b>${escapeHtml(menu.title)}</b>`+menu.entries.map(e=>`<div class="${e.off?'off':''}"><i>${e.key}.</i>${escapeHtml(e.label)}${e.price!==undefined?`<em>$${e.price}</em>`:''}</div>`).join('')+'<div>&nbsp;</div><div><i>0.</i>退出</div>';
    if(html!==this.menuKey){this.menuBox.innerHTML=html;this.menuKey=html;}
    this.menuBox.style.display='block';
  }

  // ---------- 购买 ----------
  private canBuy():boolean{
    const window=purchaseWindow(this.state);
    if(!window.allowed)this.hint(window.reason);
    return window.allowed;
  }
  private buy(item:ArsenalItem):boolean{const okay=this.deps.buy(item);if(okay)this.bought.push(item);return okay;}
  private item(key:number,item:ArsenalItem,label?:string):Entry{
    const player=this.state.player;
    return {key,label:label??(item in LOADOUTS?LOADOUTS[item as WeaponKind].name:String(item)),price:itemPrice(item),off:!itemAvailability(player,item).allowed,run:()=>{this.buy(item);}};
  }
  /** 买子弹照原版：一次一个弹匣（逗号、句号键），菜单里的 6、7 是买到带满。 */
  private buyAmmo(slot:1|2,full:boolean):boolean{
    const spent=this.deps.simulation.purchaseAmmo(slot,full);this.deps.sound(spent>0);
    if(!spent){const kind=this.deps.simulation.gunInSlot(slot),player=this.state.player;this.hint(!kind?(slot===1?'手里没有主武器':'手里没有手枪'):player.guns[kind].reserve>=LOADOUTS[kind].reserve?'子弹已经带满':'钱不够');}
    else this.boughtAmmo[slot]=true;
    return spent>0;
  }
  private ammoEntry(key:number,slot:1|2,label:string):Entry{
    const kind=this.deps.simulation.gunInSlot(slot),player=this.state.player,clip=kind&&AMMO_CLIPS[kind];
    const missing=kind?LOADOUTS[kind].reserve-player.guns[kind].reserve:0;
    return {key,label,price:clip&&missing>0?Math.ceil(missing/clip.rounds)*clip.price:undefined,off:!clip||missing<=0||player.money<clip.price,run:()=>{this.buyAmmo(slot,true);}};
  }
  /** 只有一边阵营能买的枪：原版里沙砾这个位置的枪只卖给 T，猎隼这个位置的只卖给 CT。 */
  private side(key:number,item:ArsenalItem,faction:'t'|'ct'):Entry{
    const entry=this.item(key,item);return this.state.player.faction===faction?entry:{...entry,off:true,run:undefined};
  }
  /** 原版菜单里有、本游戏没有的东西，占着位置不能选。枪的占位不写真实型号，只写「空位」。 */
  private none(key:number,label:string):Entry{return {key,label:`${label}（本游戏没有）`,off:true};}
  /** 菜单的位置照原版排：B-1-1 雨燕、B-1-2 哨兵、B-1-4 重锤、B-2-1 霰弹枪、B-3-2 砂蜂、T 的 B-4-2 是沙砾、CT 的 B-4-3 是猎隼（T 的 B-4-3、CT 的 B-4-2 原版是另一把枪，本游戏没有）、寒星是 T 的 B-4-5 / CT 的 B-4-6、B-8-1 防弹衣、B-8-4 手雷、B-8-6 拆弹器、B-8-7 夜视仪。 */
  private openBuy(page:'main'|'pistol'|'shotgun'|'smg'|'rifle'|'machine'|'equip'){
    if(!this.canBuy())return;
    const t=this.state.player.faction==='t',go=(next:Parameters<Cs16['openBuy']>[0])=>()=>this.openBuy(next);
    if(page==='main')this.openMenu('购买物品',[
      {key:1,label:'手枪',run:go('pistol')},{key:2,label:'霰弹枪',run:go('shotgun')},{key:3,label:'冲锋枪',run:go('smg')},{key:4,label:'步枪',run:go('rifle')},{key:5,label:'机枪',run:go('machine')},
      this.ammoEntry(6,1,'主武器弹药'),this.ammoEntry(7,2,'副武器弹药'),{key:8,label:'装备',run:go('equip')},
    ],true);
    if(page==='pistol')this.openMenu('购买手枪',[this.item(1,'glock'),this.item(2,'pistol'),this.none(3,'空位'),this.item(4,'deagle'),this.none(5,'空位')],true);
    if(page==='shotgun')this.openMenu('购买霰弹枪',[this.item(1,'shotgun'),this.none(2,'空位')],true);
    if(page==='smg')this.openMenu('购买冲锋枪',[this.none(1,'空位'),this.item(2,'smg'),this.none(3,'空位'),this.none(4,'空位')],true);
    if(page==='rifle')this.openMenu('购买步枪',t
      ?[this.none(1,'空位'),this.side(2,'rifle','t'),this.none(3,'空位'),this.none(4,'空位'),this.item(5,'sniper'),this.none(6,'空位')]
      :[this.none(1,'空位'),this.none(2,'空位'),this.side(3,'m4','ct'),this.none(4,'空位'),this.none(5,'空位'),this.item(6,'sniper')],true);
    if(page==='machine')this.openMenu('购买机枪',[this.none(1,'空位')],true);
    if(page==='equip'){
      const player=this.state.player;
      this.openMenu('购买装备',[this.item(1,'armor','防弹衣'),this.none(2,'防弹衣 + 头盔'),this.none(3,'闪光弹'),this.item(4,'he','高爆手雷'),this.none(5,'烟雾弹'),this.item(6,'defuseKit','拆弹器'),
        {key:7,label:'夜视仪',price:1250,off:!!player.nightVision||player.money<1250,run:()=>{if(this.deps.simulation.purchaseNightVision())this.hint('买到夜视仪，按 N 开关');}}],true);
    }
  }
  /** F1：原版的自动购买——买得起就买本方的步枪，再补防弹衣、子弹、手雷、拆弹器。 */
  private autoBuy(){
    const player=this.state.player;
    if(!player.inventory.some(kind=>kind==='rifle'||kind==='m4'||kind==='sniper'))this.buy(player.faction==='t'?'rifle':'m4')||this.buy('smg');
    this.buy('armor');this.buyAmmo(1,true);this.buyAmmo(2,true);this.buy('he');this.buy('defuseKit');
  }

  // ---------- 电台 ----------
  private openRadio(index:number){
    const [title,list]=RADIO[index];
    this.openMenu(title,list.map(([label,file,order],i)=>({key:i+1,label,run:()=>this.radio(label.replace(/（.*）$/,''),file,order)})),false,'radio');
  }
  /** 无线电原声。文件在 public/assets/audio/radio/，来自玩家自己的 CS 安装（sound/radio/），只留在本机；没有文件时只出字。 */
  private voice(name:string){try{const audio=new Audio(`${import.meta.env.BASE_URL}assets/audio/own/radio/${name}.wav`);audio.volume=.9;void audio.play().catch(()=>{});}catch{/* 没有声音不影响 */}}
  private radio(text:string,file:string,order?:Order){
    const s=this.state,me=s.player;
    const sound=file==='ct_affirm'&&this.clock%2>1?'roger':file;
    this.say(`${me.name}（电台）：${text}`);this.voice(sound);
    // 联网：发给队友，他们那边出同一句话、放同一段录音。队友都是真人，没有机器人来回「收到」
    if(this.deps.net){this.deps.net.radio(text,sound);return;}
    if(!order)return;
    const speak=(id:number,line:string,sound?:string)=>{const mate=s.actors.find(a=>a.id===id);if(!mate||mate.health<=0)return;this.say(`${mate.name}（电台）：${line}`);if(sound)this.voice(sound);};
    if(order==='report'){
      s.actors.filter(a=>a.team===me.team&&a!==me&&a.health>0&&a.active!==false).slice(0,4).forEach((mate,i)=>this.later(1.1+i*.9,()=>speak(mate.id,'Reporting in.',i<2?'ct_reportingin':undefined)));
      return;
    }
    // 队友照做：手上没任务的回「收到」并去做，正在安包、拆弹的回「不行」
    this.deps.simulation.radioOrder(order).slice(0,3).forEach((answer,i)=>this.later(1+i*.6,()=>speak(answer.id,answer.obeys?(i%2?'Affirmative.':'Roger that.'):'Negative.',i===0?(answer.obeys?'roger':'negative'):undefined)));
  }

  /** 联网：队友用电台说了一句 */
  hearRadio(name:string,text:string,file:string){this.say(`${name}（电台）：${text}`);if(file)this.voice(file);}

  // ---------- 聊天 ----------
  private openChat(team:boolean){
    this.sayTeam=team;this.sayLabel.textContent=team?'队伍说话：':'说话：';this.sayInput.value='';this.sayBox.style.display='block';this.sayInput.focus();
  }
  private closeChat(){this.sayBox.style.display='none';this.sayInput.blur();}
  private sendChat(){const text=this.sayInput.value.trim();this.closeChat();if(text&&!this.deps.chat?.(text))this.say(`${this.sayTeam?'（队伍）':''}${this.state.player.name}：${text}`);}
  say(text:string){
    const el=document.createElement('div');el.textContent=text;this.chatBox.appendChild(el);this.lines.push({el,until:this.clock+7});
    while(this.lines.length>6)this.lines.shift()!.el.remove();
  }
  private later(seconds:number,run:()=>void){this.pending.push({at:this.clock+seconds,run});}
  private hint(text:string){this.hintBox.textContent=text;this.hintBox.style.opacity='1';this.hintUntil=this.clock+2.5;}

  // ---------- 武器选择栏 ----------
  private drawBar(s:GameSnapshot){
    const select=s.weaponSelect;
    if(!select||s.player.health<=0){if(this.barKey!=='-'){this.bar.style.display='none';this.barKey='-';}return;}
    const carried=this.deps.simulation.carried(s.player),slotOf=(held:Held)=>this.deps.simulation.slotOf(held);
    let html='';
    for(let slot=1;slot<=5;slot++){
      const options=carried.filter(held=>slotOf(held)===slot);
      if(slot!==select.slot){html+=`<div class="slot${options.length?'':' empty'}">${slot}</div>`;continue;}
      html+=`<div class="slot on">${slot}${options.map(held=>`<div class="${held===select.choice?'pick':''}">${escapeHtml(heldName(held))}</div>`).join('')}<small>点鼠标左键确认</small></div>`;
    }
    if(html!==this.barKey){this.bar.innerHTML=html;this.barKey=html;}
    this.bar.style.display='flex';
  }

  // ---------- 计分板 ----------
  private drawScores(s:GameSnapshot){
    if(!this.scores||!this.live()){this.scoreBox.style.display='none';return;}
    const objective=s.mode==='demolition'||s.mode==='hostageRescue';
    // 延迟（原版最右边那一列）：只有联网时才有；机器人那一行写 BOT，还没量到的先空着
    const online=s.actors.some(a=>a.ping!==undefined),ping=(a:Actor)=>online?`<td class="n">${a.ping==='bot'?'BOT':typeof a.ping==='number'&&a.ping>=0?a.ping:''}</td>`:'';
    const table=(team:'blue'|'red')=>{
      const members=s.actors.filter(a=>a.team===team&&a.active!==false).sort((a,b)=>b.kills-a.kills||a.deaths-b.deaths);
      const faction=members[0]?.faction??(team==='blue'?'ct':'t'),title=objective?(faction==='t'?'恐怖分子':'反恐部队'):(team==='blue'?'蓝队':'红队');
      const rows=members.map((a:Actor)=>`<tr class="${a.player?'me':''}${a.health<=0?' dead':''}"><td>${escapeHtml(a.name)}${a.health<=0?'　阵亡':a.hasBomb&&a.team===s.player.team?'　炸弹':''}</td><td class="n">${a.kills}</td><td class="n">${a.deaths}</td>${ping(a)}</tr>`).join('');
      return `<table class="${faction}"><tr><th>${title}　－　${team==='blue'?s.blueScore:s.redScore}</th><th class="n">击杀</th><th class="n">死亡</th>${online?'<th class="n">延迟</th>':''}</tr>${rows}</table>`;
    };
    this.scoreBox.innerHTML=`<h3>猴岛行动　第 ${s.round} 回合</h3>${table('red')}${table('blue')}`;
    this.scoreBox.style.display='block';
  }

  // ---------- 手电、喷漆、夜视仪 ----------
  private aim(){
    const origin=new THREE.Vector3(),forward=new THREE.Vector3();
    this.deps.camera.getWorldPosition(origin);this.deps.camera.getWorldDirection(forward);return {origin,forward};
  }
  /** 自己的手电现在开着没有（联网时随操作发给服务器） */
  get flashlightOn(){return this.flashlight;}
  private otherBeams:THREE.Sprite[]=[];
  /** 联网：别人开着手电时，照着他的朝向在墙上画同样的一团光 */
  private drawOtherBeams(s:GameSnapshot){
    let used=0;
    for(const actor of s.actors){
      if(actor===s.player||!actor.flashlight||actor.health<=0||actor.active===false)continue;
      const origin=new THREE.Vector3(actor.x,eyeHeight(actor),actor.z),d=direction(actor.yaw,actor.pitch),forward=new THREE.Vector3(d.x,d.y,d.z);
      const distance=wallDistance(origin.x,origin.y,origin.z,forward.x,forward.y,forward.z);
      if(!Number.isFinite(distance)||distance>45||!this.beam)continue;
      let sprite=this.otherBeams[used];
      if(!sprite){sprite=new THREE.Sprite((this.beam.material as THREE.SpriteMaterial).clone());sprite.renderOrder=20;this.deps.scene.add(sprite);this.otherBeams.push(sprite);}
      used++;sprite.visible=true;sprite.position.copy(origin).addScaledVector(forward,Math.max(.3,distance-.08));
      const size=.8+distance*.16;sprite.scale.set(size,size,1);(sprite.material as THREE.SpriteMaterial).opacity=.5*Math.max(.15,1-distance/45);
    }
    for(let i=used;i<this.otherBeams.length;i++)this.otherBeams[i].visible=false;
  }
  private drawBeam(on:boolean){
    // 别人的光要借用这团光的贴图，所以只要场上有人开着手电就先把它建出来
    if(!on&&this.beam){this.beam.visible=false;return;}
    if(!this.beam){
      const canvas=document.createElement('canvas');canvas.width=canvas.height=128;const context=canvas.getContext('2d')!;
      const glow=context.createRadialGradient(64,64,4,64,64,64);glow.addColorStop(0,'rgba(255,250,225,.95)');glow.addColorStop(.45,'rgba(255,244,205,.5)');glow.addColorStop(1,'rgba(255,240,200,0)');
      context.fillStyle=glow;context.fillRect(0,0,128,128);
      this.beam=new THREE.Sprite(new THREE.SpriteMaterial({map:new THREE.CanvasTexture(canvas),blending:THREE.AdditiveBlending,depthTest:false,depthWrite:false,transparent:true,toneMapped:false}));
      this.beam.renderOrder=20;this.deps.scene.add(this.beam);
    }
    // 和原版一样是照在准星对着的那块地方上的一团光，不是真的光柱
    const {origin,forward}=this.aim(),distance=wallDistance(origin.x,origin.y,origin.z,forward.x,forward.y,forward.z);
    if(!Number.isFinite(distance)||distance>45){this.beam.visible=false;return;}
    this.beam.visible=true;this.beam.position.copy(origin).addScaledVector(forward,Math.max(.3,distance-.08));
    const size=.8+distance*.16;this.beam.scale.set(size,size,1);(this.beam.material as THREE.SpriteMaterial).opacity=.5*Math.max(.15,1-distance/45);
  }
  private makeSprayTexture(){
    const canvas=document.createElement('canvas');canvas.width=canvas.height=256;const context=canvas.getContext('2d')!;
    context.strokeStyle='rgba(214,58,36,.92)';context.fillStyle='rgba(214,58,36,.92)';context.lineWidth=11;context.lineJoin='round';
    context.beginPath();context.arc(128,128,108,0,Math.PI*2);context.stroke();
    context.font='900 96px "Microsoft YaHei","PingFang SC",sans-serif';context.textAlign='center';context.textBaseline='middle';context.fillText('猴岛',128,112);
    context.font='900 30px Verdana,sans-serif';context.fillText('HOUDAO',128,186);
    // 喷漆的毛边：随手擦掉一些小点
    context.globalCompositeOperation='destination-out';for(let i=0;i<900;i++){context.fillStyle=`rgba(0,0,0,${.25+((i*37)%60)/100})`;context.fillRect((i*97)%256,(i*193)%256,2,2);}
    const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;return texture;
  }
  private sprayLogo(){
    const s=this.state;
    if(s.time-this.sprayAt<30)return; // 原版服务器默认 30 秒才能喷一次（decalfrequency 30）
    const {origin,forward}=this.aim();
    const right=new THREE.Vector3().crossVectors(forward,new THREE.Vector3(0,1,0));if(right.lengthSq()<1e-6)right.set(1,0,0);right.normalize();
    const up=new THREE.Vector3().crossVectors(right,forward).normalize();
    // 往准星和它旁边各打一条线，三个落点定出墙面朝哪边
    const hit=(direction:THREE.Vector3)=>{const d=wallDistance(origin.x,origin.y,origin.z,direction.x,direction.y,direction.z);return Number.isFinite(d)&&d<3.2?origin.clone().addScaledVector(direction,d):null;};
    const a=hit(forward),b=hit(forward.clone().addScaledVector(right,.04).normalize()),c=hit(forward.clone().addScaledVector(up,.04).normalize());
    if(!a||!b||!c)return;
    const normal=new THREE.Vector3().crossVectors(b.sub(a),c.sub(a));if(normal.lengthSq()<1e-10)return;normal.normalize();if(normal.dot(forward)>0)normal.negate();
    if(!this.sprayTexture)this.sprayTexture=this.makeSprayTexture();
    if(!this.spray){
      this.spray=new THREE.Mesh(new THREE.PlaneGeometry(.8,.8),new THREE.MeshBasicMaterial({map:this.sprayTexture,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-4,toneMapped:false}));
      this.spray.renderOrder=5;this.deps.scene.add(this.spray);
    }
    // 贴在墙上：竖墙字朝上；喷在地上时，字的上方朝玩家面对的方向
    const top=Math.abs(normal.y)<.9?new THREE.Vector3(0,1,0):new THREE.Vector3(forward.x,0,forward.z).normalize();
    const x=new THREE.Vector3().crossVectors(top,normal).normalize(),y=new THREE.Vector3().crossVectors(normal,x).normalize();
    this.spray.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x,y,normal));
    this.spray.position.copy(a).addScaledVector(normal,.015);this.spray.visible=true;this.sprayAt=s.time;
    this.deps.net?.spray(this.spray.position.toArray(),this.spray.quaternion.toArray());
  }
  private otherSprays=new Map<number,THREE.Mesh>();
  /** 联网：别人喷的漆。每个人只留最新的一处 */
  showSpray(id:number,position:number[],quaternion:number[]){
    if(!this.sprayTexture)this.sprayTexture=this.makeSprayTexture();
    let mesh=this.otherSprays.get(id);
    if(!mesh){mesh=new THREE.Mesh(new THREE.PlaneGeometry(.8,.8),new THREE.MeshBasicMaterial({map:this.sprayTexture,transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-4,polygonOffsetUnits:-4,toneMapped:false}));mesh.renderOrder=5;this.deps.scene.add(mesh);this.otherSprays.set(id,mesh);}
    mesh.position.fromArray(position);mesh.quaternion.fromArray(quaternion);mesh.visible=true;
  }

  // ---------- 每帧、每个事件 ----------
  onEvent(event:GameEvent){
    if(event.type!=='round')return;
    // 新回合：上一回合买过的东西记下来给 F2 用；喷漆、手电、夜视仪都收掉
    if(this.bought.length||this.boughtAmmo[1]||this.boughtAmmo[2]){this.rebuy=this.bought;this.rebuyAmmo=this.boughtAmmo;}this.bought=[];this.boughtAmmo={};
    this.closeMenu();this.briefing=false;if(this.spray)this.spray.visible=false;this.sprayAt=-1e9;this.flashlight=false;for(const mesh of this.otherSprays.values())mesh.visible=false;
  }
  frame(s:GameSnapshot,dt:number){
    this.clock+=dt;
    // 帧率：数这半秒里画了几帧（用真实时间，不用游戏时间：暂停、卡顿时也要准）
    this.fpsFrames++;
    const nowMs=performance.now(),spanMs=nowMs-this.fpsSince;
    if(spanMs>=500){this.fpsBox.textContent=Math.round(this.fpsFrames*1000/spanMs)+' fps';this.fpsFrames=0;this.fpsSince=nowMs;}
    this.fpsBox.style.display=this.showFps&&s.phase!=='menu'?'block':'none';
    const alive=s.player.health>0&&this.live();
    if(this.menu&&(!alive||s.phase==='roundEnd'||this.menu.buy&&!purchaseWindow(s).allowed))this.closeMenu();
    if(!alive)this.flashlight=false;
    if(!alive||!s.player.nightVision)this.nightVision=false;
    this.drawMenu();this.drawBar(s);this.drawScores(s);this.drawBriefing(s);this.drawVoice(s);this.drawBeam(this.flashlight||s.actors.some(a=>a!==s.player&&a.flashlight));this.drawOtherBeams(s);if(!this.flashlight&&this.beam)this.beam.visible=false;
    const filter=this.nightVision?'brightness(1.7) contrast(1.15) sepia(1) hue-rotate(70deg) saturate(2.6)':'';
    if(this.deps.canvas.style.filter!==filter)this.deps.canvas.style.filter=filter;
    const due=this.pending.filter(p=>p.at<=this.clock);this.pending=this.pending.filter(p=>p.at>this.clock);for(const p of due)p.run();
    for(const line of this.lines)if(this.clock>line.until)line.el.style.opacity='0';
    this.lines=this.lines.filter(line=>{if(this.clock>line.until+.7){line.el.remove();return false;}return true;});
    if(this.hintUntil&&this.clock>this.hintUntil){this.hintBox.style.opacity='0';this.hintUntil=0;}
  }
}
