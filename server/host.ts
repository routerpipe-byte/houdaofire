/**
 * 专用服务器的核心：一个进程一个服（和 hlds 一样），持有参数表、封禁名单、唯一的一个房间、控制台指令和运行统计。
 * 这里不碰 HTTP 和 WebRTC——那些在 dedicated.ts，通过 Link 把连接交进来——所以测试可以直接用假的连接来试。
 *
 * 和「开发用的多房间服务器」（index.ts）的区别：那个靠网址参数开房间、第一个进来的人决定模式和机器人；
 * 这里模式、机器人、规则全由服务器的参数（server.cfg / 管理界面）决定，玩家只管进。
 */
import { randomBytes } from 'node:crypto';
import { SERVER_VERSION } from './version.js';
import { Room, type Peer } from './room.js';
import { asText, ROOM_SLOTS, type ClientMsg, type InputMsg, type NetMode, type OfferRefusal, type OfferRequest, type ServerMsg, type SnapshotMsg } from './protocol.js';
import { Cvars, CVARS, defaultCfg, mergeCfg, tokenize } from './cvars.js';
import { BanList, cleanIp, cleanUid } from './bans.js';
import { setRules, RULES } from '../src/game/rules';
import type { MapId } from '../src/game/map';

/** 一条已经通了的连接（dedicated.ts 里是 WebRTC，测试里是假的） */
export interface Link {
  sendEvents(text: string): void;
  sendState(data: string | Uint8Array): void;
  close(): void;
}
/** 服务器目录里的文件（server.cfg、banned.cfg、listip.cfg、motd.txt、mapcycle.txt、日志） */
export interface FileStore {
  read(name: string): string | null;
  write(name: string, text: string): void;
  append(name: string, text: string): void;
}
/** 启动框里填的东西（照 hlds 的 Start Dedicated Server 对话框） */
export interface Startup {
  hostname: string;
  map: string;
  /** lan：只在局域网；internet：公网（这台电脑外面连得进来，要填公网 IP）；punch：公网，但这台电脑在运营商内网后面，靠牵线服务加打洞（见 rendezvous.ts） */
  network: 'lan' | 'internet' | 'punch';
  publicIp: string;
  /** 牵线服务的地址（cloudflare/ 里那个 Worker 上线以后的网址），network 是 punch 时用 */
  rendezvous: string;
  /** 这台服务器在牵线服务上的代码（玩家的网址里带着它）和钥匙（证明「这个代码是我的」）。第一次用打洞时自动生成 */
  serverCode: string;
  hostKey: string;
  maxplayers: number;
  /** 玩家打开游戏用的网页端口（TCP） */
  port: number;
  /** 对局数据走的 UDP 端口范围，如 27015-27045 */
  udpPorts: string;
  rconPassword: string;
}
export const DEFAULT_STARTUP: Startup = { hostname: '猴岛行动服务器', map: 'fy_cloister', network: 'lan', publicIp: '', maxplayers: 10, port: 80, udpPorts: '27015-27045', rconPassword: '', rendezvous: '', serverCode: '', hostKey: '' };
/**
 * 联机能用的地图：指令和配置文件里用的名字（照原版的起名习惯）→ 游戏里的地图。第一张是默认的（配置里的地图名不认识时用它）。
 * modes：这张图能打哪些模式。爆破要有包点，雪地竞技场没有，只能打团队死斗。
 */
export const MAP_INFO: Record<string, { id: MapId; label: string; modes: NetMode[] }> = {
  // 原创地图（tools/maps/cloister.py 生成）。fy_ 是原版给「没有任务、见面就打」的小图起名的习惯
  fy_cloister: { id: 'cloister', label: '回廊', modes: ['deathmatch'] },
  de_desert: { id: 'desert', label: '沙漠旧城', modes: ['deathmatch', 'demolition'] },
  fy_snow: { id: 'snow', label: '雪地竞技场', modes: ['deathmatch'] },
};
export const MAPS = Object.keys(MAP_INFO);
/** 牵线服务的地址：只收 http / https，去掉末尾的斜杠和后面多写的路径 */
export function cleanUrl(value: unknown): string { try { const url = new URL(String(value ?? '').trim()); return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : ''; } catch { return ''; } }
/** 服务器代码：小写字母和数字，去掉容易看混的 0 o 1 l i */
function randomCode(length: number): string { const letters = 'abcdefghjkmnpqrstuvwxyz23456789', bytes = randomBytes(length); let out = ''; for (let i = 0; i < length; i++) out += letters[bytes[i] % letters.length]; return out; }

export interface PlayerRow { userid: number; name: string; uid: string; ip: string; team: 'CT' | 'T'; frags: number; deaths: number; seconds: number; ping: number | null; alive: boolean; /** 客户端自己报的帧率，没报过是 null */ fps: number | null }
export interface StatSample { t: number; cpu: number; inKb: number; outKb: number; fps: number; players: number }
export interface LogLine { seq: number; time: number; text: string }

/**
 * 限速用的令牌桶：最多攒 burst 个，每秒补 rate 个。take 返回这一次放不放行。
 * 玩家发来的每一种消息都过一个桶（2026-11-27 安全审查：以前不限，一个人半秒能发两万条聊天，每条写一次日志）。
 */
