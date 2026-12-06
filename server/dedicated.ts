/**
 * 专用服务器（Owner 开服用的程序）。一个进程，三样东西：
 *  - 管理界面：http://127.0.0.1:1234/ ，只听本机（相当于坐在服务器的窗口前）；
 *  - 玩家入口：设置里的网页端口（默认 80），发游戏页面、接进服请求（POST /rtc/offer）；
 *  - 对局数据：WebRTC DataChannel，走设置里的那一段 UDP 端口。
 * 程序一起来就按上次保存的设置直接开服（2026-11-25 用户要求：双击以后不用再点、再按回车）；端口被占这类开不起来的情况，
 * 程序不退出，原因显示在管理界面上，在那里改了端口再开。
 *
 * 启动：npm run ds （或者双击 ../启动服务器.bat）。可选参数：
 *   --dir 目录        服务器目录（server.cfg、banned.cfg、listip.cfg、motd.txt、mapcycle.txt、logs/），默认 pure/serverdata
 *   --adminport 1234  管理界面的端口（环境变量 ADMIN_PORT）
 *   --www 目录        打包好的游戏页面，默认 pure/dist-net（没有就先 npx vite build --outDir dist-net）
 *   --adminpass       在终端里（重新）设管理密码；--remote-admin / --no-remote-admin 开、关远程管理（别的电脑用管理密码登录后管理）
 *   --no-local-admin  本机也不免密码：管理界面一律用管理密码登录（前面有 Nginx 之类的转发、或者机器上还有别的对外服务时用；环境变量 HOUDAO_LOCAL_ADMIN=0）
 *   --nostart         不自动开服，等人在管理界面里点「启动」（--start 是以前的写法，现在默认就是，写不写一样）
 *   --port 8093       这一次改用这个网页端口
 *   --open            管理界面准备好以后，用默认浏览器把它打开（启动服务器.bat 带着这个）
 *
 * 开发用的多房间服务器（靠网址参数开房间）还在 index.ts，两个互不相干。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { exec } from 'node:child_process';
import { appendFileSync, chmodSync, createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
import type { MapNavigation, MeshMapMeta } from '../src/game/meshCollision';
import { createCloisterGeometry, installCloisterGeometry } from '../src/game/cloister';
import { MAPS as GAME_MAPS, setActiveMap } from '../src/game/map';
import { acceptFileLink, acceptOffer, cleanOffer, type RtcConn } from './rtc.js';
import { FileSession, FileShare } from './fileshare.js';
import { asText, CHANNEL_PING, OFFER_PATH, TICK_RATE, type OfferReply, type OfferRequest } from './protocol.js';
import { CVARS } from './cvars.js';
import { Host, MAPS, MAP_INFO, type FileStore, type Startup } from './host.js';
import { AdminAuth, type AdminFile } from './adminAuth.js';
import { diagnose, ipKind, lanAddresses, portBudget, STUN_SERVERS, punchFailure } from './netdiag.js';
import { Rendezvous } from './rendezvous.js';
import { SERVER_VERSION, updateFrom, type UpdateInfo } from './version.js';
import { consoleLang, sayIn } from './lang.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => { const at = argv.indexOf('--' + name); return at >= 0 ? argv[at + 1] : undefined; };
const DIR = path.resolve(arg('dir') ?? path.join(here, '..', 'serverdata'));
const WWW = path.resolve(arg('www') ?? path.join(here, '..', 'dist-net'));
const ADMIN_PORT = Number(arg('adminport') ?? process.env.ADMIN_PORT ?? 1234);
const AUTO_START = !argv.includes('--nostart');
const OPEN_BROWSER = argv.includes('--open');
/** 网页端口听在哪个地址上。默认 0.0.0.0（局域网、公网都能直接打开）；--host 127.0.0.1 就只有本机能打开——
 * 只走打洞的常驻服务器用它：玩家都是经牵线服务进来的，不需要对外开任何端口 */
const WEB_HOST = arg('host') ?? '0.0.0.0';

// 地图：游戏逻辑在服务器上跑，要用和客户端同一份碰撞数据。回廊（原创）是三角网格的碰撞；文件不全就不装，这张图在管理界面里选了会换不过去
try {
  const file = (name: string): Buffer => readFileSync(path.join(here, '..', 'public', 'assets', 'maps', 'cloister', name));
  const triangles = file('fw-collision.bin');
  installCloisterGeometry(createCloisterGeometry(triangles.buffer.slice(triangles.byteOffset, triangles.byteOffset + triangles.byteLength) as ArrayBuffer, JSON.parse(file('fw-map.json').toString('utf8')) as MeshMapMeta, JSON.parse(file('navigation.json').toString('utf8')) as MapNavigation));
} catch (error) { console.warn('cloister map not loaded: ' + (error instanceof Error ? error.message : String(error))); }
setActiveMap(GAME_MAPS.cloister.geometry ? 'cloister' : 'desert');

// 服务器目录里的文件。名字都是程序自己定的（不接受外面传来的路径）
mkdirSync(path.join(DIR, 'logs'), { recursive: true });
const files: FileStore = {
  read: name => { try { return readFileSync(path.join(DIR, name), 'utf8'); } catch { return null; } },
  write: (name, text) => writeFileSync(path.join(DIR, name), text, 'utf8'),
  append: (name, text) => appendFileSync(path.join(DIR, name), text, 'utf8'),
};
// 换地图：回廊的碰撞数据上面已经装好了；沙漠旧城、雪地竞技场是几何体拼的，不用另外的文件
/** 服务器目录里还没有 startup.json：这是全新安装的第一次启动 */
const FRESH_INSTALL = files.read('startup.json') === null;
const host = new Host(files, { setMap: id => setActiveMap(id) });
// 沙漠旧城、雪地竞技场是几何体拼的，随时能用；其余的要看碰撞数据装上了没有
host.mapReady = id => id === 'desert' || id === 'snow' || !!GAME_MAPS[id].geometry;
const say = (text: string): void => { console.log(text); };
/**
 * 全局兜底（2026-11-27 安全审查后加的）：程序里任何一处没接住的错，以前都会让整个进程退出——在线的人全掉，服务器就这么没了，
 * 而且外面的人发一条特殊的消息就能触发。现在记进日志、服务器继续运行。处理玩家消息、走游戏逻辑的地方各自还有一层（host.ts），
 * 这里接的是剩下的：WebRTC 库里面的、定时器里的、没人等的异步操作里的。
 */
process.on('uncaughtException', error => { if (host.fault('没接住的错', error)) console.error(error); });
process.on('unhandledRejection', reason => { if (host.fault('没接住的异步错', reason)) console.error(reason); });
/** 处理一个 HTTP 请求时出了没接住的错：记一笔、回一个 500，别的请求不受影响 */
const guarded = (handler: (req: IncomingMessage, res: ServerResponse) => void) => (req: IncomingMessage, res: ServerResponse): void => {
  try { handler(req, res); }
  catch (error) { host.fault('处理 ' + String(req.method).slice(0, 8) + ' 请求', error); try { if (!res.headersSent) json(res, 500, { error: 'server_error' }); else res.destroy(); } catch { /* 连接已经没了 */ } }
};
/** 黑窗口里说话用的语言（中文 / 英文 / 西班牙文，见 lang.ts）。L('中文', 'English', 'Español') 挑出当前语言的那一句 */
const LANG = consoleLang(), L = sayIn(LANG);
say(L('猴岛行动服务器 ', 'Houdao Server ', 'Servidor Houdao ') + SERVER_VERSION);
say(L('这个窗口就是服务器：开着它服务器就在运行，关掉它（或按 Ctrl+C）服务器就停。', 'This window is the server: keep it open while you play; close it (or press Ctrl+C) to stop the server.', 'Esta ventana es el servidor: mantenla abierta mientras se juega; cierrala (o pulsa Ctrl+C) para detenerlo.') + '\n');

