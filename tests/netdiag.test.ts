import test from 'node:test';
import assert from 'node:assert/strict';
import {ipKind,portBudget,parseFirewall,parseHops,judge,explain,lanAddresses} from '../server/netdiag';
import {Host,cleanUrl,type FileStore} from '../server/host';

// 联网自检里「怎么判断」的那部分（server/netdiag.ts）。真去查系统和外网的部分不在这里测。

test('地址分类：内网、运营商内网、公网、没分到地址的网卡',()=>{
 assert.equal(ipKind('192.168.1.207'),'private');assert.equal(ipKind('10.0.0.5'),'private');assert.equal(ipKind('172.16.250.2'),'private');assert.equal(ipKind('172.32.0.1'),'public');
 assert.equal(ipKind('100.64.0.1'),'cgnat');assert.equal(ipKind('100.127.255.254'),'cgnat');assert.equal(ipKind('100.128.0.1'),'public');
 assert.equal(ipKind('169.254.76.177'),'linklocal');assert.equal(ipKind('127.0.0.1'),'loopback');assert.equal(ipKind('8.8.4.4'),'public');
 for(const address of lanAddresses()){assert.notEqual(ipKind(address),'linklocal');assert.notEqual(ipKind(address),'loopback');}
});

test('端口够不够：每个玩家在每个地址上占一个端口，另留 4 个给正在连的人',()=>{
 assert.deepEqual(portBudget('27015-27045',1,false,10),{ports:31,perPlayer:1,capacity:27,enough:true});
 // 云主机：网卡上一个内网地址，再加填的公网地址，一个玩家两个端口
 assert.deepEqual(portBudget('27015-27045',1,true,10),{ports:31,perPlayer:2,capacity:13,enough:true});
 assert.equal(portBudget('27015-27045',1,true,16).enough,false);
 assert.equal(portBudget('27015-27020',1,false,10).capacity,2);
 assert.equal(portBudget('乱写',1,false,10).enough,false);
 assert.equal(portBudget('27015-27045',0,false,10).perPlayer,1,'一块网卡都没有也按一个算');
});

const EN=`Rule Name:                            Node.js JavaScript Runtime
----------------------------------------------------------------------
Enabled:                              Yes
Direction:                            In
Profiles:                             Public
Protocol:                             UDP
LocalPort:                            Any
Program:                              D:\\program files\\nodejs\\node.exe
Action:                               Allow

Rule Name:                            Node.js JavaScript Runtime
----------------------------------------------------------------------
Enabled:                              Yes
Direction:                            In
Profiles:                             Public
Protocol:                             TCP
LocalPort:                            Any
Program:                              D:\\program files\\nodejs\\node.exe
Action:                               Allow

Rule Name:                            Something else
----------------------------------------------------------------------
Enabled:                              Yes
Protocol:                             TCP
Program:                              C:\\other\\app.exe
Action:                               Allow
`;
const ZH=`规则名称:                             Node.js JavaScript Runtime\r
----------------------------------------------------------------------\r
已启用:                               是\r
方向:                                 入\r
配置文件:                             专用\r
协议:                                 TCP\r
本地端口:                             任何\r
程序:                                 D:\\Program Files\\nodejs\\node.exe\r
操作:                                 允许\r
\r
规则名称:                             Node.js JavaScript Runtime\r
----------------------------------------------------------------------\r
已启用:                               是\r
协议:                                 UDP\r
程序:                                 D:\\Program Files\\nodejs\\node.exe\r
操作:                                 阻止\r
`;
test('防火墙规则：英文和中文系统的输出都认；要「已启用 + 允许」才算；路径不分大小写',()=>{
 assert.deepEqual(parseFirewall(EN,'D:\\Program Files\\nodejs\\node.exe'),{tcp:true,udp:true});
 assert.deepEqual(parseFirewall(EN,'D:/Program Files/nodejs/node.exe'),{tcp:true,udp:true},'斜杠朝哪边都行');
 assert.deepEqual(parseFirewall(EN,'C:\\nowhere\\node.exe'),{tcp:false,udp:false});
 assert.deepEqual(parseFirewall(ZH,'D:\\Program Files\\nodejs\\node.exe'),{tcp:true,udp:false},'UDP 那条是「阻止」，不算');
 assert.deepEqual(parseFirewall(EN.replace(/Yes/g,'No'),'D:\\Program Files\\nodejs\\node.exe'),{tcp:false,udp:false},'没启用的不算');
 assert.deepEqual(parseFirewall(EN.replace('Protocol:                             UDP','Protocol:                             Any'),'D:\\Program Files\\nodejs\\node.exe'),{tcp:true,udp:true});
});

