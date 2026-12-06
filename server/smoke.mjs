// 冒烟测试：不开浏览器，用 werift 当两个客户端连上正在跑的服务器（npm run server），走真实的信令和 DataChannel。
// 用法：node server/smoke.mjs   （服务器地址用环境变量 SMOKE_URL 改，默认 http://127.0.0.1:8080）
// 检查（团队死斗房间）：两个人进同一个房间、互相在快照里看得见、走动有位移、开枪掉血、打死、复活、买东西、电台、喷漆、手电、换枪、掉线重连坐回原位、聊天、离开。
import { setTimeout as sleep } from 'node:timers/promises';
import { RTCPeerConnection } from 'werift';

const URL = process.env.SMOKE_URL ?? 'http://127.0.0.1:8080';
const ROOM = 'smoke-' + Date.now();
const A = { id: 0, x: 1, y: 2, z: 3, yaw: 4, pitch: 5, health: 6, deaths: 15 };

async function open(name, token = 'smoke-' + Math.random().toString(36).slice(2), extra = {}) {
  const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false });
  const state = pc.createDataChannel('state', { ordered: false, maxPacketLifeTime: 150 }), events = pc.createDataChannel('events', { ordered: true });
  const c = { name, token, resumed: false, pc, state, events, id: -1, peers: [], snaps: 0, snap: null, ev: [], chat: [], radio: [], sprays: [], seq: 0, held: { yaw: 0, pitch: 0, mx: 0, mz: 0, b: 0 }, slot: 0, unacked: [] };
  state.onMessage.subscribe(data => { const msg = JSON.parse(String(data)); if (msg.t === 'snap') { c.snaps++; c.snap = msg; c.unacked = c.unacked.filter(cmd => cmd[0] > msg.seq); } });
  events.onMessage.subscribe(data => {
    const msg = JSON.parse(String(data));
    if (msg.t === 'welcome') { c.id = msg.id; c.resumed = msg.resumed; c.mode = msg.mode; } else if (msg.t === 'seat') c.id = msg.id; else if (msg.t === 'peers') c.peers = msg.peers; else if (msg.t === 'events') c.ev.push(...msg.ev); else if (msg.t === 'chat') c.chat.push(msg); else if (msg.t === 'radio') c.radio.push(msg); else if (msg.t === 'spray') c.sprays.push(msg);
  });
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== 'complete') await new Promise(resolve => pc.iceGatheringStateChange.subscribe(now => now === 'complete' && resolve()));
  const response = await fetch(URL + '/rtc/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: ROOM, name, sdp: pc.localDescription.sdp, spawn: 'near', token, ...extra }) });
  if (!response.ok) throw new Error('offer rejected: ' + response.status);
  c.answer = (await response.json()).sdp;
  await pc.setRemoteDescription({ type: 'answer', sdp: c.answer });
  for (let i = 0; i < 100 && c.id < 0; i++) await sleep(50);
  if (c.id < 0) throw new Error(name + ': no welcome');
  // 每 16 毫秒一条操作 [编号, yaw, pitch, 移动 x, 移动 z, 一直按着的键, 按一下的键, 栏位, 滚轮, 武器]；服务器没确认的都重发
  c.timer = setInterval(() => {
    if (state.readyState !== 'open') return;
    c.unacked.push([++c.seq, c.held.yaw, c.held.pitch, c.held.mx, c.held.mz, c.held.b, 0, c.slot, 0, 0]); c.slot = 0;
    if (c.unacked.length > 16) c.unacked.shift();
    state.send(JSON.stringify({ t: 'in', c: c.unacked }));
  }, 16);
  return c;
}
const me = c => c.snap?.actors.find(row => row[A.id] === c.id);
const other = c => c.snap?.actors.find(row => row[A.id] !== c.id);

const checks = [];
const ok = (label, cond, extra = '') => checks.push({ label, pass: !!cond, extra: String(extra) });

