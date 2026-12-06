import { Simulation } from '../src/game/simulation';
import { getActiveMap } from '../src/game/map';
import { isAirborne } from '../src/game/jump';
import { SPAWN_PROTECTION } from '../src/game/deathmatch';
import { hasRespawns } from '../src/game/offlineModes';
import type { Actor, Team } from '../src/game/types';
import { ITEM_PRICES, LOADOUTS, type ArsenalItem } from '../src/game/loadouts';
import { RULES } from '../src/game/rules';
import { decodeSnapshot, encodeSnapshot, WIRE_VERSION } from './codec.js';
import { asText, CMD, EDGE, HELD, ROOM_SLOTS, SNAPSHOT_RATE, TICK_RATE, carryEdges, cleanCmd, cmdInput, isCosmetic, packActor, packSelf, r3deep, type Cmd, type InputMsg, type NetEvent, type NetMode, type RosterEntry, type ServerMsg, type SnapshotMsg } from './protocol.js';

export interface Peer {
  id: string;
  name: string;
  /** 这个人在游戏逻辑里是几号角色 */
  actorId: number;
  /** 这个窗口的身份（掉线重连时用来认人）；没给就是空的，掉线后不留位置 */
  token: string;
  /** 收到了、还没用的操作，从旧到新。每一步用掉一条 */
  queue: Cmd[];
  /** 断粮时欠下、还没补走的步数（见 nextCmd） */
  debt: number;
  /** 客户端自己报的帧率（没报过是 -1） */
  fps: number;
  /** 最近一次「人在操作」是什么时候（按键、鼠标有变化）；mp_autokick 用它判断挂机 */
  activeAt: number;
  /** 上一条操作的样子，用来看有没有变化 */
  shape: string;
  /** 最后用掉的那一条；队列空了（包晚到）就照它「一直按着」的部分再走一步 */
  last: Cmd;
  /** 收到的最大编号（旧包、重发的包里编号不大于它的都不要） */
  received: number;
  /** 队列里连续多少步都压着三条以上 */
  backlog: number;
  /** 最近一次收到输入的时间（毫秒），太久没来就当他松开了所有键 */
  lastSeen: number;
  /** 地上的枪发给他的是第几版（见 Room.snapshot） */
  pickupsSent: number;
  /** 这个浏览器的长期身份和来的 IP（专用服务器的 status、封禁用；没给就是空的），进服的时刻（毫秒） */
  uid: string;
  ip: string;
  joinedAt: number;
  /** 延迟（毫秒）：最近一秒里量到的最小的来回时间；还没量到是 -1。pingLow 是正在攒的这一秒 */
  ping: number;
  pingLow: number;
  /** 快照给他发二进制加增量（他进服时报的版本和 codec.ts 的 WIRE_VERSION 一样）；否则发 JSON */
  wire: boolean;
  /** 发二进制的人：最近发给他的快照，按第几步存（存的是照着发出去的字节解回来的那一份，和他那头解出来的一样）；写增量时拿来对比 */
  sent: Map<number, SnapshotMsg>;
  /** 他确认收到过的最新一个快照是第几步的（0 是还没有）。增量只对着确认过的写，没确认的那些可能丢了 */
  acked: number;
}
/** 进服时带的身份信息。wire 是他认得的二进制快照版本（OfferRequest.wire） */
export interface PeerMeta { uid?: string; ip?: string; wire?: number }

export interface RoomHooks {
  /** 可靠通道 */
  send: (peerId: string, msg: ServerMsg) => void;
  /** 不保证送达的通道。给了 bytes 就发 bytes（二进制加增量的快照，内容和 msg 一样），没给就把 msg 写成 JSON 发 */
  sendState: (peerId: string, msg: SnapshotMsg, bytes?: Uint8Array) => void;
  /** 同一个身份从新的连接进来了：旧的那条连接该关掉 */
  replaced?: (peerId: string) => void;
}
export interface RoomOptions {
  /** 所有人都出生在同一片空地上（匪徒出生点那一块），面朝最近的对手。样品阶段方便两个人互相找到。 */
  near?: boolean;
  /** 调试用：爆破模式里真人每回合直接出生在 A 包点上，匪徒在包点中间，反恐队员在旁边两米。只为了不用跑半张图就能试安放和拆除 */
  site?: boolean;
  seed?: number;
  /** 掉线后位置留多久（毫秒），默认一分钟 */
  holdMs?: number;
  /** 模式：团队死斗（默认）或者爆破 */
  mode?: NetMode;
  /** 每队想要几个人，真人不够的用机器人补；0（默认）是不要机器人 */
  bots?: number;
  /** 专用服务器：房间里没人了也不关，只是停着不算（原版的服务器休眠） */
  persistent?: boolean;
  /** 专用服务器：服务器名和进服公告，随 welcome 发给客户端 */
  hostname?: string;
  motd?: string;
}
/** 一场比赛打完（有一队先赢了 3 回合）以后，过这么多步重新开一场 */
const REMATCH_TICKS = 8 * TICK_RATE;
/** 喷漆照原版服务器的默认：同一个人 30 秒才能喷一次 */
const SPRAY_SECONDS = 30;
/** 给掉线的人留着的位置 */
interface Hold { actorId: number; name: string; saved: Actor; until: number }