test('路由跟踪：取每一跳的地址，没回应的一跳留空',()=>{
 const windows=`\r\nTracing route to 223.5.5.5 over a maximum of 3 hops\r\n\r\n  1     5 ms     2 ms     2 ms  192.168.1.1 \r\n  2    29 ms    29 ms    22 ms  100.64.0.1 \r\n  3     *        *        *     Request timed out.\r\n\r\nTrace complete.\r\n`;
 assert.deepEqual(parseHops(windows),['192.168.1.1','100.64.0.1','']);
 const linux=`traceroute to 223.5.5.5 (223.5.5.5), 3 hops max, 60 byte packets\n 1  10.0.0.1  0.5 ms  0.4 ms  0.4 ms\n 2  * * *\n 3  11.73.2.9  1.1 ms  1.0 ms  1.2 ms\n`;
 assert.deepEqual(parseHops(linux),['10.0.0.1','','11.73.2.9']);
 assert.deepEqual(parseHops('乱七八糟'),[]);
});

test('能不能当公网服务器：公网地址在网卡上、在路由器后面、在运营商内网后面、云主机，各判各的',()=>{
 assert.equal(judge(null,['192.168.1.207'],[]),'unknown');
 assert.equal(judge('203.0.113.9',['203.0.113.9'],[]),'direct');
 // 这台开发机的实际情况（星链）：出门第二跳是 100.64.0.1
 assert.equal(judge('9.9.9.10',['192.168.1.207'],['192.168.1.1','100.64.0.1','172.16.250.2']),'cgnat');
 // 光猫后面又接了一个路由器：第二跳还是内网
 assert.equal(judge('203.0.113.9',['192.168.2.10'],['192.168.2.1','192.168.1.1','203.0.113.1']),'cgnat');
 assert.equal(judge('203.0.113.9',['192.168.1.207'],['192.168.1.1','203.0.113.1','203.0.113.5']),'router');
 // 云主机：没有路由跟踪的结果，或者第一跳就不是家用路由器
 assert.equal(judge('8.8.4.4',['172.24.8.3'],[]),'nat');
 assert.equal(judge('203.0.113.9',['192.168.1.207'],['192.168.1.1','','203.0.113.5']),'nat','第二跳没回应，看不出来，不乱说');
});

test('给人看的结论：运营商内网要明说「当不了公网服务器」；选了互联网但公网 IP 没填对要提醒；端口不够要说差多少',()=>{
 const startup={port:80,udpPorts:'27015-27045',network:'lan',publicIp:'',maxplayers:10};
 const cgnat=explain({lan:['192.168.1.207'],budget:portBudget('27015-27045',1,false,10),firewall:{tcp:true,udp:true},publicIp:'9.9.9.10',hops:['192.168.1.1','100.64.0.1',''],verdict:'cgnat'},startup);
 assert.ok(cgnat.some(l=>l.level==='ok'&&l.text.includes('http://192.168.1.207/')&&l.text.includes('http://192.168.1.207/netcheck')),'局域网的进服网址和自检网址');
 assert.ok(cgnat.some(l=>l.level==='ok'&&l.text.includes('防火墙：已经放行')));
 assert.ok(cgnat.some(l=>l.level==='bad'&&l.text.includes('直接连不进来')&&l.text.includes('互联网（打洞）')&&l.text.includes('100.64.0.1')));
 assert.ok(explain({lan:['192.168.1.207'],budget:portBudget('27015-27045',1,false,10),firewall:{tcp:true,udp:true},publicIp:'9.9.9.10',hops:['192.168.1.1','100.64.0.1',''],verdict:'cgnat'},{...startup,network:'punch'}).some(l=>l.level==='info'&&l.text.includes('/netcheck.html?s=')),'已经在用打洞时说明怎么进、怎么查');
 const cloud=explain({lan:['172.24.8.3'],budget:portBudget('27015-27045',1,false,20),firewall:null,publicIp:'8.8.4.4',hops:[],verdict:'nat'},{...startup,port:27015,network:'internet',publicIp:'',maxplayers:20});
 assert.ok(cloud.some(l=>l.level==='info'&&l.text.includes('公网 IP 填 8.8.4.4')&&l.text.includes('TCP 27015')));
 assert.ok(cloud.some(l=>l.level==='warn'&&l.text.includes('进不了服')),'选了互联网、公网 IP 是空的');
 assert.ok(cloud.some(l=>l.text.includes('http://172.24.8.3:27015/')),'端口不是 80 时网址带端口');
 assert.ok(!cloud.some(l=>l.text.includes('Windows 防火墙')),'不是 Windows 就不说 Windows 防火墙');
 const few=explain({lan:['192.168.1.207'],budget:portBudget('27015-27020',1,false,10),firewall:{tcp:true,udp:false},publicIp:null,hops:[],verdict:'unknown'},{...startup,udpPorts:'27015-27020'});
 assert.ok(few.some(l=>l.level==='warn'&&l.text.includes('最多同时 2 人')&&l.text.includes('至少 14 个')));
 assert.ok(few.some(l=>l.level==='warn'&&l.text.includes('对局数据 UDP 没有')));
 assert.ok(few.some(l=>l.level==='warn'&&l.text.includes('查不到')));
});

