/**
 * 管理界面的密码和远程登录。
 *
 * 管理界面在开服务器的这台电脑上打开时不用密码（和以前一样）。服主设了「管理密码」并且打开「远程管理」以后，
 * 别的电脑也能打开管理界面，但要先用这个密码登录。
 *
 *  - 密码只存 scrypt 算出来的结果和盐（serverdata/admin.json），不存原文；比较用定长比较。
 *  - 登录成功发一个随机的会话号（放在浏览器的 HttpOnly cookie 里），12 小时没用就失效；改密码、关远程管理时全部作废。
 *  - 输错限次：同一个地址连错 5 次，锁 5 分钟，之后每多错一次锁的时间翻倍（最长 1 小时）；
 *    所有地址加起来 10 分钟内错 30 次，全部锁 5 分钟（挡换着地址来猜的）。
 *  - 没有设密码就开不了远程管理。
 *
 * 这个文件不碰网络和硬盘（读写由外面传进来），测试里直接用（tests/adminAuth.test.ts）。
 * 注意：管理界面是普通的 http，密码和会话号在网上是明文走的。在信不过的网络上用，前面要套一层 https（比如 Nginx），或者走 SSH 转发。
 */
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export interface AdminFile { salt?: string; hash?: string; remote?: boolean; asked?: boolean }
export type LoginResult = { ok: true; token: string } | { ok: false; error: string; wait: number };

export const MIN_PASSWORD = 8, MAX_PASSWORD = 128;
const SESSION_MS = 12 * 3600 * 1000, MAX_SESSIONS = 20;
const IP_FAILS = 5, IP_LOCK_MS = 5 * 60000, IP_LOCK_MAX_MS = 3600000, FAIL_MEMORY_MS = 3600000;
const ALL_FAILS = 30, ALL_WINDOW_MS = 10 * 60000, ALL_LOCK_MS = 5 * 60000;
const EASY = ['12345678', '123456789', '1234567890', '87654321', 'password', 'qwertyui', 'admin123', 'administrator', 'houdao123', 'abcd1234', '1qaz2wsx'];

/** 密码能不能用。能用返回空字符串，不能用返回原因 */
export function passwordProblem(password: unknown): string {
  if (typeof password !== 'string' || !password) return '没有填密码';
  if (password.length < MIN_PASSWORD) return '密码至少 ' + MIN_PASSWORD + ' 位';
  if (password.length > MAX_PASSWORD) return '密码太长了（最多 ' + MAX_PASSWORD + ' 位）';
  if (/^(.)\1*$/.test(password) || EASY.includes(password.toLowerCase())) return '这个密码太好猜了，换一个';
  return '';
}
const derive = (password: string, salt: Buffer): Buffer => scryptSync(password.normalize('NFKC'), salt, 32, { N: 16384, r: 8, p: 1 });

export class AdminAuth {
  private file: AdminFile;
  /** 会话号 → 什么时候失效 */
  private sessions = new Map<string, number>();
  /** 地址 → 连错了几次、锁到什么时候、最近一次错是什么时候 */
  private fails = new Map<string, { count: number; until: number; at: number }>();
  private recent: number[] = [];
  private allUntil = 0;

  constructor(load: () => AdminFile | null, private readonly save: (file: AdminFile) => void, private readonly now: () => number = Date.now) {
    const file = load();
    this.file = file && typeof file === 'object' ? { salt: typeof file.salt === 'string' ? file.salt : undefined, hash: typeof file.hash === 'string' ? file.hash : undefined, remote: file.remote === true, asked: file.asked === true } : {};
  }

  get hasPassword(): boolean { return /^[0-9a-f]{32}$/.test(this.file.salt ?? '') && /^[0-9a-f]{64}$/.test(this.file.hash ?? ''); }
  /** 远程管理开着没有（没有密码就一定是关的） */
  get remote(): boolean { return this.hasPassword && this.file.remote === true; }
  /** 第一次启动时问过「要不要设管理密码」了没有 */
  get asked(): boolean { return this.file.asked === true || this.hasPassword; }
  markAsked(): void { if (!this.file.asked) { this.file.asked = true; this.save(this.file); } }

