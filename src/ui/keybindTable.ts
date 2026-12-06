/**
 * 自定义键位用的表（不碰页面，测试可以直接用）。
 *
 * 做法照 CS 1.6：一张「键名 → 指令」的表（原版存在 config.cfg 里的 bind 行），默认内容是 cstrike/gfx/shell/kb_def.lst，
 * 选项里「键盘」那一页列的动作是 kb_act.lst。键名、指令名都用原版的写法。
 *
 * 游戏里处理按键的代码（src/ui/input.ts、src/cs16.ts）只认默认键。改键不动它们：
 * 每条指令有一个「本来的键」（CANON），按下改过的键时，由 keybinds.ts 换成那个本来的键再交给游戏。
 */

/** 选项 → 键盘 那一页的动作，分组和顺序照 kb_act.lst（游戏里没有的功能不列：游泳、截图、退出等） */
export const BIND_GROUPS:{title:string;actions:{command:string;label:string}[]}[]=[
  {title:'移动',actions:[
    {command:'+forward',label:'前进'},{command:'+back',label:'后退'},{command:'+left',label:'向左转'},{command:'+right',label:'向右转'},
    {command:'+moveleft',label:'向左平移'},{command:'+moveright',label:'向右平移'},{command:'+speed',label:'静步'},{command:'+jump',label:'跳跃'},{command:'+duck',label:'蹲下'},
    {command:'+lookup',label:'抬头'},{command:'+lookdown',label:'低头'},{command:'force_centerview',label:'视角回正'},{command:'+strafe',label:'平移修饰键（按住时转身键改成平移）'}]},
  {title:'通讯',actions:[
    {command:'+voicerecord',label:'语音'},{command:'radio1',label:'电台指令'},{command:'radio2',label:'团队指令'},{command:'radio3',label:'电台回应'},
    {command:'+commandmenu',label:'指令菜单'},{command:'messagemode',label:'聊天'},{command:'messagemode2',label:'队伍聊天'}]},
  {title:'菜单',actions:[
    {command:'buy',label:'购买菜单'},{command:'buyammo1',label:'买主武器弹药'},{command:'buyammo2',label:'买手枪弹药'},{command:'buyequip',label:'购买装备'},
    {command:'autobuy',label:'自动购买'},{command:'rebuy',label:'重复上次购买'},{command:'chooseteam',label:'选择队伍'},
    {command:'slot10',label:'菜单项 0'},{command:'slot1',label:'菜单项 1 / 主武器'},{command:'slot2',label:'菜单项 2 / 手枪'},{command:'slot3',label:'菜单项 3 / 匕首'},
    {command:'slot4',label:'菜单项 4 / 手雷'},{command:'slot5',label:'菜单项 5 / C4'},{command:'slot6',label:'菜单项 6'},{command:'slot7',label:'菜单项 7'},{command:'slot8',label:'菜单项 8'},{command:'slot9',label:'菜单项 9'},
    {command:'+showscores',label:'计分板'},{command:'showbriefing',label:'任务简报'}]},
  {title:'战斗',actions:[
    {command:'+attack',label:'开火'},{command:'+attack2',label:'武器特殊功能（开镜、刺）'},{command:'+reload',label:'换弹'},{command:'invprev',label:'上一件武器'},{command:'invnext',label:'下一件武器'},
    {command:'lastinv',label:'上次用的武器'},{command:'nightvision',label:'夜视仪'},{command:'drop',label:'丢掉手里的武器'}]},
  {title:'其它',actions:[{command:'+use',label:'使用（拆弹、救人质）'},{command:'impulse 100',label:'手电筒'},{command:'impulse 201',label:'喷漆'}]},
];

