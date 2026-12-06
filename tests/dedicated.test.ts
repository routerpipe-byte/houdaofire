import test from 'node:test';
import assert from 'node:assert/strict';
import {Host,type FileStore,type Link} from '../server/host';
import {Cvars,mergeCfg,tokenize,defaultCfg} from '../server/cvars';
import {BanList,cleanIp,cleanUid} from '../server/bans';
import {RULES,resetRules,DEFAULT_RULES} from '../src/game/rules';
import type {ServerMsg} from '../server/protocol';
import {cleanOffer} from '../server/rtc';

// 专用服务器的核心（server/host.ts）：参数表、封禁、进服检查、控制台指令。不开端口，用假的连接和内存里的文件来试。
function memory(initial:Record<string,string>={}):FileStore&{data:Map<string,string>}{
 const data=new Map(Object.entries(initial));
 return {data,read:name=>data.get(name)??null,write:(name,text)=>{data.set(name,text);},append:(name,text)=>{data.set(name,(data.get(name)??'')+text);}};
}
function fakeLink(){const events:ServerMsg[]=[];let closed=false,states=0;const link:Link={sendEvents:text=>{events.push(JSON.parse(text));},sendState:()=>{states++;},close:()=>{closed=true;}};return {link,events,isClosed:()=>closed,states:()=>states};}
function started(files=memory(),input={}){resetRules();const host=new Host(files,{seed:7});host.start({port:8093,...input});return {host,files};}
const errors=(events:ServerMsg[])=>events.filter(m=>m.t==='error').map(m=>(m as Extract<ServerMsg,{t:'error'}>).code);
const steps=(host:Host,n:number)=>{for(let i=0;i<n;i++)host.tick();};

test('cfg 的写法：引号里的算一个词，// 后面是注释',()=>{
 assert.deepEqual(tokenize('hostname "My Server 1.6" // 名字'),['hostname','My Server 1.6']);
 assert.deepEqual(tokenize('  mp_roundtime 2\t'),['mp_roundtime','2']);
 assert.deepEqual(tokenize('// 整行注释'),[]);
 assert.deepEqual(tokenize('kick "张 三" 挂机'),['kick','张 三','挂机']);
});

test('参数：数值收进范围，选项不认识的拒绝，不认识的名字照原版回 Unknown command',()=>{
 const cvars=new Cvars(),changes:string[]=[];cvars.onChange=name=>changes.push(name);
 assert.equal(cvars.set('mp_roundtime','99').value,'9');
 assert.equal(cvars.set('mp_roundtime','abc').ok,false);
 assert.equal(cvars.set('sv_gamemode','hostage').ok,false);assert.equal(cvars.get('sv_gamemode'),'deathmatch');
 assert.equal(cvars.set('mp_flashlight','5').value,'1');
 assert.equal(cvars.set('nope','1').error,'Unknown command: nope');
 cvars.set('mp_roundtime','9');
 assert.deepEqual(changes,['mp_roundtime'],'值没变不算改');
});

test('写回 server.cfg：已有的行原地改，注释和不认识的行原样留着，新改的补在最后',()=>{
 const text='// 我的服务器\nhostname "旧名字" // 名字\nsay hello\nmp_roundtime 2\n';
 const out=mergeCfg(text,{...new Cvars().all(),hostname:'新 名字',mp_roundtime:'3',mp_c4timer:'25'});
 assert.match(out,/^\/\/ 我的服务器\nhostname "新 名字" \/\/ 名字\nsay hello\nmp_roundtime 3\n/);
 assert.match(out,/mp_c4timer 25\n$/);
 assert.ok(!out.includes('mp_startmoney'),'和默认值一样、文件里又没有的不写');
 const cvars=new Cvars();for(const line of defaultCfg().split('\n')){const [name,value]=tokenize(line);if(name)assert.ok(cvars.set(name,value??'').ok,name);}
});