function memoryFiles():FileStore&{data:Map<string,string>} {
 const data=new Map<string,string>();
 return {data,read:name=>data.get(name)??null,write:(name,text)=>{data.set(name,text);},append:(name,text)=>{data.set(name,(data.get(name)??'')+text);}};
}
test('打洞模式的启动设置：自动生成服务器代码和钥匙并存下来，重启后还是同一个；牵线服务的地址只收网址',()=>{
 assert.equal(cleanUrl('https://houdao-play.example.workers.dev/'),'https://houdao-play.example.workers.dev');
 assert.equal(cleanUrl(' https://a.example/x/y?z=1 '),'https://a.example','后面多写的路径去掉');
 assert.equal(cleanUrl('http://127.0.0.1:8787'),'http://127.0.0.1:8787');
 assert.equal(cleanUrl('javascript:alert(1)'),'');assert.equal(cleanUrl('不是网址'),'');assert.equal(cleanUrl(undefined),'');
 const files=memoryFiles(),host=new Host(files,{seed:1});
 const started=host.start({network:'punch',rendezvous:'https://rv.example/',port:8099});
 assert.equal(started.network,'punch');assert.equal(started.rendezvous,'https://rv.example');
 assert.match(started.serverCode,/^[a-z2-9]{8}$/);assert.ok(started.hostKey.length>=32);
 assert.equal(host.cvars.get('sv_lan'),'0','打洞也算「不只在局域网」');
 const saved=JSON.parse(files.data.get('startup.json')!);assert.equal(saved.network,'punch');assert.equal(saved.serverCode,started.serverCode);assert.equal(saved.hostKey,started.hostKey);
 host.stop('测试');
 // 重新启动程序：server.cfg 里只有 sv_lan 0，分不出是「互联网」还是「打洞」，要以 startup.json 里存的为准
 const again=new Host(files,{seed:1});
 assert.equal(again.startup.network,'punch');
 const second=again.start();
 assert.equal(second.serverCode,started.serverCode,'代码不变，发出去的网址才一直有效');assert.equal(second.hostKey,started.hostKey);
 again.stop('测试');
 // 改回局域网、再改成互联网，不会莫名其妙变回打洞
 const lan=new Host(files,{seed:1});lan.start({network:'lan'});assert.equal(lan.startup.network,'lan');lan.stop('测试');
 const net=new Host(files,{seed:1});assert.equal(net.startup.network,'lan');net.start({network:'internet'});assert.equal(net.startup.network,'internet');net.stop('测试');
});

// ---------- 打洞：玩家的网络是不是「对称型」（2026-11-27） ----------
// 起因：一个国外的玩家打洞打不通，自检页和日志都说「多半是对称型」，其实没量出来——第二台探测服务器是国内的，他那边问不到，只有一个结果没法比。
import {readFileSync as readText} from 'node:fs';
import {runInNewContext as runPage} from 'node:vm';
import {STUN_SERVERS,punchFailure} from '../server/netdiag';

/** 自检页里判断网络类型的那两个函数（页面里用 nat 两个记号括着） */
function pageNat():{natVerdict(found:{ip:string;port:string;base:string}[],answered:number):{type:string;seen?:string[];answered?:number};reflexive(line:string):{ip:string;port:string;base:string}|null}{
 const page=readText('server/admin/netcheck.html','utf8'),from=page.indexOf('/*nat*/'),to=page.indexOf('/*/nat*/');
 assert.ok(from>0&&to>from,'自检页里有判断网络类型的那一段');
 const box:Record<string,unknown>={};runPage(page.slice(from,to)+';this.natVerdict=natVerdict;this.reflexive=reflexive;',box);
 return box as never;
}

