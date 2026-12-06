import {BIND_GROUPS,BindTable,CANON,FIXED_KEYS,MOUSE_NAMES,WHEEL_NAMES,keyName,keyLabels,useBindTable} from './keybindTable';

/**
 * 自定义键位：改键那一层 + 选项里的「键盘」页（照 CS 1.6 的 选项 → 键盘）。
 *
 * 改键那一层挂在 window 的捕获阶段，比游戏里所有的按键处理都早。没改过键时它什么都不做；
 * 改过以后，按下一个不再是默认用法的键，它把这次按键拦下来，换成那条指令「本来的键」重新发出去
 * （合成的按键事件 isTrusted 是 false，这一层不会再拦它），所以 input.ts、cs16.ts 一行都不用改。
 * 鼠标键和滚轮只在鼠标被游戏锁住（在对局里）时才换，菜单里的点击不受影响。
 *
 * 表存在浏览器的 localStorage 里（cs16.binds），相当于原版的 config.cfg。
 */
const STORE='cs16.binds';
const CSS=`
#keybinds{position:fixed;inset:0;z-index:100000;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.62);font:14px/1.5 "Microsoft YaHei",sans-serif;color:#e8e2d0}
#keybinds .panel{width:min(640px,94vw);max-height:88vh;display:flex;flex-direction:column;background:#23281f;border:1px solid #6d7257;box-shadow:0 12px 40px rgba(0,0,0,.6)}
#keybinds h2{margin:0;padding:10px 16px;font-size:16px;font-weight:600;color:#ffb000;border-bottom:1px solid #4a4f3c}
#keybinds .list{overflow-y:auto;padding:4px 0;flex:1;scrollbar-color:#6d7257 #23281f}
#keybinds .group{padding:8px 16px 2px;color:#ffb000;font-size:12px;letter-spacing:.1em}
#keybinds .row{display:grid;grid-template-columns:1fr 110px 110px 54px;align-items:center;gap:8px;padding:3px 16px;cursor:pointer}
#keybinds .row:hover{background:rgba(255,176,0,.10)}
#keybinds .row.on{background:rgba(255,176,0,.28);color:#fff}
#keybinds .head{cursor:default;color:#9a9c84;font-size:12px;border-bottom:1px solid #3c4131}
#keybinds .head:hover{background:none}
#keybinds .key{font-family:Consolas,monospace;color:#fff}
#keybinds .key.none{color:#6d705e}
#keybinds button{font:inherit;color:#e8e2d0;background:#3a4031;border:1px solid #6d7257;padding:4px 14px;cursor:pointer}
#keybinds button:hover{background:#4b5340}
#keybinds .row button{padding:0 6px;font-size:12px}
#keybinds .note{min-height:22px;padding:6px 16px 0;color:#ffd98a;font-size:13px}
#keybinds .foot{display:flex;gap:10px;justify-content:flex-end;padding:8px 16px 12px}
#keybinds .foot .left{margin-right:auto}
`;

export class KeyBinds{
  readonly table:BindTable;
  /** 没有「本来的键」的指令（say 一句话、adjust_crosshair…）交给谁执行；由 main.ts 接到 cs16 上 */
  run:(command:string)=>void=()=>{};
  /** 每个「本来的键」现在被哪些键按着：两个键绑了同一条指令时，松开一个不能算松开 */
  private held=new Map<string,Set<string>>();
  private box:HTMLElement|null=null;private listBox:HTMLElement|null=null;private noteBox:HTMLElement|null=null;
  private waiting:string|null=null;
  private mouseDown=new Set<string>();

  /** active：现在是不是在对局里（暂停、主菜单时不换键，界面照常用） */
  constructor(private active:()=>boolean){
    let saved:unknown;try{saved=JSON.parse(localStorage.getItem(STORE)??'null');}catch{saved=null;}
    this.table=new BindTable(saved??undefined);useBindTable(this.table);
    window.addEventListener('keydown',event=>this.onKey(event,true),{capture:true});
    window.addEventListener('keyup',event=>this.onKey(event,false),{capture:true});
    for(const type of ['mousedown','mouseup','pointerdown','pointerup','auxclick','contextmenu'] as const)window.addEventListener(type,event=>this.onMouse(event),{capture:true});
    window.addEventListener('wheel',event=>this.onWheel(event),{capture:true,passive:false});
    window.addEventListener('blur',()=>{this.held.clear();this.mouseDown.clear();});
  }
  /** 改完存起来；和默认一样就不存 */
  save():void{try{if(this.table.custom)localStorage.setItem(STORE,JSON.stringify(this.table.toJSON()));else localStorage.removeItem(STORE);}catch{/* 存不了就只在这一次有效 */}this.render();this.refreshHints();}
  /** 页面上写死的键名（界面模板里的 <key-hint cmd="指令,指令…">默认写法</key-hint>）改成现在的键。每帧在变的提示自己调 keyLabel。 */
  refreshHints():void{
    for(const el of Array.from(document.querySelectorAll<HTMLElement>('key-hint[cmd]'))){
      el.dataset.usual??=el.textContent??'';
      el.textContent=keyLabels((el.getAttribute('cmd')??'').split(','),el.dataset.usual);
    }
  }

