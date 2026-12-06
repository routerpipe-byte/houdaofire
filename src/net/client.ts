/**
 * 联网模式的客户端（网址带 ?net=服务器地址&room=房间名 时启用）。
 *
 * 做法：本机的 Simulation 只当「装状态的盒子」用，不再调用它的 update。每一帧把本机的输入发给服务器，
 * 再把服务器发来的状态写进 simulation.state，画面、声音、界面照旧从那里读，所以它们不用改。
 * 画面里「我」永远是 0 号角色（现有代码到处这样假定），服务器上的编号在这里换算。
 *
 * 现在的做法，如实写明：
 *  - 自己的移动有预测：每 1/60 秒一条操作，发给服务器的同时先在本机走一步，服务器的结果回来再校正（src/net/predictor.ts）。
 *    网址加 ?predict=0 可以关掉，回到「等服务器算完再显示」的老样子，对比用。
 *  - 别人的位置比服务器晚 INTERP_DELAY 秒，在前后两个快照之间插值。
 *  - 视角（鼠标）是本机说了算，直接发给服务器，所以转头、瞄准没有延迟。
 *  - 没有延迟补偿：开枪时服务器按它当时看到的位置算命中。
 *  - 掉线自动重连：断了一直重试，连上后带着这个窗口的身份坐回原来的位置（服务器给留一分钟）。
 */
import type { Simulation } from '../game/simulation';
import { EMPTY_INPUT, WEAPON_KINDS, type Actor, type GameEvent, type PlayerInput, type Team } from '../game/types';
import { hasRespawns } from '../game/offlineModes';
import { getActiveMap } from '../game/map';
import { Predictor } from './predictor';
import { WIRE_VERSION, decodeSnapshot } from '../../server/codec';
import { setRules } from '../game/rules';
import { purchaseWindow, itemAvailability, itemPrice } from '../game/economy';
import { AMMO_CLIPS, LOADOUTS, type ArsenalItem } from '../game/loadouts';
import { ACTOR, CHANNEL_EVENTS, CHANNEL_STATE, OFFER_PATH, STATE_CHANNEL_OPTIONS, clampPitch, addEdges, makeCmd, unpackActor, unpackSelf, CMD, MAX_CMDS_PER_PACKET, TICK_RATE, type ClientMsg, type Cmd, type Edges, type InputMsg, type NetMode, type NetEvent, type OfferRefusal, type OfferReply, type OfferRequest, type RosterEntry, type SelfState, type ServerMsg, type SnapshotMsg } from '../../server/protocol';

/** 画面比服务器晚这么多秒，用前后两个快照之间插值，动作才连续（快照每 0.05 秒一个） */
const INTERP_DELAY = .075;
const STEP = 1 / TICK_RATE;
const wrap = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export interface NetOptions {
  /** 自测用：模拟一条慢的、不稳的线路。单程延迟（毫秒）、每个包随机多等多少（毫秒）、丢包（百分之几）。只在网址带 ?debug 时由 main.ts 传进来 */
  lag?: { ms: number; jitter: number; loss: number };
  /** 服务器地址，如 http://127.0.0.1:8080 */
  url: string;
  room: string;
  name: string;
  /** 所有人出生在同一片空地上（样品阶段方便互相找到） */
  near: boolean;
  /** 调试用：爆破模式里真人直接出生在 A 包点上 */
  site?: boolean;
  /** 房间里的人变了：角色模型要重新对一遍 */
  onRoster(): void;
  onChat(from: string, text: string): void;
  /** 连接状态的一句话，显示在界面上 */
  onStatus(text: string): void;
  /** 自己的移动先在本机走（预测）。默认开；关掉是为了对比 */
  predict?: boolean;
  /** 不要二进制加增量的快照，让服务器照旧发 JSON（网址加 ?wire=0，对比流量、查毛病用） */
  wire?: boolean;
  /** 开房间时用的模式和每队人数（机器人补位）；房间已经在的话以房间的为准 */
  mode?: NetMode;
  bots?: number;
  /** 自己的手电现在开着没有（每一步随操作发给服务器，别人才看得见） */
  flashlight?(): boolean;
  /** 队友用电台说了一句 */
  onRadio?(name: string, text: string, file: string): void;
  /** 有人喷了漆。id 是本机的角色编号 */
  onSpray?(id: number, position: number[], quaternion: number[]): void;
  /** 重连以后发现服务器换了地图：把本机的地图换过去、重新开局（要加载，所以是异步的）。做完以后应该已经调过 begin() */
  changeMap?(map: string): Promise<void>;
  /** 现在的帧率（每秒随操作报给服务器一次，管理界面的玩家页里看得到） */
  fps?(): number;
  /** rcon 指令的输出回来了 */
  onRcon?(lines: string[]): void;
  /** 服务器设了密码：问玩家要。返回 null 是不进了。默认用浏览器自带的输入框 */
  askPassword?(message: string): string | null;
}

