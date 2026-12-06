// 测这条宽带「能不能打洞」：从同一个本机 UDP 端口去问几台公共的 STUN 服务器「你看到我是哪个地址、哪个端口」。
//   node server/nattype.mjs
// 看的是出口路由器（包括运营商的那一层）怎么给我们分配对外的端口：
//   每台服务器看到的端口都一样  → 对外端口是固定的，别人照着这个端口发过来就有机会进得来，能打洞；
//   每台服务器看到的端口都不一样 → 每连一个新地方就换一个端口（对称型），别人猜不到端口，打洞基本不成，只能靠中转。
// 请求里只有一个标准的 STUN 查询，不带任何别的信息。
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { randomBytes } from 'node:crypto';

const SERVERS = (process.argv.slice(2).length ? process.argv.slice(2) : ['stun.cloudflare.com:3478', 'stun.cloudflare.com:53', 'stun.l.google.com:19302', 'stun1.l.google.com:19302', 'stun.miwifi.com:3478', 'stun.qq.com:3478'])
  .map(text => { const [host, port] = text.split(':'); return { host, port: Number(port) || 3478 }; });

function request() {
  const id = randomBytes(12), head = Buffer.alloc(20);
  head.writeUInt16BE(0x0001, 0); head.writeUInt16BE(0, 2); head.writeUInt32BE(0x2112a442, 4); id.copy(head, 8);
  return { id, packet: head };
}
function parse(message) {
  if (message.length < 20 || message.readUInt16BE(0) !== 0x0101) return null;
  let at = 20; const end = 20 + message.readUInt16BE(2);
  while (at + 4 <= end) {
    const type = message.readUInt16BE(at), length = message.readUInt16BE(at + 2), value = message.subarray(at + 4, at + 4 + length);
    if ((type === 0x0020 || type === 0x0001) && value[1] === 1) {
      const xor = type === 0x0020, port = value.readUInt16BE(2) ^ (xor ? 0x2112 : 0), raw = value.readUInt32BE(4) ^ (xor ? 0x2112a442 : 0);
      return { ip: [raw >>> 24, (raw >>> 16) & 255, (raw >>> 8) & 255, raw & 255].join('.'), port };
    }
    at += 4 + length + ((4 - (length % 4)) % 4);
  }
  return null;
}
async function probe(socket, server) {
  let address;
  try { address = (await lookup(server.host, { family: 4 })).address; } catch { return { ...server, error: '域名解析不了' }; }
  const { id, packet } = request();
  return new Promise(resolve => {
    const timer = setTimeout(() => { socket.off('message', onMessage); resolve({ ...server, address, error: '没有回应' }); }, 2500);
    const onMessage = (message, from) => {
      if (from.address !== address || !message.subarray(8, 20).equals(id)) return;
      clearTimeout(timer); socket.off('message', onMessage);
      const mapped = parse(message); resolve(mapped ? { ...server, address, mapped } : { ...server, address, error: '回应看不懂' });
    };
    socket.on('message', onMessage);
    socket.send(packet, server.port, address); setTimeout(() => socket.send(packet, server.port, address), 500);
  });
}

const socket = createSocket('udp4');
await new Promise(resolve => socket.bind(0, resolve));
const local = socket.address().port, results = [];
for (const server of SERVERS) results.push(await probe(socket, server));
// 再用另一个本机端口问一次第一台，看对外端口是不是跟着本机端口走
const second = createSocket('udp4'); await new Promise(resolve => second.bind(0, resolve));
const other = await probe(second, SERVERS[0]), otherPort = second.address().port;
socket.close(); second.close();

console.log('本机端口 ' + local + '：');
for (const r of results) console.log('  ' + (r.host + ':' + r.port).padEnd(28) + (r.mapped ? '看到 ' + r.mapped.ip + ':' + r.mapped.port : r.error));
console.log('本机端口 ' + otherPort + '（另开的一个）：' + (other.mapped ? '看到 ' + other.mapped.ip + ':' + other.mapped.port : other.error));
const good = results.filter(r => r.mapped), endpoints = new Set(good.map(r => r.mapped.ip + ':' + r.mapped.port)), ips = new Set(good.map(r => r.mapped.ip));
const hosts = new Set(good.map(r => r.address));
if (good.length < 2 || hosts.size < 2) { console.log('结论：能回应的服务器不够两台，判断不了。'); process.exit(2); }
if (endpoints.size === 1) console.log(`结论：问了 ${hosts.size} 台不同的服务器，看到的都是 ${[...endpoints][0]}。对外端口是固定的，可以打洞。`);
else if (ips.size > 1) console.log(`结论：不同的服务器看到的地址都不一样（${[...ips].join('、')}），出口不止一个。打洞很难成，要靠中转。`);
else {
  // 同一台服务器的不同端口看到的一样、不同服务器看到的不一样：按「对方地址」分配；全都不一样：对称型
  const byHost = new Map(); for (const r of good) byHost.set(r.address, (byHost.get(r.address) ?? new Set()).add(r.mapped.port));
  const perHostStable = [...byHost.values()].every(set => set.size === 1);
  console.log(`结论：${good.length} 次查询看到了 ${endpoints.size} 个不同的对外端口（${[...endpoints].map(e => e.split(':')[1]).join('、')}），${perHostStable ? '同一台服务器的不同端口看到的倒是一样' : '连同一台服务器的不同端口看到的都不一样'}。这是「对称型」：每连一个新地方换一个端口，别人猜不到。打洞多半不成，要靠中转。`);
}