/** 每条指令「本来的键」：游戏代码认的那个键（KeyboardEvent.code）。按下改过的键时换成它。 */
export const CANON:Record<string,string>={
  '+forward':'KeyW','+back':'KeyS','+left':'ArrowLeft','+right':'ArrowRight','+moveleft':'KeyA','+moveright':'KeyD','+speed':'ShiftLeft','+jump':'Space','+duck':'ControlLeft',
  '+lookup':'PageUp','+lookdown':'PageDown','force_centerview':'End','+strafe':'AltLeft',
  '+voicerecord':'KeyK','radio1':'KeyZ','radio2':'KeyX','radio3':'KeyC','+commandmenu':'KeyH','messagemode':'KeyY','messagemode2':'KeyU',
  'buy':'KeyB','buyammo1':'Comma','buyammo2':'Period','buyequip':'KeyO','autobuy':'F1','rebuy':'F2','chooseteam':'KeyM',
  'slot1':'Digit1','slot2':'Digit2','slot3':'Digit3','slot4':'Digit4','slot5':'Digit5','slot6':'Digit6','slot7':'Digit7','slot8':'Digit8','slot9':'Digit9','slot10':'Digit0',
  '+showscores':'Tab','showbriefing':'KeyI',
  '+attack':'Enter','+attack2':'Backslash','+reload':'KeyR','invprev':'BracketLeft','invnext':'BracketRight','lastinv':'KeyQ','nightvision':'KeyN','drop':'KeyG',
  '+use':'KeyE','impulse 100':'KeyF','impulse 201':'KeyT',
};

/** 默认键位，照 kb_def.lst 的内容和顺序（Esc 和 ~ 固定，不在表里） */
export const DEFAULT_BINDS:readonly (readonly [string,string])[]=[
  ['h','+commandmenu'],['k','+voicerecord'],['b','buy'],[',','buyammo1'],['.','buyammo2'],['o','buyequip'],['F1','autobuy'],['F2','rebuy'],['m','chooseteam'],
  ['z','radio1'],['x','radio2'],['c','radio3'],['g','drop'],['n','nightvision'],
  ['w','+forward'],['UPARROW','+forward'],['s','+back'],['DOWNARROW','+back'],['LEFTARROW','+left'],['RIGHTARROW','+right'],['a','+moveleft'],['d','+moveright'],
  ['SPACE','+jump'],['CTRL','+duck'],['TAB','+showscores'],['i','showbriefing'],['e','+use'],['PGUP','+lookup'],['PGDN','+lookdown'],['END','force_centerview'],['ALT','+strafe'],
  ['r','+reload'],['SHIFT','+speed'],['MOUSE1','+attack'],['ENTER','+attack'],['MOUSE2','+attack2'],['\\','+attack2'],['f','impulse 100'],['t','impulse 201'],
  ['1','slot1'],['2','slot2'],['3','slot3'],['4','slot4'],['5','slot5'],['6','slot6'],['7','slot7'],['8','slot8'],['9','slot9'],['0','slot10'],
  ['MWHEELUP','invprev'],['[','invprev'],['MWHEELDOWN','invnext'],[']','invnext'],['q','lastinv'],['y','messagemode'],['u','messagemode2'],
];
const DEFAULT_MAP=new Map<string,string>(DEFAULT_BINDS.map(([key,command])=>[key,command]));

/** 不能改的键：Esc（暂停菜单）、~（控制台）。原版里这两个也是写死的。 */
export const FIXED_KEYS=new Set(['ESCAPE','`']);

const CODE_NAMES:Record<string,string>={
  Space:'SPACE',Enter:'ENTER',Tab:'TAB',Escape:'ESCAPE',Backspace:'BACKSPACE',CapsLock:'CAPSLOCK',Pause:'PAUSE',
  ControlLeft:'CTRL',ControlRight:'CTRL',ShiftLeft:'SHIFT',ShiftRight:'SHIFT',AltLeft:'ALT',AltRight:'ALT',
  ArrowUp:'UPARROW',ArrowDown:'DOWNARROW',ArrowLeft:'LEFTARROW',ArrowRight:'RIGHTARROW',
  Insert:'INS',Delete:'DEL',PageUp:'PGUP',PageDown:'PGDN',Home:'HOME',End:'END',
  Comma:',',Period:'.',Slash:'/',Semicolon:'SEMICOLON',Quote:"'",BracketLeft:'[',BracketRight:']',Backslash:'\\',Minus:'-',Equal:'=',Backquote:'`',
  Numpad0:'KP_INS',Numpad1:'KP_END',Numpad2:'KP_DOWNARROW',Numpad3:'KP_PGDN',Numpad4:'KP_LEFTARROW',Numpad5:'KP_5',Numpad6:'KP_RIGHTARROW',Numpad7:'KP_HOME',Numpad8:'KP_UPARROW',Numpad9:'KP_PGUP',
  NumpadEnter:'KP_ENTER',NumpadAdd:'KP_PLUS',NumpadSubtract:'KP_MINUS',NumpadDivide:'KP_SLASH',NumpadDecimal:'KP_DEL',NumpadMultiply:'*',
};
/** 鼠标键（MouseEvent.button）对应的原版键名 */
export const MOUSE_NAMES=['MOUSE1','MOUSE3','MOUSE2','MOUSE4','MOUSE5'] as const;
export const WHEEL_NAMES={up:'MWHEELUP',down:'MWHEELDOWN'} as const;