  /** 设密码或者改密码。成功返回空字符串；所有已经登录的都要重新登录 */
  setPassword(password: unknown): string {
    const problem = passwordProblem(password);
    if (problem) return problem;
    const salt = randomBytes(16);
    this.file = { ...this.file, salt: salt.toString('hex'), hash: derive(password as string, salt).toString('hex'), asked: true };
    this.save(this.file); this.sessions.clear();
    return '';
  }
  /** 去掉密码（只能在本机做）：远程管理跟着关掉 */
  clearPassword(): void { this.file = { asked: true, remote: false }; this.save(this.file); this.sessions.clear(); }
  check(password: unknown): boolean {
    if (!this.hasPassword || typeof password !== 'string' || !password || password.length > MAX_PASSWORD) return false;
    const want = Buffer.from(this.file.hash!, 'hex'), got = derive(password, Buffer.from(this.file.salt!, 'hex'));
    return want.length === got.length && timingSafeEqual(want, got);
  }
  setRemote(on: boolean): string {
    if (on && !this.hasPassword) return '先设一个管理密码，才能打开远程管理';
    this.file = { ...this.file, remote: !!on }; this.save(this.file);
    if (!on) this.sessions.clear();
    return '';
  }

  /**
   * 别的电脑来登录。ip 是对方的地址（输错限次按它算）。
   * here：这个请求是这台电脑自己发的，但启动时关了「本机免密码」（--no-local-admin）——这时不用打开远程管理也能用密码登录。
   */
  login(ip: string, password: unknown, here = false): LoginResult {
    const now = this.now();
    if (!this.remote && !(here && this.hasPassword)) return { ok: false, error: '这台服务器没有打开远程管理', wait: 0 };
    if (now < this.allUntil) return { ok: false, error: '输错密码的次数太多了，过一会儿再试', wait: Math.ceil((this.allUntil - now) / 1000) };
    const record = this.fails.get(ip);
    if (record && now < record.until) return { ok: false, error: '输错密码的次数太多了，过一会儿再试', wait: Math.ceil((record.until - now) / 1000) };
    if (this.check(password)) {
      this.fails.delete(ip);
      for (const [token, expires] of this.sessions) if (expires <= now) this.sessions.delete(token);
      while (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value!);
      const token = randomBytes(32).toString('hex');
      this.sessions.set(token, now + SESSION_MS);
      return { ok: true, token };
    }
    const count = (record && now - record.at < FAIL_MEMORY_MS ? record.count : 0) + 1;
    const until = count >= IP_FAILS ? now + Math.min(IP_LOCK_MAX_MS, IP_LOCK_MS * 2 ** (count - IP_FAILS)) : 0;
    this.fails.set(ip, { count, until, at: now });
    if (this.fails.size > 2000) for (const [key, value] of this.fails) if (now - value.at > FAIL_MEMORY_MS) this.fails.delete(key);
    this.recent = this.recent.filter(at => now - at < ALL_WINDOW_MS); this.recent.push(now);
    if (this.recent.length >= ALL_FAILS) { this.allUntil = now + ALL_LOCK_MS; this.recent = []; }
    const wait = until ? Math.ceil((until - now) / 1000) : this.allUntil > now ? Math.ceil((this.allUntil - now) / 1000) : 0;
    return { ok: false, error: wait ? '密码不对。输错的次数太多了，过一会儿再试' : '密码不对（还能再试 ' + (IP_FAILS - count) + ' 次）', wait };
  }
  /** 给已经确认过身份的人发一个会话号（远程改完密码以后用：旧的会话都作废了，不让他再登一次） */
  issue(): string {
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, this.now() + SESSION_MS);
    return token;
  }
  /** 这个会话号还算数吗。算数的话顺便续上 12 小时 */
  valid(token: string | undefined, here = false): boolean {
    if (!token || !(this.remote || (here && this.hasPassword))) return false;
    const expires = this.sessions.get(token), now = this.now();
    if (!expires) return false;
    if (expires <= now) { this.sessions.delete(token); return false; }
    this.sessions.set(token, now + SESSION_MS);
    return true;
  }
  logout(token: string | undefined): void { if (token) this.sessions.delete(token); }
  /** 现在有几个登录着的 */
  get sessionCount(): number { const now = this.now(); let count = 0; for (const expires of this.sessions.values()) if (expires > now) count++; return count; }
}
