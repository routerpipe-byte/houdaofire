/**
 * 快照的二进制编码（服务器 → 客户端的 state 通道）。客户端（src/net/client.ts）和服务器（server/room.ts）共用这一份。
 *
 * 原来快照是 JSON 文本，12 个人对打时一个快照约 3 KB、每人下行约 580 kbps（实测，见 status.md 的「流量」）。这里做两件事：
 *  1. 二进制：数字写成变长整数（整数、三位小数的数都不丢精度），常见的字（键名、武器名、事件名）写成词典里的编号；
 *  2. 增量：只写和「对方已经收到的某一个快照」相比变了的部分。对方收到了哪个，看它在输入包里报的 a（InputMsg.a）。
 *     state 通道不保证送达，所以不能假定上一个快照送到了；拿来对比的那个一定是对方确认过的。
 *
 * **内容不丢**：解出来的东西和 JSON.parse(JSON.stringify(原来的)) 一模一样（tests/netCodec.test.ts 拿真的对局逐个快照对过）。
 * 它不认识快照里有什么字段——是按值的形状（数、字、数组、对象）一层层写的，以后协议加字段不用改这里；
 * 新加的键名、字符串值不在词典里也能传，只是按原文写、多占几个字节（那条测试会提醒把它加进词典）。
 *
 * 一个包：[版本 1 字节][第几步 tick][和对比的那个快照差几步，0 是不对比、写全][整个快照的值]
 * 一个值开头是一个变长整数 h，h % 8 是种类，h / 8 是内容：
 *  0 整数            内容是 zigzag 过的值
 *  1 三位小数        内容是 zigzag 过的（值 × 1000）
 *  2 整数，写的是差   内容是 zigzag 过的（值 − 对比的值）
 *  3 三位小数，写差   内容是 zigzag 过的（值 × 1000 − 对比的值 × 1000）
 *  4 词典里的字       内容是编号
 *  5 数组            内容是 长度 × 2 + 有没有对比；有对比时后面先跟「哪几项变了」的位图，再跟变了的那几项
 *  6 对象            内容是 写了几项 × 2 + 有没有对比；每项是 键 + 值。有对比时只写变了的键，值是「没有」表示这个键删掉了
 *  7 其它            内容：0 没有，1 null，2 false，3 true，4 后面跟 8 字节的双精度数，5 后面跟一段原文（长度 + UTF-8）
 */
import type { SnapshotMsg } from './protocol.js';

/**
 * 客户端在进服请求里报它认得的版本（OfferRequest.wire），服务器只给报了同一个版本的人发二进制，其余的照旧发 JSON
 * （旧页面、陪练脚本、冒烟测试都还是 JSON）。**格式变了、或者词典里已有的字挪了位置，这个数要加 1**；只在词典末尾加字不用。
 */
export const WIRE_VERSION = 1;

/**
 * 词典：快照里常见的字。前 16 个当「值」用时只占 1 个字节，所以放最常出现的值（开枪、弹着点、脚步这些事件每个快照好几条）；
 * 当「键」用时前 127 个都只占 1 个字节。**只能在末尾加**，挪动已有的要改 WIRE_VERSION。
 */
export const DICT: readonly string[] = [
  // 最常见的值
  'shot', 'impact', 'step', 'rifle', 'pistol', 'smg', 'm4', 'knife', 'wall', 'ground', 'sniper', 'shotgun', 'deagle', 'glock', 'reload', 'melee',
  // 快照的键
  't', 'tick', 'time', 'seq', 'score', 'phase', 'round', 'clock', 'winner', 'reason', 'bomb', 'actors', 'you', 'pickups', 'pings', 'grenades', 'fx',
  // 本人状态的键
  'armor', 'money', 'inventory', 'guns', 'weaponSwitch', 'cs', 'itemAt', 'respawnAt', 'select', 'hasBomb', 'nightVision', 'defuseKit', 'grenadePurchases', 'move',
  'displayed', 'depth', 'rackProgress', 'shotTime', 'meleeAttack', 'weapon', 'shots', 'accuracy', 'dir', 'punchX', 'punchY', 'lastFire', 'decAt', 'slot', 'choice',
  // 事件的键
  'type', 'actorId', 'targetId', 'x', 'y', 'z', 'endX', 'endY', 'endZ', 'ejectX', 'ejectY', 'ejectZ', 'normalX', 'normalY', 'normalZ', 'headshot', 'surface', 'shells',
  'pelletCount', 'tracer', 'item', 'amount', 'site', 'crouched', 'stepSurface', 'occluded', 'hitRegion', 'healthDamage', 'armorDamage', 'punish', 'suicide', 'yaw',
  // 手雷、地上的枪、C4 的键
  'id', 'ownerId', 'vx', 'vy', 'vz', 'fuse', 'bounces', 'expiresAt', 'ammo', 'reserve', 'status', 'carrierId', 'timer', 'progress', 'defuserId', 'planterId', 'plantProgress', 'plantSite',
  // 其余的值
  'snap', 'menu', 'intermission', 'prep', 'playing', 'planted', 'roundEnd', 'matchEnd', 'blue', 'red', 'draw', 'carried', 'dropped', 'defused', 'exploded', 'A', 'B',
  'holster', 'rack', 'ready', 'slash', 'stab', 'grenade', 'c4', 'snow', 'grenadeThrow', 'explosion', 'hit', 'kill', 'respawn',
  'crate', 'metal', 'character', 'head', 'chest', 'abdomen', 'arm', 'leg',
];
const DICT_INDEX = new Map(DICT.map((word, index) => [word, index]));