// ── 通用的小工具 ─────────────────────────────────────────

function readBody(req: IncomingMessage, limit = 65536): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => { size += chunk.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(JSON.stringify(body));
}
const isLoopback = (address: string | undefined): boolean => { const ip = String(address ?? '').replace(/^::ffff:/i, ''); return ip === '127.0.0.1' || ip === '::1'; };

// ── 玩家入口：游戏页面 + 进服 ────────────────────────────

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.gif': 'image/gif',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream', '.wasm': 'application/wasm', '.hdr': 'application/octet-stream', '.ktx2': 'image/ktx2',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};
/** 文字类的文件压一下再发（公网上省流量），压好的留在内存里，文件变了重新压 */
const zipped = new Map<string, { tag: string; body: Buffer }>();
const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.webmanifest', '.txt', '.gltf']);
/** 这一行告诉页面「你是从专用服务器上打开的」：页面看到它就直接连这个服务器，不用在网址里写 ?net=（见 src/main.ts） */
const SERVER_MARK = '<meta name="houdao-server" content="1">';

function sendFile(req: IncomingMessage, res: ServerResponse, root: string, urlPath: string): void {
  let relative: string;
  try { relative = decodeURIComponent(urlPath); } catch { json(res, 400, { error: 'bad_path' }); return; }
  if (relative.endsWith('/')) relative += 'index.html';
  const file = path.join(root, relative);
  // 只发目录里面的文件
  if (!file.startsWith(root + path.sep) || relative.includes('\0')) { json(res, 403, { error: 'forbidden' }); return; }
  let stat; try { stat = statSync(file); } catch { stat = null; }
  if (!stat || !stat.isFile()) { json(res, 404, { error: 'not_found' }); return; }
  const ext = path.extname(file).toLowerCase(), tag = '"' + stat.size.toString(36) + '-' + Math.floor(stat.mtimeMs).toString(36) + '"', isPage = relative === '/index.html' || relative === 'index.html';
  const headers: Record<string, string> = { 'Content-Type': TYPES[ext] ?? 'application/octet-stream', 'Cache-Control': 'no-cache', ETag: tag, 'X-Content-Type-Options': 'nosniff' };
  if (req.headers['if-none-match'] === tag) { res.writeHead(304, headers); res.end(); return; }
  if (COMPRESS.has(ext) && stat.size < 32 * 1024 * 1024) {
    let body: Buffer = readFileSync(file);
    if (isPage) body = Buffer.from(body.toString('utf8').replace('<head>', '<head>' + SERVER_MARK), 'utf8');
    if (String(req.headers['accept-encoding'] ?? '').includes('gzip') && body.length > 1024) {
      let hit = zipped.get(file);
      if (!hit || hit.tag !== tag) { hit = { tag, body: gzipSync(body) }; zipped.set(file, hit); }
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding', 'Content-Length': String(hit.body.length) });
      res.end(req.method === 'HEAD' ? undefined : hit.body); return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': String(body.length) });
    res.end(req.method === 'HEAD' ? undefined : body); return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': String(stat.size) });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

/** 正在握手、还没通的连接数。上限是为了不让人拿一堆进服请求把服务器占满 */
let pending = 0;
const MAX_PENDING = 24;
/**
 * 上面那些名额不能让一个地址全占了（占满以后别人就进不来、下不了游戏）：每个地址同时最多这么多条握手中的连接、这么多条下载连接。
 * 本机不限。claim 占一个名额，返回「用完了还回去」的函数（多调几次没关系）；占不到返回 null。
 */
const MAX_PENDING_PER_IP = 4, MAX_FILE_LINKS_PER_IP = 6;
const pendingByIp = new Map<string, number>(), fileLinksByIp = new Map<string, number>();
function claim(counts: Map<string, number>, ip: string, limit: number): (() => void) | null {
  const key = String(ip ?? '').replace(/^::ffff:/i, '');
  if (!key || isLoopback(key)) return () => {};
  const now = counts.get(key) ?? 0;
  if (now >= limit) return null;
  counts.set(key, now + 1);
  let done = false;
  return () => { if (done) return; done = true; const left = (counts.get(key) ?? 1) - 1; if (left > 0) counts.set(key, left); else counts.delete(key); };
}

/**
 * 这台电脑现在对外用的本机地址：IPv6 的要是公网地址（没有就是 null），IPv4 的是出门那块网卡的地址。
 * 办法：开一个 UDP 口「连」一个公网地址（不发任何包），看系统给它挑了哪个本机地址。
 * 地址会换（系统每天换一个临时地址），所以只记一分钟。
 */
const outboundCache = new Map<4 | 6, { at: number; value: string | null }>();
function outboundAddress(family: 4 | 6): Promise<string | null> {
  const cached = outboundCache.get(family);
  if (cached && Date.now() - cached.at < 60000) return Promise.resolve(cached.value);
  return new Promise(resolve => {
    const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
    const done = (value: string | null): void => { outboundCache.set(family, { at: Date.now(), value }); try { socket.close(); } catch { /* 没开起来 */ } resolve(value); };
    socket.once('error', () => done(null));
    try {
      socket.connect(53, family === 6 ? '2606:4700:4700::1111' : '1.1.1.1', () => {
        const address = socket.address().address;
        done(family === 6 ? (/^[23][0-9a-f]{3}:/i.test(address) ? address : null) : (address && address !== '0.0.0.0' ? address : lanAddresses()[0] ?? null));
      });
    } catch { done(null); }
  });
}
/** 进服请求 / 回答里报了哪些地址，写成给人看的一句话（记日志用） */
function describeCandidates(sdp: string): { text: string; publicV4Ports: number; v6: boolean; any: boolean } {
  const seen = new Set<string>(), ports = new Set<string>(); let v6 = false, any = false;
  for (const line of sdp.split(/\r?\n/)) {
    if (!line.startsWith('a=candidate:')) continue;
    const part = line.split(' '), ip = part[4] ?? '', port = part[5] ?? '', type = part[7] ?? '';
    if (ip.endsWith('.local')) { seen.add('隐藏的本机地址'); continue; }
    if (ip.includes(':')) { const global = /^[23][0-9a-f]{3}:/i.test(ip); if (global) { v6 = true; any = true; } seen.add((global ? 'IPv6 公网 ' : 'IPv6 内网 ') + ip + ':' + port); continue; }
    const kind = ipKind(ip);
    if (kind === 'public') { any = true; if (type === 'srflx') ports.add(ip + ':' + port); }
    seen.add((kind === 'public' ? '公网 ' : kind === 'cgnat' ? '运营商内网 ' : '内网 ') + ip + ':' + port + (type === 'srflx' ? '（外面看到的）' : ''));
  }
  return { text: [...seen].join('、') || '一个都没有', publicV4Ports: ports.size, v6, any };
}

async function handleOffer(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let body: OfferRequest;
  try { body = JSON.parse(await readBody(req)) as OfferRequest; } catch { json(res, 400, { error: 'bad_offer', message: '请求的内容不对' }, CORS); return; }
  try {
    const answer = await acceptPlayer(body, req.socket.remoteAddress ?? '', false);
    json(res, answer.status, answer.body, CORS);
  } catch (error) { host.fault('处理进服请求', error); if (!res.headersSent) json(res, 500, { error: 'server_error', message: '服务器出了点问题，再试一次' }, CORS); }
}

/** 游戏文件夹（和网页端口发的是同一个）：经牵线服务进来的玩家，游戏文件走直连通道从这里拉（见 fileshare.ts） */
const share = new FileShare(WWW, TYPES);
let fileLinks = 0;
const MAX_FILE_LINKS = 24;
/** 一条下载游戏文件的连接（引导页发来的）。和进服走同一套打洞，只是通道不一样 */
async function acceptDownload(body: OfferRequest, ip: string, punched: boolean): Promise<{ status: number; body: unknown }> {
  // 封禁、限速和进服一样查；密码不查（密码是进房间用的，下载游戏不拦）
  const refusal = host.refuse({ uid: body.uid, password: host.cvars.get('sv_password') }, ip);
  if (refusal) return { status: refusal.status, body: { error: refusal.error, message: refusal.message } };
  const offer = cleanOffer(asText(body.sdp), !punched && isLoopback(ip));
  if (!offer) return { status: 400, body: { error: 'bad_offer', message: '连接信息不对' } };
  if (fileLinks >= MAX_FILE_LINKS || pending >= MAX_PENDING) return { status: 429, body: { error: 'busy', message: '服务器正忙，过一会儿再试' } };
  const free = claim(fileLinksByIp, ip, MAX_FILE_LINKS_PER_IP);
  if (!free) return { status: 429, body: { error: 'busy', message: '这个地址同时开着的下载连接太多了，过一会儿再试' } };
  const s = host.startup, range = /^(\d+)-(\d+)$/.exec(s.udpPorts), started = Date.now();
  let session: FileSession | undefined, counted = true, opened = false;
  fileLinks++;
  try {
    const { sdp, link } = await acceptFileLink(offer, {
      onOpen: () => { opened = true; host.log('玩家（' + ip + '）连上了，开始从这台电脑下载游戏文件'); },
      onText: text => session?.onText(text),
      onClose: () => {
        if (counted) { counted = false; fileLinks--; }
        free(); session?.close();
        if (opened) host.log('玩家（' + ip + '）的下载连接断开了，一共传了 ' + ((session?.sent ?? 0) / 1048576).toFixed(1) + ' MB，连了 ' + Math.round((Date.now() - started) / 1000) + ' 秒');
        else if (punched) host.log('打洞没打通（下载游戏文件）：' + ip);
      },
    }, {
      publicAddresses: s.network === 'internet' && s.publicIp ? [s.publicIp] : [],
      portRange: range ? [Number(range[1]), Number(range[2])] : undefined,
      loopback: !punched && body.local === true && isLoopback(ip),
      stun: punched ? STUN_SERVERS[0] : undefined,
      ipv6: punched ? await outboundAddress(6) ?? undefined : undefined,
      ipv4: punched ? await outboundAddress(4) ?? undefined : undefined,
    });
    session = new FileSession(share, link);
    // files: true —— 告诉引导页「这台服务器会发游戏文件」；老版本的服务器不认 kind，会把它当成进服、回答里没有这一项
    return { status: 200, body: { sdp, files: true } };
  } catch (error) {
    if (counted) { counted = false; fileLinks--; }
    free();
    console.warn('file offer failed: ' + (error instanceof Error ? error.message : String(error)));
    return { status: 400, body: { error: 'bad_offer', message: '连接信息不对' } };
  }
}

/**
 * 测延迟：大厅的房间列表要显示「从你那儿到这个房间多少毫秒」。门户页连一条只有 ping 通道的连接，发几个字，这里原样回，它算来回用了多久。
 * 连不上也是有用的结果（说明那个人的网络和这台电脑打不通，进不来）。8 秒后自己关；每个地址一分钟最多 12 次、同时最多 8 条，不占进服的名额。
 */
let pingLinks = 0;
const pingTimes = new Map<string, number[]>();
async function acceptPing(body: OfferRequest, ip: string, punched: boolean): Promise<{ status: number; body: unknown }> {
  if (!host.started) return { status: 503, body: { error: 'not_started', message: '服务器还没有启动' } };
  const now = Date.now(), recent = (pingTimes.get(ip) ?? []).filter(at => now - at < 60000);
  recent.push(now); pingTimes.set(ip, recent);
  if (pingTimes.size > 2000) for (const [key, times] of pingTimes) if (!times.some(at => now - at < 60000)) pingTimes.delete(key);
  if (recent.length > 12 || pingLinks >= 8) return { status: 429, body: { error: 'busy', message: '测延迟的请求太多了' } };
  // 被封的地址连测延迟也不给（以前这里不查封禁）
  if (host.bannedIps.has(String(ip ?? '').replace(/^::ffff:/i, ''), now)) return { status: 403, body: { error: 'banned', message: '你已被这个服务器封禁' } };
  const offer = cleanOffer(asText(body.sdp), !punched && isLoopback(ip));
  if (!offer) return { status: 400, body: { error: 'bad_offer', message: '连接信息不对' } };
  const s = host.startup, range = /^(\d+)-(\d+)$/.exec(s.udpPorts);
  let counted = true, echoes = 0;
  pingLinks++;
  try {
    const { sdp, link } = await acceptFileLink(offer, {
      onOpen: () => { setTimeout(() => link.close(), 8000); },
      onText: text => { if (text.length <= 64 && echoes++ < 20) link.sendText(text); },
      onClose: () => { if (counted) { counted = false; pingLinks--; } },
    }, {
      publicAddresses: s.network === 'internet' && s.publicIp ? [s.publicIp] : [],
      portRange: range ? [Number(range[1]), Number(range[2])] : undefined,
      loopback: !punched && body.local === true && isLoopback(ip),
      stun: punched ? STUN_SERVERS[0] : undefined,
      ipv6: punched ? await outboundAddress(6) ?? undefined : undefined,
      ipv4: punched ? await outboundAddress(4) ?? undefined : undefined,
    }, CHANNEL_PING);
    return { status: 200, body: { sdp, ping: true } };
  } catch (error) {
    if (counted) { counted = false; pingLinks--; }
    return { status: 400, body: { error: 'bad_offer', message: '连接信息不对' } };
  }
}

/** 处理一个进服请求。punched：经牵线服务转过来的（玩家在外网，要打洞），否则是直接连到这台电脑网页端口上的 */
async function acceptPlayer(body: OfferRequest, ip: string, punched: boolean): Promise<{ status: number; body: unknown }> {
  if (!body || typeof body !== 'object') return { status: 400, body: { error: 'bad_offer', message: '请求的内容不对' } };
  if (body.kind === 'files') return acceptDownload(body, ip, punched);
  if (body.kind === 'ping') return acceptPing(body, ip, punched);
  const refusal = host.refuse(body, ip);
  if (refusal) return { status: refusal.status, body: { error: refusal.error, message: refusal.message } };
  const offer = cleanOffer(asText(body.sdp), !punched && isLoopback(ip));
  if (!offer) return { status: 400, body: { error: 'bad_offer', message: '连接信息不对' } };
  if (pending >= MAX_PENDING) return { status: 429, body: { error: 'busy', message: '服务器正忙，过一会儿再试' } };
  const free = claim(pendingByIp, ip, MAX_PENDING_PER_IP);
  if (!free) return { status: 429, body: { error: 'busy', message: '这个地址同时在连的太多了，过一会儿再试' } };
  const id = randomUUID(), s = host.startup, range = /^(\d+)-(\d+)$/.exec(s.udpPorts);
  let link: RtcConn | undefined, counted = true, opened = false, ours = describeCandidates('');
  const theirs = describeCandidates(punched ? offer : '');
  const settle = (): void => { if (counted) { counted = false; pending--; } free(); };
  pending++;
  try {
    const { sdp, conn } = await acceptOffer(offer, {
      onOpen: () => { settle(); opened = true; if (link) host.attach(id, link, body, ip); },
      onState: text => { host.receiveState(id, text); pump(); },
      onEvents: text => host.receiveEvent(id, text),
      onClose: () => {
        settle(); host.detach(id);
        // 打洞没打通要留个记录，不然服主什么都看不到（玩家那边只知道「连不上」）
        if (punched && !opened) host.log('打洞没打通：' + (asText(body.name).slice(0, 24) || '玩家') + '（' + ip + '）。' + punchFailure(theirs, ours.v6, body.nat));
      },
    }, {
      publicAddresses: s.network === 'internet' && s.publicIp ? [s.publicIp] : [],
      portRange: range ? [Number(range[1]), Number(range[2])] : undefined,
      // 「我和服务器在同一台电脑上」是客户端自己说的，只有请求真的来自本机才信
      loopback: !punched && body.local === true && isLoopback(ip),
      stun: punched ? STUN_SERVERS[0] : undefined,
      ipv6: punched ? await outboundAddress(6) ?? undefined : undefined,
      ipv4: punched ? await outboundAddress(4) ?? undefined : undefined,
    });
    link = conn;
    if (punched) { ours = describeCandidates(sdp); host.log('外网玩家 ' + (asText(body.name).slice(0, 24) || '?') + '（' + ip + '）请求进服，开始打洞。对方报的地址：' + theirs.text + '。这边报的：' + ours.text); }
    return { status: 200, body: { sdp } satisfies OfferReply };
  } catch (error) {
    settle();
    console.warn('offer failed: ' + (error instanceof Error ? error.message : String(error)));
    return { status: 400, body: { error: 'bad_offer', message: '连接信息不对' } };
  }
}

/** 牵线服务上线以后的地址（cloudflare/deployed.json，上线时记下的）。管理界面里选「打洞」而地址还空着时用它填 */
const DEFAULT_RENDEZVOUS: string = (() => { try { return String((JSON.parse(readFileSync(path.join(here, '..', 'cloudflare', 'deployed.json'), 'utf8')) as { url?: string }).url ?? ''); } catch { return ''; } })();
/** 大厅给玩家看的网址（cloudflare/deployed.json 里的 portal） */
const DEFAULT_PORTAL: string = (() => { try { return String((JSON.parse(readFileSync(path.join(here, '..', 'cloudflare', 'deployed.json'), 'utf8')) as { portal?: string }).portal ?? '').replace(/\/+$/, ''); } catch { return ''; } })();
// 全新安装的第一次启动：默认就是「互联网（打洞）」——连上牵线服务，房间出现在大厅里，外面的人进得来。
// 以前默认是局域网，下载回去的人打开管理界面看到的是「局域网」，以为没连上（2026-11-27 用户反馈）。
// 只想在局域网里玩：管理界面「设置 → 网络 → 谁能进」改成局域网，或者第一次启动时带环境变量 HOUDAO_NETWORK=lan。
if (FRESH_INSTALL && DEFAULT_RENDEZVOUS && process.env.HOUDAO_NETWORK !== 'lan') { host.startup.network = 'punch'; host.startup.rendezvous = DEFAULT_RENDEZVOUS; }
if (FRESH_INSTALL && LANG !== 'zh') { const name = L('', 'Houdao Server', 'Servidor Houdao'); host.startup.hostname = name; host.cvars.set('hostname', name); }
/**
 * 有没有新版本的服务器程序。启动后问一次、之后每 6 小时问一次牵线服务的 /s/version；打洞模式连上牵线服务时它也会顺便告诉（见 rendezvous.ts）。
 * 只是提醒：在日志里记一行、管理界面上出一条。关掉「检查新版本」（sv_checkupdate 0）就不问了。
 */
let update: UpdateInfo | null = null;
function noteUpdate(answer: unknown): void {
  const found = updateFrom(answer);
  if (!found || found.latest === update?.latest) return;
  update = found;
  host.log('有新版本的服务器程序：' + found.latest + '（现在是 ' + SERVER_VERSION + '）' + (found.notes ? '。' + found.notes : '') + (found.url ? ' 下载：' + found.url : ''));
}
async function checkUpdate(): Promise<void> {
  const base = host.startup.rendezvous || DEFAULT_RENDEZVOUS;
  if (!base || !host.cvars.bool('sv_checkupdate')) return;
  try { noteUpdate(await (await fetch(base + '/s/version', { signal: AbortSignal.timeout(8000) })).json()); } catch { /* 没网、牵线服务不通：下次再问 */ }
}
setTimeout(() => void checkUpdate(), 5000);
setInterval(() => void checkUpdate(), 6 * 3600 * 1000);
/** 打洞模式下和牵线服务之间的那条连接；不是打洞模式、或者服务器停着时是 null */
let rendezvous: Rendezvous | null = null;
function startRendezvous(): void {
  stopRendezvous();
  const s = host.startup;
  if (s.network !== 'punch' || !s.rendezvous) return;
  rendezvous = new Rendezvous(s.rendezvous, s.serverCode, s.hostKey, {
    offer: (body, ip) => acceptPlayer(body as OfferRequest, ip, true),
    info: () => ({ ...host.info(), ice: STUN_SERVERS }),
    log: text => host.log(text),
    hello: message => { if (host.cvars.bool('sv_checkupdate')) noteUpdate(message); },
  });
  rendezvous.start();
}
function stopRendezvous(): void { rendezvous?.stop(); rendezvous = null; }

/** 进服接口和服务器信息允许别的网页来连（比如开发时页面在另一个端口上）；游戏文件不需要 */
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const NO_PAGE = '<!doctype html><meta charset="utf-8"><title>猴岛行动服务器</title><body style="font:16px sans-serif;padding:40px;background:#111;color:#ddd"><h2>游戏页面还没有打包</h2><p>在 pure 文件夹里运行 <code>npx vite build --outDir dist-net</code>，或者用「启动服务器.bat」启动（它会先打包）。</p>';

function playerRequest(req: IncomingMessage, res: ServerResponse): void {
  const urlPath = (req.url ?? '/').split('?')[0];
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
  if (req.method === 'POST' && urlPath === OFFER_PATH) { void handleOffer(req, res); return; }
  if (req.method === 'GET' && (urlPath === '/info' || urlPath === '/health')) { json(res, 200, { ok: true, ...host.info() }, CORS); return; }
  // 联网自检页：进不了服的人打开它，看卡在哪一步（页面在 server/admin/netcheck.html，不依赖游戏的打包文件）
  if (req.method === 'GET' && urlPath === '/netcheck') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(readFileSync(NETCHECK_PAGE)); return; }
  if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'method_not_allowed' }); return; }
  if (!existsSync(path.join(WWW, 'index.html'))) { res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(NO_PAGE); return; }
  sendFile(req, res, WWW, urlPath);
}