test('封禁名单：永久的写进文件，有期限的到点自己解除',()=>{
 const list=new BanList('addip');list.add('1.2.3.4',0,1000);list.add('5.6.7.8',5,1000);
 assert.ok(list.has('1.2.3.4',2000));assert.ok(list.has('5.6.7.8',1000+4*60000));assert.ok(!list.has('5.6.7.8',1000+5*60000));
 assert.equal(list.toCfg(),'addip 0.0 1.2.3.4\n');
 const again=new BanList('addip');assert.equal(again.loadCfg('addip 0.0 1.2.3.4\nbanid 0.0 WEB_xxxxxxxx\n\n'),1);assert.ok(again.has('1.2.3.4'));
 assert.equal(cleanIp('::ffff:192.168.1.5'),'192.168.1.5');assert.equal(cleanUid('WEB_0123456789abcdef'),'WEB_0123456789abcdef');assert.equal(cleanUid('a b'),'');
});

test('第一次运行写出配置文件；server.cfg 里的值在启动时生效，改了会写回去',()=>{
 const files=memory();new Host(files);
 for(const name of ['server.cfg','motd.txt','mapcycle.txt','banned.cfg','listip.cfg'])assert.ok(files.data.has(name),name);
 const custom=memory({'server.cfg':'hostname "老张的服"\nmp_roundtime 3\nmp_startmoney 2400\nmp_c4timer 25\nmp_winlimit 5\nmp_buytime 0.5\nsv_gamemode demolition\nbot_quota 10\n'});
 // 爆破要有包点：默认的回廊没有，这里开在沙漠旧城上
 const {host}=started(custom,{map:'de_desert'});
 assert.equal(host.info().hostname,'老张的服');assert.equal(host.room!.mode,'demolition');assert.equal(host.room!.bots,5);
 assert.deepEqual({...RULES},{...DEFAULT_RULES,roundSeconds:180,buySeconds:30,startMoney:2400,c4Seconds:25,winLimit:5},'cfg 里写了的按 cfg，没写的是默认值');
 assert.equal(Math.round(host.room!.sim.state.roundTime),180,'回合的钟按 mp_roundtime 来');
 host.command('mp_c4timer 30');
 assert.match(custom.data.get('server.cfg')!,/mp_c4timer 30/);assert.equal(RULES.c4Seconds,30);
 resetRules();assert.deepEqual({...RULES},{...DEFAULT_RULES});
});

test('进服检查：没开服、密码、封禁、刷请求',()=>{
 const files=memory();resetRules();const host=new Host(files);
 assert.equal(host.refuse({},'1.1.1.1')?.error,'not_started');
 host.start({port:8093});
 assert.equal(host.refuse({},'1.1.1.1'),null);
 host.command('sv_password abc');
 assert.equal(host.refuse({},'1.1.1.1')?.error,'bad_password');assert.equal(host.refuse({password:'x'},'1.1.1.1')?.message,'服务器密码不对');assert.equal(host.refuse({password:'abc'},'1.1.1.1'),null);
 host.command('sv_password ""');
 host.command('addip 0 9.9.9.9');host.command('banid 0 WEB_badbadbadbad0001');
 assert.equal(host.refuse({},'::ffff:9.9.9.9')?.error,'banned');assert.equal(host.refuse({uid:'WEB_badbadbadbad0001'},'2.2.2.2')?.error,'banned');
 assert.match(files.data.get('listip.cfg')!,/addip 0\.0 9\.9\.9\.9/);assert.match(files.data.get('banned.cfg')!,/banid 0\.0 WEB_badbadbadbad0001/);
 host.command('removeip 9.9.9.9');assert.equal(host.refuse({},'9.9.9.9'),null);
 let last=null;for(let i=0;i<40;i++)last=host.refuse({},'3.3.3.3',5000);
 assert.equal(last?.error,'busy','同一个地址一分钟里请求太多会被挡');assert.equal(host.refuse({},'4.4.4.4',5000),null,'别的地址不受影响');
 assert.ok(!host.logSince(0).some(line=>line.text.includes('abc')),'密码不进日志');
});