/** 键盘上的键（KeyboardEvent.code）叫什么：字母、数字是它本身，其它用原版的名字（CTRL、SPACE、UPARROW…） */
export function keyName(code:string):string|undefined {
  const letter=/^Key([A-Z])$/.exec(code);if(letter)return letter[1].toLowerCase();
  const digit=/^Digit([0-9])$/.exec(code);if(digit)return digit[1];
  if(/^F([1-9]|1[0-2])$/.test(code))return code;
  return CODE_NAMES[code];
}
const KNOWN_NAMES=new Set<string>([...'abcdefghijklmnopqrstuvwxyz0123456789',...Array.from({length:12},(_,i)=>'F'+(i+1)),...Object.values(CODE_NAMES),...MOUSE_NAMES,WHEEL_NAMES.up,WHEEL_NAMES.down]);
/** 把控制台里敲的键名整理成表里用的写法（不分大小写，~ 当成 `，; 当成 SEMICOLON）；不认识的返回 undefined */
export function parseKeyName(text:string):string|undefined {
  let name=text.trim();if(name==='~')name='`';if(name===';')name='SEMICOLON';
  if(name.length===1){name=name.toLowerCase();return KNOWN_NAMES.has(name)?name:undefined;}
  name=name.toUpperCase();return KNOWN_NAMES.has(name)?name:undefined;
}
/** 指令整理成统一写法：去掉引号和多余空格；原版的两个别名归到表里用的那个名字 */
export function normalizeCommand(text:string):string {
  const command=text.trim().replace(/^"(.*)"$/,'$1').trim().replace(/\s+/g,' ');
  const lower=command.toLowerCase();
  if(lower==='commandmenu')return '+commandmenu';
  if(lower==='centerview')return 'force_centerview';
  return CANON[lower]?lower:command;
}