const NETCHECK_PAGE = path.join(here, 'admin', 'netcheck.html');
let playerServer: Server | null = null;
let ticking = false;
/** 最近一次没开起来的原因（端口被占之类），显示在管理界面上；开起来了就清空 */
let startError = '';

/** 监听玩家端口；成功了才真的开服。端口被占、没有权限时把原因说清楚。 */
function startServer(input: Partial<Startup>): Promise<{ ok: boolean; error?: string }> {
  if (host.started) return Promise.resolve({ ok: false, error: '服务器已经在运行了' });
  const port = Math.max(1, Math.min(65535, Math.floor(Number(input.port ?? host.startup.port) || 80)));
  // Windows 上一个端口被 127.0.0.1 占着时，0.0.0.0 还能再占一次、不报错（实测过），所以和管理界面同一个端口要自己拦
  if (port === ADMIN_PORT) { startError = '网页端口不能和管理界面的端口（' + ADMIN_PORT + '）一样，换一个，比如 8080'; host.log('启动失败：' + startError); return Promise.resolve({ ok: false, error: startError }); }
  return new Promise(resolve => {
    const server = createServer(guarded(playerRequest));
    server.once('error', (error: NodeJS.ErrnoException) => {
      const why = error.code === 'EADDRINUSE' ? '端口 ' + port + ' 已经被别的程序占用了（80 端口常被 IIS、别的网站程序占着）。换一个端口，比如 27015 或 8080' : error.code === 'EACCES' ? '没有权限监听端口 ' + port + '（Linux 上 1024 以下的端口要管理员权限）。换一个大一点的端口，比如 8080' : '监听端口 ' + port + ' 失败：' + error.message;
      host.log('启动失败：' + why);
      startError = why;
      resolve({ ok: false, error: why });
    });
    server.listen(port, WEB_HOST, () => {
      playerServer = server; startError = '';
      const started = host.start({ ...input, port });
      startRendezvous();
      for (const url of joinUrls()) host.log('玩家入口：' + url);
      const budget = portBudget(started.udpPorts, lanAddresses().length, started.network === 'internet' && !!started.publicIp, started.maxplayers);
      if (!budget.enough) host.log(`注意：对局数据端口段只有 ${budget.ports} 个端口，每个玩家占 ${budget.perPlayer} 个，最多同时 ${budget.capacity} 人，比最多人数 ${started.maxplayers} 少。到「设置 → 网络」把端口段加宽`);
      say(L('服务器已启动：', 'Server started: ', 'Servidor en marcha: ') + 'http://' + WEB_HOST + ':' + started.port + '  udp ' + started.udpPorts + '  ' + L('地图 ', 'map ', 'mapa ') + started.map + (started.network === 'punch' ? '\n' + L('外面的玩家从大厅进：', 'Players on the internet join from the lobby: ', 'Los jugadores de internet entran desde la sala: ') + (DEFAULT_PORTAL || started.rendezvous) + '/?s=' + started.serverCode : ''));
      startTicking();
      resolve({ ok: true });
    });
  });
}

