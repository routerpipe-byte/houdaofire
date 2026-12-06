/**
 * 联网自检（管理界面「设置 → 网络 → 自检」按钮用）。回答三个问题：
 *   1. 局域网里别人用哪个地址进；Windows 防火墙有没有放行这个程序；
 *   2. UDP 端口段够不够最多人数用；
 *   3. 这台电脑能不能当公网服务器：公网地址是什么、在不在网卡上、是不是在运营商的内网后面。
 * 第 3 条要往外问一次「我的公网地址是什么」、再看出门的前三跳，所以只在用户点按钮时做（平时服务器不往外发任何请求）。
 * 判断的部分都是不碰系统的纯函数，tests/netdiag.test.ts 测它们。
 */
import { execFile } from 'node:child_process';
import { networkInterfaces } from 'node:os';

export type IpKind = 'loopback' | 'linklocal' | 'private' | 'cgnat' | 'public';
/** 一个 IPv4 地址是哪一类。cgnat：100.64.0.0/10，运营商给很多家共用一个公网地址时用的内网段 */
export function ipKind(ip: string): IpKind {
  const p = ip.split('.').map(Number);
  if (p[0] === 127) return 'loopback';
  if (p[0] === 169 && p[1] === 254) return 'linklocal';
  if (p[0] === 10 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31)) return 'private';
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return 'cgnat';
  return 'public';
}

/** 这台电脑网卡上能用的 IPv4 地址（不算本机回环和没分到地址的网卡） */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) for (const item of list ?? []) if (item.family === 'IPv4' && !item.internal && ipKind(item.address) !== 'linklocal') out.push(item.address);
  return [...new Set(out)];
}

export interface PortBudget { ports: number; perPlayer: number; capacity: number; enough: boolean }
/**
 * UDP 端口够不够：每个在线玩家在服务器的每个地址上各占一个端口（网卡上每个 IPv4 一个，填了公网 IP 再加一个）。
 * 另留 4 个给正在连、还没进来的人。
 */
export function portBudget(udpPorts: string, addresses: number, hasPublicIp: boolean, maxplayers: number): PortBudget {
  const m = /^(\d+)-(\d+)$/.exec(udpPorts), ports = m ? Math.max(0, Number(m[2]) - Number(m[1]) + 1) : 0;
  const perPlayer = Math.max(1, addresses) + (hasPublicIp ? 1 : 0), capacity = Math.max(0, Math.floor((ports - 4) / perPlayer));
  return { ports, perPlayer, capacity, enough: capacity >= maxplayers };
}

/**
 * 从 `netsh advfirewall firewall show rule name=all dir=in verbose` 的输出里找放行这个程序的规则。
 * 英文和中文系统的字段名不一样，两种都认。返回 TCP、UDP 各有没有「已启用 + 允许」的规则。
 */
export function parseFirewall(text: string, program: string): { tcp: boolean; udp: boolean } {
  const want = program.toLowerCase().replace(/\//g, '\\'), result = { tcp: false, udp: false };
  for (const block of text.split(/\r?\n\s*\r?\n/)) {
    if (!block.toLowerCase().includes(want)) continue;
    const field = (names: string): string => new RegExp('^(?:' + names + ')\\s*[:：]\\s*(.*)$', 'mi').exec(block)?.[1].trim() ?? '';
    if (!/^(yes|是)$/i.test(field('Enabled|已启用')) || !/^(allow|允许)$/i.test(field('Action|操作'))) continue;
    const protocol = field('Protocol|协议').toUpperCase();
    if (protocol === 'TCP' || /^(ANY|任何)$/.test(protocol)) result.tcp = true;
    if (protocol === 'UDP' || /^(ANY|任何)$/.test(protocol)) result.udp = true;
  }
  return result;
}

/** tracert / traceroute 的输出 → 每一跳的地址（没回应的那一跳是空字符串） */
export function parseHops(text: string): string[] {
  const hops: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line); if (!m) continue;
    const ip = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/.exec(m[2]);
    hops[Number(m[1]) - 1] = ip ? ip[1] : '';
  }
  return Array.from(hops, hop => hop ?? '');
}

export type NetVerdict = 'direct' | 'router' | 'cgnat' | 'nat' | 'unknown';
/**
 * 这台电脑能不能当公网服务器。
 *   direct  公网地址就在网卡上：填上它、放行端口就行；
 *   router  在一个路由器后面，路由器上是公网地址：要在路由器上做端口转发；
 *   cgnat   出门以后还有一层内网（运营商内网，或者又套了一层路由器）：外面连不进来；
 *   nat     公网地址不在网卡上，看不出中间隔着什么（云主机通常是这样：填上公网地址、在安全组放行端口）；
 *   unknown 查不到公网地址。
 */
