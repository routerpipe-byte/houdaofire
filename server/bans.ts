/**
 * 封禁名单。照 CS 1.6 的两张表：
 *  - 按身份封（banid / removeid / listid，存在 banned.cfg）。原版封的是 SteamID；这里没有账号，封的是浏览器里存的那串身份，
 *    对方清一下浏览器数据就换了，所以不牢靠——要管用还得封 IP。
 *  - 按 IP 封（addip / removeip / listip，存在 listip.cfg）。
 * 和原版一样：0 分钟是永久；有期限的只记在内存里，不写进文件。
 */
import { asText } from './protocol.js';
export interface Ban { id: string; /** 到期的时刻（毫秒）；0 是永久 */ until: number }

export class BanList {
  private entries = new Map<string, Ban>();
  constructor(private readonly verb: 'banid' | 'addip') {}

  /** minutes 为 0 是永久 */
  add(id: string, minutes: number, now = Date.now()): Ban {
    const ban = { id, until: minutes > 0 ? now + minutes * 60000 : 0 };
    this.entries.set(id, ban);
    return ban;
  }
  remove(id: string): boolean { return this.entries.delete(id); }
  has(id: string, now = Date.now()): boolean {
    const ban = this.entries.get(id);
    if (!ban) return false;
    if (ban.until && now >= ban.until) { this.entries.delete(id); return false; }
    return true;
  }
  list(now = Date.now()): Ban[] {
    for (const ban of [...this.entries.values()]) if (ban.until && now >= ban.until) this.entries.delete(ban.id);
    return [...this.entries.values()];
  }
  /** 写文件用：只有永久的 */
  toCfg(): string { return this.list().filter(ban => !ban.until).map(ban => this.verb + ' 0.0 ' + ban.id).join('\n') + '\n'; }
  /** 读文件：每行 `banid 0.0 身份` 或 `addip 0.0 地址` */
  loadCfg(text: string): number {
    let count = 0;
    for (const line of String(text ?? '').split(/\r?\n/)) {
      const [verb, minutes, id] = line.trim().split(/\s+/);
      if (verb !== this.verb || !id) continue;
      this.add(id, Number(minutes) || 0); count++;
    }
    return count;
  }
}

/** 身份的写法：字母、数字、下划线、短横线，8 到 64 个字符 */
export const cleanUid = (raw: unknown): string => { const text = asText(raw); return /^[\w-]{8,64}$/.test(text) ? text : ''; };
/** IPv4 映射成的 IPv6 地址（::ffff:1.2.3.4）还原成 IPv4，这样封禁和显示都用同一种写法 */
export const cleanIp = (raw: unknown): string => asText(raw).replace(/^::ffff:/i, '').replace(/[^0-9a-fA-F:.]/g, '').slice(0, 45);
