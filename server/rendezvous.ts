/**
 * 服务器这一头的「牵线」：服务器在运营商内网后面、外面连不进来时，自己连出去，在牵线服务（cloudflare/src/worker.js）上挂一条 WebSocket。
 * 玩家的进服请求从那条连接上转过来，这里交给和局域网进服一样的处理（dedicated.ts），把回答送回去。
 * 对局数据不走这条连接：牵完线以后玩家和服务器之间直接打洞。
 *
 * 断了自己重连（2 秒起、每次翻倍、最多 30 秒）。每 25 秒发一个 ping，10 秒没有 pong 就当断了重连。
 *
 * 判定「这条连接没用了」（等不到 hello、等不到 pong）以后，不等它的 close 事件，直接放弃、安排重连（abandon）。
 * 原因（2026-11-26 实测，Node 22.20）：Node 自带的 WebSocket 在「握手还没完成」或者「对方已经不说话」的时候调 close()，
 * 只会停在「正在关」，永远不触发 close 事件。以前重连是写在 close 事件里的，所以网络抖一下（星链换星、换地址）以后
 * 就再也不重连，管理界面一直显示「正在重试」，要重启服务器才好。
 */
export interface RendezvousHandlers {
  /** 一个玩家的进服请求。ip 是牵线服务看到的玩家地址 */
  offer(body: unknown, ip: string): Promise<{ status: number; body: unknown }>;
  /** 报给牵线服务的服务器信息（玩家进服前会先问） */
  info(): Record<string, unknown>;
  log(text: string): void;
  /** 牵线服务连上时说的话（里面带着最新的服务器版本号） */
  hello?(message: unknown): void;
}
export type RendezvousState = 'off' | 'connecting' | 'online' | 'retrying' | 'refused';

const PING_MS = 25000, PONG_MS = 10000, INFO_MS = 5000, HELLO_MS = 10000;

export class Rendezvous {
  state: RendezvousState = 'off';
  /** 最近一次连不上的原因，给管理界面显示 */
  error = '';
  private socket: WebSocket | null = null;
  private stopped = true;
  private delay = 2000;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private infoTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private lastInfo = '';
  private lastInfoAt = 0;

  /** 第五个参数只给测试用：把等待的时间调短 */
  constructor(readonly base: string, readonly code: string, private readonly key: string, private readonly handlers: RendezvousHandlers,
    private readonly timing: { ping: number; pong: number; hello: number } = { ping: PING_MS, pong: PONG_MS, hello: HELLO_MS }) {}
  /** 连续没连上多少次了 */
  private attempts = 0;

  /** 大厅的网址（牵线服务连上时告诉的）。给玩家看的链接用它；没有就用牵线服务自己的地址 */
  portal = '';
  /** 玩家用的网址 */
  get joinUrl(): string { return (this.portal || this.base) + '/?s=' + this.code; }

  start(): void { if (!this.stopped) return; this.stopped = false; this.delay = 2000; this.connect(); }

  stop(): void {
    this.stopped = true; this.state = 'off'; this.error = '';
    if (this.retryTimer) clearTimeout(this.retryTimer); this.retryTimer = null;
    this.clearTimers();
    const socket = this.socket; this.socket = null;
    try { socket?.close(1000, 'server stopped'); } catch { /* 已经断了 */ }
  }

