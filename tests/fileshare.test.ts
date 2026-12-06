import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {FileShare,FileSession,FILE_CHUNK,type FileLink} from '../server/fileshare';

// 服主把游戏文件经直连通道发给玩家（server/fileshare.ts）。这里用一个临时文件夹当「服主的游戏」，用一条假的通道收。
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.glb':'model/gltf-binary'};
function game(){
 const root=mkdtempSync(path.join(tmpdir(),'houdao-share-'));
 mkdirSync(path.join(root,'assets','maps'),{recursive:true});
 writeFileSync(path.join(root,'index.html'),'<!doctype html><title>我的游戏</title>'+'<p>你好</p>'.repeat(300));
 writeFileSync(path.join(root,'assets','main.js'),'console.log("hi");\n'.repeat(4000));
 const big=Buffer.alloc(FILE_CHUNK*3+777);for(let i=0;i<big.length;i++)big[i]=(i*31+7)&255;
 writeFileSync(path.join(root,'assets','maps','level.glb'),big);
 writeFileSync(path.join(root,'assets','tiny.js'),'1');
 return {root,big,done:()=>rmSync(root,{recursive:true,force:true})};
}
/** 假的通道：记下发出来的东西；buffered 可以调，用来模拟对方收得慢 */
function fakeLink(){
 const texts:any[]=[],blocks:{id:number;data:Buffer}[]=[];let buffered=0,open=true;
 const link:FileLink={sendText:text=>{texts.push(JSON.parse(text));},sendBinary:data=>{blocks.push({id:data.readUInt32BE(0),data:data.subarray(4)});},buffered:()=>buffered,isOpen:()=>open,close:()=>{open=false;}};
 return {link,texts,blocks,setBuffered:(n:number)=>{buffered=n;},shut:()=>{open=false;},body:(id:number)=>Buffer.concat(blocks.filter(b=>b.id===id).map(b=>b.data))};
}
const sha=(data:Buffer|string)=>createHash('sha1').update(data).digest('hex').slice(0,24);
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

test('清单：文件夹里每个文件的路径、大小、类型和内容指纹；文件变了指纹跟着变，删了的从清单里消失',()=>{
 const g=game();
 try{
  const share=new FileShare(g.root,TYPES),list=share.manifest();
  assert.deepEqual(list.map(f=>f.path).sort(),['assets/main.js','assets/maps/level.glb','assets/tiny.js','index.html']);
  const level=list.find(f=>f.path==='assets/maps/level.glb')!;
  assert.equal(level.size,g.big.length);assert.equal(level.hash,sha(g.big));assert.equal(level.type,'model/gltf-binary');
  assert.equal(list.find(f=>f.path==='index.html')!.type,'text/html; charset=utf-8');
  // 改一个文件、删一个文件
  writeFileSync(path.join(g.root,'assets','tiny.js'),'22');utimesSync(path.join(g.root,'assets','tiny.js'),new Date(),new Date(Date.now()+5000));
  rmSync(path.join(g.root,'assets','main.js'));
  share.scan(true);const after=share.manifest();
  assert.equal(after.find(f=>f.path==='assets/tiny.js')!.hash,sha('22'));assert.equal(after.some(f=>f.path==='assets/main.js'),false);
  assert.equal(after.find(f=>f.path==='assets/maps/level.glb')!.hash,level.hash,'没动的文件指纹不变');
 }finally{g.done();}
});

test('只发文件夹里面的文件：往上跳目录、绝对路径、反斜杠、空字符一律不认',()=>{
 assert.equal(FileShare.clean(''),'index.html');assert.equal(FileShare.clean('/'),'index.html');assert.equal(FileShare.clean('/assets/'),'assets/index.html');
 assert.equal(FileShare.clean('assets/main.js'),'assets/main.js');assert.equal(FileShare.clean('/assets/%E5%9C%B0%E5%9B%BE.glb'),'assets/地图.glb');
 for(const bad of ['../secret.txt','assets/../../secret','assets/%2e%2e/secret','..%2Fsecret','assets\\\\..\\\\x','C:\\\\Windows\\\\win.ini','a//b','./a','a/./b','a\\0b','%E0%A4%A'])assert.equal(FileShare.clean(bad),null,bad);
 const g=game();
 try{
  writeFileSync(path.join(g.root,'..','houdao-outside.txt'),'外面的文件');
  const share=new FileShare(g.root,TYPES);
  assert.equal(share.open('../houdao-outside.txt'),null);assert.equal(share.open('assets/nothing.js'),null);
  assert.ok(share.open('index.html'));
  rmSync(path.join(g.root,'..','houdao-outside.txt'),{force:true});
 }finally{g.done();}
});