  // ---------- 改键那一层 ----------
  private emit(type:'keydown'|'keyup',code:string,repeat=false){
    const digit=/^Digit([0-9])$/.exec(code),letter=/^Key([A-Z])$/.exec(code);
    document.body.dispatchEvent(new KeyboardEvent(type,{code,key:digit?digit[1]:letter?letter[1].toLowerCase():code==='Space'?' ':code,repeat,bubbles:true,cancelable:true}));
  }
  /** 一个键（键盘、鼠标键都算）按下或松开。返回 true 表示这次按键已经被换掉，原来的事件要拦住。 */
  private press(key:string,down:boolean,repeat:boolean,code?:string):boolean{
    const change=this.table.resolve(key);
    if(!change){
      // 还是默认用法，原样放行。只有它正好就是某条指令「本来的键」、同时别的键也按着这条指令时，它松开不能算松开。
      const command=this.table.get(key);
      if(command&&code&&CANON[command]===code){
        let held=this.held.get(code);if(!held){held=new Set();this.held.set(code,held);}
        if(down)held.add(key);else{held.delete(key);if(held.size)return true;}
      }
      return false;
    }
    if(!change.command)return true;                                  // 这个键被取消了绑定：什么都不做
    if(!change.canon){if(down&&!repeat)this.run(change.command);return true;}
    let held=this.held.get(change.canon);if(!held){held=new Set();this.held.set(change.canon,held);}
    if(down){held.add(key);this.emit('keydown',change.canon,repeat);}
    else{held.delete(key);if(!held.size)this.emit('keyup',change.canon);}
    return true;
  }
  private typing(event:Event){return !!(event.target as HTMLElement|null)?.matches?.('input,select,textarea,[contenteditable="true"]');}
  private onKey(event:KeyboardEvent,down:boolean){
    if(!event.isTrusted)return;
    if(this.box?.style.display==='flex'){this.pageKey(event,down);return;}
    if(!this.table.custom||event.ctrlKey||event.metaKey||this.typing(event))return;
    const key=keyName(event.code);if(!key||FIXED_KEYS.has(key))return;
    // 不在对局里时不换键；但对局里按下、暂停后才松开的键要让它松开
    if(!this.active()&&(down||![...this.held.values()].some(set=>set.has(key))))return;
    if(this.press(key,down,event.repeat,event.code)){event.preventDefault();event.stopImmediatePropagation();}
  }
  /** 鼠标是不是归游戏管（被锁住）。单独拿出来是为了自动验收：无界面浏览器锁不了鼠标，验收时换成一直为真。 */
  mouseCaptured:()=>boolean=()=>!!document.pointerLockElement;
  private locked(){return this.mouseCaptured()&&this.active();}
  private onMouse(event:MouseEvent){
    if(!event.isTrusted)return;
    if(this.box?.style.display==='flex'){this.pageMouse(event);return;}
    if(!this.table.custom)return;
    const key=MOUSE_NAMES[event.button];if(!key)return;
    // 拦住 pointerdown 以后浏览器就不再发 mousedown，所以按下认 pointerdown；但已经按着一个鼠标键再按第二个时
    // 浏览器只发 mousedown 不发 pointerdown，所以两种都认，用 mouseDown 记着避免算两次。松开同理。
    const down=event.type==='pointerdown'||event.type==='mousedown',up=event.type==='pointerup'||event.type==='mouseup',pressed=this.mouseDown.has(key);
    if(!this.locked()&&!(up&&pressed))return;
    if(!this.table.resolve(key)&&!pressed)return;                    // 这个鼠标键还是默认用法
    event.preventDefault();event.stopImmediatePropagation();
    if(down&&!pressed){this.mouseDown.add(key);this.press(key,true,false);}
    else if(up&&pressed){this.mouseDown.delete(key);this.press(key,false,false);}
  }
  private onWheel(event:WheelEvent){
    if(!event.isTrusted||!event.deltaY)return;
    const key=event.deltaY<0?WHEEL_NAMES.up:WHEEL_NAMES.down;
    if(this.box?.style.display==='flex'){if(this.waiting){event.preventDefault();event.stopImmediatePropagation();this.take(key);}return;}
    if(!this.table.custom||!this.locked()||!this.table.resolve(key))return;
    event.preventDefault();event.stopImmediatePropagation();
    this.press(key,true,false);this.press(key,false,false);          // 滚轮没有「松开」，按一下就放
  }

