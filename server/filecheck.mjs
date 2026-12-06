// 检查「游戏文件从服主的电脑直传」：像引导页那样连上服主，要文件清单，下一批文件，核对每个文件的内容指纹，报速度。不开浏览器。
//   node server/filecheck.mjs https://牵线服务/s/服务器代码/ [最多下多少 MB，默认 12]
//   CHECK_PUNCH=1：只走打洞的线路（两头都只留「外面看到的地址」），在服主同一个局域网里也能量出经过公网的真实速度
import { RTCPeerConnection } from 'werift';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const base = (process.argv[2] ?? '').replace(/\/+$/, ''), LIMIT = (Number(process.argv[3]) || 12) * 1048576, PUNCH = process.env.CHECK_PUNCH === '1';
if (!/^https?:\/\//.test(base)) { console.log('用法：node server/filecheck.mjs https://牵线服务/s/服务器代码/ [MB]'); process.exit(2); }
const onlyPunched = sdp => sdp.split(/\r?\n/).filter(line => !/^a=candidate:.* typ host/.test(line)).join('\r\n');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const info = await (await fetch(base + '/info')).json().catch(() => null);
if (!info?.ok) { console.log('[不通] 服务器不在线：' + (info?.message ?? '问不到')); process.exit(1); }
const stun = Array.isArray(info.ice) && info.ice[0];
const pc = new RTCPeerConnection({ iceServers: stun ? [{ urls: stun }] : [], iceUseDefaultStunServer: false, iceUseIpv6: false });
const channel = pc.createDataChannel('files', { ordered: true });
const waiting = new Map(); let nextId = 1, received = 0;
channel.onMessage.subscribe(data => {
  if (typeof data === 'string') {
    const msg = JSON.parse(data), item = waiting.get(msg.id); if (!item) return;
    if (msg.t === 'manifest') { waiting.delete(msg.id); item.resolve(msg.files); }
    else if (msg.t === 'head') { if (msg.status !== 200) { waiting.delete(msg.id); item.reject(new Error('status ' + msg.status)); } else { item.head = msg; item.parts = []; } }
    else if (msg.t === 'end') { waiting.delete(msg.id); item.resolve({ head: item.head, body: Buffer.concat(item.parts) }); }
    return;
  }
  const item = waiting.get(data.readUInt32BE(0)); if (!item?.parts) return;
  item.parts.push(data.subarray(4)); received += data.length - 4;
});
const ask = message => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); channel.send(JSON.stringify({ ...message, id })); });

await pc.setLocalDescription(await pc.createOffer());
if (pc.iceGatheringState !== 'complete') await new Promise(resolve => { const timer = setTimeout(resolve, 3000); pc.iceGatheringStateChange.subscribe(now => { if (now === 'complete') { clearTimeout(timer); resolve(); } }); });
const response = await fetch(base + '/rtc/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'files', room: 'test', name: '文件自检', sdp: PUNCH ? onlyPunched(pc.localDescription.sdp) : pc.localDescription.sdp }) });
const reply = await response.json().catch(() => ({}));
if (!response.ok) { console.log('[不通] 服主拒绝了：' + (reply.message ?? response.status)); process.exit(1); }
if (!reply.files) { console.log('[不通] 服主的服务器程序是旧版本，不会发游戏文件'); process.exit(1); }
await pc.setRemoteDescription({ type: 'answer', sdp: PUNCH ? onlyPunched(reply.sdp) : reply.sdp });
const t0 = Date.now();
while (channel.readyState !== 'open') { if (Date.now() - t0 > 15000) { console.log('[不通] 15 秒没连上服主的电脑' + (PUNCH ? '（打洞的线路）' : '')); process.exit(1); } await sleep(20); }
console.log('[通]  ' + (PUNCH ? '只走打洞的线路，' : '') + (Date.now() - t0) + ' 毫秒连上服主的电脑');

const files = await ask({ t: 'manifest' }), total = files.reduce((sum, file) => sum + file.size, 0);
console.log('[通]  清单：' + files.length + ' 个文件，一共 ' + (total / 1048576).toFixed(1) + ' MB');
// 入口页、最大的程序文件先下，再按清单顺序凑够要下的量
const wanted = [], seen = new Set(); let planned = 0;
for (const file of [files.find(f => f.path === 'index.html'), ...files.filter(f => f.path.endsWith('.js')).sort((a, b) => b.size - a.size).slice(0, 2), ...files]) {
  if (!file || seen.has(file.path) || planned + file.size > LIMIT && wanted.length) continue;
  seen.add(file.path); wanted.push(file); planned += file.size;
}
const started = Date.now(); received = 0; let bad = 0, original = 0;
// 像浏览器那样几个文件同时要
await Promise.all(wanted.map(async file => {
  const { head, body } = await ask({ t: 'get', path: file.path });
  const content = head.enc === 'gzip' ? gunzipSync(body) : body; original += content.length;
  if (content.length !== file.size || createHash('sha1').update(content).digest('hex').slice(0, 24) !== file.hash) { bad++; console.log('[不对] ' + file.path + ' 内容和清单对不上'); }
}));
const seconds = (Date.now() - started) / 1000;
console.log((bad ? '[不对] ' : '[通]  ') + `下了 ${wanted.length} 个文件，原本 ${(original / 1048576).toFixed(1)} MB、实际传了 ${(received / 1048576).toFixed(1)} MB（文字类的压过），用了 ${seconds.toFixed(1)} 秒，每秒 ${(received / 1048576 / seconds).toFixed(2)} MB；内容指纹${bad ? '有 ' + bad + ' 个对不上' : '全部对得上'}`);
const miss = await ask({ t: 'get', path: '../outside.txt' }).then(() => '居然拿到了', error => error.message);
console.log((miss === 'status 404' ? '[通]  ' : '[不对] ') + '要文件夹外面的文件：' + miss);
await pc.close().catch(() => {});
process.exit(bad || miss !== 'status 404' ? 1 : 0);
