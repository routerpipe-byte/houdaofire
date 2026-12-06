// 联网自检：像一个玩家那样连一次服务器，把每一步通不通、走的哪条线路、快照顺不顺打出来。不开浏览器。
// 排查「别人连不进来」用：在**要进服的那台电脑上**跑它，指着服务器的网址。
//
//   node server/netcheck.mjs http://192.168.1.207/          局域网里的服务器
//   node server/netcheck.mjs http://8.8.4.4:27015/     公网服务器
//   环境变量：CHECK_SECONDS（连上以后看多少秒的快照，默认 8）
//   CHECK_PUNCH=1：只走打洞的线路（两头都只留「外面看到的地址」，局域网地址一律不用）。在服务器同一个局域网里也能逼着数据出一趟公网再回来，
//   用来验证打洞这条路本身；回得来要靠运营商那一层支持「出去再折回来」，不支持的话这一项不通不代表外面的人进不来。
//
// 三步：1. 网页端口通不通（TCP，/info）；2. 进服请求有没有回应，服务器报了哪些地址；3. 游戏数据通道（UDP）通不通、快照到得齐不齐。
// 第 1 步通、第 3 步不通，说明网页端口放行了、UDP 端口没放行（或者选了互联网但公网 IP 没填 / 填错了）。
import { RTCPeerConnection } from 'werift';

const base = (process.argv[2] ?? '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(base)) { console.log('用法：node server/netcheck.mjs http://服务器地址[:端口]/'); process.exit(2); }
const SECONDS = Number(process.env.CHECK_SECONDS ?? 8), PUNCH = process.env.CHECK_PUNCH === '1';
// CHECK_FAMILY=6：只留 IPv6 的地址（看 IPv6 这条路通不通）
const FAMILY6 = process.env.CHECK_FAMILY === '6';
const onlyV6 = sdp => sdp.split(/\r?\n/).filter(line => !line.startsWith('a=candidate:') || (line.split(' ')[4] ?? '').includes(':')).join('\r\n');
const onlyPunched = sdp => sdp.split(/\r?\n/).filter(line => !/^a=candidate:.* typ host/.test(line)).join('\r\n');
const host = new URL(base).hostname;
const isLocal = host === '127.0.0.1' || host === 'localhost';
const kind = ip => ip.includes(':') ? (/^f[cd]/i.test(ip) ? 'IPv6 内网' : /^fe80/i.test(ip) ? 'IPv6 本链路' : 'IPv6 公网') : /^127\./.test(ip) ? '本机回环' : /^169\.254\./.test(ip) ? '无效（没分到地址的网卡）' : /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip) ? '内网' : /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) ? '运营商内网' : '公网';
const say = (ok, text) => console.log((ok === null ? '      ' : ok ? '[通]  ' : '[不通] ') + text);
let failed = false;
const fail = (text, hint) => { failed = true; say(false, text); if (hint) console.log('      → ' + hint); };

// 1. 网页端口
let info = null;
{
  const t0 = Date.now();
  try {
    const response = await fetch(base + '/info', { signal: AbortSignal.timeout(6000) });
    info = await response.json();
    say(true, `网页端口：${Date.now() - t0} 毫秒有回应。服务器「${info.hostname ?? info.name ?? '?'}」，地图 ${info.map ?? '?'}，在线 ${info.players ?? '?'} / ${info.maxplayers ?? '?'}`);
  } catch (error) {
    fail(`网页端口：${base}/info 连不上（${error?.cause?.code ?? error?.name ?? error}）`, '服务器没开、地址或端口不对，或者这个 TCP 端口被防火墙 / 安全组挡了。');
    process.exit(1);
  }
}

