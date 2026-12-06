/**
 * 把服主的游戏文件经直连通道发给玩家（2026-11-26）。
 *
 * 为什么：公共的那一头（Cloudflare 上的牵线服务）只牵线、不放任何人的游戏内容；玩家打洞连上服主以后，程序、地图、模型都从服主的电脑上直接拉。
 * 以后每个服主可以放自己写的游戏，这里发的就是服主那个文件夹里的东西。
 *
 * 通道叫 files（可靠、保序），一条连接上可以同时传很多个文件。约定：
 *   玩家 → 服主（文字，JSON）
 *     {t:'manifest', id}            要文件清单
 *     {t:'get', id, path}           要一个文件。id 是玩家自己编的号（正整数），回答里原样带回
 *     {t:'cancel', id}              不要了
 *   服主 → 玩家
 *     {t:'manifest', id, files:[{path,size,hash,type}]}     hash 是内容的指纹，玩家按它在浏览器里缓存，没变的文件第二次不用再传
 *     {t:'head', id, status, size, wire, type, hash, enc}   status 200 / 404；enc 是 'gzip' 时内容是压过的（文字类文件），wire 是实际要传的字节数
 *     二进制块：前 4 个字节是 id（大端），后面是内容，一块最多 FILE_CHUNK 字节
 *     {t:'end', id}                 这个文件传完了
 * 多个文件轮着发，一个大文件不会把后面的小文件堵住。
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

/** 一块内容最多这么多字节（浏览器之间通用的安全大小是 16KB，留出 4 个字节的编号） */
export const FILE_CHUNK = 16 * 1024 - 4;
/** 发送缓冲里压着这么多就先停一停，等对方收走 */
const HIGH_WATER = 768 * 1024;
/** 同时在传的文件最多这么多个，再多的排队（一个都不拒绝：游戏一口气要一两百个文件是常事）；排队的上限只是防乱来 */
const MAX_ACTIVE = 24, MAX_QUEUED = 4000;
/** 要文件时报的路径最长这么多个字（游戏里最长的路径一百多个字）；一条请求最长这么多个字 */
const MAX_PATH_CHARS = 1024, MAX_REQUEST_CHARS = 4096;
/** 一条连接最多要这么多次清单（正常只要一次；清单有几十 KB，不限的话可以拿它把发送缓冲撑大） */
const MAX_MANIFESTS = 8;

export interface FileEntry { path: string; size: number; hash: string; type: string }
interface Known extends FileEntry { file: string; mtime: number }
/** 一条 files 通道（rtc.ts 的 acceptFileLink 给出来的） */
export interface FileLink { sendText(text: string): void; sendBinary(data: Buffer): void; buffered(): number; isOpen(): boolean; close(): void }

const COMPRESS = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.webmanifest', '.txt', '.gltf']);

export class FileShare {
  private files = new Map<string, Known>();
  private scannedAt = 0;
  private zipped = new Map<string, Buffer>();
  /**
   * 正在传的文件的内容，同一个文件所有人共用一份，没有人在传了就放掉。
   * 以前每个请求各读一份：一条连接同时要 24 次最大的那个文件（25MB），内存就涨 600MB，开几条连接就能把服务器的内存吃光
   * （2026-11-27 安全审查实测）。现在不管多少人、要多少次，占的内存不会超过游戏文件夹的大小。
   */
  private bodies = new Map<string, { hash: string; body: Buffer; users: number }>();
  /** 现在有多少个文件的内容留在内存里、一共多少字节（测试和排查用） */
  get held(): { files: number; bytes: number } { let bytes = 0; for (const item of this.bodies.values()) bytes += item.body.length; return { files: this.bodies.size, bytes }; }
  constructor(readonly root: string, private readonly types: Record<string, string>) {}

  /** 把文件夹过一遍：新文件、变了的文件重新算指纹，没变的不动。5 秒内不重复过 */
  scan(force = false): void {
    if (!force && Date.now() - this.scannedAt < 5000) return;
    this.scannedAt = Date.now();
    const seen = new Set<string>();
    const walk = (dir: string, prefix: string): void => {
      let names: string[]; try { names = readdirSync(dir); } catch { return; }
      for (const name of names) {
        const file = path.join(dir, name), relative = prefix + name;
        let stat; try { stat = statSync(file); } catch { continue; }
        if (stat.isDirectory()) { walk(file, relative + '/'); continue; }
        if (!stat.isFile()) continue;
        seen.add(relative);
        const old = this.files.get(relative);
        if (old && old.size === stat.size && old.mtime === stat.mtimeMs) continue;
        let body: Buffer; try { body = readFileSync(file); } catch { continue; }
        this.zipped.delete(relative);
        this.files.set(relative, { path: relative, size: body.length, hash: createHash('sha1').update(body).digest('hex').slice(0, 24), type: this.types[path.extname(name).toLowerCase()] ?? 'application/octet-stream', file, mtime: stat.mtimeMs });
      }
    };
    walk(this.root, '');
    for (const key of [...this.files.keys()]) if (!seen.has(key)) { this.files.delete(key); this.zipped.delete(key); }
  }

  manifest(): FileEntry[] { this.scan(); return [...this.files.values()].map(({ path: p, size, hash, type }) => ({ path: p, size, hash, type })); }

  /** 玩家要的路径 → 清单里的名字。只认文件夹里面的；带 .. 、反斜杠、空字符的一律不认 */
  static clean(requested: unknown): string | null {
    let text = String(requested ?? '');
    try { text = decodeURIComponent(text); } catch { return null; }
    text = text.replace(/^\/+/, '');
    if (text === '' || text.endsWith('/')) text += 'index.html';
    if (text.includes('\0') || text.includes('\\') || text.split('/').some(part => part === '..' || part === '.' || part === '')) return null;
    return text;
  }