const a = await open('Alice'); let b = await open('Bob');
a.snaps = 0; await sleep(600);
ok('both got welcome with different actors', a.id >= 0 && b.id >= 0 && a.id !== b.id, `${a.id},${b.id}`);
ok('roster has 2 players on opposite teams', a.peers.length === 2 && b.peers.length === 2 && a.peers[0].team !== a.peers[1].team, JSON.stringify(a.peers));
ok('snapshots arrive at about 20 per second', a.snaps >= 8 && a.snaps <= 16, a.snaps + ' in 0.6s');
ok('each sees the other alive', other(a)?.[A.health] === 100 && other(b)?.[A.health] === 100);

// 走动：A 朝 B 的方向往前走一秒，B 看到 A 的位置变了
{ const s = me(a), t = other(a); a.held.yaw = Math.atan2(-(t[A.x] - s[A.x]), -(t[A.z] - s[A.z])); }
await sleep(200);
const before = other(b);
a.held.mz = 1; a.held.b = 4;
await sleep(1000);
a.held.mz = 0;
const after = other(b), moved = Math.hypot(after[A.x] - before[A.x], after[A.z] - before[A.z]);
ok('B sees A walk', moved > 2 && moved < 8, moved.toFixed(2) + ' m');
ok('A sees itself at the same place B sees it', Math.hypot(me(a)[A.x] - after[A.x], me(a)[A.z] - after[A.z]) < 0.5);

// 转身：A 的视角发过去，B 看到 A 的朝向
a.held.yaw = 1.234; await sleep(300);
ok('B sees A turn', Math.abs(other(b)[A.yaw] - 1.234) < 0.01, other(b)[A.yaw]);

// 开枪：A 瞄准 B 的胸口，按住开火，直到 B 死
const aim = () => { const s = me(a), t = other(a), dx = t[A.x] - s[A.x], dz = t[A.z] - s[A.z], d = Math.hypot(dx, dz); a.held.yaw = Math.atan2(-dx, -dz); a.held.pitch = Math.atan2((t[A.y] + 1.2) - (s[A.y] + 1.62), d); return d; };
const distance = aim(); await sleep(200);
const healthBefore = me(b)[A.health];
a.held.b = 1;
let died = false, hurt = false, shots = 0;
for (let i = 0; i < 100 && !died; i++) { aim(); await sleep(50); shots += a.snap.fx.filter(e => e.type === 'shot').length; if (me(b)[A.health] < healthBefore) hurt = true; died = me(b)[A.health] <= 0; }
a.held.b = 0;
ok('A shoots B: health drops', hurt, 'distance ' + distance.toFixed(1) + ' m');
ok('B dies', died);
ok('shot effects ride in the snapshots', shots > 0, shots + ' shots seen');
ok('hit and kill events arrive on the reliable channel', b.ev.some(e => e.type === 'hit' && e.targetId === b.id) && b.ev.some(e => e.type === 'kill' && e.targetId === b.id));
ok('score counts the kill', a.snap.score[0] + a.snap.score[1] === 1, JSON.stringify(a.snap.score));

// 复活：3 秒后 B 回来
await sleep(3600);
ok('B respawns with full health', me(b)[A.health] === 100 && b.ev.some(e => e.type === 'respawn' && e.actorId === b.id && typeof e.yaw === 'number'), me(b)[A.health]);
ok('death is counted', me(b)[A.deaths] === 1);

// 买东西：服务器判定。A 刚拿了击杀奖金，买一把沙鹰（$650）；B 的钱不够买狙击枪
const moneyBefore = a.snap.you.money;
a.events.send(JSON.stringify({ t: 'buy', item: 'deagle' }));
b.events.send(JSON.stringify({ t: 'buy', item: 'sniper' }));
await sleep(400);
ok('A buys a Desert Eagle: the server takes the money and hands over the gun', a.snap.you.inventory.includes('deagle') && a.snap.you.money === moneyBefore - 650, 'money ' + moneyBefore + ' -> ' + a.snap.you.money + ', carrying ' + a.snap.you.inventory.join(','));
ok('B cannot afford the sniper rifle: nothing changes', !b.snap.you.inventory.includes('sniper') && b.snap.you.money < 4750, 'money ' + b.snap.you.money);
ok('the buy shows up as an event for everyone', b.ev.some(e => e.type === 'buy' && e.actorId === a.id && e.item === 'deagle'));