export function judge(publicIp: string | null, lan: string[], hops: string[]): NetVerdict {
  if (!publicIp) return 'unknown';
  if (lan.includes(publicIp)) return 'direct';
  const inner = hops.slice(1).find(hop => hop && (ipKind(hop) === 'cgnat' || ipKind(hop) === 'private'));
  if (inner) return 'cgnat';
  if (hops[0] && ipKind(hops[0]) === 'private' && hops[1] && ipKind(hops[1]) === 'public') return 'router';
  return 'nat';
}

export interface NetDiag {
  lan: string[];
  budget: PortBudget;
  /** null：不是 Windows，或者没查成 */
  firewall: { tcp: boolean; udp: boolean } | null;
  publicIp: string | null;
  hops: string[];
  verdict: NetVerdict;
  /** 给人看的结论，一条一行 */
  lines: { level: 'ok' | 'warn' | 'bad' | 'info'; text: string }[];
}

const run = (file: string, args: string[], timeout: number): Promise<Buffer | null> => new Promise(resolve => {
  execFile(file, args, { timeout, encoding: 'buffer', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => resolve(stdout && stdout.length ? stdout as Buffer : error ? null : Buffer.alloc(0)));
});
/** Windows 中文系统的命令行输出是 GBK */
const decode = (bytes: Buffer): string => { const utf8 = bytes.toString('utf8'); if (!utf8.includes('�')) return utf8; try { return new TextDecoder('gbk').decode(bytes); } catch { return utf8; } };

async function lookupPublicIp(): Promise<string | null> {
  // 只问 IPv4 的地址；两个网站轮着问（第二个在国内也连得上）。请求里不带任何别的信息
  for (const url of ['https://api.ipify.org', 'https://4.ipw.cn']) {
    try {
      const text = (await (await fetch(url, { signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'curl' } })).text()).trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) return text;
    } catch { /* 换下一个 */ }
  }
  return null;
}

export function explain(d: Omit<NetDiag, 'lines'>, startup: { port: number; udpPorts: string; network: string; publicIp: string; maxplayers: number }): NetDiag['lines'] {
  const lines: NetDiag['lines'] = [], tail = startup.port === 80 ? '/' : ':' + startup.port + '/';
  // 局域网
  if (d.lan.length) lines.push({ level: 'ok', text: '局域网：同一个路由器下的电脑、手机用 ' + d.lan.map(ip => 'http://' + ip + tail).join(' 或 ') + ' 进。进不来的话让对方打开 ' + 'http://' + d.lan[0] + tail + 'netcheck 看卡在哪一步。' });
  else lines.push({ level: 'bad', text: '局域网：这台电脑没有连着任何网络（网卡上没有地址），别人进不来。' });
  if (d.firewall) {
    if (d.firewall.tcp && d.firewall.udp) lines.push({ level: 'ok', text: 'Windows 防火墙：已经放行这个程序（网页和对局数据都放行了）。' });
    else lines.push({ level: 'warn', text: 'Windows 防火墙：没找到放行这个程序的规则（' + (!d.firewall.tcp && !d.firewall.udp ? '网页和对局数据都没有' : d.firewall.tcp ? '对局数据 UDP 没有' : '网页 TCP 没有') + '）。别的电脑可能连不进来：第一次启动时 Windows 会弹窗问「是否允许访问」，专用网络和公用网络两项都要勾上；没弹过就到「Windows 安全中心 → 防火墙 → 允许应用通过防火墙」里把 Node.js 勾上。' });
  }
  if (!d.budget.enough) lines.push({ level: 'warn', text: `对局数据端口段只有 ${d.budget.ports} 个端口，每个玩家要占 ${d.budget.perPlayer} 个，最多同时 ${d.budget.capacity} 人，比最多人数 ${startup.maxplayers} 少。把端口段加宽到至少 ${startup.maxplayers * d.budget.perPlayer + 4} 个。` });
  else lines.push({ level: 'ok', text: `对局数据端口段：${d.budget.ports} 个端口，每个玩家占 ${d.budget.perPlayer} 个，够 ${d.budget.capacity} 人同时在线。` });
  // 公网
  const need = `TCP ${startup.port} 和 UDP ${startup.udpPorts}`;
  if (d.verdict === 'unknown') lines.push({ level: 'warn', text: '公网：查不到这台电脑的公网地址（上不了网，或者查询的网站连不上）。' });
  else if (d.verdict === 'direct') lines.push({ level: 'ok', text: `公网：公网地址 ${d.publicIp} 就在这台电脑的网卡上，可以当公网服务器。「谁能进」选互联网，公网 IP 可以不填；防火墙（云主机还有安全组）要放行 ${need}。` });
  else if (d.verdict === 'router') lines.push({ level: 'info', text: `公网：这台电脑在路由器后面，路由器上的公网地址是 ${d.publicIp}。要当公网服务器：到路由器里把 ${need} 转发到 ${d.lan[0] ?? '这台电脑'}，「谁能进」选互联网，公网 IP 填 ${d.publicIp}。家用宽带的公网地址会变，变了要重填。` });
  else if (d.verdict === 'cgnat') lines.push({ level: 'bad', text: `公网：这条宽带出门以后还隔着一层内网（出门的前几跳：${d.hops.map(hop => hop || '无回应').join(' → ')}），外面看到的地址 ${d.publicIp} 是很多家共用的，**外面的人直接连不进来**（选「互联网」、填这个地址都没用）。办法：「谁能进」选「互联网（打洞）」，外面的玩家经牵线服务进来；或者把服务器程序放到一台云主机上。局域网不受影响。` });
  else lines.push({ level: 'info', text: `公网：公网地址是 ${d.publicIp}，不在这台电脑的网卡上（云主机通常这样）。要当公网服务器：「谁能进」选互联网，公网 IP 填 ${d.publicIp}，并在安全组 / 防火墙放行 ${need}。` });
  if (startup.network === 'punch') lines.push({ level: 'info', text: '现在用的是「互联网（打洞）」：外面的玩家打开牵线服务的网址进来（概览页的「玩家入口」里标着互联网的那个），不需要公网 IP，也不用设路由器。对方进不来时让他打开那个网址把 /?s= 换成 /netcheck.html?s= 看卡在哪一步。' });
  if (startup.network === 'internet' && d.publicIp && d.verdict !== 'direct' && d.verdict !== 'cgnat' && startup.publicIp !== d.publicIp) lines.push({ level: 'warn', text: `现在选的是互联网，但公网 IP 填的是「${startup.publicIp || '空'}」，查到的是 ${d.publicIp}。不改的话公网的玩家网页打得开、但进不了服。` });
  return lines;
}