test('要一个文件：先回一个头（大小、类型、指纹），再一块一块发，最后说传完了；拼起来和原文件一模一样',async()=>{
 const g=game(),f=fakeLink();
 try{
  const session=new FileSession(new FileShare(g.root,TYPES),f.link);
  session.onText(JSON.stringify({t:'get',id:7,path:'assets/maps/level.glb'}));
  await sleep(40);
  assert.deepEqual(f.texts[0],{t:'head',id:7,status:200,size:g.big.length,wire:g.big.length,type:'model/gltf-binary',hash:sha(g.big),enc:''});
  assert.deepEqual(f.texts.at(-1),{t:'end',id:7});
  assert.equal(f.blocks.length,4,'三块整的加一块零头');assert.ok(f.blocks.every(b=>b.data.length<=FILE_CHUNK));
  assert.ok(f.body(7).equals(g.big));assert.equal(session.sent,g.big.length);
  // 文字类的文件压过再发，解开和原文一样；太小的不压
  session.onText(JSON.stringify({t:'get',id:8,path:'assets/main.js'}));session.onText(JSON.stringify({t:'get',id:9,path:'/assets/tiny.js'}));
  await sleep(40);
  const head=f.texts.find(m=>m.t==='head'&&m.id===8);
  assert.equal(head.enc,'gzip');assert.ok(head.wire<head.size/10,`压过以后小得多：${head.wire} / ${head.size}`);
  assert.equal(gunzipSync(f.body(8)).toString(),'console.log("hi");\n'.repeat(4000));assert.equal(sha(gunzipSync(f.body(8))),head.hash,'指纹是原文的，不是压过以后的');
  assert.equal(f.texts.find(m=>m.t==='head'&&m.id===9).enc,'');assert.equal(f.body(9).toString(),'1');
  // 没有的文件、看不懂的请求
  session.onText(JSON.stringify({t:'get',id:10,path:'../../etc/passwd'}));session.onText('不是 JSON');session.onText(JSON.stringify({t:'get',id:-1,path:'index.html'}));session.onText(JSON.stringify({t:'get',path:'index.html'}));
  assert.deepEqual(f.texts.at(-1),{t:'head',id:10,status:404});
  session.onText(JSON.stringify({t:'manifest',id:11}));
  assert.equal(f.texts.at(-1).t,'manifest');assert.equal(f.texts.at(-1).files.length,4);
  session.close();
 }finally{g.done();}
});

test('对方收得慢就停下来等；几个文件同时要是轮着发的，大文件不会把小文件堵在后面；不要了可以取消',async()=>{
 const g=game(),f=fakeLink();
 try{
  const session=new FileSession(new FileShare(g.root,TYPES),f.link);
  f.setBuffered(10*1024*1024);   // 假装对方一点都没收走
  session.onText(JSON.stringify({t:'get',id:1,path:'assets/maps/level.glb'}));
  session.onText(JSON.stringify({t:'get',id:2,path:'assets/tiny.js'}));
  await sleep(60);
  assert.equal(f.blocks.length,0,'缓冲满着的时候一块都不发');assert.equal(f.texts.filter(m=>m.t==='head').length,2,'头照发');
  f.setBuffered(0);await sleep(60);
  const order=f.blocks.map(b=>b.id);
  assert.ok(order.indexOf(2)<order.lastIndexOf(1),`小文件夹在大文件中间发完了：${order.join(',')}`);
  assert.ok(f.body(1).equals(g.big));assert.equal(f.body(2).toString(),'1');
  // 取消
  f.setBuffered(10*1024*1024);session.onText(JSON.stringify({t:'get',id:3,path:'assets/maps/level.glb'}));session.onText(JSON.stringify({t:'cancel',id:3}));
  f.setBuffered(0);await sleep(40);
  assert.equal(f.blocks.some(b=>b.id===3),false);assert.equal(f.texts.some(m=>m.t==='end'&&m.id===3),false);
  // 通道断了就不再发
  session.onText(JSON.stringify({t:'get',id:4,path:'assets/maps/level.glb'}));f.shut();const before=f.blocks.length;await sleep(40);
  assert.ok(f.blocks.filter(b=>b.id===4).length<=4);assert.equal(f.blocks.length>=before,true);
  session.close();
 }finally{g.done();}
});