test('进服、status、踢人：被踢的收到原因、位置不给他留，名单里没有他了',()=>{
 const {host}=started();
 const a=fakeLink(),b=fakeLink();
 assert.ok(host.attach('c1',a.link,{name:'甲',token:'token-a',uid:'WEB_aaaaaaaaaaaaaaaa'},'10.0.0.1'));
 assert.ok(host.attach('c2',b.link,{name:'乙',token:'token-b',uid:'WEB_bbbbbbbbbbbbbbbb'},'10.0.0.2'));steps(host,10);
 const welcome=a.events.find(m=>m.t==='welcome') as Extract<ServerMsg,{t:'welcome'}>;
 assert.equal(welcome.hostname,'猴岛行动服务器');assert.ok(welcome.rules&&welcome.motd!==undefined);
 assert.ok(a.states()>0,'在收快照');
 assert.deepEqual(host.players().map(p=>[p.userid,p.name,p.uid,p.ip]),[[1,'甲','WEB_aaaaaaaaaaaaaaaa','10.0.0.1'],[2,'乙','WEB_bbbbbbbbbbbbbbbb','10.0.0.2']]);
 const status=host.command('status');assert.ok(status.some(line=>line.includes('"甲" 1 WEB_aaaaaaaaaaaaaaaa')));assert.ok(status.includes('2 users'));
 assert.deepEqual(host.command('kick 丙'),['没有找到这个人：丙']);
 assert.deepEqual(host.command('kick #1 挂机'),['甲 已被踢出（挂机）']);
 assert.deepEqual(errors(a.events),['kicked']);assert.equal(host.players().length,1);assert.equal(host.room!.held,0,'被踢的不留位置');
 assert.ok(b.events.some(m=>m.t==='chat'&&m.text.includes('甲 被踢出了服务器')));
 host.detach('c2');assert.equal(host.players().length,0);
});

test('封禁在线的人：banid … kick 和 addip 都会把他断开，再来进不了',()=>{
 const {host}=started();
 const a=fakeLink(),b=fakeLink();
 host.attach('c1',a.link,{name:'甲',token:'t1',uid:'WEB_aaaaaaaaaaaaaaaa'},'10.0.0.1');host.attach('c2',b.link,{name:'乙',token:'t2',uid:'WEB_bbbbbbbbbbbbbbbb'},'10.0.0.2');steps(host,5);
 host.command('banid 30 #1 kick');
 assert.deepEqual(errors(a.events),['banned']);assert.equal(host.refuse({uid:'WEB_aaaaaaaaaaaaaaaa'},'10.0.0.9')?.error,'banned');
 host.command('addip 0 10.0.0.2');
 assert.deepEqual(errors(b.events),['banned']);assert.equal(host.players().length,0);
 assert.ok(host.command('listid').some(line=>line.includes('WEB_aaaaaaaaaaaaaaaa')));assert.ok(host.command('listip').some(line=>line.includes('10.0.0.2 : 永久')));
});

test('人数上限、改机器人数量、改名、服务器说话',()=>{
 const {host}=started(memory(),{maxplayers:2});
 const a=fakeLink(),b=fakeLink(),c=fakeLink();
 host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');host.attach('c2',b.link,{name:'乙',token:'t2'},'10.0.0.2');
 assert.equal(host.attach('c3',c.link,{name:'丙',token:'t3'},'10.0.0.3'),false);assert.deepEqual(errors(c.events),['server_full']);
 const bots=()=>host.room!.sim.state.actors.filter(actor=>actor.active!==false&&host.room!.sim.netSeats[actor.id]==='bot').length;
 assert.equal(bots(),0);host.command('bot_quota 6');assert.equal(host.room!.bots,3);assert.equal(bots(),4,'每队凑够 3 人：6 个位置里 2 个真人');
 host.command('bot_quota 0');assert.equal(bots(),0);
 host.receiveEvent('c1',JSON.stringify({t:'name',name:'老甲'}));assert.equal(host.players()[0].name,'老甲');
 host.command('say 大家好');assert.ok(b.events.some(m=>m.t==='chat'&&m.from==='服务器'&&m.text==='大家好'));
 host.command('mp_buytime 0.5');assert.ok(b.events.some(m=>m.t==='rules'&&m.rules.buySeconds===30),'规则改了会发给在线的人');
});