export class Bucket {
  private tokens: number; private at = 0;
  constructor(private readonly burst: number, private readonly rate: number) { this.tokens = burst; }
  take(now = Date.now()): boolean {
    if (this.at) this.tokens = Math.min(this.burst, this.tokens + Math.max(0, now - this.at) / 1000 * this.rate);
    this.at = now;
    if (this.tokens < 1) return false;
    this.tokens--; return true;
  }
}
interface Conn {
  id: string; link: Link; userid: number; ip: string;
  /** 各种消息的限速：all 是可靠通道上所有消息加起来，state 是操作包，其余是会广播给所有人、会记日志的那几种 */
  limits: { all: Bucket; state: Bucket; chat: Bucket; radio: Bucket; name: Bucket; team: Bucket };
  /** 因为太快被丢掉的消息数；丢得太多就踢 */
  dropped: number;
  /** 上一次提醒他「说话太快」是什么时候 */
  warnedAt: number;
}
/** 一条消息最长这么多个字（正常的聊天、买东西都只有几十个字；操作包几百个字） */
const MAX_EVENT_CHARS = 4096, MAX_STATE_CHARS = 16384;
/** 被限速丢掉这么多条消息的连接直接踢：正常的客户端一条都不会被丢 */
const FLOOD_KICK = 400;
/** 同一个地址最多同时进这么多个人（本机不算）。一家人、宿舍几个人一起玩够用；挡的是一个人把位置全占了 */
export const MAX_PER_IP = 4;
const isLocalIp = (ip: string): boolean => ip === '127.0.0.1' || ip === '::1';
/** rcon 密码连着输错这么多次，这个地址就要等一阵子（原版的 sv_rcon_maxfailures / sv_rcon_banpenalty 的意思） */
const RCON_MAX_FAILURES = 5, RCON_LOCK_MS = 10 * 60 * 1000;
/** mp_autokick：活着却这么久没有任何操作算挂机；一场里杀了这么多队友也踢 */
const IDLE_KICK_MS = 3 * 60 * 1000, TEAMKILL_KICK = 3;
const VERSION = 'houdao-ds ' + SERVER_VERSION + ' (web / WebRTC)';
/** 同一个 IP 一分钟里最多发起这么多次进服请求（正常重连几秒一次，够用；挡的是拿脚本刷的） */
const OFFERS_PER_MINUTE = 30;
const LOG_KEEP = 800;
/** 日志限速：最多连着记这么多行，之后每秒这么多行，再多的不记（只数个数）。挡的是有人刷请求把磁盘写满；一行也有长度上限 */
const LOG_BURST = 300, LOG_PER_SECOND = 20, LOG_LINE_CHARS = 1000;
const STAT_KEEP = 300;