// 电台只有队友听得到（A、B 是对手）；喷漆和手电对面也看得见
a.events.send(JSON.stringify({ t: 'radio', text: 'Go go go!', file: 'com_go' }));
a.events.send(JSON.stringify({ t: 'spray', p: [me(a)[A.x] + .5, me(a)[A.y] + 1.2, me(a)[A.z] + .5], q: [0, 0, 0, 1] }));
a.held.b = 32;
await sleep(400);
ok('radio does not reach the enemy', b.radio.length === 0);
ok('B sees the spray A made', b.sprays.length === 1 && b.sprays[0].id === a.id && a.sprays.length === 0, JSON.stringify(b.sprays[0]));
ok('B sees that A has the flashlight on', (other(b)[8] & 2048) !== 0);
a.held.b = 0;
await sleep(200);
ok('and off again', (other(b)[8] & 2048) === 0);

// 按一下的键：B 按 2 换手枪（操作经不可靠通道重发直到服务器确认用掉）
b.slot = 2;
await sleep(900);
ok('B switches to the pistol with key 2', me(b)[7] === 1, 'weapon ' + me(b)[7]);
ok('the server acknowledges the commands it used and reports the exact position for prediction', a.snap.seq > 0 && a.seq - a.snap.seq < 30 && Array.isArray(a.snap.you.move) && Math.abs(a.snap.you.move[0] - me(a)[A.x]) < .01, 'sent ' + a.seq + ', used ' + a.snap.seq);

// 掉线重连：B 的连接突然没了（不打招呼），过一会儿带着同一个身份再连，应该坐回原来的位置
const seat = b.id, deathsBefore = me(b)[A.deaths], weaponBefore = me(b)[7], spot = [me(b)[A.x], me(b)[A.z]];
clearInterval(b.timer); await b.pc.close();
await sleep(700);
ok('a dropped player disappears from the room but keeps the seat', a.peers.length === 1 && a.snap.actors.length === 1, a.peers.length + ' / ' + a.snap.actors.length);
const stranger = await open('Carol');
ok('a newcomer does not take the held seat', stranger.id !== seat && stranger.resumed === false, 'seat ' + stranger.id);
clearInterval(stranger.timer); stranger.events.send(JSON.stringify({ t: 'leave' })); await sleep(300);
const b2 = await open('Bob', b.token);
await sleep(500);
ok('reconnecting with the same identity returns to the same seat', b2.id === seat && b2.resumed === true, 'seat ' + b2.id + ', resumed ' + b2.resumed);
ok('deaths, weapon and position survive the reconnect', me(b2)?.[A.deaths] === deathsBefore && me(b2)?.[7] === weaponBefore && Math.hypot(me(b2)[A.x] - spot[0], me(b2)[A.z] - spot[1]) < .5 && me(b2)[A.health] === 100, JSON.stringify(me(b2)?.slice(0, 8)));
ok('the others see the player again', a.peers.length === 2 && a.snap.actors.length === 2);
// 回来以后还能走：B 朝 A 的反方向走一秒，A 看到 B 的位置变了
{ const from = [other(a)[A.x], other(a)[A.z]], s = me(b2), t = other(b2); b2.held.yaw = Math.atan2(t[A.x] - s[A.x], t[A.z] - s[A.z]); b2.held.mz = 1; b2.held.b = 4; await sleep(1000); b2.held.mz = 0; await sleep(300);
  const walked = Math.hypot(other(a)[A.x] - from[0], other(a)[A.z] - from[1]);
  ok('after reconnecting the player can still walk', walked > 1, walked.toFixed(2) + ' m (a wall may be in the way after that)'); }
b = b2;