const K_INT = 0, K_MILLI = 1, K_INT_DELTA = 2, K_MILLI_DELTA = 3, K_WORD = 4, K_ARRAY = 5, K_OBJECT = 6, K_MISC = 7;
const M_NONE = 0, M_NULL = 1, M_FALSE = 2, M_TRUE = 3, M_F64 = 4, M_TEXT = 5;
/** 能写成变长整数的最大绝对值（再大就按双精度数写）：乘 2 再乘 8 以后还在 2^53 以内 */
const LIMIT = 2 ** 45;
const MAX_DEPTH = 16, MAX_ITEMS = 65536;
const NONE = Symbol('none');
type Plain = Record<string, unknown>;

const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value);
const zig = (n: number): number => n >= 0 ? n * 2 : -n * 2 - 1;
const unzig = (n: number): number => n % 2 ? -(n + 1) / 2 : n / 2;
/** 是三位小数以内的数：返回它乘 1000 的整数；不是返回 null */
const milli = (value: number): number | null => { const m = Math.round(value * 1000); return m / 1000 === value && Math.abs(m) < LIMIT ? m : null; };
const text = new TextEncoder(), untext = new TextDecoder('utf-8', { fatal: true });

/** 两个值是不是一回事（按 JSON 的眼光：对象里值是 undefined 的键当它不存在，数组里的 undefined 当 null） */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!same(a[i] ?? null, b[i] ?? null)) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Plain, right = b as Plain;
  for (const key in left) if (left[key] !== undefined && !same(left[key], right[key])) return false;
  for (const key in right) if (right[key] !== undefined && left[key] === undefined) return false;
  return true;
}

class Writer {
  buf = new Uint8Array(8192); pos = 0;
  private view = new DataView(this.buf.buffer);
  private room(bytes: number): void {
    if (this.pos + bytes <= this.buf.length) return;
    const bigger = new Uint8Array(Math.max(this.buf.length * 2, this.pos + bytes));
    bigger.set(this.buf); this.buf = bigger; this.view = new DataView(bigger.buffer);
  }
  byte(value: number): void { this.room(1); this.buf[this.pos++] = value; }
  /** 变长整数：每个字节 7 位，最高位是「后面还有」。用除法不用移位，超过 32 位也对 */
  uint(n: number): void { this.room(8); while (n >= 128) { this.buf[this.pos++] = n % 128 | 128; n = Math.floor(n / 128); } this.buf[this.pos++] = n; }
  head(kind: number, payload: number): void { this.uint(payload * 8 + kind); }
  f64(value: number): void { this.room(8); this.view.setFloat64(this.pos, value); this.pos += 8; }
  raw(word: string): void { const bytes = text.encode(word); this.uint(bytes.length); this.room(bytes.length); this.buf.set(bytes, this.pos); this.pos += bytes.length; }
  /** 留出几个字节（清零），返回它们的位置 */
  zeros(bytes: number): number { this.room(bytes); const at = this.pos; this.buf.fill(0, at, at + bytes); this.pos += bytes; return at; }
}