/** 关掉玩家入口（程序不退出）。在线的人断开，端口放出来 */
function stopServer(reason: string): Promise<void> {
  stopRendezvous();
  host.stop(reason);
  const old = playerServer; playerServer = null;
  if (!old) return Promise.resolve();
  return new Promise(resolve => { old.close(() => resolve()); old.closeAllConnections(); });
}

/** 改了端口、网络这类要重开才生效的设置：停掉再按新的开。新的开不起来（比如新端口被占）就退回原来的设置，不让服务器就这么停着 */
async function restartServer(input: Partial<Startup>): Promise<{ ok: boolean; error?: string }> {
  const before = { ...host.startup }, wasRunning = host.started;
  if (wasRunning) await stopServer('服务器正在重启（改了设置），在线的玩家会自动重新进服');
  const result = await startServer(input);
  if (!result.ok && wasRunning) { const back = await startServer(before); if (back.ok) host.log('新的设置没开起来，已经按原来的设置重新开服'); }
  return result;
}

/** 玩家用哪个网址进：本机一个，每块网卡的地址各一个；选了互联网并填了公网 IP 的再加一个 */
function joinUrls(): string[] {
  const s = host.startup, tail = s.port === 80 ? '/' : ':' + s.port + '/', out = ['http://127.0.0.1' + tail];
  for (const address of lanAddresses()) out.push('http://' + address + tail);
  if (s.network === 'internet' && s.publicIp) out.push('http://' + s.publicIp + tail);
  if (s.network === 'punch' && s.rendezvous) out.push(rendezvous?.joinUrl ?? s.rendezvous + '/?s=' + s.serverCode);
  return [...new Set(out)];
}

