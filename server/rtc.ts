/**
 * WebRTC 这一层只在这个文件里：用的是 werift（纯 TypeScript 的 WebRTC 实现，不需要编译任何原生模块）。
 * 以后要换成 node-datachannel 之类，只改这一个文件。选它的理由见 game/docs/decisions.md。
 */
import { RTCPeerConnection, type RTCDataChannel } from 'werift';
import { CHANNEL_EVENTS, CHANNEL_FILES, CHANNEL_STATE } from './protocol.js';
import type { FileLink } from './fileshare.js';

export interface RtcHandlers {
  /** 两个通道都通了 */
  onOpen(): void;
  onState(text: string): void;
  onEvents(text: string): void;
  onClose(): void;
}
export interface RtcConn {
  /** 不保证送达的通道；发不出去就丢 */
  sendState(data: string | Uint8Array): void;
  /** 可靠通道 */
  sendEvents(text: string): void;
  close(): void;
}
export interface RtcConfig {
  /** 服务器对外的地址。云服务器的公网 IP 通常不在网卡上，要在这里写明，否则公网的玩家连不上（环境变量 PUBLIC_IP）。 */
  publicAddresses?: string[];
  /** 只用这一段 UDP 端口，方便防火墙放行（环境变量 RTC_PORTS，如 40000-40100）。 */
  portRange?: [number, number];
  /** 对方和服务器在同一台电脑上：只用本机回环地址 127.0.0.1（见 protocol.ts 的 OfferRequest.local） */
  loopback?: boolean;
  /** 打洞用：问这台 STUN 服务器「外面看到我是哪个地址、哪个端口」，把问到的也报给对方（如 stun:stun.cloudflare.com:3478）。只在经牵线服务进来的连接上用 */
  stun?: string;
  /**
   * 打洞用：这台电脑的公网 IPv6 地址。给了就在它上面再开一个端口、把它也报给对方。
   * IPv4 打洞碰到对方是「对称型」网络（手机流量常见）就打不通；IPv6 没有地址转换，只隔着防火墙，两头同时往对方发一个包就通了，
   * 而手机流量和这条宽带多半都有公网 IPv6。只在经牵线服务进来的连接上用（一个玩家多占一个端口）。
   */
  ipv6?: string;
  /** 和 ipv6 一起给：这台电脑对外用的 IPv4 网卡地址。werift 一旦指定了 IPv6 用哪个地址，没指定的 IPv4 就一个地址都不收了（实测），所以两个要一起指定 */
  ipv4?: string;
}

const OPEN_TIMEOUT_MS = 15000;
/** 对方的连接信息最长这么多个字（浏览器发来的一般两三千）；里面最多认这么多个地址（浏览器一般报三五个，手机带 IPv6 的十个以内） */
export const MAX_SDP_CHARS = 20000, MAX_CANDIDATES = 12;

/**
 * 对方发来的连接信息（SDP）里写着「往这些地址找我」，服务器会照着往每个地址发探测包——地址是对方自己写的，写谁的都行。
 * 不收拾的话，一个小请求能让服务器往几十个别人的地址（包括服务器所在内网里的机器）各发几个包（2026-11-27 安全审查实测：
 * 1.6KB 的请求，往 20 个地址发了 100 个包）。这里只留前 MAX_CANDIDATES 个；请求不是从本机来的，写着本机回环地址的也不要。
 * 太长的直接不认（返回 null）。
 */
export function cleanOffer(sdp: string, fromLoopback: boolean): string | null {
  if (typeof sdp !== 'string' || !sdp || sdp.length > MAX_SDP_CHARS) return null;
  let kept = 0;
  return sdp.split(/\r?\n/).filter(line => {
    if (!line.startsWith('a=candidate:')) return true;
    const address = (line.split(' ')[4] ?? '').toLowerCase();
    if (!fromLoopback && (/^127\./.test(address) || address === '::1' || address === 'localhost' || address === '0.0.0.0' || address === '::')) return false;
    return ++kept <= MAX_CANDIDATES;
  }).join('\r\n');
}

function createPeer(config: RtcConfig): RTCPeerConnection {
  // iceUseDefaultStunServer: false —— werift 默认会去问一个公共的 STUN 服务器「我的公网地址是什么」，这里不需要（公网地址用 PUBLIC_IP 写明），也不该往外发请求
  // iceUseIpv6: false —— 每个连接在服务器的每个地址上各占一个 UDP 端口。一台普通的电脑有 1 个 IPv4 地址、三四个 IPv6 地址，
  // 全用上的话一个玩家占四五个端口，默认的 31 个端口进到第七八个人就不够分了，而且分不到的可能正好是 IPv4 的那个（对方又只有 IPv4）。
  // 网页本来也只在 IPv4 上开着，所以对局数据也只走 IPv4：一个玩家一个端口（填了公网 IP 的两个）。
  const base = { iceServers: config.stun && !config.loopback ? [{ urls: config.stun }] : [], iceUseDefaultStunServer: false, icePortRange: config.portRange, iceUseIpv6: false };
  return new RTCPeerConnection(config.loopback
    ? { ...base, iceInterfaceAddresses: { udp4: '127.0.0.1' } }
    : { ...base, iceUseIpv6: !!(config.ipv6 && config.ipv4), iceInterfaceAddresses: config.ipv6 && config.ipv4 ? { udp4: config.ipv4, udp6: config.ipv6 } : undefined, iceAdditionalHostAddresses: config.publicAddresses?.length ? config.publicAddresses : undefined });
}
/** 收下对方的 offer，等自己的地址收齐（最多 3 秒），给出 answer */
async function answer(pc: RTCPeerConnection, sdp: string): Promise<string> {
  await pc.setRemoteDescription({ type: 'offer', sdp });
  await pc.setLocalDescription(await pc.createAnswer());
  if (pc.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
    const done = setTimeout(resolve, 3000);
    pc.iceGatheringStateChange.subscribe(now => { if (now === 'complete') { clearTimeout(done); resolve(); } });
  });
  return pc.localDescription!.sdp;
}

