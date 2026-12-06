/**
 * 对局服务器：一个进程，一个 HTTP 端口负责信令（POST /rtc/offer），游戏数据走 WebRTC DataChannel（UDP）。
 * 启动：npm run server（默认 http://127.0.0.1:8080）。环境变量：PORT、HOST、PUBLIC_IP、RTC_PORTS（如 40000-40100）。
 * 不做中继：服务器要在公网，或者和玩家在同一个局域网。
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import dgram from 'node:dgram';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createCloisterGeometry, installCloisterGeometry } from '../src/game/cloister';
import type { MapNavigation, MeshMapMeta } from '../src/game/meshCollision';
import { setActiveMap } from '../src/game/map';
import { Room } from './room.js';
import { acceptOffer, type RtcConn } from './rtc.js';
import { OFFER_PATH, SNAPSHOT_RATE, TICK_RATE, type ClientMsg, type InputMsg, type NetMode, type OfferReply, type OfferRequest } from './protocol.js';

const PORT = Number(process.env.PORT ?? 8080);
const HOST = process.env.HOST ?? '127.0.0.1';
const PUBLIC_IP = (process.env.PUBLIC_IP ?? '').split(',').map(v => v.trim()).filter(Boolean);
const PORT_RANGE = /^(\d+)-(\d+)$/.exec(process.env.RTC_PORTS ?? '');
/** 这么久一个包都没来（连心跳都没有）就算掉线 */
const IDLE_KICK_MS = 15000;
/** 掉线后位置留多久（秒）。环境变量 HOLD_SECONDS，默认 60 */
const HOLD_MS = Math.max(0, Number(process.env.HOLD_SECONDS ?? 60)) * 1000;

// 地图：游戏逻辑在服务器上跑，要用和客户端同一份碰撞数据（回廊）
const mapFile = (name: string): Buffer => readFileSync(new URL('../public/assets/maps/cloister/' + name, import.meta.url));
const triangles = mapFile('fw-collision.bin');
installCloisterGeometry(createCloisterGeometry(triangles.buffer.slice(triangles.byteOffset, triangles.byteOffset + triangles.byteLength) as ArrayBuffer, JSON.parse(mapFile('fw-map.json').toString('utf8')) as MeshMapMeta, JSON.parse(mapFile('navigation.json').toString('utf8')) as MapNavigation));
setActiveMap('cloister');

/**
 * 调试：环境变量 NET_DROP=3 模拟坏网络——服务器发出去的每 100 个 UDP 包随机丢 3 个（只影响对局数据，不影响网页请求）。
 * 本机回环几乎不丢包，「丢包以后会怎样」只能这样试。
 */
const DROP = Math.max(0, Math.min(90, Number(process.env.NET_DROP ?? 0))) / 100;
/** 调试：NET_DROP_BURST=400 每 10 秒有 400 毫秒一个包都发不出去（像 Wi-Fi 卡一下） */
const BURST = Math.max(0, Number(process.env.NET_DROP_BURST ?? 0));
if (DROP || BURST) {
  const send = dgram.Socket.prototype.send;
  let dropped = 0, total = 0;
  dgram.Socket.prototype.send = function (this: dgram.Socket, ...args: unknown[]) {
    total++;
    if (Math.random() < DROP || (BURST && Date.now() % 10000 < BURST)) { dropped++; const done = args[args.length - 1]; if (typeof done === 'function') queueMicrotask(() => (done as (error: Error | null) => void)(null)); return; }
    return (send as (...a: unknown[]) => void).apply(this, args);
  } as typeof send;
  setInterval(() => { if (total) console.log(clock() + ' NET_DROP: dropped ' + dropped + ' of ' + total + ' outgoing packets'); dropped = total = 0; }, 10000);
  console.log('NET_DROP: dropping ' + DROP * 100 + '% of outgoing UDP packets' + (BURST ? ', plus a ' + BURST + ' ms blackout every 10 s' : '') + ' (debug)');
}
/** 调试：环境变量 NET_DEBUG=1 时，每 10 秒打印一次这段时间里最大的快照有多少字节 */
let biggest = 0;
const clock = (): string => new Date().toISOString().slice(11, 19);
if (process.env.NET_DEBUG) setInterval(() => { if (biggest) console.log(clock() + ' biggest snapshot ' + biggest + ' bytes'); biggest = 0; }, 10000);
interface Conn { id: string; rtc: RtcConn; room: Room }
const rooms = new Map<string, Room>();
const conns = new Map<string, Conn>();

function roomFor(id: string, spawn: string | undefined, mode: NetMode, bots: number): Room {
  const near = spawn === 'near';
  const existing = rooms.get(id);
  if (existing) return existing;
  const room = new Room(id, {
    send: (peerId, msg) => conns.get(peerId)?.rtc.sendEvents(JSON.stringify(msg)),
    sendState: (peerId, msg, bytes) => { const data = bytes ?? JSON.stringify(msg); if (data.length > biggest) biggest = data.length; conns.get(peerId)?.rtc.sendState(data); },
    // 同一个身份从新的连接进来了：告诉旧的那个窗口别再重连，然后关掉它
    replaced: peerId => {
      const old = conns.get(peerId); if (!old) return;
      conns.delete(peerId);
      old.rtc.sendEvents(JSON.stringify({ t: 'error', code: 'replaced', message: '这个身份在别的窗口进了房间' }));
      setTimeout(() => old.rtc.close(), 300);
    },
  }, roomId => { rooms.delete(roomId); console.log('room closed: ' + roomId); }, { near, site: spawn === 'site', holdMs: HOLD_MS, mode, bots });
  rooms.set(id, room);
  console.log('room opened: ' + id + ' (' + room.mode + (room.bots ? ', bots fill to ' + room.bots + ' per team' : ', no bots') + (near ? ', near spawns' : '') + ')');
  return room;
}