const SNAPSHOT_EVERY = TICK_RATE / SNAPSHOT_RATE;
/** 发二进制快照的人：发出去的快照留多少步（2 秒）当增量的对比。他确认的那个比这还旧，就给他写全的 */
const SENT_KEEP_TICKS = TICK_RATE * 2;
/** 这么久没收到输入，就当他什么键都没按（暂停、切到别的窗口、网络断了） */
const INPUT_TIMEOUT_MS = 300;
/**
 * 队列里最多压几条，再多才把旧的跳过（里面「按一下」的键留着）。跳过一条 = 客户端已经走了的一步服务器没走，客户端就要被校正一次（跑动时一次 9 厘米），
 * 所以这个数要给足：帧率低的客户端（手机 30 帧一帧出两条、20 帧出三条）加上网络抖动，一口气到五六条是常事。
 * 原来是 4：手机联机时不停地被校正，「跑起来抽帧、手在跳」（2026-11-26 用户反馈，压慢处理器加模拟延迟复现：3 秒校正 13～21 次）。
 */
const MAX_QUEUE = 24;
/**
 * 队列里留一两条是好事：客户端一帧出一条或两条，到得有早有晚，手里有存货这一步才不会断粮（断粮就得照旧的再走一步，客户端的预测就要校正一次）。
 * 只有一直压着三条以上、压了这么多步，才跳过一条把延迟收回来。
 */
const BACKLOG_TICKS = TICK_RATE * 2;
/**
 * 断粮（这一步该用的操作还没送到）时欠下的步数，最多记这么多（1/3 秒）。欠的步数等操作到了再补走；
 * 卡了更久的人不补那么多，免得一口气瞬移一大段。
 * 原来是 6（0.1 秒）：公网、手机网络上隔 0.1～0.3 秒才来一批是常事，补不完的那几条就一直压在队列里，隔两秒被跳过一条、校正一次。
 * 这同时也是「一步里最多能连着走几条」的上限，客户端发得比 60 条/秒快也占不到便宜（没欠账就一步只走一条）。
 */
const MAX_DEBT = 20;

/**
 * 一个房间 = 一场对局：持有一个 Simulation，每秒 60 步，每一步给每个人用掉一条操作，每秒 20 次把结果发出去。
 * 地图是进程里唯一的一张（回廊），由 server/index.ts 在启动时装好。模式（团队死斗 / 爆破）和机器人数量在开房间时定。
 */
export class Room {
  readonly id: string;
  readonly peers = new Map<string, Peer>();
  readonly sim: Simulation;
  private tick = 0;
  private fx: NetEvent[] = [];
  /** 地上的枪：内容变了版本号加一 */
  private pickupsText = '';
  /** 发出去的那一份地上的枪（数留到三位小数的复制品），内容变了才换新的 */
  private pickupsOut: SnapshotMsg['pickups'] = [];
  private pickupsVersion = 0;
  /** 掉线的人：按身份记着他的位置和当时的样子，回来时还给他 */
  private holds = new Map<string, Hold>();
  /** 每个人最新的一处喷漆（后进房间的人也看得到），和他上次喷的时间 */
  private sprays = new Map<number, { p: number[]; q: number[]; at: number }>();
  readonly mode: NetMode;
  bots: number;
  /** 服务器可以随时改的几项（专用服务器的 maxplayers、mp_flashlight、decalfrequency） */
  readonly settings = { maxPlayers: ROOM_SLOTS, flashlight: true, spraySeconds: SPRAY_SECONDS };
  hostname: string;
  motd: string;
  /** 比赛是在第几步打完的（0 是还没打完） */
  private endedAt = 0;
  /** 最近几个快照是什么时候发出去的（步数 → 毫秒），量延迟用 */
  private snapSentAt = new Map<number, number>();