function write(w: Writer, value: unknown, base: unknown, depth: number): void {
  if (depth > MAX_DEPTH) throw new Error('snapshot nests too deep');
  switch (typeof value) {
    case 'number': {
      if (!Number.isFinite(value)) { w.head(K_MISC, M_NULL); return; }   // 和 JSON 一样：NaN、无穷大变 null
      const against = typeof base === 'number' && Number.isFinite(base) ? base : null;
      if (Number.isInteger(value) && Math.abs(value) < LIMIT) {
        if (against !== null && Number.isInteger(against) && Math.abs(against) < LIMIT && Math.abs(value - against) < Math.abs(value)) w.head(K_INT_DELTA, zig(value - against));
        else w.head(K_INT, zig(value));
        return;
      }
      const m = milli(value);
      if (m === null) { w.head(K_MISC, M_F64); w.f64(value); return; }
      const bm = against === null ? null : milli(against);
      if (bm !== null && Math.abs(m - bm) < Math.abs(m)) w.head(K_MILLI_DELTA, zig(m - bm)); else w.head(K_MILLI, zig(m));
      return;
    }
    case 'string': { const index = DICT_INDEX.get(value); if (index !== undefined) w.head(K_WORD, index); else { w.head(K_MISC, M_TEXT); w.raw(value); } return; }
    case 'boolean': w.head(K_MISC, value ? M_TRUE : M_FALSE); return;
    case 'object': break;
    default: w.head(K_MISC, M_NONE); return;
  }
  if (value === null) { w.head(K_MISC, M_NULL); return; }
  if (Array.isArray(value)) {
    const length = value.length, old = Array.isArray(base) ? base : null;
    if (length > MAX_ITEMS) throw new Error('snapshot array too long');
    w.head(K_ARRAY, length * 2 + (old ? 1 : 0));
    const mask = old ? w.zeros(Math.ceil(length / 8)) : 0;
    for (let i = 0; i < length; i++) {
      const item = value[i] ?? null;
      if (old) { if (i < old.length && same(item, old[i] ?? null)) continue; w.buf[mask + (i >> 3)] |= 1 << (i & 7); }
      write(w, item, old?.[i], depth + 1);
    }
    return;
  }
  const now = value as Plain, old = isPlain(base) ? base : null, changed: string[] = [], gone: string[] = [];
  for (const key in now) { const item = now[key]; if (item === undefined || typeof item === 'function' || (old && same(item, old[key]))) continue; changed.push(key); }
  if (old) for (const key in old) if (old[key] !== undefined && now[key] === undefined) gone.push(key);
  w.head(K_OBJECT, (changed.length + gone.length) * 2 + (old ? 1 : 0));
  const name = (key: string): void => { const index = DICT_INDEX.get(key); if (index !== undefined) w.uint(index + 1); else { w.uint(0); w.raw(key); } };
  for (const key of changed) { name(key); write(w, now[key], old?.[key], depth + 1); }
  for (const key of gone) { name(key); w.head(K_MISC, M_NONE); }
}

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  private view: DataView;
  // 不用「构造函数参数直接当成员」的写法：陪练脚本（bot.mjs）是不经编译直接让 Node 读这个文件的，那种写法它不认
  constructor(buf: Uint8Array) { this.buf = buf; this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength); }
  get left(): number { return this.buf.length - this.pos; }
  byte(): number { if (this.pos >= this.buf.length) throw new Error('snapshot cut short'); return this.buf[this.pos++]; }
  uint(): number {
    let value = 0, scale = 1;
    for (;;) { const b = this.byte(); value += (b & 127) * scale; if (b < 128) return value; scale *= 128; if (scale > 2 ** 49) throw new Error('snapshot number too long'); }
  }
  f64(): number { if (this.left < 8) throw new Error('snapshot cut short'); const value = this.view.getFloat64(this.pos); this.pos += 8; return value; }
  raw(): string { const length = this.uint(); if (length > this.left) throw new Error('snapshot cut short'); const word = untext.decode(this.buf.subarray(this.pos, this.pos + length)); this.pos += length; return word; }
}