export class BindTable{
  private list:[string,string][];
  private different=false;
  /** saved 是上次存下来的表（toJSON 的结果）；没有或者坏了就用默认键位 */
  constructor(saved?:unknown){
    this.list=DEFAULT_BINDS.map(([key,command])=>[key,command]);
    if(Array.isArray(saved)){
      const list:[string,string][]=[];
      for(const row of saved)if(Array.isArray(row)&&typeof row[0]==='string'&&typeof row[1]==='string'&&KNOWN_NAMES.has(row[0])&&!FIXED_KEYS.has(row[0])&&row[1]&&!list.some(([key])=>key===row[0]))list.push([row[0],row[1]]);
      this.list=list;
    }
    this.refresh();
  }
  private refresh(){this.different=this.list.length!==DEFAULT_MAP.size||this.list.some(([key,command])=>DEFAULT_MAP.get(key)!==command);}
  /** 和默认键位有没有不同。没有不同时改键那一层什么都不做。 */
  get custom():boolean{return this.different;}
  get(key:string):string|undefined{return this.list.find(([name])=>name===key)?.[1];}
  /** 这条指令绑在哪些键上（先绑的在前；选项页显示前两个） */
  keysFor(command:string):string[]{return this.list.filter(([,bound])=>bound===command).map(([key])=>key);}
  /** 控制台的 bind：这个键改成这条指令，原来绑的作废 */
  bind(key:string,command:string):void{
    const row=this.list.find(([name])=>name===key);
    if(row)row[1]=command;else this.list.push([key,command]);
    this.refresh();
  }
  /** 选项页里给一个动作指定键：这个键变成它的第一个键，原来的第一个键退到备用，再多的作废；这个键原来绑的别的动作作废 */
  assign(key:string,command:string):void{
    const others=this.keysFor(command).filter(name=>name!==key);
    this.list=this.list.filter(([name,bound])=>name!==key&&bound!==command);
    this.list.push([key,command]);if(others[0])this.list.push([others[0],command]);
    this.refresh();
  }
  unbind(key:string):void{this.list=this.list.filter(([name])=>name!==key);this.refresh();}
  /** 选项页的「清除键」：这个动作的键全部去掉 */
  clear(command:string):void{this.list=this.list.filter(([,bound])=>bound!==command);this.refresh();}
  unbindAll():void{this.list=[];this.refresh();}
  /** 「使用默认值」 */
  reset():void{this.list=DEFAULT_BINDS.map(([key,command])=>[key,command]);this.refresh();}
  /**
   * 按下一个键该怎么办。返回 null：这个键还是默认的用法，原来的按键处理照旧，不用管。
   * 否则原来的用法作废：command 是现在绑的指令（没绑就是 undefined）；canon 是该换成的那个「本来的键」，
   * 没有 canon 的指令（比如 say 一句话、adjust_crosshair）直接当控制台指令执行。
   */
  resolve(key:string):{command?:string;canon?:string}|null{
    const command=this.get(key);
    if(command===DEFAULT_MAP.get(key))return null;
    return {command,canon:command?CANON[command]:undefined};
  }
  toJSON():[string,string][]{return this.list.map(([key,command])=>[key,command]);}
}

// ---------- 屏幕上的键名提示 ----------
/** 现在生效的那张表（keybinds.ts 建好后交过来）。没有的时候（手机触屏、测试）按默认键位算。 */
let activeTable:BindTable|undefined;
export function useBindTable(table:BindTable|undefined):void{activeTable=table;}
const SHOWN:Record<string,string>={SPACE:'空格',CTRL:'Ctrl',SHIFT:'Shift',ALT:'Alt',TAB:'Tab',ENTER:'回车',BACKSPACE:'退格',CAPSLOCK:'大写锁定',
  MOUSE1:'鼠标左键',MOUSE2:'鼠标右键',MOUSE3:'鼠标中键',MOUSE4:'鼠标侧键 4',MOUSE5:'鼠标侧键 5',MWHEELUP:'滚轮上',MWHEELDOWN:'滚轮下',
  UPARROW:'↑',DOWNARROW:'↓',LEFTARROW:'←',RIGHTARROW:'→',INS:'Insert',DEL:'Delete',PGUP:'PageUp',PGDN:'PageDown',HOME:'Home',END:'End',SEMICOLON:';'};
/** 键名在提示里怎么写：字母大写，常用键用中文 */
export function shownKey(key:string):string{return SHOWN[key]??(key.length===1?key.toUpperCase():key);}
const defaultFirst=(command:string)=>DEFAULT_BINDS.find(([,bound])=>bound===command)?.[0];
/**
 * 提示里某条指令该写哪个键。没改过这条指令的键时，原样返回 usual（原来提示里的写法，比如 'E'、'鼠标左键'、'5'），
 * 这样默认键位下的提示一个字都不变；改过就写现在的第一个键，一个键都没有就写「未绑定」。
 */
export function keyLabel(command:string,usual?:string):string{
  const first=defaultFirst(command),keys=activeTable?activeTable.keysFor(command):first?[first]:[];
  if(keys[0]===first)return usual??(first?shownKey(first):'未绑定');
  return keys[0]?shownKey(keys[0]):'未绑定';
}
/** 一组指令合起来的写法（WASD、1–5 这种）：都没改过就是 usual；改过就把各自的键连起来 */
export function keyLabels(commands:string[],usual:string):string{
  if(commands.every(command=>(activeTable?activeTable.keysFor(command)[0]:defaultFirst(command))===defaultFirst(command)))return usual;
  const labels=commands.map(command=>keyLabel(command));
  return labels.every(label=>/^[A-Z0-9]$/.test(label))?labels.join(''):labels.join(' / ');
}
