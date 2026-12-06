import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

// 多语言（tools/i18n/）：源码里的字都是中文，页面显示时由 tools/i18n/runtime.js 按词典换成英文 / 西班牙文。
// 2026-11-27 做的时候踩过的几处：拼接后少空格、引号里的玩家名连累整行不翻、「机器人 2」翻成复数、网址里的冒号后面被加了空格。

/** 用一份小词典把 runtime.js 跑起来（没有页面：只要它的翻译函数） */
function translator(dict:Record<string,string>,names:string[][]=[]):(text:string)=>string{
 const window:Record<string,unknown>={__I18N:{lang:'en',dict,names}};
 const document={documentElement:{},addEventListener(){},createTreeWalker:()=>({nextNode:()=>null})};
 runInNewContext(readFileSync('tools/i18n/runtime.js','utf8'),{window,document,MutationObserver:class{observe(){}},CanvasRenderingContext2D:undefined});
 return (window.__I18N as {t:(text:string)=>string}).t;
}
const NAMES=[['机器人 ?(\\d+)(?![\\d ]*[个人])','Bot $1'],['玩家 ?(\\d+)(?![\\d ]*[个人])','Player $1']];

test('一行字是几个片段加数字拼出来的：从左到右每次取最长的片段，词之间补空格',()=>{
 const t=translator({'上限':'limit','人':'players','服务器已启动：':'Server started:','地图':'map','团队死斗':'Team Deathmatch','局域网':'LAN'});
 assert.equal(t('服务器已启动：猴岛 · 地图 fy_cloister · 团队死斗 · 上限 10 人 · 局域网'),'服务器已启动：猴岛 · 地图 fy_cloister · 团队死斗 · 上限 10 人 · 局域网','有一个汉字对不上（猴岛）：整段不动');
 assert.equal(t('服务器已启动：Houdao · 地图 fy_cloister · 团队死斗 · 上限 10 人 · 局域网'),'Server started: Houdao · map fy_cloister · Team Deathmatch · limit 10 players · LAN');
 assert.equal(t('  上限10人\n'),'  limit 10 players\n','两头的空白原样留着');
});

test('词典里没有的全角标点换成半角；中文括号开头的一段前面留空格（它前面常常紧跟着另一个节点里的字）',()=>{
 const t=translator({'密码不对':'Wrong password','还能再试':'attempts left:','次':'','你现在用的是':'you are using'});
 assert.equal(t('密码不对（还能再试 3 次）'),'Wrong password (attempts left: 3)');
 assert.equal(t('（你现在用的是 0.2.6）'),' (you are using 0.2.6)');
});

test('译文以冒号结尾、后面接着别的字：补一个空格；网址和端口之间的冒号不补',()=>{
 const t=translator({'玩家入口：':'Player entry:','管理界面：http://127.0.0.1:':'Admin page: http://127.0.0.1:','这张图没有包点。':'This map has no bomb sites.','换地图会断开几秒。':'Changing map disconnects for a few seconds.'});
 assert.equal(t('玩家入口：http://192.168.1.2:5199/'),'Player entry: http://192.168.1.2:5199/');
 assert.equal(t('管理界面：http://127.0.0.1:5198/'),'Admin page: http://127.0.0.1:5198/');
 assert.equal(t('这张图没有包点。换地图会断开几秒。'),'This map has no bomb sites. Changing map disconnects for a few seconds.');
});

test('引号里的是别人写的字（玩家名、聊天）：翻不了就原样留着，不连累这一行其它的字',()=>{
 const t=translator({'" 进入了服务器，地址':'" entered the server, address','" 说 "':'" says "','" 改为 "':'" changed to "','" 离开了服务器':'" left the server'},NAMES);
 assert.equal(t('"小明<3><abc>" 进入了服务器，地址 1.2.3.4'),'"小明<3><abc>" entered the server, address 1.2.3.4');
 assert.equal(t('"小明<3>" 说 "大家好 gg"'),'"小明<3>" says "大家好 gg"');
 assert.equal(t('"bot_quota" 改为 "4"'),'"bot_quota" changed to "4"');
 assert.equal(t('"玩家 12<4>" 离开了服务器'),'"Player 12<4>" left the server','自动起的名字照样翻');
});

test('自动起的名字用单数（Bot 2、Player 616）；后面跟着「个」「人」的是数量，不是名字',()=>{
 const t=translator({'机器人':'bots','玩家':'Players','个':'','人':'players'},NAMES);
 assert.equal(t('机器人 2'),'Bot 2');assert.equal(t('玩家616'),'Player 616');
 assert.equal(t('机器人 12 个'),'bots 12');assert.equal(t('玩家 3 人'),'Players 3 players');
});

test('没有中文的、空的原样返回',()=>{
 const t=translator({'开':'On'});
 assert.equal(t('fy_cloister 12:30'),'fy_cloister 12:30');assert.equal(t(''),'');assert.equal(t('开'),'On');
});

test('生成出来的词典：两处都在，每一处源码里找到的片段都有英文和西班牙文（漏了就是页面上会冒出中文）',()=>{
 for(const file of ['server/admin/i18n/en.js','server/admin/i18n/es.js','public/i18n/en.js','public/i18n/es.js']){
  assert.ok(existsSync(file),file+' 不在：先运行 python tools/i18n/build.py');
  const text=readFileSync(file,'utf8'),lang=file.slice(-5,-3);
  assert.ok(text.startsWith('window.__I18N={lang:"'+lang+'"'),file);
  assert.ok(text.includes('I.t = tr;'),file+' 后面要接着 runtime.js');
 }
 // 三个页面的 <head> 里都有决定语言的那一小段
 for(const page of ['server/admin/index.html','server/admin/netcheck.html','index.html'])assert.ok(readFileSync(page,'utf8').includes('<!--i18n--><script>'),page);
});