  /**
   * 取一个文件要传的内容。文字类的压一下（压好的留着，文件变了重新压）。
   * 传完、不要了、连接断了都要调一次 release()，内容才会从内存里放掉（多调几次没关系）。
   */
  open(requested: unknown, retry = true): { entry: FileEntry; body: Buffer; enc: '' | 'gzip'; release(): void } | null {
    const name = FileShare.clean(requested); if (!name) return null;
    this.scan();
    const known = this.files.get(name); if (!known) return null;
    const entry: FileEntry = { path: known.path, size: known.size, hash: known.hash, type: known.type };
    const compress = COMPRESS.has(path.extname(name).toLowerCase()) && known.size > 1024, small = compress ? this.zipped.get(name) : undefined;
    if (small) return { entry, body: small, enc: 'gzip', release: () => {} };
    let held = this.bodies.get(name);
    if (!held || held.hash !== known.hash) {
      let body: Buffer; try { body = readFileSync(known.file); } catch { return null; }
      // 清单是几秒前的：文件正好被改了就按现在的算，指纹也跟着换
      if (body.length !== known.size) { if (!retry) return null; this.scan(true); return this.open(requested, false); }
      if (compress) { const packed = gzipSync(body); this.zipped.set(name, packed); return { entry, body: packed, enc: 'gzip', release: () => {} }; }
      held = { hash: known.hash, body, users: 0 };
      this.bodies.set(name, held);
    }
    const mine = held; let released = false;
    mine.users++;
    return { entry, body: mine.body, enc: '', release: () => { if (released) return; released = true; if (--mine.users <= 0 && this.bodies.get(name) === mine) this.bodies.delete(name); } };
  }
}

/** 一个玩家的下载：收他的请求，把文件切成块轮着发 */
export class FileSession {
  /** 一共发出去多少字节（记日志用） */
  sent = 0;
  private transfers: { id: number; body: Buffer; at: number; release(): void }[] = [];
  private queued: { id: number; path: string }[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private next = 0;
  private manifests = 0;
  constructor(private readonly share: FileShare, private readonly link: FileLink) {}

  /** 对方发来的一条请求。和进服以后的消息一样，发来的东西一个字都不能信（不是对象、字段类型不对都要扛住） */
  onText(text: string): void {
    if (text.length > MAX_REQUEST_CHARS) return;
    let msg: { t?: unknown; id?: unknown; path?: unknown } | null;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    const id = Number(msg.id);
    if (!Number.isInteger(id) || id <= 0 || id > 0xffffffff) return;
    if (msg.t === 'manifest') { if (this.manifests++ < MAX_MANIFESTS && this.link.buffered() < HIGH_WATER) this.link.sendText(JSON.stringify({ t: 'manifest', id, files: this.share.manifest() })); return; }
    if (msg.t === 'cancel') {
      for (const item of this.transfers) if (item.id === id) item.release();
      this.transfers = this.transfers.filter(item => item.id !== id); this.queued = this.queued.filter(item => item.id !== id); this.pump(); return;
    }
    if (msg.t !== 'get') return;
    if (typeof msg.path !== 'string' || msg.path.length > MAX_PATH_CHARS) { this.link.sendText(JSON.stringify({ t: 'head', id, status: 404 })); return; }
    if (this.queued.length >= MAX_QUEUED) { this.link.sendText(JSON.stringify({ t: 'head', id, status: 429 })); return; }
    this.queued.push({ id, path: msg.path });
    this.pump();
    // 定时器在 Windows 上十几毫秒才醒一次，所以每次醒来尽量多发，直到缓冲压到上限
    if (!this.timer) this.timer = setInterval(() => this.pump(), 4);
  }

  /** 排队的文件轮到了：读出来、发一个头，开始传。文件到这时候才读，排着队的不占内存 */
  private begin(): void {
    while (this.queued.length && this.transfers.length < MAX_ACTIVE) {
      const { id, path: wanted } = this.queued.shift()!, found = this.share.open(wanted);
      if (!found) { this.link.sendText(JSON.stringify({ t: 'head', id, status: 404 })); continue; }
      this.link.sendText(JSON.stringify({ t: 'head', id, status: 200, size: found.entry.size, wire: found.body.length, type: found.entry.type, hash: found.entry.hash, enc: found.enc }));
      if (found.body.length) this.transfers.push({ id, body: found.body, at: 0, release: found.release }); else { found.release(); this.link.sendText(JSON.stringify({ t: 'end', id })); }
    }
  }

  private pump(): void {
    if (!this.link.isOpen()) { this.close(); return; }
    this.begin();
    while (this.transfers.length && this.link.buffered() < HIGH_WATER) {
      const index = this.next % this.transfers.length, item = this.transfers[index];
      const end = Math.min(item.body.length, item.at + FILE_CHUNK), block = Buffer.allocUnsafe(4 + end - item.at);
      block.writeUInt32BE(item.id, 0); item.body.copy(block, 4, item.at, end);
      this.link.sendBinary(block); this.sent += end - item.at; item.at = end;
      if (item.at >= item.body.length) { this.transfers.splice(index, 1); item.release(); this.link.sendText(JSON.stringify({ t: 'end', id: item.id })); this.begin(); }
      else this.next = index + 1;
    }
    if (!this.transfers.length && !this.queued.length && this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  close(): void { if (this.timer) clearInterval(this.timer); this.timer = null; for (const item of this.transfers) item.release(); this.transfers = []; this.queued = []; }
}