/**
 * 一条只有一个通道的连接。默认是传文件的：对方建一个叫 files 的通道，在上面要游戏文件（约定见 fileshare.ts）；测延迟用的是 ping 通道。
 * 15 秒没通就关；通道关了、连接断了也关。
 */
export async function acceptFileLink(sdp: string, handlers: { onOpen(): void; onText(text: string): void; onClose(): void }, config: RtcConfig = {}, label: string = CHANNEL_FILES): Promise<{ sdp: string; link: FileLink }> {
  const pc = createPeer(config);
  let channel: RTCDataChannel | undefined, opened = false, closed = false;
  const close = (): void => { if (closed) return; closed = true; clearTimeout(timer); handlers.onClose(); pc.close().catch(() => {}); };
  const timer = setTimeout(() => { if (!opened) close(); }, OPEN_TIMEOUT_MS);
  const ready = (): void => { if (opened || closed || channel?.readyState !== 'open') return; opened = true; clearTimeout(timer); handlers.onOpen(); };
  pc.onDataChannel.subscribe(found => {
    if (found.label !== label || channel) return;
    channel = found;
    found.onMessage.subscribe(data => { if (!closed && typeof data === 'string') handlers.onText(data); });
    found.stateChanged.subscribe(now => { if (now === 'open') ready(); else if (now === 'closed') close(); });
    ready();
  });
  pc.connectionStateChange.subscribe(now => { if (now === 'failed' || now === 'closed') close(); });
  const reply = await answer(pc, sdp);
  const link: FileLink = {
    sendText: text => { if (!closed && channel?.readyState === 'open') channel.send(text); },
    sendBinary: data => { if (!closed && channel?.readyState === 'open') channel.send(data); },
    buffered: () => channel?.bufferedAmount ?? 0,
    isOpen: () => !closed && channel?.readyState === 'open',
    close,
  };
  return { sdp: reply, link };
}

/** 收下客户端的 offer，回一个 answer。通道由客户端建（state、events），这里只是接。 */
export async function acceptOffer(sdp: string, handlers: RtcHandlers, config: RtcConfig = {}): Promise<{ sdp: string; conn: RtcConn }> {
  const pc = createPeer(config);
  let state: RTCDataChannel | undefined, events: RTCDataChannel | undefined, opened = false, closed = false, skipped = 0;
  const close = (): void => {
    if (closed) return;
    closed = true; clearTimeout(timer);
    handlers.onClose();
    pc.close().catch(() => {});
  };
  const timer = setTimeout(() => { if (!opened) close(); }, OPEN_TIMEOUT_MS);
  const ready = (): void => {
    if (opened || closed || state?.readyState !== 'open' || events?.readyState !== 'open') return;
    opened = true; clearTimeout(timer);
    handlers.onOpen();
  };
  pc.onDataChannel.subscribe(channel => {
    if (channel.label === CHANNEL_STATE) { state = channel; channel.onMessage.subscribe(data => { if (opened && !closed) handlers.onState(String(data)); }); }
    else if (channel.label === CHANNEL_EVENTS) { events = channel; channel.onMessage.subscribe(data => { if (opened && !closed) handlers.onEvents(String(data)); }); }
    else return;
    channel.stateChanged.subscribe(now => { if (now === 'open') ready(); else if (now === 'closed') close(); });
    ready();
  });
  pc.connectionStateChange.subscribe(now => { if (now === 'failed' || now === 'closed') close(); });
  const reply = await answer(pc, sdp);
  const stamp = (): string => new Date().toISOString().slice(11, 23);
  // 调试（NET_DEBUG=1）：发送队列堵住时把 SCTP 里面的数也打出来——拥塞窗口、在路上的字节数、等着发和等着确认的块数、重发超时
  const internals = (): string => {
    if (!process.env.NET_DEBUG) return '';
    const s = (pc.sctpTransport as unknown as { sctp?: Record<string, any> } | undefined)?.sctp;
    return s ? ' cwnd ' + s.cwnd + ' flight ' + s.flightSize + ' out ' + s.outboundQueue?.length + ' sent ' + s.sentQueue?.length + ' rto ' + (+s.rto).toFixed(2) + ' t3 ' + (s.timer3Handle ? 'on' : 'off') : '';
  };
  const conn: RtcConn = {
    // 快照是会过期的东西：缓冲里还压着旧的就不再往里塞（压着的那些等通了会先发出去，所以上限放小一点，免得通了以后先收到一大串旧的）
    sendState: data => {
      if (closed || state?.readyState !== 'open') return;
      if (state.bufferedAmount >= 24576) { if (skipped++ % 20 === 0) console.warn(stamp() + ' state channel backed up, skipping snapshots (bufferedAmount ' + state.bufferedAmount + ')' + internals()); return; }
      if (skipped) { console.warn(stamp() + ' state channel flowing again after skipping ' + skipped + ' snapshots' + internals()); skipped = 0; }
      state.send(typeof data === 'string' ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    },
    sendEvents: text => { if (!closed && events?.readyState === 'open') events.send(text); },
    close,
  };
  return { sdp: reply, conn };
}