test('自检页判断玩家的网络类型：端口不一样是对称型；一样而且有两台回话才算能打洞；只有一台回话是量不出来',()=>{
 const {natVerdict,reflexive}=pageNat();
 const c=(ip:string,port:string,base='0.0.0.0:0')=>({ip,port,base});
 assert.equal(natVerdict([],3).type,'none','一个对外地址都没问到');
 assert.equal(natVerdict([c('2a0d:3344::1','5000')],3).type,'none','IPv6 的不算（没有地址转换）');
 // 那位玩家的情况：只报了一个端口，而且只有一台探测服务器回了话
 const one=natVerdict([c('1.0.0.1','55506')],1);assert.equal(one.type,'unknown');assert.deepEqual([...one.seen!],['1.0.0.1:55506']);
 const cone=natVerdict([c('1.0.0.1','55506'),c('1.0.0.1','55506')],2);assert.equal(cone.type,'cone');assert.equal(cone.answered,2);
 // 昨天开着 VPN 的手机：同一个出口地址，两个端口
 const vpn=natVerdict([c('104.16.0.82','43569'),c('104.16.0.82','44344')],2);assert.equal(vpn.type,'symmetric');assert.deepEqual([...vpn.seen!],['104.16.0.82:43569','104.16.0.82:44344']);
 assert.equal(natVerdict([c('1.2.3.4','5000'),c('1.2.3.9','5000')],2).type,'symmetric','出口地址不止一个也是打不通的那种');
 // 两块网卡各有各的对外端口，不是对称型（浏览器报了本机那一头时才分得出来）
 assert.equal(natVerdict([c('1.2.3.4','5000','192.168.1.5:50000'),c('1.2.3.4','6000','10.0.0.5:50001')],2).type,'cone');
 assert.deepEqual({...reflexive('candidate:842163049 1 udp 1677729535 1.0.0.1 55506 typ srflx raddr 0.0.0.0 rport 0 generation 0')},{ip:'1.0.0.1',port:'55506',base:'0.0.0.0:0'});
 assert.deepEqual({...reflexive('a=candidate:1 1 UDP 1686052607 9.9.9.10 26739 typ srflx')},{ip:'9.9.9.10',port:'26739',base:'?:?'});
 assert.equal(reflexive('candidate:1 1 udp 2122260223 192.168.1.5 50000 typ host'),null);assert.equal(reflexive(''),null);
});

test('探测服务器的名单：国内、国外的玩家都至少问得到两台；服务器日志里打洞没打通的原因不再没量过就说「多半是对称型」',()=>{
 assert.ok(STUN_SERVERS.length>=3&&STUN_SERVERS.length<=4,'页面最多用 4 台');
 assert.ok(STUN_SERVERS[0].includes('cloudflare'),'第一台是服务器自己问的那台');
 assert.ok(STUN_SERVERS.some(url=>url.includes('google'))&&STUN_SERVERS.some(url=>url.includes('miwifi')));
 assert.ok(STUN_SERVERS.every(url=>/^stun:[a-z0-9.]+:\d+$/.test(url)&&!url.endsWith(':53')),'浏览器会拦 53 端口');
 const page=readText('server/admin/netcheck.html','utf8');for(const url of STUN_SERVERS)assert.ok(page.includes("'"+url+"'"),'自检页自己也带着 '+url+'（旧版本的服务器不给这一台）');
 const v4={publicV4Ports:1,v6:false,any:true};
 assert.match(punchFailure(v4,true,undefined),/看不出.*对称型.*自检页/);assert.doesNotMatch(punchFailure(v4,true,undefined),/多半是对方的网络/);
 assert.match(punchFailure(v4,true,'unknown'),/看不出/);
 assert.match(punchFailure(v4,true,'symmetric'),/对称型：/);assert.match(punchFailure({...v4,publicV4Ports:2},true,undefined),/对称型：/);
 assert.match(punchFailure(v4,true,'cone'),/可以打洞.*原因不明/);
 assert.match(punchFailure({publicV4Ports:0,v6:false,any:false},true,'none'),/拦了 UDP/);
 assert.match(punchFailure({publicV4Ports:1,v6:true,any:true},true,'cone'),/两边都有 IPv6/);
 assert.match(punchFailure({publicV4Ports:1,v6:true,any:true},false,undefined),/这台电脑现在没有公网 IPv6/);
});