  // ---------- 选项 → 键盘 ----------
  /** 在暂停面板里加一个「键盘」按钮 */
  attachButton(parent:Element|null):void{
    if(!parent)return;
    const button=document.createElement('button');button.className='text-button';button.id='keybinds-button';button.textContent='键盘';
    button.addEventListener('click',()=>this.open());parent.appendChild(button);this.refreshHints();
  }
  open():void{
    if(!this.box){
      const style=document.createElement('style');style.textContent=CSS;document.head.appendChild(style);
      this.box=document.createElement('div');this.box.id='keybinds';
      const panel=document.createElement('div');panel.className='panel';
      const title=document.createElement('h2');title.textContent='键盘';
      this.listBox=document.createElement('div');this.listBox.className='list';
      this.noteBox=document.createElement('div');this.noteBox.className='note';
      const foot=document.createElement('div');foot.className='foot';
      const defaults=document.createElement('button');defaults.className='left';defaults.textContent='使用默认值';
      defaults.addEventListener('click',()=>{this.waiting=null;this.table.reset();this.save();this.note('已恢复成经典的默认键位');});
      const done=document.createElement('button');done.textContent='确定';done.addEventListener('click',()=>this.close());
      foot.append(defaults,done);panel.append(title,this.listBox,this.noteBox,foot);this.box.appendChild(panel);document.body.appendChild(this.box);
    }
    this.waiting=null;this.box.style.display='flex';this.note('点一行，再按想用的键（键盘、鼠标键、滚轮都可以）。Esc 取消。');this.render();
  }
  close():void{this.waiting=null;if(this.box)this.box.style.display='none';}
  get isOpen():boolean{return this.box?.style.display==='flex';}
  private note(text:string){if(this.noteBox)this.noteBox.textContent=text;}
  private label(command:string){for(const group of BIND_GROUPS)for(const action of group.actions)if(action.command===command)return action.label;return command;}
  private render(){
    if(!this.listBox||!this.isOpen)return;
    const scroll=this.listBox.scrollTop;this.listBox.textContent='';
    const head=document.createElement('div');head.className='row head';
    for(const text of ['动作','按键','备用键',''])head.appendChild(Object.assign(document.createElement('span'),{textContent:text}));
    this.listBox.appendChild(head);
    for(const group of BIND_GROUPS){
      this.listBox.appendChild(Object.assign(document.createElement('div'),{className:'group',textContent:group.title}));
      for(const action of group.actions){
        const row=document.createElement('div');row.className='row'+(this.waiting===action.command?' on':'');row.dataset.command=action.command;
        const keys=this.table.keysFor(action.command);
        row.appendChild(Object.assign(document.createElement('span'),{textContent:action.label}));
        for(const index of [0,1])row.appendChild(Object.assign(document.createElement('span'),{className:'key'+(keys[index]?'':' none'),textContent:this.waiting===action.command&&index===0?'请按键…':keys[index]??'—'}));
        const clear=document.createElement('button');clear.textContent='清除';clear.title='去掉这个动作的键';
        clear.addEventListener('click',event=>{event.stopPropagation();this.waiting=null;this.table.clear(action.command);this.save();this.note(`「${action.label}」的键已清除`);});
        row.appendChild(clear);
        row.addEventListener('click',()=>{this.waiting=this.waiting===action.command?null:action.command;this.note(this.waiting?`「${action.label}」：按想用的键。要用鼠标键就在这一行上按。Esc 取消。`:'');this.render();});
        this.listBox.appendChild(row);
      }
    }
    this.listBox.scrollTop=scroll;
  }
  /** 把刚按的键给正在等的那个动作 */
  private take(key:string){
    const command=this.waiting;if(!command)return;
    if(FIXED_KEYS.has(key)){this.note(key==='`'?'~ 键固定用来开控制台，不能改':'Esc 固定用来开暂停菜单，不能改');return;}
    const before=this.table.get(key);
    this.waiting=null;this.table.assign(key,command);this.save();
    this.note(before&&before!==command?`${key} 原来是「${this.label(before)}」，现在改给了「${this.label(command)}」`:`「${this.label(command)}」现在是 ${key}`);
  }
  private pageKey(event:KeyboardEvent,down:boolean){
    // 键盘页开着的时候，按键都不传给游戏
    event.stopImmediatePropagation();
    if(!down)return;
    if(event.code==='Escape'){event.preventDefault();if(this.waiting){this.waiting=null;this.note('已取消');this.render();}else this.close();return;}
    if(!this.waiting)return;
    event.preventDefault();
    const key=keyName(event.code);if(key)this.take(key);else this.note('这个键用不了');
  }
  private pageMouse(event:MouseEvent){
    if(!this.waiting||event.type!=='mousedown')return;
    // 在等按键的那一行上按鼠标键 = 绑这个鼠标键；点别处照常（点别的行换一行，点按钮就是按钮）
    const row=(event.target as HTMLElement|null)?.closest?.('.row') as HTMLElement|null;
    if(!row||row.dataset.command!==this.waiting||(event.target as HTMLElement).tagName==='BUTTON')return;
    const key=MOUSE_NAMES[event.button];if(!key)return;
    event.preventDefault();event.stopImmediatePropagation();
    // 这次按下后面跟着的 click 不能再把这一行点成「取消」
    if(event.button===0)window.addEventListener('click',click=>{click.stopImmediatePropagation();click.preventDefault();},{capture:true,once:true});
    if(event.button===2)window.addEventListener('contextmenu',menu=>{menu.stopImmediatePropagation();menu.preventDefault();},{capture:true,once:true});
    this.take(key);
  }
}
