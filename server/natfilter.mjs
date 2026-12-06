// 测这条宽带放不放行「没打过招呼的人」发来的包（决定「把对外的 IP:端口 发给别人，别人能不能直接连进来」）。
//   node server/natfilter.mjs
// 办法：从一个本机 UDP 端口问一台 STUN 服务器，请它**换一个地址**来回答（老式 STUN 的 CHANGE-REQUEST）。
//   换了地址的回答收得到 → 对外的端口谁都能往里发（「全开」），把 IP:端口 发给别人就行；
//   收不到，而不换地址的回答收得到 → 只放行自己先联系过的对方（「受限」），陌生人直接发过来会被挡，必须先牵线。
// 支持「换地址回答」的公共服务器不多，这里挨个试；请求里只有标准的 STUN 查询。
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';

const SERVERS = (process.argv.slice(2).length ? process.argv.slice(2) : ['stun.voipgate.com:3478', 'stun.sipnet.ru:3478', 'stun.counterpath.com:3478', 'stun.voip.aebc.com:3478', 'stun.schlund.de:3478', 'stun.1und1.de:3478', 'stun.voipbuster.com:3478', 'stun.internetcalls.com:3478', 'stun.voys.nl:3478', 'stun.nextcloud.com:3478'])
  .map(text => { const [host, port] = text.split(':'); return { host, port: Number(port) || 3478 }; });

function request(change) {
  const id = randomBytes(12), body = change ? Buffer.from([0x00, 0x03, 0x00, 0x04, 0x00, 0x00, 0x00, change]) : Buffer.alloc(0), head = Buffer.alloc(20);
  head.writeUInt16BE(0x0001, 0); head.writeUInt16BE(body.length, 2); head.writeUInt32BE(0x2112a442, 4); id.copy(head, 8);
  return { id, packet: Buffer.concat([head, body]) };
}
function attributes(message) {
  const out = {}; let at = 20; const end = Math.min(message.length, 20 + message.readUInt16BE(2));
  while (at + 4 <= end) {
    const type = message.readUInt16BE(at), length = message.readUInt16BE(at + 2), value = message.subarray(at + 4, at + 4 + length);
    if ((type === 0x0020 || type === 0x0001 || type === 0x0005 || type === 0x802c) && value[1] === 1 && value.length >= 8) {
      const xor = type === 0x0020, port = value.readUInt16BE(2) ^ (xor ? 0x2112 : 0), raw = (value.readUInt32BE(4) ^ (xor ? 0x2112a442 : 0)) >>> 0;
      const address = [raw >>> 24, (raw >>> 16) & 255, (raw >>> 8) & 255, raw & 255].join('.') + ':' + port;
      if (type === 0x0005 || type === 0x802c) out.other = address; else out.mapped = address;
    }
    at += 4 + length + ((4 - (length % 4)) % 4);
  }
  return out;
}
/** 发一个请求，等回答；返回回答是从哪个地址来的 */
function ask(socket, address, port, change, wait = 2000) {
  const { id, packet } = request(change);
  return new Promise(resolve => {
    const timer = setTimeout(() => { socket.off('message', onMessage); resolve(null); }, wait);
    const onMessage = (message, from) => {
      if (message.length < 20 || !message.subarray(8, 20).equals(id)) return;
      clearTimeout(timer); socket.off('message', onMessage); resolve({ from: from.address + ':' + from.port, ...attributes(message) });
    };
    socket.on('message', onMessage);
    socket.send(packet, port, address); setTimeout(() => { try { socket.send(packet, port, address); } catch { /* 已经关了 */ } }, 600);
  });
}

let verdict = null;
for (const server of SERVERS) {
  let address; try { address = (await lookup(server.host, { family: 4 })).address; } catch { console.log(server.host.padEnd(26) + '域名解析不了'); continue; }
  const socket = createSocket('udp4'); await new Promise(resolve => socket.bind(0, resolve));
  const plain = await ask(socket, address, server.port, 0);
  if (!plain) { console.log(server.host.padEnd(26) + '没有回应'); socket.close(); continue; }
  if (!plain.other) { console.log(server.host.padEnd(26) + '能回答，但它没有第二个地址，测不了（外面看到我是 ' + plain.mapped + '）'); socket.close(); continue; }
  // 请它换 IP 和端口来回答（0x06）；再请它只换端口（0x02）
  const both = await ask(socket, address, server.port, 0x06, 2500), portOnly = await ask(socket, address, server.port, 0x02, 2500);
  console.log(server.host.padEnd(26) + '外面看到我是 ' + plain.mapped + '；它的第二个地址 ' + plain.other + '。换 IP 和端口来回答：' + (both ? '收到了（来自 ' + both.from + '）' : '没收到') + '；只换端口来回答：' + (portOnly ? '收到了（来自 ' + portOnly.from + '）' : '没收到'));
  socket.close();
  if (both && both.from.split(':')[0] !== address) { verdict = 'open'; break; }
  if (portOnly && portOnly.from !== address + ':' + server.port) verdict = verdict ?? 'address';
  else verdict = verdict ?? 'restricted';
  if (verdict) { /* 多试一台互相印证 */ if (SERVERS.indexOf(server) >= 0 && verdict !== 'open' && (globalThis.tested = (globalThis.tested ?? 0) + 1) >= 2) break; }
}
console.log(verdict === 'open' ? '结论：全开。对外的端口谁都能往里发，把 IP:端口 发给别人，对方能直接发包进来。'
  : verdict === 'address' ? '结论：按对方的 IP 放行。自己先给某个 IP 发过包，那个 IP 的任何端口才进得来；陌生的 IP 直接发过来会被挡。'
  : verdict === 'restricted' ? '结论：受限。只放行自己先联系过的那个「IP + 端口」；陌生人照着 IP:端口 直接发过来会被挡在外面，必须先牵线、让这边先往对方发一个包。'
  : '结论：没找到能配合测试的服务器，判断不了。');