// 2. 进服请求
const stun = Array.isArray(info.ice) && info.ice[0];
if (PUNCH && !stun) { fail('这个服务器不是打洞模式（它的信息里没有 STUN 地址），CHECK_PUNCH 用不上'); process.exit(1); }
const pc = new RTCPeerConnection({ iceServers: stun ? [{ urls: stun }] : [], iceUseDefaultStunServer: false, iceUseIpv6: FAMILY6, iceUseIpv4: !FAMILY6 });
const state = pc.createDataChannel('state', { ordered: false, maxPacketLifeTime: 150 }), events = pc.createDataChannel('events', { ordered: true });
let welcome = null, refused = null; const arrivals = [];
state.onMessage.subscribe(data => { try { if (JSON.parse(String(data)).t === 'snap') arrivals.push(Date.now()); } catch { /* 不是快照 */ } });
events.onMessage.subscribe(data => { try { const msg = JSON.parse(String(data)); if (msg.t === 'welcome') welcome = msg; else if (msg.t === 'error') refused = msg.message; } catch { /* 忽略 */ } });
await pc.setLocalDescription(await pc.createOffer());
if (pc.iceGatheringState !== 'complete') await new Promise(resolve => { const timer = setTimeout(resolve, 3000); pc.iceGatheringStateChange.subscribe(now => { if (now === 'complete') { clearTimeout(timer); resolve(); } }); });
let answer;
{
  const t0 = Date.now();
  try {
    const response = await fetch(base + '/rtc/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ room: 'test', name: '联网自检', sdp: FAMILY6 ? onlyV6(pc.localDescription.sdp) : PUNCH ? onlyPunched(pc.localDescription.sdp) : pc.localDescription.sdp, spawn: 'team', local: isLocal || undefined }) });
    const body = await response.json();
    if (!response.ok) { fail(`进服请求被拒绝：${body.message ?? response.status}`); process.exit(1); }
    answer = FAMILY6 ? onlyV6(body.sdp) : PUNCH ? onlyPunched(body.sdp) : body.sdp;
    say(true, `进服请求：${Date.now() - t0} 毫秒有回应`);
  } catch (error) { fail(`进服请求没有回应（${error?.name ?? error}）`); process.exit(1); }
}
const offered = [...answer.matchAll(/a=candidate:\S+ \d+ (\S+) \S+ (\S+) (\d+) typ (\S+)/g)].map(m => ({ proto: m[1].toLowerCase(), ip: m[2], port: Number(m[3]), type: m[4] }));
const addresses = [...new Set(offered.map(c => c.ip))];
if (PUNCH) say(null, '只走打洞的线路。我这边对外的地址：' + ([...new Set([...pc.localDescription.sdp.matchAll(/a=candidate:\S+ \d+ \S+ \S+ (\S+) (\d+) typ srflx/g)].map(m => m[1] + ':' + m[2]))].join('、') || '没问到'));
say(null, '服务器报的地址：' + (addresses.map(ip => `${ip}（${kind(ip)}）`).join('、') || '一个都没有') + '；UDP 端口 ' + [...new Set(offered.map(c => c.port))].join('、'));
const reachable = addresses.filter(ip => ip === host || kind(ip) === '公网' || kind(ip) === 'IPv6 公网');
if (!isLocal && !addresses.includes(host) && /^[\d.]+$/.test(host)) console.log(`      注意：你连的是 ${host}，但服务器报的地址里没有它。服务器在路由器或云主机后面时，要在管理界面的「网络」里选互联网并把 ${host} 填成公网 IP。`);

// 3. 游戏数据通道
await pc.setRemoteDescription({ type: 'answer', sdp: answer });
const t1 = Date.now();
const opened = await new Promise(resolve => {
  const timer = setTimeout(() => resolve(false), 12000);
  const check = () => { if (state.readyState === 'open' && events.readyState === 'open') { clearTimeout(timer); resolve(true); } };
  state.stateChanged.subscribe(check); events.stateChanged.subscribe(check); check();
});
if (!opened) {
  fail('游戏数据通道：12 秒没有连上（UDP 不通）',
    reachable.length ? `服务器报了 ${reachable.join('、')}，但 UDP 包到不了。多半是 UDP 端口（管理界面「网络」里的那一段，默认 27015-27045）没有放行：Windows 防火墙、路由器的端口转发、云主机的安全组都要查。`
      : '服务器报的地址里没有一个是你这边够得着的。选「互联网」并填对公网 IP。');
  await pc.close().catch(() => {}); process.exit(1);
}
let line = '';
try {
  const pair = pc.iceTransports?.[0]?.connection?.nominated ?? pc.iceTransports?.[0]?.connection?.checkList?.find(p => p.nominated);
  const remote = pair?.remoteCandidate; if (remote) line = `，线路 ${remote.host}:${remote.port}（${kind(remote.host)}）`;
} catch { /* 取不到就不显示 */ }
say(true, `游戏数据通道：${Date.now() - t1} 毫秒连上${line}`);
await new Promise(resolve => setTimeout(resolve, 1500));
if (refused) { fail('服务器不让进：' + refused); await pc.close().catch(() => {}); process.exit(1); }
if (!welcome) fail('连上了但 1.5 秒内没收到服务器的欢迎消息');
else say(true, `进服成功：编号 ${welcome.id}，地图 ${welcome.map ?? '?'}，模式 ${welcome.mode ?? '?'}`);

// 看几秒快照
arrivals.length = 0;
const seq0 = Date.now();
const timer = setInterval(() => { if (state.readyState === 'open') state.send(JSON.stringify({ t: 'in', c: [[Math.floor((Date.now() - seq0) / 16) + 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]] })); }, 16);
await new Promise(resolve => setTimeout(resolve, SECONDS * 1000));
clearInterval(timer);
const gaps = arrivals.slice(1).map((t, i) => t - arrivals[i]).sort((a, b) => a - b);
if (gaps.length < SECONDS * 5) fail(`快照：${SECONDS} 秒只收到 ${arrivals.length} 个（应该约 ${SECONDS * 20} 个）`, '通道连上了但数据到不齐，网络很差或者服务器卡住了。');
else {
  const rate = arrivals.length / SECONDS, median = gaps[gaps.length >> 1], worst = gaps[gaps.length - 1], late = gaps.filter(g => g > 150).length;
  say(rate > 17 && worst < 500, `快照：${SECONDS} 秒收到 ${arrivals.length} 个（每秒 ${rate.toFixed(1)} 个，应该是 20），间隔中位 ${median} 毫秒，最长 ${worst} 毫秒，超过 150 毫秒的 ${late} 次`);
}
try { events.send(JSON.stringify({ t: 'leave' })); } catch { /* 已经断了 */ }
await new Promise(resolve => setTimeout(resolve, 300));
await pc.close().catch(() => {});
console.log(failed ? '结论：有问题，见上面标着「不通」的那一步。' : '结论：从这台电脑到这个服务器，进服和对局数据都是通的。');
process.exit(failed ? 1 : 0);