/**
 * 固定步长：按真实时间算该走到第几步，定时器不准也不会越走越慢；卡住太久就丢掉欠的步数，不追。
 * 光靠定时器不行：Windows 上 Node 的定时器写 4 毫秒，实际 15.6～30 毫秒才醒一次（实测；Atomics.wait、工作线程也一样），
 * 五次里有一次要一口气补两步，快照发出去的间隔就在 33～83 毫秒之间乱跳。所以每收到一个玩家的操作包也看一眼该不该走：
 * 包一到程序马上就醒，玩家每帧发一个，有人在线时步子就跟着包走，准得多。
 */
let nextStep = 0;
const stepMs = 1000 / TICK_RATE;
function pump(): void {
  if (!ticking) return;
  const now = performance.now();
  if (now - nextStep > stepMs * 8) nextStep = now;
  while (now >= nextStep) { host.tick(); nextStep += stepMs; }
}
function startTicking(): void {
  if (ticking) return; ticking = true;
  nextStep = performance.now() + stepMs;
  setInterval(pump, 4);
  setInterval(() => host.sweep(), 2000);
}
setInterval(() => host.sample(), 1000);

// ── 管理界面：本机直接用；别的电脑要先用管理密码登录 ─────────

const ADMIN_PAGE = path.join(here, 'admin', 'index.html');
/** 管理密码和「远程管理开没开」存在服务器目录的 admin.json 里（只有盐和算出来的结果，没有密码原文；文件只有自己能读） */
const ADMIN_FILE = path.join(DIR, 'admin.json');
const auth = new AdminAuth(
  () => { try { return JSON.parse(readFileSync(ADMIN_FILE, 'utf8')) as AdminFile; } catch { return null; } },
  file => { try { mkdirSync(DIR, { recursive: true }); writeFileSync(ADMIN_FILE, JSON.stringify(file, null, 1) + '\n', { mode: 0o600 }); try { chmodSync(ADMIN_FILE, 0o600); } catch { /* Windows 上不管用 */ } } catch (error) { say('管理密码没存下来：' + (error instanceof Error ? error.message : String(error))); } },
);
const problemText = (problem: string): string => LANG === 'zh' ? problem
  : /至少/.test(problem) ? L('', 'The password needs at least 8 characters', 'La clave necesita al menos 8 caracteres')
  : /太长/.test(problem) ? L('', 'The password is too long (128 characters at most)', 'La clave es demasiado larga (128 caracteres como maximo)')
  : /好猜/.test(problem) ? L('', 'That password is too easy to guess, pick another one', 'Esa clave es demasiado facil de adivinar, elige otra')
  : /先设/.test(problem) ? L('', 'Set an admin password first', 'Primero define una clave de administracion')
  : L('', 'No password was entered', 'No se introdujo ninguna clave');
/** 启动时带 --adminpass：在终端里重新设管理密码（忘了密码、或者当初没设，又没有浏览器可用时） */
const RESET_PASSWORD = argv.includes('--adminpass');
// 不能在终端里输入的场合（开机自启、脚本里装）用环境变量：HOUDAO_ADMIN_PASSWORD=密码 设好管理密码（已经有密码就不动，除非带了 --adminpass），
// HOUDAO_REMOTE_ADMIN=1 顺便打开远程管理
if (process.env.HOUDAO_ADMIN_PASSWORD && (!auth.hasPassword || RESET_PASSWORD)) { const problem = auth.setPassword(process.env.HOUDAO_ADMIN_PASSWORD); say(problem ? L('环境变量里的管理密码不能用：', 'The admin password from the environment variable was rejected: ', 'La clave de administracion de la variable de entorno no es valida: ') + problemText(problem) : L('已经按环境变量设好了管理密码', 'Admin password set from the environment variable', 'Clave de administracion definida desde la variable de entorno')); }
if (process.env.HOUDAO_REMOTE_ADMIN === '1' && auth.hasPassword && !auth.remote) auth.setRemote(true);

