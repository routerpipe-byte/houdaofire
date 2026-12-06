import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import {createHash} from 'node:crypto';
import {Rendezvous} from '../server/rendezvous';

// 服务器这一头和牵线服务之间的那条连接（server/rendezvous.ts）。用一个假的 WebSocket 顶替真的，测它怎么说话、断了怎么办。
// 牵线服务本身（cloudflare/src/worker.js）跑在 Cloudflare 的环境里，这里测不了；本机联调的办法见 game/docs/status.md。
class FakeSocket {
 static made:FakeSocket[]=[];
 /** true：close() 以后不触发 close 事件——真的 WebSocket 在握手没完成、或者对方不说话时就是这样 */
 static silent=false;
 onopen:(()=>void)|null=null;onmessage:((event:{data:string})=>void)|null=null;onerror:(()=>void)|null=null;onclose:((event:{code:number})=>void)|null=null;
 sent:string[]=[];closed=false;
 constructor(readonly url:string){FakeSocket.made.push(this);}
 send(text:string){if(this.closed)throw new Error('closed');this.sent.push(text);}
 close(code=1000){if(this.closed)return;this.closed=true;if(!FakeSocket.silent)this.onclose?.({code});}
 /** 牵线服务那头发来一条消息 */
 receive(message:unknown){this.onmessage?.({data:typeof message==='string'?message:JSON.stringify(message)});}
 /** 牵线服务那头把连接断了 */
 drop(code=1006){this.closed=true;this.onclose?.({code});}
}
const real=(globalThis as {WebSocket?:unknown}).WebSocket;
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function setup(timing?:{ping:number;pong:number;hello:number},socket:unknown=FakeSocket){
 FakeSocket.made=[];FakeSocket.silent=false;(globalThis as {WebSocket?:unknown}).WebSocket=socket;
 const logs:string[]=[],offers:{body:unknown;ip:string}[]=[];let players=0;
 const rv=new Rendezvous('https://rv.example','abcd2345','k'.repeat(48),{
  offer:async(body,ip)=>{offers.push({body,ip});return {status:200,body:{sdp:'answer-for-'+(body as {name:string}).name}};},
  info:()=>({hostname:'测试服务器',players}),log:text=>{logs.push(text);},
 },timing);
 return {rv,logs,offers,setPlayers:(n:number)=>{players=n;},done:()=>{rv.stop();(globalThis as {WebSocket?:unknown}).WebSocket=real;}};
}

test('连上牵线服务：网址里带着服务器代码和钥匙；收到 hello 才算在线，马上把服务器信息报上去',()=>{
 const t=setup();
 try{
  t.rv.start();
  assert.equal(FakeSocket.made.length,1);assert.equal(FakeSocket.made[0].url,'wss://rv.example/s/abcd2345/host?key='+'k'.repeat(48));
  assert.equal(t.rv.state,'connecting');assert.equal(t.rv.joinUrl,'https://rv.example/?s=abcd2345');
  const socket=FakeSocket.made[0];socket.onopen?.();assert.equal(t.rv.state,'connecting','连上了但对方还没认，不算在线');
  socket.receive({t:'hello',portal:'https://lobby.example/'});
  assert.equal(t.rv.state,'online');assert.deepEqual(JSON.parse(socket.sent[0]),{t:'info',info:{hostname:'测试服务器',players:0}});
  // 牵线服务说了大厅的网址：给玩家的链接用大厅的（服务器自己连的还是 rv.example）
  assert.equal(t.rv.portal,'https://lobby.example');assert.equal(t.rv.joinUrl,'https://lobby.example/?s=abcd2345');
  assert.ok(t.logs.some(line=>line.includes('已经连上牵线服务')&&line.includes('https://lobby.example/?s=abcd2345')));
  // 信息没变不重复报，变了才报
  t.rv.pushInfo();assert.equal(socket.sent.length,1);
  t.setPlayers(3);t.rv.pushInfo();assert.deepEqual(JSON.parse(socket.sent[1]),{t:'info',info:{hostname:'测试服务器',players:3}});
 }finally{t.done();}
});