// 聊天
b.events.send(JSON.stringify({ t: 'chat', text: 'gg' }));
await sleep(300);
ok('chat reaches A', a.chat.some(m => m.from === 'Bob' && m.text === 'gg'));

// 爆破模式带机器人：另开一个房间（每队 3 个人，真人不够的机器人补）
const d = await open('Dave', undefined, { room: ROOM + '-demo', mode: 'demolition', bots: 3 });
await sleep(1500);
const botsIn = c => c.peers.filter(p => p.bot).length;
ok('demolition room: 3 v 3 with bots filling in, round 1 running, the C4 is carried by someone', d.mode === 'demolition' && d.snap.actors.length === 6 && botsIn(d) === 5 && d.snap.phase === 'playing' && d.snap.round === 1 && d.snap.bomb?.status === 'carried', d.mode + ', ' + d.snap.actors.length + ' on the field, ' + botsIn(d) + ' bots, ' + d.snap.phase + ', bomb ' + d.snap.bomb?.status);
ok('the human is alive straight away (the round restarts for the first human)', me(d)[A.health] === 100);
const botsAt = new Map(d.snap.actors.filter(row => row[A.id] !== d.id).map(row => [row[A.id], [row[A.x], row[A.z]]]));
await sleep(3000);
const walked = d.snap.actors.filter(row => botsAt.has(row[A.id]) && Math.hypot(row[A.x] - botsAt.get(row[A.id])[0], row[A.z] - botsAt.get(row[A.id])[1]) > 1.5).length;
ok('the bots move on their own', walked >= 3, walked + ' of 5 walked more than 1.5 m in 3 s');
const teamBefore = d.peers.find(p => p.id === d.id).team, seatBefore = d.id;
d.events.send(JSON.stringify({ t: 'team', team: teamBefore === 'blue' ? 'red' : 'blue' }));
await sleep(600);
const mine = d.peers.find(p => p.id === d.id);
ok('switching team: a new seat on the other side, a bot takes the old one, still 3 v 3', d.id !== seatBefore && mine?.team !== teamBefore && d.peers.length === 6 && botsIn(d) === 5 && d.peers.find(p => p.id === seatBefore)?.bot === true, 'seat ' + seatBefore + ' -> ' + d.id + ', team ' + teamBefore + ' -> ' + mine?.team);
ok('after switching the player waits for the next round', me(d)[A.health] === 0);
clearInterval(d.timer); d.events.send(JSON.stringify({ t: 'leave' })); await sleep(300); await d.pc.close().catch(() => {});

// 离开
clearInterval(b.timer); b.events.send(JSON.stringify({ t: 'leave' }));
await sleep(600);
ok('B leaves the roster and the snapshots', a.peers.length === 1 && a.snap.actors.length === 1, a.peers.length + ' / ' + a.snap.actors.length);

// 本机对局（客户端连的是 127.0.0.1 时带 local）：服务器只给回环地址，对局数据不经过网卡——Wi-Fi 掉线不会把本机两个窗口之间的连接带断
{
  const c = await open('C', undefined, { room: ROOM + '-local', local: true });
  const hosts = [...c.answer.matchAll(/a=candidate:\S+ \d+ \S+ \d+ (\S+) \d+ typ/g)].map(m => m[1]);
  await sleep(600);
  ok('a local player (local: true) is offered only the loopback address, and it works', hosts.length > 0 && hosts.every(h => h === '127.0.0.1') && c.snaps > 5, hosts.join(',') + ' / ' + c.snaps + ' snapshots');
  clearInterval(c.timer); c.events.send(JSON.stringify({ t: 'leave' })); await sleep(300); await c.pc.close().catch(() => {});
}

for (const c of checks) console.log((c.pass ? 'PASS' : 'FAIL') + '  ' + c.label + (c.extra ? '   ' + c.extra : ''));
const failed = checks.filter(c => !c.pass).length;
console.log('\n' + (checks.length - failed) + '/' + checks.length + ' passed');
clearInterval(a.timer);
await Promise.allSettled([a.pc.close(), b.pc.close()]);
process.exit(failed ? 1 : 0);