const ADMIN_COOKIE = 'houdao_admin';
const adminCookie = (req: IncomingMessage): string | undefined => new RegExp('(?:^|;\\s*)' + ADMIN_COOKIE + '=([0-9a-f]{64})(?:;|$)').exec(String(req.headers.cookie ?? ''))?.[1];
const cookieHeader = (token: string, seconds: number): string => ADMIN_COOKIE + '=' + token + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds;
const peerIp = (req: IncomingMessage): string => String(req.socket.remoteAddress ?? '').replace(/^::ffff:/i, '') || '?';
/**
 * 这个请求是谁发的：
 *  - local  这台电脑上、从管理页面自己发出来的（和以前一样，不用密码）：对方地址是本机、Host 是 127.0.0.1 / localhost
 *           （挡「把一个域名解析到 127.0.0.1」那种绕法）、不是别的程序转发来的、带了 Origin 的必须是管理页面自己；
 *  - remote 别的电脑，已经用管理密码登录了；
 *  - guest  别的电脑，还没登录：只给登录页和登录接口；
 *  - denied 不让进：没开远程管理时的一切外来请求，或者 Origin 对不上的（别的网页想替人发请求）。
 * 经过本机上的 Nginx 之类转发来的请求，对方地址也是本机，要按「别的电脑」算、要登录。怎么认出是转发来的（2026-11-27 安全审查后加严）：
 *  - Host 不是 127.0.0.1 / localhost；
 *  - 或者带着转发程序会加的请求头（PROXY_HEADERS）；
 *  - 或者是 HTTP/1.0——Nginx 的 proxy_pass 什么都不配时就是这样：Host 写的是 127.0.0.1:端口、一个转发头都不加，只有协议版本露馅
 *    （以前只看 Host 和 X-Forwarded-For，这种配法下外面所有人都被当成本机，不用密码就是管理员）。
 * 这些都只是「尽量认出来」：一个只转发 TCP 的程序（端口映射、内网穿透），或者把上面这些都抹掉的转发，从请求上是分不出来的；
 * 这台电脑上别的程序连过来也一样分不出来。所以放到公网上、或者和别的服务放在同一台机器上时，启动时带 --no-local-admin
 * （或环境变量 HOUDAO_LOCAL_ADMIN=0）：本机也不再免密码，一律用管理密码登录。
 * 另外会改东西的请求必须带一个自定义的请求头——别的网页想跨站带上它，浏览器会先问服务器同不同意，这里不回答，就发不出来。
 */
const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-server', 'x-real-ip', 'forwarded', 'via', 'cf-connecting-ip', 'cf-ray', 'cdn-loop', 'true-client-ip', 'x-client-ip'];
const LOCAL_ADMIN = !argv.includes('--no-local-admin') && process.env.HOUDAO_LOCAL_ADMIN !== '0';
/** 这个请求是这台电脑上的浏览器自己发的（不是转发来的） */
function adminHere(req: IncomingMessage): boolean {
  const own = ['127.0.0.1:' + ADMIN_PORT, 'localhost:' + ADMIN_PORT];
  const forwarded = req.httpVersion !== '1.1' || PROXY_HEADERS.some(name => req.headers[name] !== undefined);
  return isLoopback(req.socket.remoteAddress) && own.includes(String(req.headers.host ?? '')) && !forwarded;
}
function adminWho(req: IncomingMessage): 'local' | 'remote' | 'guest' | 'denied' {
  const hostHeader = String(req.headers.host ?? ''), origin = req.headers.origin;
  const own = ['127.0.0.1:' + ADMIN_PORT, 'localhost:' + ADMIN_PORT];
  const fromHere = adminHere(req);
  if (fromHere && LOCAL_ADMIN) {
    return origin === undefined || own.some(name => origin === 'http://' + name) ? 'local' : 'denied';
  }
  // 关了「本机免密码」以后，本机（比如 SSH 转发过来的）只要设了管理密码就能登录，不用另外打开远程管理
  if (!(auth.remote || (fromHere && auth.hasPassword)) || !hostHeader) return 'denied';
  if (origin !== undefined && origin !== 'http://' + hostHeader && origin !== 'https://' + hostHeader) return 'denied';
  return auth.valid(adminCookie(req), fromHere) ? 'remote' : 'guest';
}

function adminState(since: number, local: boolean): Record<string, unknown> {
  return {
    admin: { local, hasPassword: auth.hasPassword, remote: auth.remote, asked: auth.asked, sessions: auth.sessionCount, urls: auth.remote ? lanAddresses().map(ip => 'http://' + ip + ':' + ADMIN_PORT + '/') : [] },
    started: host.started, startup: { ...host.startup, hostKey: '' }, punch: rendezvous ? { state: rendezvous.state, error: rendezvous.error, url: rendezvous.joinUrl, portal: rendezvous.portal } : null, defaultRendezvous: DEFAULT_RENDEZVOUS, version: SERVER_VERSION, platform: process.platform, update, maps: MAPS, mapInfo: MAP_INFO, joinUrls: host.started ? joinUrls() : [], uptime: host.started ? Math.floor((Date.now() - host.startedAt) / 1000) : 0,
    info: host.info(), cvars: CVARS.map(def => ({ ...def, value: host.cvars.get(def.name) })), players: host.players(),
    bots: host.room ? host.room.sim.state.actors.filter(actor => actor.active !== false && host.room!.sim.netSeats[actor.id] === 'bot').length : 0,
    score: host.room ? [host.room.sim.state.blueScore, host.room.sim.state.redScore] : [0, 0], round: host.room?.sim.state.round ?? 0,
    bans: { ids: host.banned.list(), ips: host.bannedIps.list() }, stats: host.stats(), log: host.logSince(since), dir: DIR, adminPort: ADMIN_PORT, now: Date.now(), startError, timeLeft: host.started ? host.timeLeft() : null,
  };
}