function read(r: Reader, base: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) throw new Error('snapshot nests too deep');
  const h = r.uint(), kind = h % 8, payload = Math.floor(h / 8);
  switch (kind) {
    case K_INT: return unzig(payload);
    case K_MILLI: return unzig(payload) / 1000;
    case K_INT_DELTA: if (typeof base !== 'number') throw new Error('snapshot delta without a number'); return base + unzig(payload);
    case K_MILLI_DELTA: if (typeof base !== 'number') throw new Error('snapshot delta without a number'); return (Math.round(base * 1000) + unzig(payload)) / 1000;
    case K_WORD: { const word = DICT[payload]; if (word === undefined) throw new Error('snapshot word unknown'); return word; }
    case K_ARRAY: {
      const length = Math.floor(payload / 2), masked = payload % 2 === 1;
      if (length > MAX_ITEMS) throw new Error('snapshot array too long');
      if (!masked) { if (length > r.left) throw new Error('snapshot cut short'); const out = new Array<unknown>(length); for (let i = 0; i < length; i++) { const item = read(r, undefined, depth + 1); out[i] = item === NONE ? null : item; } return out; }
      if (!Array.isArray(base)) throw new Error('snapshot delta without an array');
      const bytes = Math.ceil(length / 8); if (bytes > r.left) throw new Error('snapshot cut short');
      const mask = r.buf.subarray(r.pos, r.pos + bytes); r.pos += bytes;
      const out = new Array<unknown>(length);
      for (let i = 0; i < length; i++) {
        if (mask[i >> 3] & 1 << (i & 7)) { const item = read(r, base[i], depth + 1); out[i] = item === NONE ? null : item; }
        else { if (i >= base.length) throw new Error('snapshot delta past the end'); out[i] = base[i] ?? null; }
      }
      return out;
    }
    case K_OBJECT: {
      const count = Math.floor(payload / 2), delta = payload % 2 === 1;
      if (count * 2 > r.left) throw new Error('snapshot cut short');
      if (delta && !isPlain(base)) throw new Error('snapshot delta without an object');
      const old = delta ? base as Plain : null, out: Plain = old ? { ...old } : {};
      for (let i = 0; i < count; i++) {
        const index = r.uint(), key = index ? DICT[index - 1] : r.raw();
        if (key === undefined || key === '__proto__') throw new Error('snapshot key unknown');
        const item = read(r, old?.[key], depth + 1);
        if (item === NONE) delete out[key]; else out[key] = item;
      }
      return out;
    }
    default:
      switch (payload) {
        case M_NONE: return NONE;
        case M_NULL: return null;
        case M_FALSE: return false;
        case M_TRUE: return true;
        case M_F64: return r.f64();
        case M_TEXT: return r.raw();
        default: throw new Error('snapshot value unknown');
      }
  }
}

const writer = new Writer();

/**
 * 把一个快照写成二进制。base 是对方确认收到过的那个快照（**必须是 decodeSnapshot 解出来的那一份**，这样两头拿来对比的才是同一个东西），
 * 没有就写全。
 */
export function encodeSnapshot(msg: SnapshotMsg, base?: SnapshotMsg): Uint8Array {
  const w = writer; w.pos = 0;
  const gap = base ? msg.tick - base.tick : 0;
  if (!Number.isInteger(msg.tick) || msg.tick < 0 || !Number.isInteger(gap) || gap < 0) throw new Error('snapshot tick out of order');
  w.byte(WIRE_VERSION); w.uint(msg.tick); w.uint(gap);
  write(w, msg, gap ? base : undefined, 0);
  return w.buf.slice(0, w.pos);
}

/** 包头：这是第几步的快照、它是对着第几步的那个写的（null 是写全的，不对着谁）。认不出来返回 null */
export function peekSnapshot(bytes: Uint8Array): { tick: number; baseTick: number | null } | null {
  try {
    const r = new Reader(bytes);
    if (r.byte() !== WIRE_VERSION) return null;
    const tick = r.uint(), gap = r.uint();
    return gap > tick ? null : { tick, baseTick: gap ? tick - gap : null };
  } catch { return null; }
}

/**
 * 把二进制解回快照。baseOf 按「第几步」给出以前解出来的那个快照。解不了（版本不对、要对比的那个已经不在了、包坏了）返回 null，这个包就当丢了。
 * **解出来的东西会和以前的快照共用没变的部分**（数组、对象是同一个）：留着当对比用的那一份不能改，要交给会改它的代码就先复制一份。
 */
export function decodeSnapshot(bytes: Uint8Array, baseOf: (tick: number) => SnapshotMsg | undefined): SnapshotMsg | null {
  const header = peekSnapshot(bytes);
  if (!header) return null;
  const base = header.baseTick === null ? undefined : baseOf(header.baseTick);
  if (header.baseTick !== null && !base) return null;
  try {
    const r = new Reader(bytes);
    r.byte(); r.uint(); r.uint();
    const msg = read(r, base, 0);
    if (r.left || !isPlain(msg) || msg.t !== 'snap' || msg.tick !== header.tick) return null;
    return msg as unknown as SnapshotMsg;
  } catch { return null; }
}