async function handleOffer(body: OfferRequest): Promise<OfferReply> {
  const roomId = String(body.room || 'default').replace(/[^\w-]/g, '').slice(0, 32) || 'default', name = String(body.name ?? ''), id = randomUUID();
  const token = String(body.token ?? '').replace(/[^\w-]/g, '').slice(0, 64);
  // 连接断了或者人走了：位置按身份留一段时间（room.disconnect），回来还能坐回去
  const drop = (): void => { const conn = conns.get(id); if (!conn) return; conns.delete(id); conn.room.disconnect(id); console.log(clock() + ' left: ' + name + ' (' + roomId + ')' + (token ? ', seat held' : '')); };
  const { sdp, conn: rtc } = await acceptOffer(String(body.sdp ?? ''), {
    onOpen: () => {
      const room = roomFor(roomId, body.spawn, body.mode === 'demolition' ? 'demolition' : 'deathmatch', Number(body.bots) || 0);
      conns.set(id, { id, rtc, room });
      const peer = room.join(id, name, token, { wire: typeof body.wire === 'number' ? body.wire : undefined });
      if (!peer) { rtc.sendEvents(JSON.stringify({ t: 'error', code: 'room_full', message: '房间满了' })); conns.delete(id); setTimeout(() => rtc.close(), 500); return; }
      console.log(clock() + ' joined: ' + peer.name + ' (' + roomId + ', actor ' + peer.actorId + ')');
    },
    onState: text => {
      const conn = conns.get(id); if (!conn) return;
      try { const msg = JSON.parse(text) as InputMsg; if (msg.t === 'in') conn.room.receiveInput(id, msg); } catch { /* 坏包直接丢 */ }
      pump();
    },
    onEvents: text => {
      const conn = conns.get(id); if (!conn) return;
      let msg: ClientMsg; try { msg = JSON.parse(text) as ClientMsg; } catch { return; }
      if (msg.t === 'chat') conn.room.chat(id, msg.text);
      else if (msg.t === 'buy') conn.room.buy(id, String(msg.item));
      else if (msg.t === 'ammo') conn.room.buyAmmo(id, Number(msg.slot), !!msg.full);
      else if (msg.t === 'nightvision') conn.room.buyNightVision(id);
      else if (msg.t === 'radio') conn.room.radio(id, msg.text, msg.file);
      else if (msg.t === 'spray') conn.room.spray(id, msg.p, msg.q);
      else if (msg.t === 'team') conn.room.switchTeam(id, msg.team);
      else if (msg.t === 'leave') { drop(); rtc.close(); }
    },
    onClose: drop,
  }, { publicAddresses: PUBLIC_IP, portRange: PORT_RANGE ? [Number(PORT_RANGE[1]), Number(PORT_RANGE[2])] : undefined, loopback: body.local === true });
  return { sdp };
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
function reply(res: ServerResponse, status: number, body?: unknown): void {
  res.writeHead(status, { ...CORS, ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }) });
  res.end(body === undefined ? undefined : JSON.stringify(body));
}
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => { size += chunk.length; if (size > 65536) { reject(new Error('too large')); req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const server = createServer((req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  if (req.method === 'OPTIONS') { reply(res, 204); return; }
  if (req.method === 'GET' && path === '/health') { reply(res, 200, { ok: true, rooms: [...rooms.values()].map(room => ({ id: room.id, players: room.peers.size })) }); return; }
  if (req.method === 'POST' && path === OFFER_PATH) {
    readBody(req).then(text => handleOffer(JSON.parse(text) as OfferRequest)).then(answer => reply(res, 200, answer))
      .catch(error => { console.warn('offer failed: ' + (error instanceof Error ? error.message : String(error))); if (!res.headersSent) reply(res, 400, { error: 'bad_offer' }); });
    return;
  }
  reply(res, 404, { error: 'not_found' });
});
server.listen(PORT, HOST, () => {
  console.log('game server: http://' + HOST + ':' + PORT + ' (signaling ' + OFFER_PATH + ', ' + TICK_RATE + 'Hz tick, ' + SNAPSHOT_RATE + 'Hz snapshots, map cloister)');
});

// 固定步长：按真实时间算该走到第几步，定时器不准也不会越走越慢；卡住太久就丢掉欠的步数，不追
// 定时器在 Windows 上实际 15.6～30 毫秒才醒一次，所以每收到一个操作包也走一下（见 dedicated.ts 里同名函数的说明）
const stepMs = 1000 / TICK_RATE;
let nextStep = performance.now() + stepMs;
function pump(): void {
  const now = performance.now();
  if (now - nextStep > stepMs * 8) nextStep = now;
  while (now >= nextStep) { for (const room of rooms.values()) room.step(); nextStep += stepMs; }
}
setInterval(pump, 4);
setInterval(() => {
  const now = Date.now();
  for (const conn of conns.values()) { const peer = conn.room.peers.get(conn.id); if (peer && now - peer.lastSeen > IDLE_KICK_MS) conn.rtc.close(); }
}, 2000);

const shutdown = (): void => { for (const conn of conns.values()) conn.rtc.close(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