function adminRequest(req: IncomingMessage, res: ServerResponse): void {
  // 网址写得不成样子的（比如就两个斜杠）new URL 会直接出错。以前这一行在检查身份之前、外面没有人接：
  // 谁都能用一个请求把整个服务器打停（2026-11-27 安全审查实测）
  let url: URL; try { url = new URL(req.url ?? '/', 'http://127.0.0.1'); } catch { json(res, 400, { error: 'bad_request' }); return; }
  const route = url.pathname, write = req.method === 'POST', who = adminWho(req), local = who === 'local', ip = peerIp(req);
  if (who === 'denied' || (write && req.headers['x-houdao-admin'] !== '1')) { json(res, 403, { error: 'forbidden' }); return; }
  if (req.method === 'GET' && route === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.end(readFileSync(ADMIN_PAGE)); host.log(local ? '管理界面被打开了' : '管理界面被别的电脑打开了，地址 ' + ip + (who === 'guest' ? '（还没登录）' : '')); return;
  }
  // 多语言词典（英文、西班牙文；页面按浏览器语言自己决定要不要拿，见 tools/i18n/）。没登录也给：登录框也要翻译，里面没有不能看的东西
  const dictionary = /^\/i18n\/(en|es)\.js$/.exec(route);
  if (req.method === 'GET' && dictionary) {
    try {
      const body = readFileSync(path.join(here, 'admin', 'i18n', dictionary[1] + '.js'));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(body);
    } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); }
    return;
  }
  // 别的电脑还没登录：只能登录
  if (who === 'guest') {
    if (!(write && route === '/api/login')) { json(res, 401, { error: 'login_required' }); return; }
    readBody(req, 4096).then(text => {
      const result = auth.login(ip, (JSON.parse(text || '{}') as { password?: unknown } | null)?.password, adminHere(req));
      if (result.ok) { host.log('远程管理：' + ip + ' 登录了'); json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader(result.token, 12 * 3600) }); }
      else { host.log('远程管理：' + ip + ' 登录没成功（' + (result.wait ? '已经被暂时挡住' : '密码不对') + '）'); json(res, 200, { ok: false, error: result.error, wait: result.wait }); }
    }).catch(() => { if (!res.headersSent) json(res, 400, { error: 'bad_request' }); });
    return;
  }
  if (req.method === 'GET' && route === '/api/state') { json(res, 200, adminState(Number(url.searchParams.get('log')) || 0, local)); return; }
  if (req.method === 'GET' && route === '/api/file') { const text = host.readText(String(url.searchParams.get('name'))); if (text === null) json(res, 404, { error: 'not_found' }); else json(res, 200, { text }); return; }
  if (!write) { json(res, 404, { error: 'not_found' }); return; }
  readBody(req).then(async text => {
    const body = JSON.parse(text || '{}') as Record<string, unknown>;
    if (route === '/api/start') json(res, 200, await startServer(body as Partial<Startup>));
    else if (route === '/api/restart') json(res, 200, await restartServer(body as Partial<Startup>));
    else if (route === '/api/command') json(res, 200, { out: host.command(String(body.line ?? '')) });
    else if (route === '/api/cvar') { const name = String(body.name ?? ''); json(res, 200, host.cvars.has(name) ? host.cvars.set(name, String(body.value ?? '')) : { ok: false, error: '没有这个参数' }); }
    else if (route === '/api/file') json(res, 200, { ok: host.writeText(String(body.name ?? ''), String(body.text ?? '')) });
    // 联网自检：会往外查一次公网地址、看出门的前三跳（见 netdiag.ts），所以只在点按钮时做
    else if (route === '/api/netcheck') { host.log('做了一次联网自检（向外查询了本机的公网地址）'); json(res, 200, await diagnose(host.startup)); }
    // ── 管理密码、远程管理 ──
    else if (route === '/api/login') json(res, 200, { ok: true });                       // 已经登录着（或者就在本机）
    else if (route === '/api/logout') { auth.logout(adminCookie(req)); if (!local) host.log('远程管理：' + ip + ' 退出了'); json(res, 200, { ok: true }, { 'Set-Cookie': cookieHeader('', 0) }); }
    else if (route === '/api/admin/asked') { auth.markAsked(); json(res, 200, { ok: true }); }
    else if (route === '/api/admin/password') {
      // 在本机改不用报旧密码（坐在这台电脑前的人本来就什么都能改）；从别的电脑改要报对旧密码
      if (!local && !auth.check(body.current)) { host.log('远程管理：' + ip + ' 想改管理密码，旧密码不对'); json(res, 200, { ok: false, error: '现在的密码不对' }); return; }
      if (body.password === '' && local) { auth.clearPassword(); host.log('管理密码去掉了，远程管理已关闭'); json(res, 200, { ok: true }); bindAdmin(); return; }
      const had = auth.hasPassword, problem = auth.setPassword(body.password);
      if (problem) { json(res, 200, { ok: false, error: problem }); return; }
      host.log((had ? '管理密码改了' : '管理密码设好了') + (local ? '' : '（远程，地址 ' + ip + '）') + '。已经登录的都要重新登录');
      // 改密码的人自己不用再登一次
      json(res, 200, { ok: true }, local ? {} : { 'Set-Cookie': cookieHeader(auth.issue(), 12 * 3600) });
    }
    else if (route === '/api/admin/remote') {
      const on = body.on === true;
      // 打开只能在本机做（能从别的电脑发这个请求，说明已经开着了）
      if (on && !local) { json(res, 200, { ok: false, error: '打开远程管理要在服务器这台电脑上操作' }); return; }
      const problem = auth.setRemote(on);
      if (problem) { json(res, 200, { ok: false, error: problem }); return; }
      host.log(on ? '远程管理打开了：别的电脑用管理密码登录后可以管理这台服务器（端口 ' + ADMIN_PORT + '）' : '远程管理关闭了' + (local ? '' : '（远程，地址 ' + ip + '）'));
      json(res, 200, { ok: true });
      setTimeout(bindAdmin, 150);                                                        // 等这个回答发出去再换监听的地址
    }
    else json(res, 404, { error: 'not_found' });
  }).catch(() => { if (!res.headersSent) json(res, 400, { error: 'bad_request' }); });
}
const adminServer = createServer(guarded(adminRequest));
/** 管理界面现在听在哪个地址上：没开远程管理只听本机（别的电脑连都连不上），开了才听所有地址 */
let adminBound = '';
function bindAdmin(): void {
  const want = auth.remote ? '0.0.0.0' : '127.0.0.1';
  if (want === adminBound || !adminBound) return;
  adminBound = want;
  adminServer.close(() => {
    adminServer.once('error', (error: NodeJS.ErrnoException) => { say(L('管理界面换监听地址没成功：', 'Could not rebind the admin page: ', 'No se pudo cambiar la direccion del panel: ') + error.message); adminBound = ''; });
    adminServer.listen(ADMIN_PORT, want, () => { host.log('管理界面现在' + (want === '0.0.0.0' ? '对别的电脑开放（要登录）' : '只有本机能打开')); });
  });
  adminServer.closeAllConnections();
}
/**
 * 在启动服务器的这个终端（Windows 上就是黑窗口）里设管理密码——服务器上没有浏览器也能设。
 *  - 第一次启动时问一次：要不要设密码、要不要打开远程管理。直接回车就是不设，以后不再问；
 *  - 启动时带 --adminpass：不管以前设没设过，重新设一遍（忘了密码时用）。
 * 输入的密码不显示在屏幕上。不是在终端里启动的（开机自启、被别的程序拉起来的）不问，那种场合用环境变量。
 * 另外 --remote-admin / --no-remote-admin 直接开、关远程管理（开要先有密码）。
 */
