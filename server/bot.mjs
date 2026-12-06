// 陪练用的假玩家：不开浏览器，连上正在跑的对局服务器进一个房间，面朝最近的人左右来回走。
// 一个人、一个浏览器窗口也能看联网的效果；自动测试也用它。它不是游戏里的机器人，走的是和真人一样的联网通道。
// 用法：node server/bot.mjs [房间名] [名字]
// 环境变量：BOT_URL（默认 http://127.0.0.1:8080）、BOT_SECONDS（默认 600 秒后自己走）、BOT_FIRE=1（看见人就开枪）、BOT_STILL=1（站着不动）
//   BOT_TURN=1.57（不正对着人，偏这么多弧度，方便从侧面看它）
//   BOT_WIRE=1（和真的页面一样要二进制加增量的快照，见 codec.ts；不带就是 JSON。量流量时要带上，否则量的是旧格式）
//   BOT_SCRIPT=still:3,forward:1,back:1,strafe:2,crouch:2,fire:1.5,reload:3（等有人走到 3.5 米内，按这个顺序做动作，每个动作几秒，做完站着；看人物姿势用）
import { RTCPeerConnection } from 'werift';

const URL = process.env.BOT_URL ?? 'http://127.0.0.1:8080';
const room = process.argv[2] ?? 'test', name = process.argv[3] ?? '陪练';
const SECONDS = Number(process.env.BOT_SECONDS ?? 600), FIRE = process.env.BOT_FIRE === '1', STILL = process.env.BOT_STILL === '1', TURN = Number(process.env.BOT_TURN ?? 0);
const SCRIPT = (process.env.BOT_SCRIPT ?? '').split(',').filter(Boolean).map(part => { const [mode, seconds] = part.split(':'); return { mode, seconds: Number(seconds) || 1 }; });
let scriptAt = 0, reloadSent = -1;
const A = { id: 0, x: 1, y: 2, z: 3, health: 6 };

const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false });
const state = pc.createDataChannel('state', { ordered: false, maxPacketLifeTime: 150 }), events = pc.createDataChannel('events', { ordered: true });
let id = -1, snap = null, seq = 0, lastTick = 0;
// 二进制快照是增量，解出来的要按第几步留着当对比（和 src/net/client.ts 的 unwire 一样）
const codec = process.env.BOT_WIRE === '1' ? await import('./codec.ts') : null, kept = new Map();
state.onMessage.subscribe(data => {
  let msg;
  if (typeof data === 'string') msg = JSON.parse(data);
  else { msg = codec?.decodeSnapshot(new Uint8Array(data), tick => kept.get(tick)); if (!msg) return; kept.set(msg.tick, msg); if (kept.size > 160) for (const tick of [...kept.keys()]) if (tick < msg.tick - 360) kept.delete(tick); }
  if (msg.t === 'snap') { snap = msg; if (msg.tick > lastTick) lastTick = msg.tick; }
});
events.onMessage.subscribe(data => {
  const msg = JSON.parse(String(data));
  if (msg.t === 'welcome') { id = msg.id; console.log(name + ' joined room ' + room + ' as actor ' + id); }
  else if (msg.t === 'error') { console.log('refused: ' + msg.message); process.exit(1); }
  else if (msg.t === 'events') for (const e of msg.ev) { if (e.type === 'kill') console.log('kill: actor ' + e.actorId + ' -> actor ' + e.targetId); if (e.type === 'respawn' && e.actorId === id) console.log(name + ' respawned'); }
  else if (msg.t === 'chat') console.log('chat ' + msg.from + ': ' + msg.text);
});
await pc.setLocalDescription(await pc.createOffer());
if (pc.iceGatheringState !== 'complete') await new Promise(resolve => pc.iceGatheringStateChange.subscribe(now => now === 'complete' && resolve()));
const response = await fetch(URL + '/rtc/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room, name, sdp: pc.localDescription.sdp, spawn: 'near', wire: codec?.WIRE_VERSION }) });
if (!response.ok) { console.log('offer rejected: ' + response.status); process.exit(1); }
await pc.setRemoteDescription({ type: 'answer', sdp: (await response.json()).sdp });

const started = Date.now();
let yaw = 0, pitch = 0;
setInterval(() => {
  if (state.readyState !== 'open' || id < 0) return;
  const elapsed = (Date.now() - started) / 1000;
  const me = snap?.actors.find(row => row[A.id] === id), foe = snap?.actors.filter(row => row[A.id] !== id && row[A.health] > 0)
    .sort((p, q) => Math.hypot(p[A.x] - me[A.x], p[A.z] - me[A.z]) - Math.hypot(q[A.x] - me[A.x], q[A.z] - me[A.z]))[0];
  if (me && foe) { const dx = foe[A.x] - me[A.x], dz = foe[A.z] - me[A.z]; yaw = Math.atan2(-dx, -dz) + TURN; pitch = TURN ? 0 : Math.atan2((foe[A.y] + 1.2) - (me[A.y] + 1.62), Math.hypot(dx, dz)); }
  if (SCRIPT.length) {
    if (!scriptAt && me && foe && Math.hypot(foe[A.x] - me[A.x], foe[A.z] - me[A.z]) < 3.5) { scriptAt = Date.now(); console.log('script started'); }
    let t = scriptAt ? (Date.now() - scriptAt) / 1000 : -1, mode = 'still', index = -1;
    for (let i = 0; i < SCRIPT.length && t >= 0; i++) { if (t < SCRIPT[i].seconds) { mode = SCRIPT[i].mode; index = i; break; } t -= SCRIPT[i].seconds; }
    const swing = Math.floor(Math.max(0, t) / .9) % 2 ? 1 : -1;
    const e = mode === 'reload' && reloadSent !== index; if (e) reloadSent = index;
    state.send(JSON.stringify({ t: 'in', c: [[++seq, yaw, pitch, mode === 'strafe' ? swing : 0, mode === 'forward' ? 1 : mode === 'back' ? -1 : 0, 4 | (mode === 'crouch' ? 2 : 0) | (mode === 'fire' ? 1 : 0), e ? 4 : 0, 0, 0, 0]], a: lastTick || undefined }));
    return;
  }
  // 每 1.5 秒换一次方向，左右横着走
  const mx = STILL ? 0 : Math.floor(elapsed / 1.5) % 2 ? 1 : -1;
  // 一条操作：[编号, yaw, pitch, 移动 x, 移动 z, 一直按着的键, 按一下的键, 栏位, 滚轮, 武器]（见 server/protocol.ts 的 Cmd）
  state.send(JSON.stringify({ t: 'in', c: [[++seq, yaw, pitch, mx, 0, 4 | (FIRE && foe ? 1 : 0), 0, 0, 0, 0]], a: lastTick || undefined }));
}, 16);
const leave = () => { try { events.send(JSON.stringify({ t: 'leave' })); } catch { /* 已经断了 */ } setTimeout(() => process.exit(0), 300); };
setTimeout(leave, SECONDS * 1000);
process.on('SIGINT', leave); process.on('SIGTERM', leave);