  constructor(id: string, private readonly hooks: RoomHooks, private readonly onEmpty: (id: string) => void, private readonly options: RoomOptions = {}) {
    this.id = id;
    this.hostname = options.hostname ?? '';
    this.motd = options.motd ?? '';
    this.sim = new Simulation(options.seed ?? (Date.now() >>> 0));
    this.sim.netSlots = ROOM_SLOTS;
    // 用户定的默认：按数字键直接换枪（见 docs/decisions.md）
    this.sim.fastSwitch = true;
    this.mode = options.mode === 'demolition' ? 'demolition' : 'deathmatch';
    this.bots = Math.max(0, Math.min(ROOM_SLOTS / 2, Math.floor(Number(options.bots) || 0)));
    this.sim.netQuota = this.bots;
    // 先开一次把位置摆出来，补上机器人，再正式开局（这样第一回合机器人就在场上）
    this.sim.start(this.mode);
    this.sim.netFill();
    this.sim.start(this.mode);
    this.sim.events = [];
    // 回合制的房间一开始如果有一队空着（没带机器人），先等着，人齐了再开局（见 step）
    this.sim.netWaiting = !hasRespawns(this.mode) && !(['blue', 'red'] as const).every(team => this.sim.state.actors.some(actor => actor.team === team && actor.active !== false));
  }

  /**
   * 进房间。token 是这个窗口的身份：
   *  - 同一个身份还连着（旧连接还没断干净）→ 新连接顶替旧的，人还在原地；
   *  - 同一个身份刚掉线、位置还留着 → 坐回去，队伍、战绩、钱不变；掉线时活着的话，枪、血、所在的地方也还给他；
   *  - 否则找个空位（留着的位置不占；房间满了才把留得最久的那个位置让出来）。
   */
  join(peerId: string, name: string, token = '', meta: PeerMeta = {}): Peer | null {
    const clean = name.replace(/[\u0000-\u001f]/g, '').slice(0, 24) || 'player';
    if (token) for (const old of this.peers.values()) if (old.token === token) {
      this.peers.delete(old.id); this.hooks.replaced?.(old.id);
      return this.seat(peerId, this.sim.state.actors[old.actorId], token, true, meta);
    }
    const hold = token ? this.holds.get(token) : undefined;
    if (hold) {
      this.holds.delete(token);
      const actor = this.sim.netJoin(hold.name, { seat: hold.actorId });
      if (actor) {
        const alive = this.restore(actor, hold.saved);
        this.sim.netFill(this.reserved()); // 他不在的时候替他的机器人撤掉
        const peer = this.seat(peerId, actor, token, true, meta);
        if (alive) this.broadcast({ t: 'events', ev: [{ type: 'respawn', actorId: actor.id, yaw: actor.yaw }] });
        return peer;
      }
    }
    // 人数上限（maxplayers）：只数真人；上面坐回自己原来位置的不算新来的
    if (this.peers.size >= this.settings.maxPlayers) return null;
    let actor = this.sim.netJoin(clean, { reserved: this.reserved() });
    if (!actor && this.holds.size) {
      const oldest = [...this.holds.entries()].sort((a, b) => a[1].until - b[1].until)[0][0];
      this.holds.delete(oldest);
      actor = this.sim.netJoin(clean, { reserved: this.reserved() });
    }
    if (!actor) return null;
    this.sim.netFill(this.reserved());
    // 回合制里，房间里来的第一个真人不用等这一回合（机器人自己在打的）打完：重新开局，他马上上场
    if (!hasRespawns(this.mode) && this.peers.size === 0) this.restart();
    return this.seat(peerId, actor, token, false, meta);
  }

  /** 给掉线的人留着的位置（别人和机器人都不占） */
  private reserved(): Set<number> { return new Set([...this.holds.values()].map(h => h.actorId)); }

  /** 重新开一场：比分清零，所有人回到出生点。位置（谁是真人、谁是机器人）不变。 */
  restart(): void { this.endedAt = 0; this.sim.start(this.mode); }

  /** 改机器人数量（每队凑够几个人）。多出来的机器人撤掉，不够的补上，新补的等下一次复活或者下一回合上场。 */
  setBots(perTeam: number): void {
    this.bots = Math.max(0, Math.min(ROOM_SLOTS / 2, Math.floor(Number(perTeam) || 0)));
    this.sim.netQuota = this.bots;
    this.sim.netFill(this.reserved());
    this.broadcast({ t: 'peers', peers: this.roster() });
  }

  /** 服务器说一句话（管理界面的 say），所有人的聊天栏里都看得到 */
  say(text: string, from = '服务器'): void {
    const line = asText(text).replace(/[\u0000-\u001f]/g, '').slice(0, 200);
    if (line) this.broadcast({ t: 'chat', from, text: line });
  }

  /** 对局规则改了：告诉所有人（购买菜单要按新的购买时间估算） */
  sendRules(): void { this.broadcast({ t: 'rules', rules: { ...RULES } }); }