/** 做一遍自检。会往外发：一次「我的公网地址」的查询，一次到 223.5.5.5 的路由跟踪（只看前三跳） */
export async function diagnose(startup: { port: number; udpPorts: string; network: string; publicIp: string; maxplayers: number }): Promise<NetDiag> {
  const lan = lanAddresses(), windows = process.platform === 'win32';
  const [publicIp, firewallText, trace] = await Promise.all([
    lookupPublicIp(),
    windows ? run('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=all', 'dir=in', 'verbose'], 20000) : Promise.resolve(null),
    windows ? run('tracert', ['-d', '-h', '3', '-w', '700', '223.5.5.5'], 20000) : run('traceroute', ['-n', '-m', '3', '-w', '1', '223.5.5.5'], 12000),
  ]);
  const hops = trace ? parseHops(decode(trace)) : [];
  const partial = {
    lan, publicIp, hops,
    // 打洞时多开的那个 IPv6 端口和 IPv4 的不抢号（两种地址各算各的），不用多算
    budget: portBudget(startup.udpPorts, lan.length, startup.network === 'internet' && !!startup.publicIp, startup.maxplayers),
    firewall: firewallText ? parseFirewall(decode(firewallText), process.execPath) : null,
    verdict: judge(publicIp, lan, hops),
  };
  return { ...partial, lines: explain(partial, startup) };
}

/**
 * 打洞用的 STUN 服务器：两头都问它「外面看到我是哪个地址、哪个端口」。只在经牵线服务进来的连接上用，局域网和本机的连接不问。
 * 后面的是给玩家那头用的：第一个连不上时备用，另外要有两台回话才比得出玩家的网络是不是对称型（看到的对外端口一样不一样）。
 * 谷歌那台在国内问不到，小米那台在国外问不到（2026-11-27 从这条星链量的：Cloudflare、谷歌有回应，小米、腾讯没有），所以三台都带上，
 * 哪边的玩家都至少有两台。浏览器会拦 53 端口的 STUN，所以不用 Cloudflare 的 53 端口。
 */
export const STUN_SERVERS = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302', 'stun:stun.miwifi.com:3478'];
/** 打洞没打通时记日志的那句原因。nat 是对方的自检页量出来的网络类型（只有自检带），没有就只能从它报的地址里猜 */
export function punchFailure(theirs: { publicV4Ports: number; v6: boolean; any: boolean }, oursV6: boolean, nat: unknown): string {
  if (nat === 'symmetric' || theirs.publicV4Ports > 1) return '对方的网络每连一个地方换一个端口（对称型：几台探测服务器看到它的端口不一样），直连打不通。多半是对方开着 VPN、代理或加速器，让他关掉再试；没开的话让他换一个网络';
  if (!theirs.any) return '对方没报出任何外面看得到的地址，它的网络可能拦了 UDP';
  if (theirs.v6 && oursV6) return '两边都有 IPv6 还是没通，可能是某一头的防火墙连回来的包也拦';
  if (nat === 'cone') return '对方的自检量出来它的网络是可以打洞的（对外端口固定），这次没通原因不明：可能是某一头的防火墙拦了 UDP，让他多试几次';
  return (theirs.v6 ? '这台电脑现在没有公网 IPv6' : '对方没有 IPv6') + '，只能走 IPv4。对方只报了一个对外端口，看不出它的网络是不是对称型；让他打开自检页，上面会量出来';
}