const pad = (value: number): string => String(value).padStart(2, '0');
const clock = (seconds: number): string => (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(Math.floor(seconds) % 60);

export class Host {
  readonly cvars = new Cvars();
  readonly banned = new BanList('banid');
  readonly bannedIps = new BanList('addip');
  room: Room | null = null;
  startup: Startup = { ...DEFAULT_STARTUP };
  started = false;
  startedAt = 0;
  /** 这张地图的数据装好了没有（dedicated.ts 设；测试里不设，都算好了）。没装好的图换不过去 */
  mapReady: (id: MapId) => boolean = () => true;
  /** 调用方（dedicated.ts）要做的事：退出进程 */
  onQuit: () => void = () => {};
  private conns = new Map<string, Conn>();
  private nextUserid = 1;
  private logLines: LogLine[] = [];
  private logSeq = 0;
  private booting = false;
  private offers = new Map<string, number[]>();
  private samples: StatSample[] = [];
  private counters = { in: 0, out: 0, ticks: 0, cpu: process.cpuUsage(), at: Date.now() };

  /** options.setMap：开房间前把游戏逻辑切到这张地图（dedicated.ts 传进来；测试里不传，用游戏默认的那张） */
  constructor(private readonly files: FileStore, private readonly options: { seed?: number; setMap?: (id: MapId) => void } = {}) {
    // 第一次运行：把几个配置文件写出来，Owner 看得见、改得了
    if (files.read('server.cfg') === null) files.write('server.cfg', defaultCfg());
    if (files.read('motd.txt') === null) files.write('motd.txt', '欢迎来到猴岛行动服务器。\n');
    if (files.read('mapcycle.txt') === null) files.write('mapcycle.txt', 'fy_cloister\n');
    if (files.read('banned.cfg') === null) files.write('banned.cfg', '');
    if (files.read('listip.cfg') === null) files.write('listip.cfg', '');
    try { const saved = JSON.parse(files.read('startup.json') ?? 'null') as Partial<Startup> | null; if (saved) this.startup = { ...DEFAULT_STARTUP, ...saved }; } catch { /* 文件坏了就用默认的 */ }
    this.cvars.onChange = (name, value) => this.changed(name, value);
    this.booting = true;
    this.execFile('server.cfg', true);
    this.banned.loadCfg(files.read('banned.cfg') ?? '');
    this.bannedIps.loadCfg(files.read('listip.cfg') ?? '');
    this.booting = false;
    // 启动框的默认值跟着 server.cfg 走
    this.startup.hostname = this.cvars.get('hostname');
    this.startup.maxplayers = this.cvars.num('maxplayers');
    this.startup.network = this.cvars.bool('sv_lan') ? 'lan' : this.startup.network === 'punch' ? 'punch' : 'internet';
    this.startup.rconPassword = this.cvars.get('rcon_password');
  }

  // ── 启动 ─────────────────────────────────────────────

  /** 按启动框里填的开服。端口由调用方去监听，这里只管游戏这一半。 */
  start(input: Partial<Startup> = {}): Startup {
    const s: Startup = { ...this.startup, ...input };
    s.map = MAPS.includes(String(s.map)) ? String(s.map) : MAPS[0];
    s.network = s.network === 'internet' || s.network === 'punch' ? s.network : 'lan';
    s.publicIp = cleanIp(s.publicIp);
    s.rendezvous = cleanUrl(s.rendezvous);
    if (!/^[a-z0-9]{6,20}$/.test(String(s.serverCode ?? ''))) s.serverCode = randomCode(8);
    if (String(s.hostKey ?? '').length < 16) s.hostKey = randomBytes(24).toString('hex');
    s.port = Math.max(1, Math.min(65535, Math.floor(Number(s.port) || DEFAULT_STARTUP.port)));
    s.udpPorts = /^\d{2,5}-\d{2,5}$/.test(String(s.udpPorts)) ? String(s.udpPorts) : DEFAULT_STARTUP.udpPorts;
    this.cvars.set('hostname', String(s.hostname || DEFAULT_STARTUP.hostname));
    this.cvars.set('maxplayers', String(s.maxplayers));
    this.cvars.set('sv_lan', s.network === 'lan' ? '1' : '0');
    this.cvars.set('rcon_password', String(s.rconPassword ?? ''));
    s.hostname = this.cvars.get('hostname'); s.maxplayers = this.cvars.num('maxplayers'); s.rconPassword = this.cvars.get('rcon_password');
    this.startup = s;
    this.files.write('startup.json', JSON.stringify(s, null, 2) + '\n');
    this.applyRules();
    this.openRoom();
    this.started = true; this.startedAt = Date.now();
    this.log('服务器已启动：' + s.hostname + ' · 地图 ' + s.map + ' · ' + this.modeName() + ' · 最多 ' + s.maxplayers + ' 人 · ' + (s.network === 'lan' ? '局域网' : s.network === 'punch' ? '互联网（打洞）' : '互联网'));
    if (s.network === 'punch' && !s.rendezvous) this.log('注意：选了打洞但没有填牵线服务的地址，外面的玩家进不来（局域网不受影响）');
    if (s.network === 'internet' && !s.publicIp) this.log('注意：选了互联网但没有填公网 IP，公网的玩家可能连不上（云服务器的公网 IP 通常不在网卡上，要写明）');
    return s;
  }

  private modeName(): string { return this.mode() === 'demolition' ? '爆破' : '团队死斗'; }
  /** 这一局实际打的模式：设的是爆破、但这张图没有包点时，退回团队死斗 */
  private mode(): NetMode { const wanted: NetMode = this.cvars.get('sv_gamemode') === 'demolition' ? 'demolition' : 'deathmatch'; return this.mapInfo().modes.includes(wanted) ? wanted : 'deathmatch'; }
  private mapInfo(): { id: MapId; label: string; modes: NetMode[] } { return MAP_INFO[this.startup.map] ?? MAP_INFO[MAPS[0]]; }
  /** bot_quota 是「真人加机器人一共凑够多少人」，房间要的是每队几个 */
  private botsPerTeam(): number { return Math.ceil(Math.max(0, Math.min(ROOM_SLOTS, this.cvars.num('bot_quota'))) / 2); }

  private applyRules(): void {
    setRules({ roundSeconds: this.cvars.num('mp_roundtime') * 60, buySeconds: Math.round(this.cvars.num('mp_buytime') * 60), startMoney: this.cvars.num('mp_startmoney'), c4Seconds: this.cvars.num('mp_c4timer'), winLimit: this.cvars.num('mp_winlimit'),
      freezeSeconds: this.cvars.num('mp_freezetime'), friendlyFire: this.cvars.num('mp_friendlyfire'), maxRounds: this.cvars.num('mp_maxrounds'), tkPunish: this.cvars.num('mp_tkpunish'), botSkill: this.cvars.num('bot_difficulty'),
      footsteps: this.cvars.num('mp_footsteps'), forceCamera: this.cvars.num('mp_forcecamera'), fadeToBlack: this.cvars.num('mp_fadetoblack') });
  }

  private openRoom(): void {
    // 保存的那张图现在用不了（文件被删了之类）：退回第一张，不让服务器起不来
    if (!this.mapReady(this.mapInfo().id)) { const fallback = MAPS.find(name => this.mapReady(MAP_INFO[name].id)) ?? MAPS[0]; this.log('地图 ' + this.startup.map + ' 的文件不全，改用 ' + fallback); this.startup.map = fallback; }
    this.options.setMap?.(this.mapInfo().id);
    this.mapStartedAt = Date.now(); this.timeUp = false;
    this.room = new Room('server', {
      send: (peerId, msg) => this.sendEvents(peerId, msg),
      sendState: (peerId, msg, bytes) => this.sendState(peerId, msg, bytes),
      replaced: peerId => { const old = this.conns.get(peerId); if (!old) return; this.conns.delete(peerId); this.refuseLink(old.link, 'replaced', '这个身份在别的窗口进了服务器'); },
    }, () => {}, { persistent: true, mode: this.mode(), bots: this.botsPerTeam(), seed: this.options.seed, hostname: this.cvars.get('hostname'), motd: (this.files.read('motd.txt') ?? '').slice(0, 2000) });
    this.syncRoom();
  }
  private syncRoom(): void {
    const room = this.room; if (!room) return;
    room.settings.maxPlayers = Math.max(1, Math.min(ROOM_SLOTS, this.cvars.num('maxplayers')));
    room.settings.flashlight = this.cvars.bool('mp_flashlight');
    room.settings.spraySeconds = this.cvars.num('decalfrequency');
    room.hostname = this.cvars.get('hostname');
  }

  /** 换地图 / 换模式：和原版换地图一样，所有人断开再自己连回来（客户端会自动重连），进的是新的一局 */
  private reopen(reason: string): void {
    if (!this.started) return;
    for (const conn of [...this.conns.values()]) this.refuseLink(conn.link, 'changelevel', reason);
    this.conns.clear();
    this.openRoom();
    this.log(reason);
  }

  /** 停服但不退出程序（改了端口这类设置要重开时用）：在线的人断开，房间关掉，管理界面照常能用。客户端收到的是「换地图」，会自己重连。 */
  stop(reason = '服务器正在重启'): void {
    if (!this.started) return;
    for (const conn of [...this.conns.values()]) this.refuseLink(conn.link, 'changelevel', reason);
    this.conns.clear(); this.room = null; this.started = false;
    this.log(reason);
  }

  private changed(name: string, value: string): void {
    if (!this.booting) {
      this.files.write('server.cfg', mergeCfg(this.files.read('server.cfg') ?? defaultCfg(), this.cvars.all()));
      this.log('"' + name + '" 改为 "' + (this.cvars.def(name)?.kind === 'password' && value ? '***' : value) + '"');
    }
    // 这几项同时也是「启动设置」：跟着改，下次开服（重启、下次双击）才不会被旧值盖回去
    if (name === 'hostname') this.startup.hostname = this.cvars.get('hostname');
    if (name === 'maxplayers') this.startup.maxplayers = this.cvars.num('maxplayers');
    if (name === 'rcon_password') this.startup.rconPassword = this.cvars.get('rcon_password');
    if (name === 'sv_lan') this.startup.network = this.cvars.bool('sv_lan') ? 'lan' : this.startup.network === 'punch' ? 'punch' : 'internet';
    if (!this.started) return;
    if (name === 'sv_gamemode') { this.reopen('模式换成了' + this.modeName() + '，重新开局'); return; }
    if (name === 'bot_quota') this.room?.setBots(this.botsPerTeam());
    if (['mp_roundtime', 'mp_buytime', 'mp_startmoney', 'mp_c4timer', 'mp_winlimit', 'mp_freezetime', 'mp_friendlyfire', 'mp_maxrounds', 'mp_tkpunish', 'bot_difficulty', 'mp_footsteps', 'mp_forcecamera', 'mp_fadetoblack'].includes(name)) { this.applyRules(); this.room?.sendRules(); }
    if (name === 'mp_timelimit') this.mapStartedAt = Date.now();
    this.syncRoom();
  }

  // ── 进服 ─────────────────────────────────────────────

  /**
   * 进服请求先过这一关（还没建连接）。返回 null 是放行；否则是拒绝的理由和 HTTP 状态码。
   * 顺序：服务器没开 → 请求太频繁 → IP 被封 → 身份被封 → 密码不对。
   */
  refuse(request: Pick<OfferRequest, 'uid' | 'password'>, rawIp: string, now = Date.now()): (OfferRefusal & { status: number }) | null {
    if (!this.started || !this.room) return { status: 503, error: 'not_started', message: '服务器还没有启动' };
    const ip = cleanIp(rawIp), recent = (this.offers.get(ip) ?? []).filter(at => now - at < 60000);
    recent.push(now); this.offers.set(ip, recent);
    if (this.offers.size > 2000) for (const [key, times] of this.offers) if (!times.some(at => now - at < 60000)) this.offers.delete(key);
    if (recent.length > OFFERS_PER_MINUTE) return { status: 429, error: 'busy', message: '请求太频繁，过一会儿再试' };
    if (this.bannedIps.has(ip, now)) return { status: 403, error: 'banned', message: '你已被这个服务器封禁' };
    const uid = cleanUid(request.uid);
    if (uid && this.banned.has(uid, now)) return { status: 403, error: 'banned', message: '你已被这个服务器封禁' };
    const password = this.cvars.get('sv_password');
    if (password && asText(request.password) !== password) return { status: 403, error: 'bad_password', message: request.password ? '服务器密码不对' : '这个服务器需要密码' };
    return null;
  }

  /** 连接通了：进房间。进不去（满员）返回 false，连接由这里关掉。 */
  attach(id: string, link: Link, request: Pick<OfferRequest, 'name' | 'token' | 'uid' | 'wire'>, rawIp: string): boolean {
    const room = this.room; if (!room) { this.refuseLink(link, 'not_started', '服务器还没有启动'); return false; }
    const ip = cleanIp(rawIp), uid = cleanUid(request.uid);
    const token = asText(request.token).replace(/[^\w-]/g, '').slice(0, 64);
    // 同一个地址进来的人数有上限（本机不限；同一个身份重连、顶替自己旧的那条连接不算多一个）
    if (ip && !isLocalIp(ip)) {
      let same = 0;
      for (const other of this.conns.values()) if (other.ip === ip && !(token && room.peers.get(other.id)?.token === token)) same++;
      if (same >= MAX_PER_IP) { this.log('同一个地址 ' + ip + ' 已经进了 ' + same + ' 个人，新来的没让进'); this.refuseLink(link, 'kicked', '同一个地址最多同时进 ' + MAX_PER_IP + ' 个人'); return false; }   // 用 kicked：客户端收到它就不再自动重连
    }
    const conn: Conn = { id, link, userid: this.nextUserid++, ip, dropped: 0, warnedAt: 0,
      limits: { all: new Bucket(60, 30), state: new Bucket(600, 300), chat: new Bucket(5, 1), radio: new Bucket(5, 1), name: new Bucket(3, .1), team: new Bucket(4, .25) } };
    this.conns.set(id, conn);
    const peer = room.join(id, asText(request.name), token, { uid, ip, wire: typeof request.wire === 'number' ? request.wire : undefined });
    if (!peer) { this.conns.delete(id); this.refuseLink(link, 'server_full', '服务器满了（' + room.settings.maxPlayers + ' 人）'); return false; }
    this.log('"' + peer.name + '<' + conn.userid + '><' + (uid || '-') + '>" 进入了服务器，地址 ' + (ip || '?'));
    return true;
  }

  /** 连接断了或者人走了 */
  detach(id: string): void {
    const conn = this.conns.get(id); if (!conn) return;
    const peer = this.room?.peers.get(id);
    this.conns.delete(id);
    this.room?.disconnect(id);
    if (peer) this.log('"' + peer.name + '<' + conn.userid + '>" 离开了服务器');
  }

  receiveState(id: string, text: string): void {
    const conn = this.conns.get(id); if (!conn) return;
    this.counters.in += Math.min(text.length, MAX_STATE_CHARS);
    if (text.length > MAX_STATE_CHARS || !conn.limits.state.take()) { this.flooded(conn); return; }
    try { const msg = JSON.parse(text) as InputMsg | null; if (msg && typeof msg === 'object' && msg.t === 'in') this.room?.receiveInput(id, msg); } catch { /* 坏包直接丢 */ }
  }
  /**
   * 玩家在可靠通道上发来的一条消息。发来的东西一个字都不能信：不是 JSON、是 JSON 但不是一个对象（比如就一个 null）、
   * 字段的类型不对，都要能扛住——这里出一个没接住的错，整个服务器进程就退出了（2026-11-27 安全审查实测过：发一个 null 就能打停）。
   */
  receiveEvent(id: string, text: string): void {
    const conn = this.conns.get(id); if (!conn || !this.room) return;
    this.counters.in += Math.min(text.length, MAX_EVENT_CHARS);
    if (text.length > MAX_EVENT_CHARS || !conn.limits.all.take()) { this.flooded(conn); return; }
    let msg: ClientMsg | null; try { msg = JSON.parse(text) as ClientMsg | null; } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    try { this.handleEvent(conn, msg); }
    catch (error) { this.fault('处理玩家 <' + conn.userid + '> 发来的消息（' + asText((msg as { t?: unknown }).t).slice(0, 20) + '）', error); }
  }
  /** 一条消息因为太快（或者太长）被丢了。丢得多了说明对面不是正常的客户端，踢掉 */
  private flooded(conn: Conn): void {
    if (++conn.dropped !== FLOOD_KICK) return;
    const peer = this.room?.peers.get(conn.id);
    this.log('"' + (peer?.name ?? '?') + '<' + conn.userid + '>" 发消息太快（地址 ' + (conn.ip || '?') + '），已踢出');
    this.conns.delete(conn.id);
    this.room?.disconnect(conn.id, false);
    this.refuseLink(conn.link, 'kicked', '发消息太快，被服务器踢出了');
  }
  /** 会广播给别人、会记日志的那几种消息各有各的限速。超了就不理；聊天超了提醒他一句（几秒里只提醒一次） */
  private allow(conn: Conn, kind: 'chat' | 'radio' | 'name' | 'team', now = Date.now()): boolean {
    if (conn.limits[kind].take(now)) return true;
    if (kind === 'chat' && now - conn.warnedAt > 3000) { conn.warnedAt = now; this.sendEvents(conn.id, { t: 'chat', from: '服务器', text: '说话太快了，慢一点' }); }
    return false;
  }
  private handleEvent(conn: Conn, msg: ClientMsg): void {
    const room = this.room, id = conn.id; if (!room) return;
    if (msg.t === 'chat') { if (!this.allow(conn, 'chat')) return; const peer = room.peers.get(id), line = asText(msg.text).replace(/[\u0000-\u001f]/g, '').slice(0, 200); if (peer && line) this.log('"' + peer.name + '<' + conn.userid + '>" 说 "' + line + '"'); room.chat(id, line); }
    else if (msg.t === 'buy') room.buy(id, asText(msg.item));
    else if (msg.t === 'ammo') room.buyAmmo(id, Number(msg.slot), !!msg.full);
    else if (msg.t === 'nightvision') room.buyNightVision(id);
    else if (msg.t === 'radio') { if (this.allow(conn, 'radio')) room.radio(id, msg.text, msg.file); }
    else if (msg.t === 'spray') room.spray(id, msg.p, msg.q);
    else if (msg.t === 'team') { if (this.allow(conn, 'team')) room.switchTeam(id, msg.team); }
    else if (msg.t === 'name') { if (!this.allow(conn, 'name')) return; const peer = room.peers.get(id), old = peer?.name; if (room.rename(id, msg.name)) this.log('"' + old + '<' + conn.userid + '>" 改名为 "' + room.peers.get(id)!.name + '"'); }
    else if (msg.t === 'kill') { const peer = room.peers.get(id); if (peer && room.sim.netSuicide(peer.actorId)) this.log('"' + peer.name + '<' + conn.userid + '>" 自杀了'); }
    else if (msg.t === 'rcon') this.sendEvents(id, { t: 'rcon', out: this.rcon(conn, asText(msg.password), asText(msg.line)) });
    else if (msg.t === 'leave') { this.detach(id); conn.link.close(); }
  }

  private sendEvents(peerId: string, msg: ServerMsg): void { const conn = this.conns.get(peerId); if (!conn) return; const text = JSON.stringify(msg); this.counters.out += text.length; conn.link.sendEvents(text); }
  private sendState(peerId: string, msg: SnapshotMsg, bytes?: Uint8Array): void { const conn = this.conns.get(peerId); if (!conn) return; const data = bytes ?? JSON.stringify(msg); this.counters.out += data.length; conn.link.sendState(data); }
  /** 告诉这条连接为什么不要它了，稍后关掉（留一点时间让这句话送到） */
  private refuseLink(link: Link, code: string, message: string): void {
    try { link.sendEvents(JSON.stringify({ t: 'error', code, message } satisfies ServerMsg)); } catch { /* 已经断了 */ }
    setTimeout(() => link.close(), 300);
  }

  /**
   * 每 1/60 秒一步。游戏逻辑里出了没接住的错：这一步不算，记一笔，服务器接着跑；
   * 连着错（这一局的数据多半已经坏了）就像换地图一样重新开一局，所有人自动连回来。
   */
  private tickFaults = 0;
  tick(): void {
    if (!this.room) return;
    try { this.room.step(); this.counters.ticks++; this.tickFaults = 0; }
    catch (error) {
      this.fault('游戏逻辑走一步', error);
      if (++this.tickFaults >= 30) { this.tickFaults = 0; this.reopen('对局出错了，重新开一局'); }
    }
  }

  /**
   * 程序里出了一个没接住的错（dedicated.ts 的全局兜底也调这里）。记进日志，服务器继续运行。
   * 一分钟里只细记前 5 个，其余的只数个数——同一个错每秒出 60 次时不能把日志刷满。
   */
  private faults = { since: 0, count: 0 };
  fault(where: string, error: unknown, now = Date.now()): boolean {
    const f = this.faults;
    if (now - f.since > 60000) { if (f.count > 5) this.log('（上一分钟里另有 ' + (f.count - 5) + ' 个程序错误没有逐条记）'); f.since = now; f.count = 0; }
    if (++f.count > 5) return false;
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    this.log('程序出了一个错（已经接住，服务器继续运行）：' + where + '：' + detail.split('\n').slice(0, 4).map(part => part.trim()).join(' ← '));
    return true;
  }

  /**
   * 远程管理（原版的 rcon）：玩家在游戏的控制台里带着密码发来一条指令。没设 rcon_password 就是不开；
   * 密码连着错几次，这个地址要等一阵子才能再试（挡猜密码的）。指令和在管理界面的控制台里敲的一样，会记进日志。
   */
  private rconFailures = new Map<string, { count: number; until: number }>();
  private rcon(conn: Conn, password: string, line: string, now = Date.now()): string[] {
    const wanted = this.cvars.get('rcon_password'), who = this.room?.peers.get(conn.id)?.name ?? '?', key = conn.ip || conn.id;
    if (!wanted) return ['这个服务器没有设 rcon_password，远程管理没有开'];
    const failed = this.rconFailures.get(key);
    if (failed && failed.count >= RCON_MAX_FAILURES && now < failed.until) return ['rcon 密码错得太多了，过 ' + Math.ceil((failed.until - now) / 60000) + ' 分钟再试'];
    if (password !== wanted) {
      const count = (failed && now < failed.until ? failed.count : 0) + 1;
      this.rconFailures.set(key, { count, until: now + RCON_LOCK_MS });
      this.log('rcon 密码不对：来自 "' + who + '<' + conn.userid + '>"，地址 ' + (conn.ip || '?') + '（第 ' + count + ' 次）');
      return ['Bad rcon_password.'];
    }
    this.rconFailures.delete(key);
    const clean = line.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 400);
    if (!clean) return ['用法：rcon 指令　例如 rcon status'];
    this.log('rcon 来自 "' + who + '<' + conn.userid + '>"，地址 ' + (conn.ip || '?'));
    return this.command(clean);
  }

  /** mapcycle.txt 里排在现在这张后面的那张能用的地图；没有就还是现在这张 */
  nextMap(): string {
    const cycle = (this.files.read('mapcycle.txt') ?? '').split(/\r?\n/).map(line => line.replace(/\/\/.*$/, '').trim()).filter(name => MAPS.includes(name));
    if (!cycle.length) return this.startup.map;
    return cycle[(cycle.indexOf(this.startup.map) + 1) % cycle.length];
  }
  /** 这张地图（这一场）是从什么时候开始算时间的；没有人在线时不算（mp_timelimit） */
  private mapStartedAt = Date.now();
  private timeUp = false;
  /** 这张地图还剩多少秒；没设时间限制是 null */
  timeLeft(now = Date.now()): number | null {
    const minutes = this.cvars.num('mp_timelimit');
    return minutes > 0 ? Math.max(0, minutes * 60 - (now - this.mapStartedAt) / 1000) : null;
  }

  /** 每两秒一次：太久没消息的连接关掉（sv_timeout）；时间限制到了重新开一场（mp_timelimit）；踢挂机和杀队友的（mp_autokick） */
  sweep(now = Date.now()): void {
    const limit = this.cvars.num('sv_timeout') * 1000, room = this.room;
    for (const conn of [...this.conns.values()]) { const peer = room?.peers.get(conn.id); if (peer && now - peer.lastSeen > limit) conn.link.close(); }
    if (!room) return;
    // 时间限制：原版是到点换下一张地图；现在联机只有一张图，所以是报一下比分、过几秒重新开一场
    if (room.peers.size === 0) this.mapStartedAt = now;
    else if (!this.timeUp && this.timeLeft(now) === 0) {
      this.timeUp = true;
      const s = room.sim.state, result = s.blueScore === s.redScore ? '平局' : (s.blueScore > s.redScore ? 'CT' : 'T') + ' 获胜';
      const text = '时间到（' + this.cvars.num('mp_timelimit') + ' 分钟）。CT ' + s.blueScore + ' : ' + s.redScore + ' T，' + result + '。马上重新开始';
      room.say(text); this.log(text);
      // 和原版一样：mapcycle.txt 里列了别的能用的地图，就换下一张；只有一张（或者没列）就在这张图上重新开一场
      setTimeout(() => {
        this.timeUp = false; this.mapStartedAt = Date.now(); if (this.room !== room) return;
        const next = this.nextMap();
        if (next !== this.startup.map) this.command('changelevel ' + next); else room.restart();
      }, 5000);
    }
    if (this.cvars.bool('mp_autokick')) for (const conn of [...this.conns.values()]) {
      const peer = room.peers.get(conn.id); if (!peer) continue;
      const actor = room.sim.state.actors[peer.actorId];
      // 死了在等复活 / 等下一回合、回合结束、冻结时间里不算挂机
      if (!actor || actor.health <= 0 || !room.sim.netMoves()) { peer.activeAt = now; continue; }
      if ((actor.teamKills ?? 0) >= TEAMKILL_KICK) this.command('kick #' + conn.userid + ' 杀了 ' + actor.teamKills + ' 个队友');
      else if (now - peer.activeAt > IDLE_KICK_MS) this.command('kick #' + conn.userid + ' 挂机太久');
    }
  }

  // ── 管理 ─────────────────────────────────────────────

  players(now = Date.now()): PlayerRow[] {
    const room = this.room; if (!room) return [];
    return [...this.conns.values()].flatMap(conn => {
      const peer = room.peers.get(conn.id); if (!peer) return [];
      const actor = room.sim.state.actors[peer.actorId];
      return [{ userid: conn.userid, name: peer.name, uid: peer.uid, ip: peer.ip, team: actor.team === 'blue' ? 'CT' as const : 'T' as const, frags: actor.kills, deaths: actor.deaths, seconds: Math.floor((now - peer.joinedAt) / 1000), ping: peer.ping < 0 ? null : Math.round(peer.ping), alive: actor.health > 0, fps: peer.fps < 0 ? null : peer.fps }];
    }).sort((a, b) => a.userid - b.userid);
  }

  /** 按 #编号、身份或者名字找人（名字先找完全一样的，再找开头一样的） */
  private find(target: string): { conn: Conn; peer: Peer } | null {
    const room = this.room; if (!room || !target) return null;
    const rows = [...this.conns.values()].flatMap(conn => { const peer = room.peers.get(conn.id); return peer ? [{ conn, peer }] : []; });
    if (target.startsWith('#')) return rows.find(row => row.conn.userid === Number(target.slice(1))) ?? null;
    return rows.find(row => row.peer.uid === target) ?? rows.find(row => row.peer.name === target) ?? rows.find(row => row.peer.name.toLowerCase().startsWith(target.toLowerCase())) ?? null;
  }

  private drop(found: { conn: Conn; peer: Peer }, code: 'kicked' | 'banned', message: string): void {
    this.conns.delete(found.conn.id);
    this.room?.disconnect(found.conn.id, false);
    this.refuseLink(found.conn.link, code, message);
    this.room?.say(found.peer.name + (code === 'banned' ? ' 被封禁了' : ' 被踢出了服务器'));
  }

  private saveBans(): void { this.files.write('banned.cfg', this.banned.toCfg()); this.files.write('listip.cfg', this.bannedIps.toCfg()); }

  /** 执行目录里的一个 cfg 文件（每行一条指令） */
  private execFile(name: string, quiet = false): string[] {
    if (!/^[\w.-]+\.cfg$/.test(name)) return ['exec: 只能执行服务器目录里的 .cfg 文件'];
    const text = this.files.read(name);
    if (text === null) return ["exec: couldn't exec " + name];
    const out: string[] = quiet ? [] : ['execing ' + name];
    for (const line of text.split(/\r?\n/)) { const result = this.run(line); if (!quiet) out.push(...result); }
    return out;
  }

  /** 管理界面 Console 页里敲的一行。指令和回话都记进日志。 */
  command(line: string): string[] {
    const text = String(line ?? '').trim().slice(0, 400);
    if (!text) return [];
    this.log('] ' + (/(^|\s)(sv_password|rcon_password)\s+\S/.test(text) ? text.replace(/(sv_password|rcon_password)\s+.*/, '$1 ***') : text));
    const out = this.run(text);
    for (const reply of out) this.log(reply);
    return out;
  }

  private run(line: string): string[] {
    const args = tokenize(line), name = (args[0] ?? '').toLowerCase(), rest = args.slice(1), room = this.room;
    if (!name) return [];
    if (this.cvars.has(name)) {
      if (!rest.length) { const def = this.cvars.def(name)!; return ['"' + name + '" is "' + (def.kind === 'password' && this.cvars.get(name) ? '***' : this.cvars.get(name)) + '"' + (def.live ? '' : '   （本游戏还不起作用）')]; }
      const result = this.cvars.set(name, rest.join(' '));
      return result.ok ? [] : [result.error!];
    }
    switch (name) {
      case 'status': {
        const rows = this.players();
        return [
          'hostname:  ' + this.cvars.get('hostname'),
          'version :  ' + VERSION,
          'tcp/ip  :  ' + (this.startup.network === 'internet' && this.startup.publicIp ? this.startup.publicIp : '0.0.0.0') + ':' + this.startup.port + '   udp ' + this.startup.udpPorts,
          'map     :  ' + this.startup.map + '   (' + this.modeName() + ')',
          'players :  ' + rows.length + ' active (' + this.cvars.get('maxplayers') + ' max)' + (room && room.bots ? '   机器人补位到每队 ' + room.bots + ' 人' : ''),
          '',
          '#      name userid uniqueid frag time ping adr',
          ...rows.map((row, index) => '#' + String(index + 1).padStart(2) + ' "' + row.name + '" ' + row.userid + ' ' + (row.uid || '-') + ' ' + row.frags + ' ' + clock(row.seconds) + ' ' + (row.ping ?? '-') + ' ' + (row.ip || '?')),
          rows.length + ' users',
        ];
      }
      case 'users': { const rows = this.players(); return ['userid : uniqueid : name', '------ : ---------: ----', ...rows.map(row => row.userid + ' : ' + (row.uid || '-') + ' : ' + row.name), rows.length + ' users']; }
      case 'kick': {
        if (!rest.length) return ['usage:  kick < name > | < #userid > [原因]'];
        const found = this.find(rest[0]) ?? this.find(rest.join(' '));
        if (!found) return ['没有找到这个人：' + rest.join(' ')];
        const reason = this.find(rest[0]) ? rest.slice(1).join(' ') : '';
        this.drop(found, 'kicked', '你被服务器踢出了' + (reason ? '：' + reason : ''));
        return [found.peer.name + ' 已被踢出' + (reason ? '（' + reason + '）' : '')];
      }
      case 'banid': {
        if (rest.length < 2) return ['usage:  banid <分钟，0 是永久> <身份 | #userid> [kick]'];
        const minutes = Math.max(0, Number(rest[0]) || 0), found = this.find(rest[1]), uid = found ? found.peer.uid : cleanUid(rest[1]);
        if (!uid) return [found ? found.peer.name + ' 没有带身份，只能按 IP 封（addip）' : '没有找到这个人，身份的写法也不对：' + rest[1]];
        this.banned.add(uid, minutes); this.saveBans();
        if (found && (rest[2] ?? '').toLowerCase() === 'kick') this.drop(found, 'banned', '你已被这个服务器封禁');
        return ['已封禁 ' + uid + (minutes ? '，' + minutes + ' 分钟' : '，永久')];
      }
      case 'removeid': { if (!rest.length) return ['usage:  removeid <身份>']; const done = this.banned.remove(rest[0]); this.saveBans(); return [done ? '已解除 ' + rest[0] : '名单里没有 ' + rest[0]]; }
      case 'listid': { const list = this.banned.list(); return ['身份封禁名单：' + list.length + ' 条', ...list.map((ban, index) => (index + 1) + ' ' + ban.id + ' : ' + (ban.until ? Math.ceil((ban.until - Date.now()) / 60000) + ' 分钟后解除' : '永久'))]; }
      case 'addip': {
        if (rest.length < 2) return ['usage:  addip <分钟，0 是永久> <IP 地址>'];
        const minutes = Math.max(0, Number(rest[0]) || 0), ip = cleanIp(rest[1]);
        if (!ip || !/^[0-9a-fA-F:.]{3,45}$/.test(ip)) return ['IP 地址的写法不对：' + rest[1]];
        // 本机地址不能封：封了以后这台电脑上谁都进不来，包括 Owner 自己
        if (ip === '127.0.0.1' || ip === '::1') return ['不能封本机地址 ' + ip + '（这台电脑上的人都会进不来）。要封这个人请按身份封（banid）'];
        this.bannedIps.add(ip, minutes); this.saveBans();
        // 原版封了 IP 以后在线的人也马上断开
        for (const conn of [...this.conns.values()]) { const peer = room?.peers.get(conn.id); if (peer && peer.ip === ip) this.drop({ conn, peer }, 'banned', '你已被这个服务器封禁'); }
        return ['已封禁 IP ' + ip + (minutes ? '，' + minutes + ' 分钟' : '，永久')];
      }
      case 'removeip': { if (!rest.length) return ['usage:  removeip <IP 地址>']; const done = this.bannedIps.remove(cleanIp(rest[0])); this.saveBans(); return [done ? '已解除 ' + rest[0] : '名单里没有 ' + rest[0]]; }
      case 'listip': { const list = this.bannedIps.list(); return ['IP 封禁名单：' + list.length + ' 条', ...list.map((ban, index) => (index + 1) + ' ' + ban.id + ' : ' + (ban.until ? Math.ceil((ban.until - Date.now()) / 60000) + ' 分钟后解除' : '永久'))]; }
      case 'writeid': case 'writeip': this.saveBans(); return ['已写入 banned.cfg 和 listip.cfg（永久的封禁本来就是随改随存的）'];
      case 'say': { const text = rest.join(' '); if (!text) return ['usage:  say <要说的话>']; if (!room) return ['服务器还没有启动']; room.say(text); return ['服务器：' + text]; }
      case 'map': case 'changelevel': {
        if (!rest.length) return ['usage:  ' + name + ' <地图名>   （现在能用的：' + MAPS.join('、') + '）'];
        if (!MAPS.includes(rest[0])) return ['地图 ' + rest[0] + ' 还不能用。现在联机能用的：' + MAPS.join('、')];
        if (!this.started) return ['服务器还没有启动'];
        if (!this.mapReady(MAP_INFO[rest[0]].id)) return ['地图 ' + rest[0] + ' 的文件不全，换不了'];
        // 换的地图记下来：下次启动服务器还是这张（原版要自己改启动参数，Owner 不是程序员，记住更省事）
        this.startup.map = rest[0]; this.files.write('startup.json', JSON.stringify(this.startup, null, 2) + '\n'); this.reopen('换地图：' + rest[0] + '（' + MAP_INFO[rest[0]].label + '）');
        return [];
      }
      case 'maps': return ['-------------', ...MAPS.map(map => map.padEnd(12) + MAP_INFO[map].label + (MAP_INFO[map].modes.includes('demolition') ? '' : '（只能打团队死斗）')), '-------------'];
      case 'timeleft': { const left = this.timeLeft(); return [left === null ? '没有设时间限制（mp_timelimit 0）' : '这一场还剩 ' + Math.floor(left / 60) + ' 分 ' + String(Math.floor(left % 60)).padStart(2, '0') + ' 秒']; }
      case 'sv_restartround': case 'sv_restart': case 'restart': {
        if (!room) return ['服务器还没有启动'];
        room.restart(); room.say('比赛重新开始');
        return ['比赛重新开始，比分清零'];
      }
      case 'exec': return rest.length ? this.execFile(rest[0]) : ['usage:  exec <文件名.cfg>'];
      case 'cvarlist': return [...CVARS.map(def => (def.live ? '  ' : '* ') + def.name.padEnd(18) + ' "' + (def.kind === 'password' && this.cvars.get(def.name) ? '***' : this.cvars.get(def.name)) + '"   ' + def.label), CVARS.length + ' 项，带 * 的本游戏还不起作用'];
      case 'stats': { const s = this.samples[this.samples.length - 1]; return ['CPU   In(KB/s)  Out(KB/s)  Uptime  Users   FPS', s ? s.cpu.toFixed(1).padEnd(6) + s.inKb.toFixed(1).padEnd(10) + s.outKb.toFixed(1).padEnd(11) + clock((Date.now() - this.startedAt) / 1000).padEnd(8) + String(s.players).padEnd(8) + s.fps : '还没有数据']; }
      case 'version': return [VERSION];
      case 'echo': return [rest.join(' ')];
      case 'help': return [
        '参数：直接敲名字看当前值，后面跟一个值就是修改（cvarlist 列出全部）',
        '玩家：status、users、kick <名字 | #编号> [原因]、say <话>',
        '封禁：banid <分钟> <身份 | #编号> [kick]、removeid、listid、addip <分钟> <IP>、removeip、listip',
        '对局：changelevel <地图>、maps、sv_restartround、sv_gamemode deathmatch|demolition、bot_quota <人数>',
        '其它：exec <文件.cfg>、stats、version、echo、quit',
      ];
      case 'quit': case 'exit': this.log('服务器正在关闭'); for (const conn of this.conns.values()) this.refuseLink(conn.link, 'shutdown', '服务器关闭了'); setTimeout(() => this.onQuit(), 400); return ['服务器正在关闭'];
      default: return ['Unknown command: ' + args[0]];
    }
  }

  // ── 日志和统计 ───────────────────────────────────────

  private logBudget = { tokens: LOG_BURST, at: 0, skipped: 0 };
  log(text: string): void {
    const now = new Date(), budget = this.logBudget;
    // 限速（见 LOG_BURST）。没记的行数，等缓过来以后补一行说明
    if (budget.at) budget.tokens = Math.min(LOG_BURST, budget.tokens + Math.max(0, now.getTime() - budget.at) / 1000 * LOG_PER_SECOND);
    budget.at = now.getTime();
    if (budget.tokens < 1) { budget.skipped++; return; }
    budget.tokens--;
    if (budget.skipped) { const skipped = budget.skipped; budget.skipped = 0; this.log('（日志太多，中间有 ' + skipped + ' 行没有记）'); }
    // 外面传进来的字（名字、对方报的地址）可能带换行，会在日志里伪造出一行；也可能特别长
    text = String(text).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, LOG_LINE_CHARS);
    this.logLines.push({ seq: ++this.logSeq, time: now.getTime(), text });
    if (this.logLines.length > LOG_KEEP) this.logLines.splice(0, this.logLines.length - LOG_KEEP);
    // 文件里照原版日志的写法：L 月/日/年 - 时:分:秒: 内容
    const stamp = 'L ' + pad(now.getMonth() + 1) + '/' + pad(now.getDate()) + '/' + now.getFullYear() + ' - ' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + ': ';
    try { this.files.append('logs/L' + now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate()) + '.log', stamp + text + '\n'); } catch { /* 日志写不了不影响开服 */ }
  }
  logSince(seq: number): LogLine[] { return this.logLines.filter(line => line.seq > seq); }

  /** 每秒调一次：记一个统计点（CPU、流量、每秒实际走了多少步、人数） */
  sample(now = Date.now()): StatSample {
    const c = this.counters, seconds = Math.max(.001, (now - c.at) / 1000), cpu = process.cpuUsage(c.cpu);
    const sample: StatSample = { t: now, cpu: Math.round((cpu.user + cpu.system) / 10000 / seconds * 10) / 10, inKb: Math.round(c.in / 1024 / seconds * 10) / 10, outKb: Math.round(c.out / 1024 / seconds * 10) / 10, fps: Math.round(c.ticks / seconds), players: this.room?.peers.size ?? 0 };
    this.counters = { in: 0, out: 0, ticks: 0, cpu: process.cpuUsage(), at: now };
    this.samples.push(sample); if (this.samples.length > STAT_KEEP) this.samples.shift();
    return sample;
  }
  stats(): StatSample[] { return this.samples; }

  /** 给玩家页看的（相当于原版的服务器查询）：服务器名、地图、模式、人数、要不要密码 */
  info(): Record<string, unknown> {
    return { hostname: this.cvars.get('hostname'), game: this.cvars.get('sv_game'), listed: this.cvars.bool('sv_listed'), startedAt: this.startedAt, mapLabel: this.mapInfo().label, modeLabel: this.modeName(), started: this.started, map: this.startup.map, mapId: this.mapInfo().id, mode: this.mode(), players: this.room?.peers.size ?? 0, maxplayers: this.cvars.num('maxplayers'), password: !!this.cvars.get('sv_password'), version: VERSION };
  }

  /** 读写 Owner 可以改的文本文件（公告、地图循环） */
  readText(name: string): string | null { return ['motd.txt', 'mapcycle.txt', 'server.cfg'].includes(name) ? this.files.read(name) ?? '' : null; }
  writeText(name: string, text: string): boolean {
    if (!['motd.txt', 'mapcycle.txt'].includes(name)) return false;
    this.files.write(name, String(text ?? '').slice(0, 8000));
    if (name === 'motd.txt' && this.room) this.room.motd = (this.files.read('motd.txt') ?? '').slice(0, 2000);
    this.log(name + ' 已保存');
    return true;
  }
  rules(): typeof RULES { return RULES; }
}