test('换模式：和原版换地图一样，所有人断开重连，进的是新的一局',()=>{
 const {host}=started(undefined,{map:'de_desert'});
 const a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,5);
 assert.equal(host.room!.mode,'deathmatch');const old=host.room;
 host.command('sv_gamemode demolition');
 assert.deepEqual(errors(a.events),['changelevel']);assert.notEqual(host.room,old);assert.equal(host.room!.mode,'demolition');assert.equal(host.players().length,0);
 const again=fakeLink();assert.ok(host.attach('c2',again.link,{name:'甲',token:'t1'},'10.0.0.1'));
 const welcome=again.events.find(m=>m.t==='welcome') as Extract<ServerMsg,{t:'welcome'}>;assert.equal(welcome.mode,'demolition');assert.equal(welcome.resumed,false);
 assert.deepEqual(host.command('changelevel de_aztec'),['地图 de_aztec 还不能用。现在联机能用的：fy_cloister、de_desert、fy_snow']);
 assert.deepEqual(host.command('foo'),['Unknown command: foo']);
 assert.deepEqual(host.command('mp_hostagepenalty'),['"mp_hostagepenalty" is "0"   （本游戏还不起作用）']);
});

test('没有人在线时房间不关也不算；人来了照常',()=>{
 const {host}=started();const room=host.room!;
 const time=room.sim.state.time;steps(host,120);
 assert.equal(host.room,room);assert.equal(room.sim.state.time,time,'没人的时候停着');
 const a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,60);
 assert.ok(room.sim.state.time>time+.9);
});

test('本机地址不能封（封了这台电脑上谁都进不来）',()=>{
 const {host}=started();
 assert.match(host.command('addip 0 127.0.0.1')[0],/不能封本机地址/);
 assert.equal(host.refuse({},'127.0.0.1'),null);assert.equal(host.refuse({},'::ffff:127.0.0.1'),null);
});
test('停服再开（改了端口要重启）：在线的人收到的是「换地图」会自己重连；期间进不来；改过的名字不会被旧的启动设置盖回去',()=>{
 const {host,files}=started();
 const a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,5);
 host.command('hostname "周末友谊赛"');
 host.stop('重启');
 assert.deepEqual(errors(a.events),['changelevel']);assert.equal(host.started,false);assert.equal(host.room,null);assert.equal(host.players().length,0);
 assert.equal(host.refuse({},'10.0.0.1')?.error,'not_started');
 host.tick();
 const s=host.start({port:8095});
 assert.equal(s.port,8095);assert.equal(s.hostname,'周末友谊赛');assert.equal(host.cvars.get('hostname'),'周末友谊赛');assert.equal(host.started,true);
 assert.equal(JSON.parse(files.data.get('startup.json')!).port,8095);
 const again=fakeLink();assert.ok(host.attach('c2',again.link,{name:'甲',token:'t1'},'10.0.0.1'));
});

test('换地图：开房间前把游戏切到那张图；没有包点的图上爆破退回团队死斗；欢迎消息里说是哪张图；mapcycle 决定下一张',()=>{
 resetRules();const files=memory({'server.cfg':'sv_gamemode demolition\n','mapcycle.txt':'de_desert\n// 注释\nde_aztec\nfy_snow\n'}),asked:string[]=[];
 const host=new Host(files,{seed:7,setMap:id=>{asked.push(id);}});host.start({port:8093,map:'de_desert'});
 assert.deepEqual(asked,['desert']);assert.equal(host.room!.mode,'demolition');assert.equal(host.info().mapId,'desert');
 assert.equal(host.nextMap(),'fy_snow','不认识的图（de_aztec）跳过');
 const a=fakeLink();host.attach('c1',a.link,{name:'甲',token:'t1'},'10.0.0.1');steps(host,3);
 host.command('changelevel fy_snow');
 assert.deepEqual(asked,['desert','snow']);assert.deepEqual(errors(a.events),['changelevel']);
 assert.equal(host.startup.map,'fy_snow');assert.equal(host.info().mapId,'snow');
 assert.equal(host.room!.mode,'deathmatch','雪地竞技场没有包点，打不了爆破');assert.equal(host.cvars.get('sv_gamemode'),'demolition','设置本身不动，换回有包点的图还是爆破');
 assert.equal(host.nextMap(),'de_desert','转一圈回到第一张');
 host.command('changelevel de_desert');assert.equal(host.room!.mode,'demolition');assert.equal(host.info().mapId,'desert');
 assert.equal(JSON.parse(files.data.get('startup.json')!).map,'de_desert','换的地图记下来，下次启动还是它');
 assert.ok(host.command('maps').some(line=>line.includes('fy_snow')&&line.includes('只能打团队死斗')));
});