test('玩家的进服请求转过来：交给服务器处理，把回答按同一个编号送回去；处理出错也要回一个，别让玩家干等',async()=>{
 const t=setup();
 try{
  t.rv.start();const socket=FakeSocket.made[0];socket.onopen?.();socket.receive({t:'hello'});
  socket.receive({t:'offer',id:'req-1',body:{name:'小明',sdp:'offer-sdp'},ip:'203.0.113.7'});
  await sleep(5);
  assert.deepEqual(t.offers,[{body:{name:'小明',sdp:'offer-sdp'},ip:'203.0.113.7'}]);
  assert.deepEqual(JSON.parse(socket.sent.at(-1)!),{t:'answer',id:'req-1',status:200,body:{sdp:'answer-for-小明'}});
  socket.receive({t:'offer',id:'req-2',body:null,ip:''});   // 处理函数会因为 body 是 null 抛错
  await sleep(5);
  const reply=JSON.parse(socket.sent.at(-1)!);assert.equal(reply.id,'req-2');assert.equal(reply.status,500);
  socket.receive('不是 JSON');socket.receive({t:'别的'});   // 看不懂的消息不理，也不出错
 }finally{t.done();}
});

test('连接断了自己重连；钥匙对不上（代码被别人用了）就不再重试，把原因留给管理界面',async()=>{
 const t=setup();
 try{
  t.rv.start();const first=FakeSocket.made[0];first.onopen?.();first.receive({t:'hello'});
  first.drop();
  assert.equal(t.rv.state,'retrying');assert.match(t.rv.error,/断了/);
  await sleep(2100);
  assert.equal(FakeSocket.made.length,2,'2 秒后重连');
  const second=FakeSocket.made[1];second.onopen?.();second.receive({t:'hello'});assert.equal(t.rv.state,'online');assert.equal(t.rv.error,'');
  // 一次都没连上：说明是地址不对或者没有网
  t.rv.stop();assert.equal(t.rv.state,'off');
  FakeSocket.made=[];t.rv.start();FakeSocket.made[0].drop();
  assert.equal(t.rv.state,'retrying');assert.match(t.rv.error,/连不上牵线服务/);
  t.rv.stop();
  // 被拒绝
  FakeSocket.made=[];t.rv.start();const refused=FakeSocket.made[0];refused.onopen?.();
  refused.receive({t:'refused',message:'这个服务器代码已经被另一台服务器用了'});refused.drop(4403);
  assert.equal(t.rv.state,'refused');assert.match(t.rv.error,/已经被另一台服务器用了/);
  await sleep(2200);assert.equal(FakeSocket.made.length,1,'被拒绝以后不再重连');
  // 停掉以后旧连接再有动静也不理
  t.rv.stop();assert.equal(t.rv.state,'off');
 }finally{t.done();}
});

test('连上了但牵线服务一直不回 hello（它正在启动、连接半开）：10 秒后断开重来，不会永远停在「正在连」',async()=>{
 const t=setup();
 try{
  t.rv.start();const stuck=FakeSocket.made[0];stuck.onopen?.();
  assert.equal(t.rv.state,'connecting');
  await sleep(10200);
  assert.equal(stuck.closed,true,'10 秒没等到 hello，主动断开');assert.equal(t.rv.state,'retrying');
  await sleep(2200);
  assert.equal(FakeSocket.made.length,2,'接着重连');
  FakeSocket.made[1].onopen?.();FakeSocket.made[1].receive({t:'hello'});assert.equal(t.rv.state,'online');
 }finally{t.done();}
});