  /** 改名。场上的名字和名单一起换。 */
  rename(peerId: string, name: string): boolean {
    const peer = this.peers.get(peerId), clean = asText(name).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
    if (!peer || !clean || clean === peer.name) return false;
    const old = peer.name;
    peer.name = clean; this.sim.state.actors[peer.actorId].name = clean; this.sim.netNames[peer.actorId] = clean;
    this.broadcast({ t: 'peers', peers: this.roster() });
    this.broadcast({ t: 'chat', from: '服务器', text: old + ' 改名为 ' + clean });
    return true;
  }

  /**
   * 换队。照 CS 的规矩：换过去以后要等下一次复活（团队死斗）或者下一回合（爆破）才上场，战绩和钱带过去。
   * 那一队有机器人就顶掉一个，没有就坐空位；那一队坐满了真人就换不了。
   */
  switchTeam(peerId: string, team: Team): boolean {
    const peer = this.peers.get(peerId);
    if (!peer || (team !== 'blue' && team !== 'red')) return false;
    const actor = this.sim.netSwitch(peer.actorId, team, this.reserved());
    if (!actor) { this.hooks.send(peerId, { t: 'chat', from: '服务器', text: this.sim.state.actors[peer.actorId].team === team ? '你已经在这一队了' : '那一队坐满了，换不过去' }); return false; }
    peer.actorId = actor.id; peer.queue = []; peer.debt = 0;
    this.hooks.send(peerId, { t: 'seat', id: actor.id });
    this.broadcast({ t: 'peers', peers: this.roster() });
    return true;
  }

  private seat(peerId: string, actor: Actor, token: string, resumed: boolean, meta: PeerMeta = {}): Peer {
    const peer: Peer = { id: peerId, name: actor.name, actorId: actor.id, token, queue: [], debt: 0, fps: -1, activeAt: Date.now(), shape: '', last: [0, actor.yaw, actor.pitch, 0, 0, 0, 0, 0, 0, 0], received: 0, backlog: 0, lastSeen: Date.now(), pickupsSent: -1, uid: meta.uid ?? '', ip: meta.ip ?? '', joinedAt: Date.now(), ping: -1, pingLow: Infinity, wire: meta.wire === WIRE_VERSION, sent: new Map(), acked: 0 };
    this.peers.set(peerId, peer);
    const dedicated = this.options.persistent ? { hostname: this.hostname, rules: { ...RULES }, motd: this.motd } : {};
    this.hooks.send(peerId, { t: 'welcome', id: actor.id, room: this.id, tickRate: TICK_RATE, snapshotRate: SNAPSHOT_RATE, map: getActiveMap().id, mode: this.mode, bots: this.bots, resumed, ...dedicated });
    this.broadcast({ t: 'peers', peers: this.roster() });
    for (const [id, spray] of this.sprays) this.hooks.send(peerId, { t: 'spray', id, p: spray.p, q: spray.q });
    return peer;
  }

  /** 把掉线时的样子还给坐回来的人。返回他是不是直接活着回来（否则照常等复活）。 */
  private restore(actor: Actor, saved: Actor): boolean {
    const time = this.sim.state.time;
    Object.assign(actor, { kills: saved.kills, deaths: saved.deaths, money: saved.money, nightVision: saved.nightVision });
    if (saved.health <= 0) return false;
    Object.assign(actor, {
      health: saved.health, armor: saved.armor, grenades: saved.grenades, grenadePurchases: saved.grenadePurchases, defuseKit: saved.defuseKit,
      inventory: [...saved.inventory], guns: structuredClone(saved.guns), weapon: saved.weapon, item: undefined, itemPrimed: false, weaponSwitch: undefined, cs: undefined,
      x: saved.x, y: saved.y, z: saved.z, groundY: saved.groundY, yaw: saved.yaw, pitch: saved.pitch, verticalSpeed: 0, velX: 0, velZ: 0, crouched: false, climbing: false, moving: false,
      respawnAt: 0, spawnedAt: time, spawnProtectionUntil: time + SPAWN_PROTECTION, shotTime: -10, hurtTime: -10, throwTime: -10,
    });
    for (const gun of Object.values(actor.guns)) { gun.reloadLeft = 0; gun.cooldown = 0; }
    return true;
  }

  /** 连接断了（或者人走了）：人从场上消失，位置按身份留一段时间。没有身份的直接空出来。 */
  disconnect(peerId: string, keep = true): void {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    this.peers.delete(peerId);
    // keep 为 false 是被踢出去的：位置不给他留
    if (peer.token && keep) this.holds.set(peer.token, { actorId: peer.actorId, name: peer.name, saved: structuredClone(this.sim.state.actors[peer.actorId]), until: Date.now() + (this.options.holdMs ?? 60000) });
    this.sim.netLeave(peer.actorId);
    this.sim.netFill(this.reserved());
    this.broadcast({ t: 'peers', peers: this.roster() });
  }