async function terminalPassword(): Promise<void> {
  const tty = !!process.stdin.isTTY && !!process.stdout.isTTY, byEnv = !!process.env.HOUDAO_ADMIN_PASSWORD;
  if (RESET_PASSWORD && !tty && !byEnv) say(L('--adminpass 要在终端里运行（要输入密码）。不能输入的场合用环境变量：HOUDAO_ADMIN_PASSWORD=密码，再带上 --adminpass', '--adminpass needs a terminal (you have to type the password). Where typing is not possible, set HOUDAO_ADMIN_PASSWORD=<password> together with --adminpass', '--adminpass necesita una terminal (hay que escribir la clave). Si no se puede escribir, usa HOUDAO_ADMIN_PASSWORD=<clave> junto con --adminpass'));
  const wanted = RESET_PASSWORD ? !byEnv : !auth.asked && !process.env.HOUDAO_NO_PROMPT;
  if (wanted && tty) {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const ask = (question: string, hidden = false): Promise<string> => new Promise(resolve => {
      const raw = rl as unknown as { _writeToOutput: (text: string) => void }, write = raw._writeToOutput;
      rl.question(question, answer => { raw._writeToOutput = write; if (hidden) process.stdout.write('\n'); resolve(answer); });
      if (hidden) raw._writeToOutput = () => { /* 输密码时不回显 */ };
    });
    try {
      say('\n' + (RESET_PASSWORD ? L('重新设管理密码。', 'Set the admin password again.', 'Vuelve a definir la clave de administracion.') : L('第一次启动：要不要给管理界面设一个密码？', 'First start: do you want to set a password for the admin page?', 'Primer arranque: quieres poner una clave al panel de administracion?')));
      say(L('设了密码并打开「远程管理」以后，别的电脑也能用浏览器管理这台服务器（要先输这个密码）；不设的话只能在这台电脑上管理。',
        'With a password and "remote admin" switched on, other computers can manage this server from a browser (after typing the password). Without one, only this computer can.',
        'Con una clave y la "administracion remota" activada, otros equipos pueden administrar este servidor desde un navegador (tras escribir la clave). Sin clave, solo este equipo.'));
      say(L('输入的时候屏幕上不显示。以后想改：启动时加 --adminpass，或者在管理界面的「设置 → 远程管理」里改。',
        'What you type is not shown. To change it later: start with --adminpass, or use Settings > Remote admin in the admin page.',
        'Lo que escribes no se muestra. Para cambiarla despues: arranca con --adminpass, o usa Ajustes > Administracion remota en el panel.') + '\n');
      let done = false;
      for (let attempt = 0; attempt < 3 && !done; attempt++) {
        const first = await ask(L('管理密码（至少 8 位；直接回车 = ', 'Admin password (8 characters or more; just Enter = ', 'Clave de administracion (8 caracteres o mas; solo Intro = ') + (RESET_PASSWORD ? L('不改', 'keep the current one', 'no cambiarla') : L('不设', 'no password', 'sin clave')) + L('）：', '): ', '): '), true);
        if (!first) { auth.markAsked(); say(RESET_PASSWORD ? L('没有改。', 'Not changed.', 'No se cambio.') : L('没有设密码：只能在这台电脑上管理。', 'No password set: the server can only be managed from this computer.', 'Sin clave: el servidor solo se puede administrar desde este equipo.')); done = true; break; }
        if (first !== await ask(L('再输一遍：', 'Type it again: ', 'Escribela otra vez: '), true)) { say(L('两次输的不一样，再来一次。', 'The two entries are different, try again.', 'Las dos no coinciden, intentalo de nuevo.')); continue; }
        const problem = auth.setPassword(first);
        if (problem) { say(problemText(problem) + L('。再来一次。', '. Try again.', '. Intentalo de nuevo.')); continue; }
        say(L('管理密码设好了。', 'Admin password set.', 'Clave de administracion definida.')); host.log('管理密码在终端里' + (RESET_PASSWORD ? '重新设了' : '设好了')); done = true;
        if (!auth.remote && !argv.includes('--no-remote-admin')) {
          if (/^[ys]/i.test((await ask(L('现在就打开远程管理吗？[y/N] ', 'Switch on remote admin now? [y/N] ', 'Activar ahora la administracion remota? [s/N] '))).trim())) { auth.setRemote(true); say(L('远程管理已打开：在别的电脑上打开 http://这台服务器的地址:', 'Remote admin is on: from another computer open http://<this server address>:', 'Administracion remota activada: desde otro equipo abre http://<direccion de este servidor>:') + ADMIN_PORT + L('/ ，用刚才的密码登录。记得在防火墙里放行这个端口。', '/ and sign in with that password. Remember to allow this port in the firewall.', '/ e inicia sesion con esa clave. Recuerda permitir este puerto en el cortafuegos.')); }
          else say(L('远程管理先不开。要开的时候：启动时加 --remote-admin，或者在管理界面的「设置」里点一下。', 'Remote admin stays off. To switch it on later: start with --remote-admin, or use Settings in the admin page.', 'La administracion remota queda desactivada. Para activarla despues: arranca con --remote-admin, o usa Ajustes en el panel.'));
        }
      }
      if (!done) { auth.markAsked(); say(L('先不设密码了。以后启动时加 --adminpass 再设。', 'No password set for now. Start with --adminpass to set one later.', 'Por ahora sin clave. Arranca con --adminpass para definirla despues.')); }
      say('');
    } finally { rl.close(); }
  }
  if (argv.includes('--remote-admin')) { const problem = auth.setRemote(true); say(problem ? L('没能打开远程管理：', 'Could not switch on remote admin: ', 'No se pudo activar la administracion remota: ') + problemText(problem) + L('（启动时加 --adminpass 设密码）', ' (start with --adminpass to set a password)', ' (arranca con --adminpass para definir una clave)') : L('远程管理：开', 'Remote admin: on', 'Administracion remota: activada')); }
  if (argv.includes('--no-remote-admin')) { auth.setRemote(false); say(L('远程管理：关', 'Remote admin: off', 'Administracion remota: desactivada')); }
}
/** 用这台电脑的默认浏览器打开管理界面 */
function openAdmin(): void {
  const url = 'http://127.0.0.1:' + ADMIN_PORT + '/';
  const command = process.platform === 'win32' ? 'start "" "' + url + '"' : process.platform === 'darwin' ? 'open "' + url + '"' : 'xdg-open "' + url + '"';
  exec(command, error => { if (error) say(L('没能自动打开浏览器，请手动打开 ', 'Could not open the browser, open this address yourself: ', 'No se pudo abrir el navegador, abre esta direccion: ') + url); });
}
adminServer.once('error', (error: NodeJS.ErrnoException) => {
  // 端口已经被占：多半是服务器已经开着、又双击了一次。把已经在跑的那个管理界面打开，这一个退出（退出码 2，bat 看到它就不报错）
  if (error.code === 'EADDRINUSE') { say(L('管理界面的端口 ', 'The admin port ', 'El puerto del panel ') + ADMIN_PORT + L(' 已经被占用：服务器多半已经开着了。', ' is already in use: the server is probably running already.', ' ya esta en uso: probablemente el servidor ya esta en marcha.')); if (OPEN_BROWSER) openAdmin(); setTimeout(() => process.exit(2), 600); return; }
  say(L('管理界面起不来：', 'The admin page could not start: ', 'El panel no pudo arrancar: ') + error.message);
  process.exit(1);
});
await terminalPassword();
if (!LOCAL_ADMIN) say(auth.hasPassword
  ? L('本机免密码已关闭（--no-local-admin）：在这台电脑上打开管理界面也要输管理密码。', 'Password-free local admin is off (--no-local-admin): the admin page asks for the admin password on this computer too.', 'La administracion local sin clave esta desactivada (--no-local-admin): el panel pide la clave tambien en este equipo.')
  : L('注意：关了本机免密码（--no-local-admin），但还没有设管理密码，管理界面现在谁都进不去。启动时加 --adminpass 设一个。', 'Warning: password-free local admin is off (--no-local-admin) but no admin password is set, so nobody can open the admin page. Start with --adminpass to set one.', 'Atencion: la administracion local sin clave esta desactivada (--no-local-admin) pero no hay clave, asi que nadie puede abrir el panel. Arranca con --adminpass para definir una.'));
adminBound = auth.remote ? '0.0.0.0' : '127.0.0.1';
adminServer.listen(ADMIN_PORT, adminBound, () => {
  say(L('管理界面：', 'Admin page: ', 'Panel de administracion: ') + 'http://127.0.0.1:' + ADMIN_PORT + '/   (' + L('服务器目录 ', 'server folder ', 'carpeta del servidor ') + DIR + ')' + (auth.remote ? '   ' + L('远程管理开着（要密码）', 'remote admin ON (password required)', 'administracion remota ACTIVADA (con clave)') : ''));
  host.log('管理界面：http://127.0.0.1:' + ADMIN_PORT + '/');
  // 开不起来（端口被占）也不退出：原因留在管理界面上，在那里换个端口再开
  const ready = AUTO_START ? startServer(arg('port') ? { port: Number(arg('port')) } : {}).then(result => { if (!result.ok) say(L('启动失败：', 'The server could not start: ', 'El servidor no pudo arrancar: ') + result.error + L('（在管理界面里改设置后再开）', ' (change the settings in the admin page and start again)', ' (cambia los ajustes en el panel y arranca de nuevo)')); }) : Promise.resolve();
  if (OPEN_BROWSER) void ready.then(openAdmin);
});

const shutdown = (): void => { playerServer?.close(); adminServer.close(); setTimeout(() => process.exit(0), 300); };
host.onQuit = shutdown;
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