test('握手一直完不成、close 事件也不来（网络刚断时重连就是这样）：照样放弃这一条接着重连，不会卡死在「正在重试」',async()=>{
 const t=setup({ping:25000,pong:10000,hello:300});
 try{
  t.rv.start();const first=FakeSocket.made[0];first.onopen?.();first.receive({t:'hello'});first.drop();
  await sleep(2100);assert.equal(FakeSocket.made.length,2);
  FakeSocket.silent=true;                                   // 第二条：握手卡住，close() 以后没有任何事件
  await sleep(400);
  assert.equal(FakeSocket.made[1].closed,true);assert.equal(t.rv.state,'retrying');assert.match(t.rv.error,/连不上牵线服务/);
  for(let i=0;i<300&&FakeSocket.made.length<3;i++)await sleep(20);
  assert.equal(FakeSocket.made.length,3,'接着连第三次');
  FakeSocket.made[2].onopen?.();FakeSocket.made[2].receive({t:'hello'});
  assert.equal(t.rv.state,'online');assert.ok(t.logs.some(line=>/重新连上牵线服务了/.test(line)),'日志里要说重新连上了');
 }finally{t.done();}
});

test('在线以后对方不再回 pong、close 事件也不来（连接半死）：放弃这一条重连；旧连接迟到的 close 事件不再捣乱',async()=>{
 const t=setup({ping:200,pong:150,hello:10000});
 try{
  t.rv.start();const first=FakeSocket.made[0];first.onopen?.();first.receive({t:'hello'});assert.equal(t.rv.state,'online');
  FakeSocket.silent=true;
  await sleep(450);
  assert.equal(first.closed,true,'没等到 pong，放弃');assert.equal(t.rv.state,'retrying');assert.match(t.rv.error,/断了/);
  FakeSocket.silent=false;await sleep(2100);
  assert.equal(FakeSocket.made.length,2);const second=FakeSocket.made[1];second.onopen?.();second.receive({t:'hello'});assert.equal(t.rv.state,'online');
  first.onclose?.({code:1006});                             // 旧连接的 close 事件这时候才来
  assert.equal(t.rv.state,'online','旧连接的事不影响新连接');await sleep(2200);assert.equal(FakeSocket.made.length,2,'也不会多连一条');
 }finally{t.done();}
});

test('用 Node 自带的 WebSocket 连一个真的假牵线服务：它先不说话、再不接握手、最后恢复——服务器自己连回来',async()=>{
 // 第 1 次连接：握手、发 hello，然后再也不读不写（半死）。第 2 次：接了 TCP 但不回握手。第 3 次起：正常。
 let count=0;const sockets:net.Socket[]=[];
 const server=net.createServer(socket=>{
  const index=++count;sockets.push(socket);socket.on('error',()=>{});
  if(index===2)return;
  socket.once('data',data=>{
   const CRLF=String.fromCharCode(13,10),key=/sec-websocket-key: (\S+)/i.exec(String(data))![1];
   socket.write(['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade','Sec-WebSocket-Accept: '+createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64'),'',''].join(CRLF));
   const hello=Buffer.from(JSON.stringify({t:'hello'}));socket.write(Buffer.concat([Buffer.from([0x81,hello.length]),hello]));
   if(index===1)socket.pause();else socket.on('data',()=>{});
  });
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const logs:string[]=[];
 const rv=new Rendezvous('http://127.0.0.1:'+(server.address() as net.AddressInfo).port,'abcd2345','k'.repeat(48),{offer:async()=>({status:200,body:{}}),info:()=>({}),log:text=>{logs.push(text);}},{ping:300,pong:300,hello:600});
 try{
  rv.start();
  for(let i=0;i<40&&rv.state!=='online';i++)await sleep(50);
  assert.equal(rv.state,'online','第一次连上');
  // 半死 → 0.6 秒内发现 → 2 秒后重连（卡在握手）→ 0.6 秒放弃 → 4 秒后再连，这次连上
  const back=():boolean=>logs.some(line=>/重新连上牵线服务了/.test(line));
  for(let i=0;i<150&&!back();i++)await sleep(100);
  assert.ok(back(),'自己连回来了：'+logs.join(' / '));
  assert.ok(logs.some(line=>/和牵线服务的连接断了/.test(line))&&logs.some(line=>/连不上牵线服务/.test(line)),'两种断法都经过了：'+logs.join(' / '));
  assert.ok(count>=3);
 }finally{rv.stop();for(const socket of sockets)socket.destroy();server.close();}
});