  /** 给掉线的人留着几个位置（调试和测试用） */
  get held(): number { return this.holds.size; }

  /** 收到一个输入包：里面是服务器还没确认的那些操作，从旧到新。包不保序、会重复，只收编号比见过的都大的。 */
  receiveInput(peerId: string, msg: InputMsg): void {
    const peer = this.peers.get(peerId);
    if (!peer || !Array.isArray(msg.c)) return;
    for (const raw of msg.c.slice(-32)) {
      const cmd = cleanCmd(raw);
      if (!cmd || cmd[CMD.seq] <= peer.received || peer.queue.length >= 64) continue;
      peer.received = cmd[CMD.seq];
      peer.queue.push(cmd);
      // 和上一条比，除了编号有任何不一样（走、转视角、按键），就算人在操作
      const shape = cmd.slice(1).join(',');
      if (shape !== peer.shape) { peer.shape = shape; peer.activeAt = Date.now(); }
    }
    peer.lastSeen = Date.now();
    if (typeof msg.f === 'number' && Number.isFinite(msg.f)) peer.fps = Math.max(0, Math.min(999, Math.round(msg.f)));
    // 延迟：客户端说它收到的最新快照是第 a 步的；从那个快照发出到现在就是一个来回（含客户端的一帧）。取一秒里最小的，去掉排队的抖动
    const sentAt = typeof msg.a === 'number' ? this.snapSentAt.get(msg.a) : undefined;
    if (sentAt !== undefined) peer.pingLow = Math.min(peer.pingLow, performance.now() - sentAt);
    // 增量快照：他说收到了第 a 步的那个，而且确实是发给过他的，以后就对着它写
    if (typeof msg.a === 'number' && msg.a > peer.acked && peer.sent.has(msg.a)) peer.acked = msg.a;
  }

  chat(peerId: string, text: string): void {
    const peer = this.peers.get(peerId), line = asText(text).replace(/[\u0000-\u001f]/g, '').slice(0, 200);
    if (peer && line) this.broadcast({ t: 'chat', from: peer.name, text: line });
  }

  /** 买东西：买不买得成（钱、购买时间、离出生区多远、带没带满）全由游戏逻辑判定，和单机是同一套规则。 */
  buy(peerId: string, item: string): boolean {
    const actor = this.actorOf(peerId);
    if (!actor || !(Object.hasOwn(LOADOUTS, item) || Object.hasOwn(ITEM_PRICES, item))) return false;
    return this.sim.purchase(item as ArsenalItem, actor);
  }
  buyAmmo(peerId: string, slot: number, full: boolean): number {
    const actor = this.actorOf(peerId);
    return actor && (slot === 1 || slot === 2) ? this.sim.purchaseAmmo(slot, !!full, actor) : 0;
  }
  buyNightVision(peerId: string): boolean {
    const actor = this.actorOf(peerId);
    return !!actor && this.sim.purchaseNightVision(actor);
  }

  /** 电台：发给活着说话的人的队友（自己那边已经显示了）。 */
  radio(peerId: string, text: string, file: string): void {
    const peer = this.peers.get(peerId), actor = this.actorOf(peerId);
    if (!peer || !actor || actor.health <= 0) return;
    const line = asText(text).replace(/[\u0000-\u001f]/g, '').slice(0, 60), sound = /^\w{1,32}$/.test(asText(file)) ? asText(file) : '';
    if (!line) return;
    for (const other of this.peers.values()) if (other !== peer && this.sim.state.actors[other.actorId].team === actor.team) this.hooks.send(other.id, { t: 'radio', id: actor.id, text: line, file: sound });
  }

  /** 喷漆：记下来并告诉其他人。位置必须在这个人身边（客户端量的墙面，服务器只查离得远不远）。 */
  spray(peerId: string, p: unknown, q: unknown): boolean {
    const peer = this.peers.get(peerId), actor = this.actorOf(peerId), time = this.sim.state.time;
    const numbers = (value: unknown, count: number): number[] | null => Array.isArray(value) && value.length === count && value.every(n => Number.isFinite(n)) ? value.map(n => Math.round(Number(n) * 1000) / 1000) : null;
    const position = numbers(p, 3), rotation = numbers(q, 4);
    if (!peer || !actor || actor.health <= 0 || !position || !rotation) return false;
    if (Math.hypot(position[0] - actor.x, position[2] - actor.z) > 4.5 || Math.abs(position[1] - (actor.y ?? 0)) > 4) return false;
    const last = this.sprays.get(actor.id);
    if (last && time - last.at < this.settings.spraySeconds) return false;
    this.sprays.set(actor.id, { p: position, q: rotation, at: time });
    for (const other of this.peers.values()) if (other !== peer) this.hooks.send(other.id, { t: 'spray', id: actor.id, p: position, q: rotation });
    return true;
  }

