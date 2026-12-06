/**
 * 服务器程序的版本号，和「有没有新版本」的判断。
 * 每次往外发新的服务器程序就把 SERVER_VERSION 加一档，同时把牵线服务那边的 SERVER_LATEST（cloudflare/wrangler.jsonc）改成一样的再上线：
 * 老版本的服务器启动时、之后每 6 小时去问一次 `<牵线服务>/s/version`（打洞模式连上牵线服务时它也会顺便告诉），比自己新就在管理界面和日志里提醒。
 * 只是提醒，不会自己下载、自己更新。可以关（sv_checkupdate 0）。
 */
export const SERVER_VERSION = '0.2.11';

export interface UpdateInfo { latest: string; notes: string; url: string }

/** 把 '1.2.3' 拆成数字；格式不对的当成 0.0.0 */
export function parseVersion(text: unknown): [number, number, number] {
  const m = /^\s*v?(\d{1,4})\.(\d{1,4})(?:\.(\d{1,4}))?/.exec(String(text ?? ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : [0, 0, 0];
}
/** a 比 b 新 */
export function isNewer(a: unknown, b: unknown): boolean {
  const x = parseVersion(a), y = parseVersion(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
/** 牵线服务说的最新版本 → 要不要提醒。不比自己新、或者内容不对，返回 null */
export function updateFrom(answer: unknown, current: string = SERVER_VERSION): UpdateInfo | null {
  if (!answer || typeof answer !== 'object') return null;
  const a = answer as { version?: unknown; latest?: unknown; notes?: unknown; url?: unknown }, latest = String(a.version ?? a.latest ?? '').trim().slice(0, 20);
  if (!latest || !isNewer(latest, current)) return null;
  const url = String(a.url ?? '').trim();
  return { latest: parseVersion(latest).join('.'), notes: String(a.notes ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 300), url: /^https:\/\/[^\s]+$/.test(url) ? url.slice(0, 200) : '' };
}