// ── 2026-11-27 安全审查后加的：外面发来的东西打不停、拖不垮服务器 ──

test('玩家发来的坏消息打不停服务器：不是对象的 JSON、类型不对的字段都扛得住，之后照常能用',()=>{
 const {host}=started();const a=fakeLink(),b=fakeLink();
 host.attach('c1',a.link,{name:'甲',token:'token-a'},'10.0.0.1');host.attach('c2',b.link,{name:'乙',token:'token-b'},'10.0.0.2');
 for(const bad of ['null','1','"x"','[]','[null]','true','{','{"t":null}','{"t":"chat","text":{"toString":null}}','{"t":"chat","text":null}','{"t":"buy","item":{"toString":null}}','{"t":"name","name":{"a":1}}','{"t":"radio","text":{},"file":{}}','{"t":"spray","p":null,"q":null}','{"t":"team","team":{}}','{"t":"ammo","slot":{},"full":{}}','{"t":"rcon","password":{},"line":{}}'])host.receiveEvent('c1',bad);
 for(const bad of ['null','1','[]','{"t":"in","c":null}','{"t":"in","c":[null,1,"x",{}]}','{"t":"in","c":[[1,2,3]],"f":{},"a":{}}'])host.receiveState('c1',bad);
 steps(host,5);
 assert.equal(host.players().length,2,'两个人都还在');
 assert.equal(host.logSince(0).some(line=>line.text.includes('程序出了一个错')),false,'这些都是正常拒收，不是靠兜底接住的');
 host.receiveEvent('c1',JSON.stringify({t:'chat',text:'还在'}));
 assert.ok(b.events.some(m=>m.t==='chat'&&m.from==='甲'&&m.text==='还在'));
 // 进服请求里的名字、身份、密码也一样
 const c=fakeLink();assert.ok(host.attach('c3',c.link,{name:{toString:null},token:{a:1},uid:{b:2}} as never,'10.0.0.3'));
 assert.equal(host.refuse({uid:{toString:null},password:{toString:null}} as never,'10.0.0.4'),null);
});

test('说话限速：连着说五句以后一秒一句，多的不广播、不记日志；一直刷的踢出去',()=>{
 const {host,files}=started();const a=fakeLink(),b=fakeLink();
 host.attach('c1',a.link,{name:'甲',token:'token-a'},'10.0.0.1');host.attach('c2',b.link,{name:'乙',token:'token-b'},'10.0.0.2');
 for(let i=0;i<20;i++)host.receiveEvent('c1',JSON.stringify({t:'chat',text:'刷屏'+i}));
 assert.equal(b.events.filter(m=>m.t==='chat'&&m.from==='甲').length,5,'别人只看到前五句');
 assert.equal(a.events.filter(m=>m.t==='chat'&&m.from==='服务器'&&m.text.includes('说话太快')).length,1,'提醒一次');
 const logged=()=>[...files.data.entries()].filter(([name])=>name.startsWith('logs/')).map(([,text])=>text).join('').split('\n').filter(line=>line.includes('刷屏')).length;
 assert.equal(logged(),5,'日志里也只有五句');
 // 改名、换队也限速
 for(let i=0;i<10;i++)host.receiveEvent('c2',JSON.stringify({t:'name',name:'乙'+i}));
 assert.equal(host.players().find(p=>p.userid===2)!.name,'乙2','改名连着只能改三次');
 // 一直刷：踢
 for(let i=0;i<2000;i++)host.receiveEvent('c1',JSON.stringify({t:'chat',text:'刷屏'}));
 assert.deepEqual(errors(a.events),['kicked']);assert.equal(host.players().some(p=>p.name==='甲'),false);
 assert.equal(logged(),5);
 assert.equal(errors(b.events).length,0,'别人不受影响');
});