  private actorOf(peerId: string): Actor | undefined {
    const peer = this.peers.get(peerId);
    return peer ? this.sim.state.actors[peer.actorId] : undefined;
  }

  /**
   * 这个人这一步用哪一条操作。
   *
   * 移动是「一条操作走一步」，不是「服务器的一步走一步」：操作没到的那一步他原地不动、记一笔欠账，
   * 操作到了以后在后面的步里补走（一步里连着走两三条）。所以不管操作到得早晚、服务器的计时准不准，
   * 服务器上「用完第 N 条之后的位置」和客户端自己预测的第 N 条之后的位置是同一个算法、同样的输入算出来的，对得上。
   * 以前断粮时是照上一条再走一步，那一步客户端并没有走，每断一次粮客户端就要校正一次——Windows 上 Node 的定时器
   * 实际 15～30 毫秒才醒一次，客户端的帧也不均匀，断粮是常事，跑起来就一顿一顿的（2026-11-25 用户反馈「跑起来不太连贯」）。
   */
  private nextCmd(peer: Peer, now: number, actor: Actor): Cmd {
    const queue = peer.queue, sim = this.sim;
    // 补走欠的步数：只走移动（和客户端预测用的是同一个函数）；这几条里「按一下」的键并到下一条里照常处理，
    // 跳除外——跳属于移动，这里已经用掉了
    while (peer.debt > 0 && queue.length > 1) {
      const extra = queue.shift()!; peer.debt--;
      if (actor.health > 0 && sim.netMoves()) { actor.yaw = extra[CMD.yaw]; actor.pitch = extra[CMD.pitch]; sim.predictMove(actor, cmdInput(extra), 1 / TICK_RATE); }
      peer.last = extra;
      const rest = extra.slice() as Cmd; rest[CMD.edge] &= ~EDGE.jump; carryEdges(rest, queue[0]);
    }
    // 压得太多、或者一直压着，就跳过旧的：位置上少走的那一小段由客户端的校正补回来，「按一下」的键并到下一条里
    peer.backlog = queue.length > 2 ? peer.backlog + 1 : 0;
    let skip = Math.max(0, queue.length - MAX_QUEUE);
    if (!skip && peer.backlog > BACKLOG_TICKS) { skip = 1; peer.backlog = 0; }
    while (skip-- > 0 && queue.length > 1) carryEdges(queue.shift()!, queue[0]);
    const next = queue.shift();
    if (next) return peer.last = next;
    // 这一步的操作还没到：原地不动，欠一步。开火这类「一直按着」的照上一条算（编号不变，「按一下」的不重复）；太久没消息就当全松开了
    peer.debt = Math.min(MAX_DEBT, peer.debt + 1); sim.netFrozen.add(peer.actorId);
    const silent = now - peer.lastSeen > INPUT_TIMEOUT_MS, last = peer.last;
    return [last[CMD.seq], last[CMD.yaw], last[CMD.pitch], silent ? 0 : last[CMD.mx], silent ? 0 : last[CMD.mz], silent ? 0 : last[CMD.held], 0, 0, 0, 0];
  }