export class NetGame {
  private pc: RTCPeerConnection | null = null;
  private state: RTCDataChannel | null = null;
  private events: RTCDataChannel | null = null;
  /** 我在服务器上是几号角色；-1 是还没进房间 */
  private myId = -1;
  private roster: RosterEntry[] = [];
  /** 服务器编号 → 本机的角色对象 */
  private byServer = new Map<number, Actor>();
  private template: Actor | null = null;
  private snaps: SnapshotMsg[] = [];
  /** 地上的枪：服务器只在有变化时（和每秒一次）带上，其余时候沿用这一份 */
  private pickups: SnapshotMsg['pickups'] = [];
  /** 等着在画面时间到了以后再放出来的事件 */
  private queue: { at: number; event: NetEvent }[] = [];
  private clock = 0;
  private offset = 0;
  private synced = false;
  private yaw = 0;
  private pitch = 0;
  /** 下一条操作的编号、离出下一条还差多久、这一步里攒着的「按一下」的键 */
  private seq = 0;
  private tickClock = 0;
  private edges: Edges = [0, 0, 0, 0];
  /** 发出去了、服务器还没确认用掉的操作（每个包都带上，丢包也不丢键） */
  private unacked: Cmd[] = [];
  private predictor: Predictor | null = null;
  private taken = false;
  /** 房间的模式（服务器说了算） */
  private mode: NetMode = 'deathmatch';
  /** 现在连着服务器。断了会自己重连，这期间是 false */
  private online = false;
  /** 不再重连了（同一个身份在别的窗口进了房间） */
  closed = false;
  /** 最近一次重连是不是坐回了原来的位置；一共断线重连过几回；最近这一回试到第几次才连上 */
  private resumed = false;
  private reconnects = 0;
  private attempts = 0;
  private losses: { reason: string; route: string; connection: string; ice: string; phase: string; round: number; serverTime: number; sinceSnapshotMs: number; packets: number }[] = [];
  private snapshotsSeen = 0;
  /** 这个页面自己卡住过几回（看门的定时器晚到 1.5 秒以上）、最长卡了多久 */
  private stalls = 0;
  /** 这条连接走的线路（调试信息） */
  private route = '';
  /** 最近几次重连没连上的原因 */
  private attemptErrors: string[] = [];
  private worstStallMs = 0;
  private lastSnapshotAt = 0;
  /** 收到的最新一个快照是服务器第几步的（随操作包发回去，服务器用它量延迟） */
  private lastTick = 0;
  /**
   * 二进制快照（server/codec.ts）是增量：只写了和以前某一个快照相比变了的部分，所以解出来的快照要按「第几步」留一阵子当对比。
   * 这里留的那一份不能改（后面的快照和它共用没变的部分），交给游戏用的是另外复制的一份。换了连接就清空。
   */
  private wireSnaps = new Map<number, SnapshotMsg>();
  /** 刚才是服务器换地图 / 换模式把我们断开的（不是真的掉线） */
  private relevel = false;
  /** 服务器现在是哪张地图（游戏里的名字：cloister、desert、snow） */
  map = 'cloister';
  private fpsSentAt = 0;
  /** 这个窗口的身份：一串随机字符，存在这个标签页里（刷新页面还在）。掉线后带着它再连，服务器让我们坐回原来的位置 */
  private readonly token = NetGame.identity();
  /** 这个浏览器的长期身份（专用服务器的 status、封禁用）：存在 localStorage 里，换标签页、重开浏览器都不变 */
  private readonly uid = NetGame.longIdentity();
  private static longIdentity(): string {
    const fresh = () => 'WEB_' + Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('');
    try { const saved = localStorage.getItem('houdao-uid'); if (saved && /^[\w-]{8,64}$/.test(saved)) return saved; const uid = fresh(); localStorage.setItem('houdao-uid', uid); return uid; } catch { return fresh(); }
  }
  /** 服务器的密码（sv_password）：问过一次就记在这个标签页里 */
  private password = (() => { try { return sessionStorage.getItem('houdao-net-password') ?? ''; } catch { return ''; } })();
  /** 刚问到了密码：这一次失败不算，马上再试 */
  private retryNow = false;
  /** 专用服务器的名字和进服公告（开发用的多房间服务器没有） */
  private hostname = '';
  private motd = '';
  private static identity(): string {
    const fresh = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => byte.toString(16).padStart(2, '0')).join('');
    try { const saved = sessionStorage.getItem('houdao-net-token'); if (saved) return saved; const token = fresh(); sessionStorage.setItem('houdao-net-token', token); return token; } catch { return fresh(); }
  }

  constructor(private readonly sim: Simulation, private readonly options: NetOptions) {}

  /** 第一次连上服务器、进房间。失败会抛错（之后断了会自己重连，见 lost）。 */
  async connect(): Promise<void> {
    this.options.onStatus('正在连接 ' + this.options.url + ' …');
    // 服务器要密码时会先问玩家，问到了马上再连一次
    for (;;) { try { await this.open(); break; } catch (error) { if (this.retryNow && !this.closed) { this.retryNow = false; continue; } throw error; } }
    this.options.onStatus(this.hostname ? '已连接 · ' + this.hostname : '已连接 · 房间 ' + this.options.room);
    // 进服公告（motd.txt）：原版是弹一个窗口，这里先放在聊天栏里
    if (this.hostname) setTimeout(() => { this.options.onChat('服务器', '欢迎来到 ' + this.hostname); for (const line of this.motd.split(/\r?\n/).map(text => text.trim()).filter(Boolean).slice(0, 6)) this.options.onChat('服务器', line); }, 1500);
    // 页面在后台时画面不走，也就不出操作；每秒补一条，免得被服务器当成掉线（见 keepAlive）
    setInterval(() => this.keepAlive(), 1000);
    // 服务器那头突然没了（进程被关、网线拔了）时，浏览器要过很久才报断线；连着 5 秒没收到快照就当断了。
    // 为什么是 5 秒不是 3 秒：机器很忙时会丢包，不保证送达的通道丢了包要等一次超时（1～3 秒）才接着发，这期间一个快照都不来，
    // 但连接是好的、马上就会恢复；3 秒就判断线的话，正好在它恢复之前把好好的连接关掉重连，反而断得更久（实测过）。
    // 不能只看「离上一个快照过了多久」：页面自己卡住几秒（电脑忙、标签页被压慢）再恢复时，这个定时器可能先于排着队的快照被处理，
    // 就会把「自己卡了」误判成「断线了」。所以按定时器的拍子数：每半秒一拍，只有这一拍来得准时、并且两拍之间一个快照都没到才算一次，
    // 连着十次才判定断线；拍子来晚了（页面刚卡过）就从头数。
    let lastBeat = performance.now(), seenAtBeat = this.snapshotsSeen, quiet = 0;
    setInterval(() => {
      const now = performance.now(), gap = now - lastBeat, late = gap > 1500;
      lastBeat = now;
      if (late) { this.stalls++; this.worstStallMs = Math.max(this.worstStallMs, Math.round(gap)); }
      if (!this.online || late || this.snapshotsSeen !== seenAtBeat) { quiet = 0; seenAtBeat = this.snapshotsSeen; return; }
      if (++quiet >= 10) { quiet = 0; this.lost('连着 5 秒没有收到快照'); }
    }, 500);
    addEventListener('pagehide', () => { try { this.reliable({ t: 'leave' }); } catch { /* 页面正在关 */ } });
  }

  /**
   * 打洞用的 STUN 服务器（如 stun:stun.cloudflare.com:3478）。服务器在运营商内网后面、经牵线服务进服时才有，由服务器的 /info 给出；
   * 直接连得上的服务器（局域网、有公网 IP 的）是空的，不往外问任何东西。
   */
  ice: string[] = [];

  /**
   * 打洞没打通时，从自己这头问 STUN 问到的地址里猜原因（只在经牵线服务进服时有内容）。
   * 同一个对外地址出现了两个不同的端口 = 每连一个地方换一个端口（对称型），直连打不通。实际碰到的是手机开着 VPN（2026-11-26）。
   */
  private punchHint(pc: RTCPeerConnection): string {
    if (!this.ice.length) return '';
    const ports = new Map<string, Set<string>>();
    for (const line of (pc.localDescription?.sdp ?? '').split(/\r?\n/)) {
      if (!line.startsWith('a=candidate:') || !line.includes(' typ srflx')) continue;
      const part = line.split(' '), ip = part[4] ?? '';
      if (ip.includes(':')) continue;   // 只看 IPv4：IPv6 的每个本机地址本来就各是各的
      ports.set(ip, (ports.get(ip) ?? new Set()).add(part[5] ?? ''));
    }
    if (!ports.size) return '。你这边没问到自己对外的地址，这个网络可能拦了 UDP（公司、学校的网络常见），换一个网络再试';
    if ([...ports.values()].some(set => set.size > 1)) return '。你这边的网络每连一个地方就换一个端口，直连打不通：手机或电脑上开着 VPN、代理、加速器的话，关掉再试';
    return '。直连没打通，换一个网络再试（比如手机流量和 Wi-Fi 互换）';
  }

  /** 建一条连接、进房间，等到服务器说「欢迎」。带着这个窗口的身份，掉线后再连能坐回原来的位置。 */
  private async open(timeoutMs = 15000): Promise<void> {
    const { url, room, name, near } = this.options, modeBefore = this.mode, mapBefore = this.map;
    const pc = this.pc = new RTCPeerConnection({ iceServers: this.ice.length ? [{ urls: this.ice }] : [] });
    const state = this.state = pc.createDataChannel(CHANNEL_STATE, STATE_CHANNEL_OPTIONS);
    const events = this.events = pc.createDataChannel(CHANNEL_EVENTS, { ordered: true });
    state.binaryType = 'arraybuffer';
    this.wireSnaps.clear();
    const take = (data: string | ArrayBuffer): void => {
      if (pc !== this.pc) return;
      try {
        const msg = typeof data === 'string' ? JSON.parse(data) as SnapshotMsg : this.unwire(new Uint8Array(data));
        if (msg?.t === 'snap') this.onSnapshot(msg);
      } catch { /* 坏包直接丢 */ }
    };
    const lag = this.options.lag;
    state.onmessage = message => { const data = typeof message.data === 'string' ? message.data : message.data as ArrayBuffer; if (!lag) take(data); else if (Math.random() * 100 >= lag.loss) setTimeout(() => take(data), lag.ms + Math.random() * lag.jitter); };
    let welcomed = false;
    const welcome = new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连不上对局服务器（' + timeoutMs / 1000 + ' 秒没有回应）' + this.punchHint(pc))), timeoutMs);
      events.onmessage = message => {
        if (pc !== this.pc) return;
        let msg: ServerMsg; try { msg = JSON.parse(String(message.data)) as ServerMsg; } catch { return; }
        if (msg.t === 'welcome') { this.myId = msg.id; this.mode = msg.mode; this.map = String(msg.map || 'cloister'); if (msg.rules) setRules(msg.rules); this.hostname = msg.hostname ?? ''; this.motd = msg.motd ?? ''; welcomed = true; clearTimeout(timer); resolve(msg.resumed); }
        else if (msg.t === 'error' && !welcomed) { clearTimeout(timer); reject(new Error(msg.message)); }
        else this.onReliable(msg);
      };
    });
    welcome.catch(() => {}); // 下面别的步骤先失败时，这个不要变成没人接的报错
    events.onclose = () => { if (pc === this.pc) this.lost('可靠通道关了'); };
    pc.onconnectionstatechange = () => { if (pc === this.pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) this.lost('连接状态变成 ' + pc.connectionState); };
    try {
      await pc.setLocalDescription(await pc.createOffer());
      // 一次把地址都收齐再发（直连的服务器不需要 STUN；打洞时要等 STUN 的回答，一般几百毫秒，最多等 2.5 秒）
      if (pc.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 2500);
        pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); } });
      });
      const body: OfferRequest = { room, name, sdp: pc.localDescription!.sdp, spawn: this.options.site ? 'site' : near ? 'near' : 'team', token: this.token, mode: this.options.mode, bots: this.options.bots, local: isLocalUrl(url) || undefined, uid: this.uid, password: this.password || undefined, wire: this.options.wire === false ? undefined : WIRE_VERSION };
      const response = await fetch(url.replace(/\/+$/, '') + OFFER_PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) {
        // 专用服务器会说明为什么不让进：被封禁的不再试；要密码的问玩家要
        let refusal: Partial<OfferRefusal> = {}; try { refusal = await response.json() as OfferRefusal; } catch { /* 不是专用服务器，没有说明 */ }
        if (refusal.error === 'banned') this.closed = true;
        if (refusal.error === 'bad_password') {
          const message = refusal.message ?? '这个服务器需要密码';
          const typed = this.options.askPassword ? this.options.askPassword(message) : prompt(message + '，请输入密码：');
          if (typed === null) this.closed = true; else { this.password = typed; this.retryNow = true; try { sessionStorage.setItem('houdao-net-password', typed); } catch { /* 存不了就下次再问 */ } }
        }
        throw new Error(refusal.message ?? '对局服务器拒绝了连接（' + response.status + '）');
      }
      await pc.setRemoteDescription({ type: 'answer', sdp: (await response.json() as OfferReply).sdp });
      this.resumed = await welcome;
    } catch (error) {
      if (pc === this.pc) { this.pc = null; this.state = null; this.events = null; }
      try { pc.close(); } catch { /* 已经关了 */ }
      throw error;
    }
    // 新的连接：旧连接上攒的快照、没确认的操作、预测都作废，从服务器的第一个快照重新对
    this.snaps = []; this.queue = []; this.unacked = []; this.synced = false; this.lastTick = 0;
    // 服务器换了模式（管理界面里改的，相当于原版换地图）：本机装状态的盒子按新模式重新摆一遍
    // 服务器换了地图：本机也换（加载地图、重新开局，里面会重新调 begin）。这期间收到的快照先攒着
    if (this.taken && this.map !== mapBefore && this.options.changeMap) { this.taken = false; this.predictor = null; await this.options.changeMap(this.map); if (pc !== this.pc) throw new Error('换地图的时候连接又断了'); this.snaps = []; this.queue = []; this.synced = false; }
    else if (this.taken && this.mode !== modeBefore) this.remode();
    // 角色对象尽量还用原来的：别处可能拿着它的引用，人物的动作状态也跟着对象走。
    // 坐回了原来的房间，所有人的对象都留着；进的是新房间，只留我自己的那个（编号变了就挪到新编号下）。
    const mine = this.taken ? this.sim.state.player : null;
    if (!this.resumed) this.byServer.clear();
    if (mine) { for (const [id, actor] of this.byServer) if (actor === mine) this.byServer.delete(id); this.byServer.set(this.myId, mine); }
    if (this.taken && this.template) { this.predictor = this.options.predict === false ? null : new Predictor(this.sim, this.template); this.rebuild(); }
    this.lastSnapshotAt = performance.now();
    this.online = true;
    void this.readRoute(pc);
  }

  /** 重连以后发现服务器换了模式：和 begin 里做的一样，只是不重新接管购买那几个函数（已经接管过了） */
  private remode(): void {
    const sim = this.sim, s = sim.state;
    sim.start(this.mode);
    this.template = structuredClone(s.actors[0]);
    s.pickups = []; s.grenades = []; s.feed = [];
    s.sites = this.mode === 'demolition' ? getActiveMap().bombSites ?? s.sites : [];
    sim.events = [];
    this.byServer.clear(); this.roster = []; this.pickups = [];
  }

  /** 调试信息用：这条连接实际走的是哪两个地址（本机对局应该两头都是 127.0.0.1） */
  private async readRoute(pc: RTCPeerConnection): Promise<void> {
    try {
      await new Promise(resolve => setTimeout(resolve, 1500)); // 等它选定线路
      if (pc !== this.pc) return;
      const stats = await pc.getStats(), all = new Map<string, Record<string, unknown>>();
      stats.forEach((entry: Record<string, unknown>) => all.set(String(entry.id), entry));
      let pair: Record<string, unknown> | undefined;
      for (const entry of all.values()) if (entry.type === 'transport' && entry.selectedCandidatePairId) pair = all.get(String(entry.selectedCandidatePairId));
      if (!pair) for (const entry of all.values()) if (entry.type === 'candidate-pair' && entry.nominated && entry.state === 'succeeded') pair = entry;
      const end = (id: unknown): string => { const c = all.get(String(id)); return c ? (c.address || c.ip || '（浏览器不给看）') + ':' + c.port + ' ' + c.candidateType : '?'; };
      if (pair && pc === this.pc) this.route = '本机 ' + end(pair.localCandidateId) + ' ↔ 服务器 ' + end(pair.remoteCandidateId);
    } catch { /* 只是调试信息，拿不到就算了 */ }
  }

  /** 连接断了：自动重连，一直试到连上为止。 */
  private lost(reason: string): void {
    if (!this.online || this.closed) return;
    this.online = false;
    // 记下每次是因为什么、在什么时候判定断线的（调试信息里看得到），「没断网却重连」这种事要能查
    const s = this.sim.state;
    this.losses.push({ reason, route: this.route, connection: this.pc?.connectionState ?? '', ice: this.pc?.iceConnectionState ?? '', phase: s.phase, round: s.round, serverTime: +s.time.toFixed(1), sinceSnapshotMs: Math.round(performance.now() - this.lastSnapshotAt), packets: this.snapshotsSeen });
    if (this.losses.length > 20) this.losses.shift();
    console.warn('[net] 判定断线：' + reason, this.losses[this.losses.length - 1]);
    const old = this.pc; this.pc = null; this.state = null; this.events = null;
    try { old?.close(); } catch { /* 已经关了 */ }
    void this.reconnect();
  }
  private async reconnect(): Promise<void> {
    for (let attempt = 1; !this.closed; attempt++) {
      this.attempts = attempt;
      this.options.onStatus(this.relevel ? '服务器换了地图或者模式，正在重新进服…' : '和服务器的连接断了，正在重连（第 ' + attempt + ' 次尝试）…');
      if (this.retryNow) this.retryNow = false;
      try {
        // 重连时每次只等 8 秒：网络还没恢复时发出去的这一次是等不到回应的，早点放弃、再试一次，网络一恢复就能连上
        await this.open(8000);
        this.reconnects++;
        this.options.onStatus('已重新连上 · ' + (this.hostname || '房间 ' + this.options.room) + (this.relevel ? '（新的一局）' : this.resumed ? '（回到原来的位置）' : '（原来的位置没有了，重新进的房间）'));
        this.relevel = false;
        return;
      } catch (error) {
        this.attemptErrors.push(attempt + ': ' + (error instanceof Error ? error.message : String(error))); if (this.attemptErrors.length > 10) this.attemptErrors.shift();
        // 被封禁、或者不肯输密码：不再试了，把原因留在屏幕上
        if (this.closed) { this.options.onStatus('连接失败：' + (error instanceof Error ? error.message : String(error)) + '，不再重连'); return; }
        if (this.retryNow) continue;
        await new Promise(resolve => setTimeout(resolve, Math.min(4000, 800 + attempt * 400)));
      }
    }
  }

  /** 开局：接管本机的游戏状态。在 simulation.start() 之后调用。 */
  begin(): void {
    const sim = this.sim, s = sim.state;
    sim.start(this.mode);
    this.template = structuredClone(s.actors[0]);
    s.pickups = []; s.grenades = []; s.feed = [];
    s.sites = this.mode === 'demolition' ? getActiveMap().bombSites ?? s.sites : [];
    sim.events = [];
    this.byServer.clear(); this.queue = []; this.taken = true;
    this.forwardCommands();
    this.predictor = this.options.predict === false ? null : new Predictor(sim, this.template);
    this.rebuild();
  }

  chat(text: string): void { this.reliable({ t: 'chat', text }); }
  /** 改名（控制台的 name 指令）。改不改得成由服务器定，成了会随名单发回来 */
  rename(name: string): void { this.reliable({ t: 'name', name }); }
  /** 控制台里的 kill：自杀（成不成由服务器定） */
  suicide(): void { this.reliable({ t: 'kill' }); }
  /** 远程管理（原版的 rcon）：带着密码发一条服务器指令，输出从 onRcon 回来 */
  rcon(password: string, line: string): void { if (this.events?.readyState === 'open') this.reliable({ t: 'rcon', password, line }); else this.options.onRcon?.(['现在没有连着服务器']); }
  /** 换队（M 键的选队伍菜单）。换不换得成、什么时候上场由服务器定 */
  team(team: Team): void { this.reliable({ t: 'team', team }); }
  /** 电台：自己这边界面已经显示了，这里发给队友 */
  radio(text: string, file: string): void { this.reliable({ t: 'radio', text, file }); }
  /** 喷漆：自己这边已经贴上了，这里告诉其他人 */
  spray(position: number[], quaternion: number[]): void { this.reliable({ t: 'spray', p: position, q: quaternion }); }

  /**
   * 本机的 simulation 只是装状态的盒子，它那几个「下命令」的方法（买东西、买子弹、买夜视仪、电台指令）在联网时改成发给服务器。
   * 界面代码（购买菜单、图形商店、F1、F2）还是照旧调 simulation.purchase(...)，不用知道是不是在联网。
   * 返回值是「按现在看到的钱和状态，这一下应该买得成」——真正成不成由服务器定，结果随下一个快照回来。
   */
  private forwardCommands(): void {
    const sim = this.sim;
    // 刚发出去、服务器还没回话的那几笔先从钱里扣掉再估，连着买好几样（F1 自动购买）时才不会都以为买得起
    let spent = 0, spentAt = 0;
    const budget = (): number => { if (performance.now() - spentAt > 700) spent = 0; return sim.state.player.money - spent; };
    const spend = (amount: number): void => { spent += amount; spentAt = performance.now(); };
    sim.purchase = (item: ArsenalItem, actor = sim.state.player): boolean => {
      const s = sim.state;
      if (actor !== s.player || !this.online || !purchaseWindow(s, actor, item).allowed || !itemAvailability({ ...actor, money: budget() }, item).allowed) return false;
      spend(itemPrice(item)); this.reliable({ t: 'buy', item });
      return true;
    };
    sim.purchaseAmmo = (slot: 1 | 2, full = false, actor = sim.state.player): number => {
      const s = sim.state, kind = sim.gunInSlot(slot, actor), clip = kind && AMMO_CLIPS[kind];
      if (actor !== s.player || !this.online || !kind || !clip || !purchaseWindow(s, actor).allowed) return 0;
      let reserve = actor.guns[kind].reserve, money = budget(), cost = 0;
      while (reserve < LOADOUTS[kind].reserve && money >= clip.price) { reserve += clip.rounds; money -= clip.price; cost += clip.price; if (!full) break; }
      if (cost) { spend(cost); this.reliable({ t: 'ammo', slot, full }); }
      return cost;
    };
    sim.purchaseNightVision = (actor = sim.state.player): boolean => {
      if (actor !== sim.state.player || !this.online || actor.nightVision || !purchaseWindow(sim.state, actor).allowed || budget() < 1250) return false;
      spend(1250); this.reliable({ t: 'nightvision' });
      return true;
    };
    // 电台指令是让机器人队友照做的；房间里现在没有机器人，没有人要回话
    sim.radioOrder = () => [];
  }

  /** 每一帧（每个 1/60 秒的小步）调用一次，代替 simulation.update。 */
  step(dt: number, input: PlayerInput): void {
    const s = this.sim.state;
    if (!this.taken || s.phase === 'menu') return;
    const me = s.player, alive = me.health > 0 && this.online;
    if (alive) {
      const sensitivity = s.settings.sensitivity;
      this.yaw = wrap(this.yaw + input.lookDX * sensitivity + (input.gyroDX ?? 0));
      this.pitch = clampPitch(this.pitch + input.lookDY * sensitivity + (input.gyroDY ?? 0));
      if (input.centerView) this.pitch = 0;
      addEdges(this.edges, input);
    }
    // 固定每 1/60 秒出一条操作，和服务器的步长一样：这样本机先走的那一步和服务器后来算的那一步是同一回事，才对得上
    this.tickClock += dt;
    let ticks = 0;
    // 断线重连的这段时间不出操作（人在服务器上已经不在场了），画面停在最后的样子
    if (!this.online) this.tickClock = 0;
    while (this.tickClock >= STEP - 1e-9 && ticks < 4) { this.tickClock -= STEP; ticks++; this.tick(input, alive); }
    if (this.tickClock > STEP * 4) this.tickClock = 0; // 卡了很久：欠的那些步不追了
    if (ticks) this.send();
    this.clock += dt;
    this.apply(dt);
  }

  /** 出一条操作：记下来等服务器确认，并且先在本机走一步。 */
  private tick(input: PlayerInput, alive: boolean): void {
    const cmd = makeCmd(++this.seq, this.yaw, this.pitch, alive ? input : EMPTY_INPUT, alive && this.sim.scoped, alive ? this.edges : [0, 0, 0, 0], alive && !!this.options.flashlight?.());
    this.edges = [0, 0, 0, 0];
    this.unacked.push(cmd); if (this.unacked.length > MAX_CMDS_PER_PACKET) this.unacked.shift();
    if (alive) this.predictor?.advance(cmd);
  }

  private send(): void {
    if (this.state?.readyState !== 'open' || !this.unacked.length) return;
    const msg: InputMsg = { t: 'in', c: this.unacked, a: this.lastTick || undefined };
    const now = performance.now();
    if (this.options.fps && now - this.fpsSentAt > 1000) { this.fpsSentAt = now; msg.f = Math.round(this.options.fps()); }
    const lag = this.options.lag, state = this.state, data = JSON.stringify(msg);
    if (lag) { if (Math.random() * 100 >= lag.loss) setTimeout(() => { try { if (state.readyState === 'open') state.send(data); } catch { /* 通道正在关 */ } }, lag.ms + Math.random() * lag.jitter); return; }
    try { state.send(data); } catch { /* 通道正在关 */ }
  }
  private reliable(msg: ClientMsg): void { if (this.events?.readyState === 'open') this.events.send(JSON.stringify(msg)); }

  /** 页面在后台时上一次补发「我还在」是什么时候 */
  private hiddenSentAt = 0;
  /**
   * 页面在后台时每秒补发一条空操作，免得服务器按「太久没消息」（sv_timeout，默认 15 秒）把人踢掉。
   * 定时器会调它，**每收到一个快照也调它**：标签页放到后台超过 5 分钟，浏览器会把定时器压到一分钟才响一次，光靠定时器就断了——
   * 实测过（2026-11-26）：人切去看手机，电脑上的那个玩家 5 分钟后开始每十几秒被踢一次、又马上自己连回来。快照是服务器推过来的，不受这个限制。
   */
  private keepAlive(): void {
    if (typeof document === 'undefined' || !document.hidden || !this.online || !this.taken) return;
    const now = performance.now();
    if (now - this.hiddenSentAt < 1000) return;
    this.hiddenSentAt = now; this.tick(EMPTY_INPUT, false); this.send();
  }

  /**
   * 解一个二进制快照。解不了（要对比的那个已经不在了、包坏了）返回 null，当这个包丢了：
   * 我们不会确认它，服务器接着对着我们确认过的旧的写；旧的太旧了它会自己改成写全的。
   */
  private unwire(bytes: Uint8Array): SnapshotMsg | null {
    const msg = decodeSnapshot(bytes, tick => this.wireSnaps.get(tick));
    if (!msg) return null;
    this.wireSnaps.set(msg.tick, msg);
    // 服务器只对着 2 秒以内的写，这里留 6 秒的
    if (this.wireSnaps.size > 160) for (const tick of [...this.wireSnaps.keys()]) if (tick < msg.tick - 360 || tick > msg.tick + 360) this.wireSnaps.delete(tick);
    return structuredClone(msg);
  }

  private onSnapshot(msg: SnapshotMsg): void {
    this.keepAlive();
    this.lastSnapshotAt = performance.now(); this.snapshotsSeen++; if (msg.tick > this.lastTick || msg.tick < this.lastTick - 600) this.lastTick = msg.tick;
    const newest = this.snaps[this.snaps.length - 1];
    if (newest && msg.tick <= newest.tick) return; // 迟到的旧快照
    // 服务器重新开局（回合制里人齐了开打、一场比赛打完再开）时，游戏时间从 0 重新算。旧钟点下的快照不能再拿来插值，
    // 排着队的事件也不能按旧钟点等：否则「回合开始、出生」要晚好几秒才生效，生效的那一下还会把正按着的键清掉。
    if (newest && msg.time < newest.time - .5) { this.snaps = []; this.synced = false; for (const queued of this.queue) queued.at = Math.min(queued.at, msg.time); }
    if (msg.pickups) this.pickups = msg.pickups;
    // 计分板上的延迟（每秒来一次）：直接记在角色上
    if (Array.isArray(msg.pings)) for (const [id, ms] of msg.pings) { const who = this.byServer.get(id); if (who && who.ping !== 'bot' && Number.isFinite(ms)) who.ping = Math.max(0, Math.round(ms)); }
    this.snaps.push(msg); if (this.snaps.length > 12) this.snaps.shift();
    this.unacked = this.unacked.filter(cmd => cmd[CMD.seq] > msg.seq);
    // 预测：拿服务器「用完第 seq 条操作之后」的位置来对
    const mine = msg.actors.find(row => row[ACTOR.id] === this.myId);
    if (this.predictor && mine) {
      if (mine[ACTOR.health] > 0) this.predictor.reconcile(msg.seq, msg.you.move, { weapon: WEAPON_KINDS[mine[ACTOR.weapon]] ?? 'knife', spawnedAt: mine[ACTOR.spawnedAt] });
      else this.predictor.stop();
    }
    // 对表：服务器时间 = 本机时钟 + offset。差得多就直接对上，差得少慢慢靠过去，免得画面时间忽快忽慢
    const target = msg.time - this.clock;
    if (!this.synced || Math.abs(target - this.offset) > .25) { this.offset = target; this.synced = true; } else this.offset += (target - this.offset) * .05;
    for (const event of msg.fx) this.queue.push({ at: msg.time, event });
  }

  private onReliable(msg: ServerMsg): void {
    if (msg.t === 'peers') { this.roster = msg.peers; if (this.taken) this.rebuild(); }
    else if (msg.t === 'events') { const at = (this.snaps[this.snaps.length - 1]?.time ?? 0) + .03; for (const event of msg.ev) this.queue.push({ at, event }); }
    else if (msg.t === 'chat') this.options.onChat(msg.from, msg.text);
    // 换了位置（换队成功）：我现在是另一个角色了，本机的角色表和预测都重新来
    else if (msg.t === 'seat') {
      // 我的角色对象不换，挪到新编号下；原来在那个编号下的对象（被我顶掉的机器人）换到我原来的编号下
      const mine = this.sim.state.player, displaced = this.byServer.get(msg.id);
      if (this.taken && this.byServer.get(this.myId) === mine) { if (displaced) this.byServer.set(this.myId, displaced); else this.byServer.delete(this.myId); this.byServer.set(msg.id, mine); }
      this.myId = msg.id;
      if (this.taken && this.template) { this.predictor = this.options.predict === false ? null : new Predictor(this.sim, this.template); this.rebuild(); } }
    else if (msg.t === 'radio') { const who = this.byServer.get(msg.id); if (who) this.options.onRadio?.(who.name, msg.text, msg.file); }
    else if (msg.t === 'spray') { const who = this.byServer.get(msg.id); if (who && who !== this.sim.state.player) this.options.onSpray?.(who.id, msg.p, msg.q); }
    else if (msg.t === 'rules') setRules(msg.rules);
    else if (msg.t === 'rcon') this.options.onRcon?.(Array.isArray(msg.out) ? msg.out.map(String) : []);
    else if (msg.t === 'error' && msg.code === 'replaced') { this.closed = true; this.online = false; this.options.onStatus(msg.message + '，这个窗口不再重连'); }
    // 被踢、被封、服务器关了：不再重连。换地图 / 换模式：服务器会断开这条连接，照常自动重连，进的是新的一局
    else if (msg.t === 'error' && (msg.code === 'kicked' || msg.code === 'banned' || msg.code === 'shutdown')) { this.closed = true; this.online = false; this.options.onStatus(msg.message + '，不再重连'); }
    else if (msg.t === 'error' && msg.code === 'changelevel') { this.relevel = true; this.options.onStatus(msg.message); }
  }

  /** 按服务器的名单重排本机的角色：我是 0 号，其余按服务器编号排在后面。 */
  private rebuild(): void {
    const s = this.sim.state; if (!this.template) return;
    const ids = [this.myId, ...this.roster.map(p => p.id).filter(id => id !== this.myId).sort((a, b) => a - b)];
    for (const id of [...this.byServer.keys()]) if (!ids.includes(id)) this.byServer.delete(id);
    s.actors = ids.map((id, index) => {
      const entry = this.roster.find(p => p.id === id);
      let actor = this.byServer.get(id);
      if (!actor) { actor = structuredClone(this.template!); // 别人在第一份状态到之前先不显示；自己不能标成「不在场」，界面的排名要找得到自己
        Object.assign(actor, { health: 0, active: id === this.myId }); this.byServer.set(id, actor); }
      const team = entry?.team ?? actor.team;
      // 延迟：机器人标成 'bot'；真人沿用已经量到的，还没量到是 -1（这个编号原来是机器人、现在换成了真人，也从 -1 起）
      const ping = entry?.bot ? 'bot' as const : typeof actor.ping === 'number' ? actor.ping : -1;
      return Object.assign(actor, { id: index, name: entry?.name ?? this.options.name, team, faction: team === 'blue' ? 'ct' : 't', player: index === 0, ping });
    });
    s.player = s.actors[0]; s.spectating = null;
    this.options.onRoster();
  }

  /** 把服务器的状态写进本机：位置在前后两个快照之间插值，其余的直接用较新的那个。 */
  private apply(dt: number): void {
    const s = this.sim.state, snaps = this.snaps;
    s.hitMarker = Math.max(0, s.hitMarker - dt);
    if (!snaps.length) return;
    const renderTime = this.clock + this.offset - INTERP_DELAY;
    let index = snaps.length - 1; while (index > 0 && snaps[index - 1].time > renderTime) index--;
    const b = snaps[index], a = snaps[index - 1] ?? b;
    const t = b.time > a.time ? Math.max(0, Math.min(1, (renderTime - a.time) / (b.time - a.time))) : 1;
    s.time = renderTime;
    // 对局进行到哪了：阶段、回合、钟。团队死斗的钟往上走，回合制的往下走；快照之间按画面时间补上
    const newest = snaps[snaps.length - 1];
    // 比分和阶段要出自同一个快照：比分要是用晚 0.1 秒的那个，「比赛结束」的那一下会先亮出旧比分再跳成新的
    s.blueScore = newest.score[0]; s.redScore = newest.score[1];
    s.phase = newest.phase; s.round = newest.round; s.winner = newest.winner ?? null; s.roundReason = newest.reason;
    s.roundTime = Math.max(0, b.clock + (renderTime - b.time) * (hasRespawns(s.mode) && s.phase !== 'roundEnd' ? 1 : -1));
    if (b.bomb) {
      const local = (id: number | null | undefined) => id === null || id === undefined ? null : this.byServer.get(id)?.id ?? null;
      s.bomb = { ...b.bomb, carrierId: local(b.bomb.carrierId), defuserId: local(b.bomb.defuserId), planterId: local(b.bomb.planterId) };
      for (const [id, actor] of this.byServer) actor.hasBomb = id === b.bomb.carrierId && b.bomb.status === 'carried';
    }
    for (const row of b.actors) {
      const actor = this.byServer.get(row[ACTOR.id]); if (!actor) continue;
      const before = a.actors.find(other => other[ACTOR.id] === row[ACTOR.id]);
      // 复活、传送：不在两点之间滑过去，直接到位
      const smooth = before && before[ACTOR.spawnedAt] === row[ACTOR.spawnedAt] && Math.hypot(row[ACTOR.x] - before[ACTOR.x], row[ACTOR.z] - before[ACTOR.z]) < 4 ? before : row;
      actor.x = lerp(smooth[ACTOR.x], row[ACTOR.x], t); actor.y = lerp(smooth[ACTOR.y], row[ACTOR.y], t); actor.z = lerp(smooth[ACTOR.z], row[ACTOR.z], t);
      if (actor === s.player) { actor.yaw = this.yaw; actor.pitch = this.pitch; }
      else { actor.yaw = wrap(smooth[ACTOR.yaw] + wrap(row[ACTOR.yaw] - smooth[ACTOR.yaw]) * t); actor.pitch = lerp(smooth[ACTOR.pitch], row[ACTOR.pitch], t); }
      unpackActor(row, actor, renderTime);
      actor.active = true;
      // 换弹进度每秒只来 20 次，中间补上，手上的动作才连续（自己的在下面的 applySelf 里）
      if (actor !== s.player && smooth !== row && smooth[ACTOR.reload] > row[ACTOR.reload] && row[ACTOR.reload] > 0) actor.guns[actor.weapon].reloadLeft = lerp(smooth[ACTOR.reload], row[ACTOR.reload], t);
    }
    const me = s.player;
    this.applySelf(a.you, b.you, t, me);
    // 冻结时间（mp_freezetime）：本机的状态里也记一下，界面要用（比如这时不提示「可以安放 C4」）
    s.freezeUntil = newest.you.move[7] & 4 ? s.time + .25 : 0;
    // 自己活着时，位置和「在走 / 蹲着 / 在空中」用本机预测的，不等服务器
    const predictor = this.predictor;
    if (predictor?.ready && me.health > 0) {
      const at = predictor.view(this.tickClock / STEP, dt), body = predictor.body;
      me.x = at.x; me.y = at.y; me.z = at.z;
      me.crouched = body.crouched; me.climbing = !!body.climbing; me.moving = body.moving; me.moveSpeed = body.moveSpeed; me.sprinting = !!body.sprinting;
      me.verticalSpeed = body.verticalSpeed; me.groundY = at.y - ((body.y ?? 0) - (body.groundY ?? 0));
    }
    s.weaponSelect = me.health > 0 ? snaps[snaps.length - 1].you.select : undefined;
    s.pickups = this.pickups ?? [];
    s.grenades = b.grenades.map(g => {
      const before = a.grenades.find(other => other.id === g.id) ?? g;
      return { ...g, ownerId: this.byServer.get(g.ownerId)?.id ?? 0, x: lerp(before.x, g.x, t), y: lerp(before.y, g.y, t), z: lerp(before.z, g.z, t) };
    });
    s.spectating = me.health > 0 ? null : s.actors.find(other => other !== me && other.team === me.team && other.health > 0 && other.active !== false) ?? null;
    s.totalKills = me.kills; s.totalDeaths = me.deaths;
    s.feed = s.feed.filter(entry => s.time - entry.at < 10);
    // 到点的事件放出来，交给画面和声音
    if (this.queue.length > 400) this.queue.splice(0, this.queue.length - 400);
    let released = 0; while (released < this.queue.length && this.queue[released].at <= renderTime) released++;
    for (const { event } of this.queue.splice(0, released)) this.release(event);
  }

  /** 只属于我的那部分：子弹、钱用较新的；换枪动作、后坐力、换弹进度这些连续变化的量也做插值，否则每秒只动 20 下 */
  private applySelf(a: SelfState, b: SelfState, t: number, me: Actor): void {
    unpackSelf(b, me);
    if (a === b) return;
    if (a.weaponSwitch && me.weaponSwitch && a.weaponSwitch.displayed === me.weaponSwitch.displayed && a.weaponSwitch.phase === me.weaponSwitch.phase)
      me.weaponSwitch = { ...me.weaponSwitch, depth: lerp(a.weaponSwitch.depth, me.weaponSwitch.depth, t), rackProgress: lerp(a.weaponSwitch.rackProgress, me.weaponSwitch.rackProgress, t) };
    if (a.cs && me.cs && a.cs.weapon === me.cs.weapon) me.cs = { ...me.cs, punchX: lerp(a.cs.punchX, me.cs.punchX, t), punchY: lerp(a.cs.punchY, me.cs.punchY, t) };
    const before = a.guns[me.weapon], gun = me.guns[me.weapon];
    if (before && before[2] > gun.reloadLeft && gun.reloadLeft > 0) gun.reloadLeft = lerp(before[2], gun.reloadLeft, t);
  }

  /** 服务器的事件 → 本机的事件：编号换成本机的，顺手更新准星命中提示、受伤方向、击杀栏 */
  private release(event: NetEvent): void {
    const s = this.sim.state, me = s.player;
    const local = (id: number | undefined) => id === undefined ? undefined : this.byServer.get(id)?.id;
    const actorId = local(event.actorId), targetId = local(event.targetId);
    if (event.actorId !== undefined && actorId === undefined || event.targetId !== undefined && targetId === undefined) return; // 这个人已经走了
    const out: GameEvent = { ...event, actorId, targetId };
    if (event.type === 'respawn' && actorId === 0 && event.yaw !== undefined) { this.yaw = event.yaw; this.pitch = 0; me.yaw = this.yaw; me.pitch = 0; }
    if (event.type === 'hit') {
      if (actorId === 0 && targetId !== 0) s.hitMarker = .14;
      if (targetId === 0) s.damageAngle = Math.atan2(-(event.normalX ?? 0), -(event.normalZ ?? 0)) + me.yaw;
    }
    if (event.type === 'kill' && actorId !== undefined && targetId !== undefined) {
      const killer = s.actors[actorId], victim = s.actors[targetId];
      s.feed.push({ killer: killer !== victim ? killer.name : event.punish ? '误杀队友的处罚' : event.suicide ? '自杀' : '自己的手雷', victim: victim.name, team: killer.team, headshot: !!event.headshot, at: s.time });
    }
    this.sim.events.push(out);
  }

  /** 调试用：现在的连接和同步情况 */
  diagnostics() {
    const newest = this.snaps[this.snaps.length - 1];
    return { myId: this.myId, route: this.route, online: this.online, resumed: this.resumed, reconnects: this.reconnects, attempts: this.attempts, losses: this.losses, attemptErrors: this.attemptErrors, stalls: this.stalls, worstStallMs: this.worstStallMs, sinceSnapshotMs: Math.round(performance.now() - this.lastSnapshotAt), closed: this.closed, roster: this.roster, snapshots: this.snaps.length, tick: newest?.tick, serverTime: newest?.time, renderTime: +(this.clock + this.offset - INTERP_DELAY).toFixed(3), pending: this.unacked.length, seq: this.seq, ackSeq: newest?.seq, last: this.unacked[this.unacked.length - 1], predict: this.predictor ? { ready: this.predictor.ready, corrections: this.predictor.corrections, snaps: this.predictor.snaps, lastError: +this.predictor.lastError.toFixed(4), worstError: +this.predictor.worstError.toFixed(3), waiting: this.predictor.pending } : null, connection: this.pc?.connectionState, yaw: this.yaw, pitch: this.pitch };
  }
  /** 调试用：假装网络断了（本机直接把连接关掉，不通知服务器），看重连 */
  drop(): void { try { this.pc?.close(); } catch { /* 已经关了 */ } this.lost('调试：本机主动断开'); }
  /** 调试用：直接设视角（自动测试里没有真鼠标） */
  look(yaw: number, pitch: number): void { this.yaw = wrap(yaw); this.pitch = clampPitch(pitch); }
}

/** 对局服务器是不是就在这台电脑上（网址写的是 127.0.0.1 / localhost） */
export function isLocalUrl(url: string): boolean {
  try { const host = new URL(url).hostname; return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1'; } catch { return false; }
}