test('一口气要几百个文件：一个都不拒绝，排着队全部发完（游戏刚打开时就是这样要的）',async()=>{
 const g=game(),f=fakeLink();
 try{
  const session=new FileSession(new FileShare(g.root,TYPES),f.link);
  for(let id=1;id<=300;id++)session.onText(JSON.stringify({t:'get',id,path:id%3===0?'assets/tiny.js':id%3===1?'index.html':'没有这个文件.js'}));
  await sleep(200);
  const heads=f.texts.filter(m=>m.t==='head');
  assert.equal(heads.length,300);assert.equal(heads.filter(m=>m.status===200).length,200);assert.equal(heads.filter(m=>m.status===404).length,100);assert.equal(heads.some(m=>m.status===429),false);
  assert.equal(f.texts.filter(m=>m.t==='end').length,200);
  assert.equal(f.body(3).toString(),'1');assert.equal(f.body(300).toString(),'1');
  session.close();
 }finally{g.done();}
});

// ── 2026-11-27 安全审查后加的 ──

test('坏请求不出错：不是对象的 JSON、路径不是文字、路径特别长，都只是不理或者回 404',()=>{
 const g=game();
 try{
  const f=fakeLink(),session=new FileSession(new FileShare(g.root,TYPES),f.link);
  for(const bad of ['null','1','"x"','[]','{','{"t":"get"}','{"t":"get","id":"x","path":"index.html"}','{"t":null,"id":1}'])session.onText(bad);
  assert.equal(f.texts.length,0,'这些直接不理');
  session.onText(JSON.stringify({t:'get',id:1,path:null}));session.onText(JSON.stringify({t:'get',id:2,path:{toString:null}}));session.onText(JSON.stringify({t:'get',id:3,path:'x'.repeat(2000)}));
  assert.deepEqual(f.texts.map(m=>[m.id,m.status]),[[1,404],[2,404],[3,404]]);
  session.onText('{"t":"get","id":9,"path":"'+'x'.repeat(8000)+'"}');
  assert.equal(f.texts.length,3,'整条请求太长的不理');
  session.close();
 }finally{g.done();}
});

test('同一个文件不管多少人、要多少次，内存里只留一份，没有人在传了就放掉；清单不能无限要',async()=>{
 const g=game();
 try{
  const share=new FileShare(g.root,TYPES);
  const a=fakeLink(),b=fakeLink(),one=new FileSession(share,a.link),two=new FileSession(share,b.link);
  a.setBuffered(10_000_000);b.setBuffered(10_000_000);                               // 对方不收：文件都压在手里
  for(let i=1;i<=20;i++){one.onText(JSON.stringify({t:'get',id:i,path:'assets/maps/level.glb'}));two.onText(JSON.stringify({t:'get',id:i,path:'assets/maps/level.glb'}));}
  await sleep(30);
  assert.deepEqual(share.held,{files:1,bytes:g.big.length},'40 个请求，内存里只有一份');
  one.onText(JSON.stringify({t:'cancel',id:1}));one.close();
  assert.equal(share.held.files,1,'另一个人还在传');
  b.setBuffered(0);
  for(let i=0;i<200&&b.texts.filter(m=>m.t==='end').length<20;i++)await sleep(10);
  assert.equal(b.texts.filter(m=>m.t==='end').length,20);assert.ok(b.body(7).equals(g.big),'内容没有串');
  assert.deepEqual(share.held,{files:0,bytes:0},'都传完了，放掉');
  for(let i=1;i<=30;i++)two.onText(JSON.stringify({t:'manifest',id:100+i}));
  assert.equal(b.texts.filter(m=>m.t==='manifest').length,8);
  two.close();
 }finally{g.done();}
});