  /** 推进一步（1/60 秒）。 */
  step(): void {
    const sim = this.sim, s = sim.state, now = Date.now();
    // 留着的位置到期了就真的空出来；房间里既没有人、也没有留着的位置，就关掉
    let expired = false;
    for (const [token, hold] of this.holds) if (now >= hold.until) { this.holds.delete(token); expired = true; }
    if (expired) { this.sim.netFill(this.reserved()); this.broadcast({ t: 'peers', peers: this.roster() }); }
    if (this.peers.size === 0 && this.holds.size === 0) { if (!this.options.persistent) this.onEmpty(this.id); return; }
    sim.netFrozen.clear();
    for (const peer of this.peers.values()) {
      const actor = s.actors[peer.actorId], cmd = this.nextCmd(peer, now, actor);
      if (actor.health > 0) { actor.yaw = cmd[CMD.yaw]; actor.pitch = cmd[CMD.pitch]; }
      // 手电只是个开关，游戏逻辑不管它；记在角色上，别人的画面照着它画那团光
      actor.flashlight = this.settings.flashlight && actor.health > 0 && !!(cmd[CMD.held] & HELD.light);
      sim.netInputs.set(peer.actorId, cmdInput(cmd));
    }
    // 回合制要两队都有人才打得起来：有一队空着就先等着（不判输赢），人齐的那一刻重新开局（原版的 Game Commencing）
    if (!hasRespawns(this.mode)) {
      const waiting = !(['blue', 'red'] as const).every(team => s.actors.some(a => a.team === team && a.active !== false));
      if (sim.netWaiting && !waiting) { sim.netWaiting = false; this.restart(); }
      else if (!sim.netWaiting && waiting) { sim.netWaiting = true; this.broadcast({ t: 'chat', from: '服务器', text: '对面还没有人，等人进来就开局' }); }
    }
    // 一场比赛打完了（游戏逻辑到这儿就不走了）：等几秒，自动再开一场
    if (s.phase === 'matchEnd') { if (!this.endedAt) this.endedAt = this.tick; else if (this.tick - this.endedAt >= REMATCH_TICKS) this.restart(); }
    sim.update(1 / TICK_RATE);
    // mp_footsteps 0：脚步声的事件不发出去，谁都听不到脚步（落地的那一下也算脚步）
    const events = RULES.footsteps ? sim.events as NetEvent[] : (sim.events as NetEvent[]).filter(event => event.type !== 'step');
    sim.events = [];
    const reliable: NetEvent[] = [];
    for (const event of events) {
      // 新的一回合开始（所有人回到出生点）：给每个在场的人补一条「出生」的消息，客户端据此把视角转到出生的朝向
      if (event.type === 'round' && s.phase === 'playing') for (const actor of s.actors) if (actor.active !== false && actor.health > 0) {
        if (this.options.site && this.mode === 'demolition' && sim.netSeats[actor.id] === 'human') this.spawnAtSite(actor);
        reliable.push({ type: 'respawn', actorId: actor.id, yaw: actor.yaw });
      }
      if (event.type === 'respawn' && event.actorId !== undefined) {
        const actor = s.actors[event.actorId];
        // 「都出生在同一片空地」只用在没有机器人的团队死斗里（样品阶段两个真人互相好找）
        if (this.options.near && this.mode === 'deathmatch' && !this.bots) this.spawnNear(actor);
        event.yaw = actor.yaw;
        // 出生的朝向由服务器定：客户端收到复活事件后把视角转过去，在那之前它发来的还是旧视角，不影响移动的校正（校正用的是它自己发的朝向）
      }
      (isCosmetic(event) ? this.fx : reliable).push(event);
    }
    if (reliable.length) this.broadcast({ t: 'events', ev: reliable });
    this.tick++;
    if (this.tick % SNAPSHOT_EVERY === 0) this.snapshot();
  }

  private snapshot(): void {
    const s = this.sim.state;
    const actors = s.actors.filter(a => a.active !== false).map(a => packActor(a, s.time, this.airborne(a)));
    const round3 = (value: number): number => Math.round(value * 1000) / 1000;
    const bomb = this.mode === 'demolition' ? { ...s.bomb, x: round3(s.bomb.x), y: round3(s.bomb.y ?? 0), z: round3(s.bomb.z), timer: round3(s.bomb.timer), progress: round3(s.bomb.progress), plantProgress: round3(s.bomb.plantProgress ?? 0) } : undefined;
    // 出门的东西都过一遍 r3deep：数留到三位小数，而且是复制品（见 protocol.ts）
    const base = { t: 'snap' as const, tick: this.tick, time: Math.round(s.time * 1000) / 1000, score: [s.blueScore, s.redScore] as [number, number], phase: s.phase, round: s.round, clock: round3(s.roundTime), winner: s.winner, reason: s.roundReason, bomb, actors, grenades: r3deep(s.grenades), fx: r3deep(this.fx) };
    // 地上的枪占快照的一大半又很少变。发 JSON 的人：只在有变化时带上，另外每秒带一次（这个通道不保证送达，丢了的那次靠它补上）。
    // 发二进制的人每次都带：没变的部分增量里不占地方，变了也只写变的那几把。
    const text = JSON.stringify(s.pickups);
    if (text !== this.pickupsText) { this.pickupsText = text; this.pickupsVersion++; this.pickupsOut = r3deep(s.pickups); }
    const refresh = this.tick % TICK_RATE === 0;
    this.snapSentAt.set(this.tick, performance.now());
    const frozen = this.sim.roundFrozen();
    if (this.snapSentAt.size > 80) for (const key of this.snapSentAt.keys()) { this.snapSentAt.delete(key); if (this.snapSentAt.size <= 60) break; }
    if (refresh) for (const peer of this.peers.values()) if (peer.pingLow !== Infinity) { peer.ping = peer.pingLow; peer.pingLow = Infinity; }
    // 计分板上的延迟：每秒一次，把所有真人的延迟发给每个人（这个通道丢了也没关系，下一秒还有）
    const pings = refresh ? [...this.peers.values()].filter(peer => peer.ping >= 0).map(peer => [peer.actorId, Math.round(peer.ping)] as [number, number]) : undefined;
    for (const peer of this.peers.values()) {
      const withPickups = peer.wire || refresh || peer.pickupsSent !== this.pickupsVersion;
      peer.pickupsSent = this.pickupsVersion;
      const msg: SnapshotMsg = { ...base, ...(withPickups ? { pickups: this.pickupsOut } : {}), ...(pings ? { pings } : {}), seq: peer.last[CMD.seq], you: r3deep(packSelf(s.actors[peer.actorId], this.sim.netSelect(peer.actorId), frozen)) };
      if (!peer.wire) { this.hooks.sendState(peer.id, msg); continue; }
      // 二进制加增量：对着他确认收到过的那个写；没有确认过的、或者确认的那个太旧已经不留了，就写全
      for (const tick of peer.sent.keys()) { if (tick >= this.tick - SENT_KEEP_TICKS) break; peer.sent.delete(tick); }
      const against = peer.sent.get(peer.acked), bytes = encodeSnapshot(msg, against);
      // 留底的是照着这些字节解回来的那一份，不是 msg：这样和他那头解出来的保证是同一个东西
      const kept = decodeSnapshot(bytes, () => against);
      if (kept) peer.sent.set(this.tick, kept);
      this.hooks.sendState(peer.id, msg, bytes);
    }
    this.fx = [];
  }