test('同一个地址最多同时进 4 个人：第五个不让进；同一个身份重连不算多一个；本机不限',()=>{
 const {host}=started();const links=[];
 for(let i=0;i<4;i++){const l=fakeLink();links.push(l);assert.ok(host.attach('p'+i,l.link,{name:'人'+i,token:'token-'+i},'10.0.0.9'));}
 const fifth=fakeLink();assert.equal(host.attach('p4',fifth.link,{name:'人4',token:'token-4'},'10.0.0.9'),false);
 assert.deepEqual(errors(fifth.events),['kicked']);assert.equal(host.players().length,4);
 const again=fakeLink();assert.ok(host.attach('p0-again',again.link,{name:'人0',token:'token-0'},'10.0.0.9'),'同一个身份换一条连接进来');
 assert.equal(host.players().length,4);
 const other=fakeLink();assert.ok(host.attach('q',other.link,{name:'别的地址',token:'token-q'},'10.0.0.10'));
 for(let i=0;i<5;i++)assert.ok(host.attach('l'+i,fakeLink().link,{name:'本机'+i,token:'token-l'+i},'127.0.0.1'),'本机第 '+(i+1)+' 个');
});

test('游戏逻辑出了错：服务器不退出，记进日志；连着错就重新开一局，所有人自动连回来',()=>{
 const {host}=started();const a=fakeLink();
 host.attach('c1',a.link,{name:'甲',token:'token-a'},'10.0.0.1');steps(host,3);
 const broken=host.room!;broken.step=()=>{throw new Error('boom');};
 steps(host,40);
 assert.notEqual(host.room,broken,'换了一个新的房间');
 assert.deepEqual(errors(a.events),['changelevel']);
 const faults=host.logSince(0).filter(line=>line.text.includes('程序出了一个错'));
 assert.ok(faults.length>=1&&faults.length<=5,'只细记前几个，不刷屏：'+faults.length);
 assert.ok(faults[0].text.includes('boom'));
 const b=fakeLink();assert.ok(host.attach('c2',b.link,{name:'甲',token:'token-a'},'10.0.0.1'));steps(host,5);assert.ok(b.states()>0,'新的一局在正常走');
});

test('日志：外面传进来的换行去掉（伪造不出一行）、太长的截短；刷得太快的不记，磁盘写不满',()=>{
 const {host,files}=started();
 const text=()=>[...files.data.entries()].filter(([name])=>name.startsWith('logs/')).map(([,body])=>body).join('');
 host.log('第一行\nL 01/01/2026 - 00:00:00: 伪造的一行');
 assert.ok(text().includes('第一行 L 01/01/2026 - 00:00:00: 伪造的一行\n'));
 host.log('长'.repeat(5000));
 assert.ok(Math.max(...text().split('\n').map(line=>line.length))<1100);
 const before=text().split('\n').length;
 for(let i=0;i<5000;i++)host.log('刷日志 '+i);
 const added=text().split('\n').length-before;
 assert.ok(added>100&&added<=310,'只记了 '+added+' 行');
});

test('对方报的连接地址：最多认 12 个；不是本机来的请求里写着本机回环地址的不要；太长的不认',()=>{
 const head='v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n',candidate=(ip:string,i:number)=>`a=candidate:${i} 1 udp 2130706431 ${ip} ${4000+i} typ host\r\n`;
 const many=head+Array.from({length:30},(_,i)=>candidate('203.0.113.'+i,i)).join('')+'a=ice-ufrag:abcd\r\n';
 const cleaned=cleanOffer(many,false)!;
 assert.equal(cleaned.split('\r\n').filter(line=>line.startsWith('a=candidate:')).length,12);
 assert.ok(cleaned.includes('a=ice-ufrag:abcd')&&cleaned.startsWith('v=0\r\n'),'别的行原样留着');
 const local=head+candidate('127.0.0.1',1)+candidate('::1',2)+candidate('192.168.1.5',3);
 assert.deepEqual(cleanOffer(local,false)!.split('\r\n').filter(line=>line.startsWith('a=candidate:')).map(line=>line.split(' ')[4]),['192.168.1.5']);
 assert.equal(cleanOffer(local,true)!.split('\r\n').filter(line=>line.startsWith('a=candidate:')).length,3,'本机来的请求照常');
 assert.equal(cleanOffer('',false),null);assert.equal(cleanOffer('a=x\r\n'.repeat(5000),false),null);
});