  private clearTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer); if (this.infoTimer) clearInterval(this.infoTimer); if (this.pongTimer) clearTimeout(this.pongTimer);
    this.pingTimer = this.infoTimer = this.pongTimer = null;
  }

  private connect(): void {
    if (this.stopped) return;
    this.state = this.state === 'retrying' ? 'retrying' : 'connecting';
    let socket: WebSocket;
    try { socket = new WebSocket(this.base.replace(/^http/, 'ws') + '/s/' + this.code + '/host?key=' + encodeURIComponent(this.key)); }
    catch (error) { this.failed(error instanceof Error ? error.message : String(error)); return; }
    this.socket = socket;
    let opened = false, refused = '';
    // 10 秒没等到 hello：要么握手一直没完成（网络刚断、还没恢复），要么连上了但对方不说话（牵线服务正在启动、半开的连接）。放弃这一条，重来
    const helloTimer = setTimeout(() => {
      if (socket === this.socket && this.state !== 'online') this.abandon(socket, opened ? '牵线服务接上了但没有回应' : '连不上牵线服务 ' + this.base + '（没有网，或者它还没上线）');
    }, this.timing.hello);
    socket.onopen = () => { opened = true; };
    socket.onmessage = event => {
      if (socket !== this.socket) return;
      const text = String(event.data);
      if (text === 'pong') { if (this.pongTimer) clearTimeout(this.pongTimer); this.pongTimer = null; return; }
      let msg: { t?: string; id?: string; body?: unknown; ip?: string; message?: string; portal?: string };
      try { msg = JSON.parse(text); } catch { return; }
      if (msg.t === 'hello') {
        clearTimeout(helloTimer);
        try { const url = new URL(String(msg.portal ?? '')); this.portal = url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : ''; } catch { this.portal = ''; }
        this.online(socket);
        this.handlers.hello?.(msg);
      }
      else if (msg.t === 'refused') refused = String(msg.message ?? '被拒绝了');
      else if (msg.t === 'offer' && msg.id) {
        const id = msg.id;
        this.handlers.offer(msg.body, String(msg.ip ?? '')).catch(() => ({ status: 500, body: { error: 'server_error', message: '服务器处理进服请求时出错了' } }))
          .then(answer => { try { socket.send(JSON.stringify({ t: 'answer', id, status: answer.status, body: answer.body })); } catch { /* 连接已经断了，玩家那边会超时 */ } });
      }
    };
    socket.onerror = () => { /* 原因在 onclose 里一起处理 */ };
    socket.onclose = event => {
      clearTimeout(helloTimer);
      if (socket !== this.socket) return;
      this.socket = null; this.clearTimers();
      if (this.stopped) return;
      if (refused) { this.state = 'refused'; this.error = refused; this.handlers.log('牵线服务不接受这台服务器：' + refused); return; }   // 钥匙不对，重试也没用
      this.failed(opened ? (event.code === 4001 ? '同一个服务器代码在别处又连了一次，这里被顶掉了' : '和牵线服务的连接断了') : '连不上牵线服务 ' + this.base + '（地址不对、没有网，或者它还没上线）');
    };
  }

  /** 我们自己判定这条连接没用了：不等它的 close 事件（可能永远不来，见文件开头），直接放弃、安排重连 */
  private abandon(socket: WebSocket, why: string): void {
    if (socket !== this.socket) return;
    this.socket = null; this.clearTimers();
    try { socket.close(4000, 'abandoned'); } catch { /* 已经断了 */ }
    if (!this.stopped) this.failed(why);
  }

  private online(socket: WebSocket): void {
    const first = this.state !== 'online', again = this.attempts > 0;
    this.state = 'online'; this.error = ''; this.delay = 2000; this.attempts = 0;
    if (first) this.handlers.log((again ? '重新连上牵线服务了' : '已经连上牵线服务') + '，玩家入口：' + this.joinUrl);
    this.lastInfo = ''; this.pushInfo();
    this.clearTimers();
    this.infoTimer = setInterval(() => this.pushInfo(), INFO_MS);
    this.pingTimer = setInterval(() => {
      try { socket.send('ping'); } catch { return; }
      if (!this.pongTimer) this.pongTimer = setTimeout(() => { this.pongTimer = null; this.abandon(socket, '和牵线服务的连接断了'); }, this.timing.pong);
    }, this.timing.ping);
  }

  /** 服务器信息变了才报（换图、人数变了）；没变也每分钟报一次——大厅靠这个知道房间还在（三分多钟没报就从列表里拿掉） */
  pushInfo(): void {
    if (this.state !== 'online' || !this.socket) return;
    const text = JSON.stringify(this.handlers.info()), now = Date.now();
    if (text === this.lastInfo && now - this.lastInfoAt < 60000) return;
    this.lastInfo = text; this.lastInfoAt = now;
    try { this.socket.send('{"t":"info","info":' + text + '}'); } catch { /* 下次再报 */ }
  }

  private failed(why: string): void {
    this.attempts++;
    // 原因变了就记一行；一直是同一个原因的话每 20 次（大约十分钟）记一行，让日志里看得出还在试
    if (this.error !== why) this.handlers.log(why + '。过 ' + Math.round(this.delay / 1000) + ' 秒再连');
    else if (this.attempts % 20 === 0) this.handlers.log('还没连上牵线服务（' + why + '），已经试了 ' + this.attempts + ' 次，继续试');
    this.state = 'retrying'; this.error = why;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, this.delay);
    this.delay = Math.min(30000, this.delay * 2);
  }
}