  /**
   * 这个人现在是不是离了地。不能直接用 isAirborne：它比的是这一步移动之前量的地面高度，人跑上坡时每一步都比那个旧高度高一两厘米，
   * 会被当成在空中（实测真人在有台阶的地图上跑动时有一成多的步数这样），别人的画面里他就一闪一闪地变成跳起来的姿势。这里按现在站的位置重新量。
   */
  private airborne(a: Actor): boolean {
    if ((a.verticalSpeed ?? 0) > 0) return true;
    const y = a.y ?? 0, floor = getActiveMap().geometry?.ground(a.x, a.z, y + .12, a.crouched);
    return floor === undefined || floor === null ? isAirborne(a) : y > floor + .015;
  }

  /** 调试用：把这个真人直接放到 A 包点上。匪徒一个挨一个排在包点里，反恐队员排在旁边两米（够得着 C4，又不挤在一起）。 */
  private spawnAtSite(actor: Actor): void {
    const s = this.sim.state, site = s.sites[0], geometry = getActiveMap().geometry;
    if (!site) return;
    const same = s.actors.filter(a => a.team === actor.team && a.active !== false && this.sim.netSeats[a.id] === 'human'), slot = same.indexOf(actor);
    const x = site.x + (actor.faction === 't' ? 0 : 2), z = site.z + slot * .9, y = geometry?.ground(x, z, (site.y ?? 0) + .6, false) ?? site.y ?? 0;
    Object.assign(actor, { x, z, y, groundY: y, verticalSpeed: 0, velX: 0, velZ: 0, pitch: 0, yaw: actor.faction === 't' ? actor.yaw : Math.PI / 2 });
  }

  /** 样品用：把刚出生的人挪到匪徒出生点那片空地上，离别人远一点的位置，面朝最近的对手。 */
  private spawnNear(actor: Actor): void {
    const others = this.sim.state.actors.filter(a => a !== actor && a.active !== false && a.health > 0);
    let best: { x: number; z: number; y?: number; yaw?: number } | undefined, bestScore = -Infinity;
    for (const point of getActiveMap().redSpawns) {
      const nearest = Math.min(Infinity, ...others.map(o => Math.hypot(o.x - point.x, o.z - point.z)));
      if (nearest < 1.2) continue;
      // 没有别人时随便挑；有人时离最近的人越远越好（这片空地本来就不大，远也就十几米）
      const score = others.length ? nearest : -this.sim.random();
      if (score > bestScore) { bestScore = score; best = point; }
    }
    if (!best) return;
    const foe = others.filter(o => o.team !== actor.team).sort((p, q) => Math.hypot(p.x - best!.x, p.z - best!.z) - Math.hypot(q.x - best!.x, q.z - best!.z))[0];
    Object.assign(actor, { x: best.x, z: best.z, y: best.y ?? 0, groundY: best.y ?? 0, verticalSpeed: 0, velX: 0, velZ: 0, pitch: 0, yaw: foe ? Math.atan2(-(foe.x - best.x), -(foe.z - best.z)) : best.yaw ?? actor.yaw });
  }

  private roster(): RosterEntry[] {
    // 名单是场上所有人：真人和机器人。掉线留着位置的人不在场上，不列
    return this.sim.state.actors.filter(a => a.active !== false).map(a => ({ id: a.id, name: a.name, team: a.team, ...(this.sim.netSeats[a.id] === 'bot' ? { bot: true } : {}) }));
  }

  private broadcast(msg: ServerMsg): void {
    for (const peerId of this.peers.keys()) this.hooks.send(peerId, msg);
  }
}
