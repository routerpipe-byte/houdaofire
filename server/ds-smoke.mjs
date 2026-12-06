// 专用服务器的冒烟测试：自己起一个服务器程序（临时目录、单独的端口，不碰正式的 serverdata），
// 用 werift 当客户端走真实的信令和 DataChannel，同时从管理接口发指令，检查两头的反应。
// 用法（在 pure 里）：node server/ds-smoke.mjs      端口可用环境变量改：DS_PORT（默认 8094）、DS_ADMIN_PORT（默认 1244）
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { RTCPeerConnection } from 'werift';

const here = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.DS_PORT ?? 8094), ADMIN_PORT = Number(process.env.DS_ADMIN_PORT ?? 1244);
const GAME = 'http://127.0.0.1:' + PORT, ADMIN = 'http://127.0.0.1:' + ADMIN_PORT;
const dir = mkdtempSync(path.join(tmpdir(), 'houdao-ds-smoke-'));
writeFileSync(path.join(dir, 'startup.json'), JSON.stringify({ udpPorts: '27100-27140' }));
writeFileSync(path.join(dir, 'server.cfg'), 'hostname "冒烟测试服"\nmp_c4timer 25\n');

const checks = [];
const ok = (label, cond, extra = '') => checks.push({ label, pass: !!cond, extra: String(extra) });
const child = spawn(process.execPath, ['--import', 'tsx', path.join(here, 'dedicated.ts'), '--dir', dir, '--adminport', String(ADMIN_PORT), '--start', '--port', String(PORT)], { cwd: path.join(here, '..'), stdio: ['ignore', 'pipe', 'pipe'] });
let output = ''; child.stdout.on('data', d => { output += d; }); child.stderr.on('data', d => { output += d; });
let exited = false; child.on('exit', () => { exited = true; });

const admin = (route, body, headers = {}) => fetch(ADMIN + route, body === undefined ? { headers } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Houdao-Admin': '1', ...headers }, body: JSON.stringify(body) });
const cmd = async line => (await (await admin('/api/command', { line })).json()).out;
const state = async () => (await admin('/api/state?log=0')).json();
/** 带着指定的 Host 头去请求管理接口（fetch 不让改 Host） */
const withHost = hostHeader => new Promise(resolve => { const req = request({ host: '127.0.0.1', port: ADMIN_PORT, path: '/api/state', headers: { host: hostHeader } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', () => resolve(0)); req.end(); });

async function join(name, extra = {}) {
  const pc = new RTCPeerConnection({ iceServers: [], iceUseDefaultStunServer: false });
  const stateChannel = pc.createDataChannel('state', { ordered: false, maxPacketLifeTime: 150 }), events = pc.createDataChannel('events', { ordered: true });
  const c = { name, pc, id: -1, welcome: null, errors: [], chat: [], rules: [], snaps: 0, tick: 0, closed: false, status: 0, refusal: null, uid: extra.uid ?? 'WEB_' + Math.random().toString(16).slice(2).padEnd(16, '0').slice(0, 16), token: 'smoke-' + Math.random().toString(36).slice(2) };
  let seq = 0;
  stateChannel.onMessage.subscribe(data => { const msg = JSON.parse(String(data)); if (msg.t === 'snap') { c.snaps++; c.tick = msg.tick; c.snap = msg; } });
  events.onMessage.subscribe(data => { const msg = JSON.parse(String(data)); if (msg.t === 'welcome') { c.welcome = msg; c.id = msg.id; } else if (msg.t === 'error') c.errors.push(msg.code); else if (msg.t === 'chat') c.chat.push(msg.from + '：' + msg.text); else if (msg.t === 'rules') c.rules.push(msg.rules); });
  events.stateChanged.subscribe(now => { if (now === 'closed') c.closed = true; });
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== 'complete') await new Promise(resolve => pc.iceGatheringStateChange.subscribe(now => now === 'complete' && resolve()));
  const response = await fetch(GAME + '/rtc/offer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room: 'x', name, sdp: pc.localDescription.sdp, token: c.token, uid: c.uid, mode: 'demolition', bots: 5, ...extra }) });
  c.status = response.status;
  if (!response.ok) { c.refusal = await response.json().catch(() => null); await pc.close(); return c; }
  await pc.setRemoteDescription({ type: 'answer', sdp: (await response.json()).sdp });
  for (let i = 0; i < 100 && c.id < 0 && !c.errors.length; i++) await sleep(50);
  c.timer = setInterval(() => { if (stateChannel.readyState === 'open') stateChannel.send(JSON.stringify({ t: 'in', c: [[++seq, 0, 0, 0, 0, 0, 0, 0, 0, 0]], a: c.tick || undefined })); }, 16);
  c.leave = async () => { clearInterval(c.timer); await pc.close().catch(() => {}); };
  return c;
}

try {
  for (let i = 0; i < 80 && !exited; i++) { try { if ((await (await fetch(GAME + '/info')).json()).started) break; } catch { /* 还没起来 */ } await sleep(250); }

  // ── 管理界面和它的防护 ──
  const page = await admin('/');
  ok('admin page is served on 127.0.0.1', page.status === 200 && (await page.text()).includes('服务器管理'));
  const first = await state();
  ok('server auto-started with server.cfg applied', first.started === true && first.info.hostname === '冒烟测试服' && first.startup.port === PORT, JSON.stringify(first.info));
  // 改了网络设置要重启：停掉再开，开完还在原来的端口上，名字这些设置不能被旧值盖回去；新端口开不起来时退回原来的
  const again = await (await admin('/api/restart', { udpPorts: first.startup.udpPorts })).json(), afterRestart = await state();
  ok('restart keeps the server running with its settings', again.ok === true && afterRestart.started === true && afterRestart.startError === '' && afterRestart.info.hostname === '冒烟测试服' && (await (await fetch(GAME + '/info')).json()).started === true, JSON.stringify(again));
  const blocker = createServer(() => {}); await new Promise(resolve => blocker.listen(PORT + 3, '0.0.0.0', resolve));
  const busy = await (await admin('/api/restart', { port: PORT + 3 })).json(), afterBusy = await state();
  blocker.close();
  ok('restart on a busy port reports why and falls back to the old port', busy.ok === false && /占用/.test(busy.error ?? '') && afterBusy.started === true && afterBusy.startup.port === PORT && (await (await fetch(GAME + '/info')).json()).started === true, JSON.stringify(busy));
  const same = await (await admin('/api/restart', { port: ADMIN_PORT })).json();
  ok('web port equal to the admin port is refused, server keeps running', same.ok === false && (await state()).started === true && (await (await fetch(GAME + '/info')).json()).started === true, JSON.stringify(same));
  // 换地图：/info 和进服的欢迎消息都要说新地图；雪地竞技场没有包点，设的是爆破也只能打团队死斗；换回来还是原来的
  const before = await (await fetch(GAME + '/info')).json();
  await cmd('changelevel fy_snow'); await sleep(300);
  const snowInfo = await (await fetch(GAME + '/info')).json(), snowJoin = await join('看图的');
  ok('changelevel switches the map for /info and for the welcome message', snowInfo.mapId === 'snow' && snowInfo.map === 'fy_snow' && snowJoin.welcome?.map === 'snow' && (before.mode !== 'demolition' || snowJoin.welcome?.mode === 'deathmatch'), JSON.stringify([snowInfo.mapId, snowJoin.welcome?.map, snowJoin.welcome?.mode]));
  await snowJoin.leave(); await cmd('changelevel ' + before.map); await sleep(300);
  const backInfo = await (await fetch(GAME + '/info')).json();
  // 回廊（原创地图，tools/maps/cloister.py 生成）
  await cmd('changelevel fy_cloister'); await sleep(300);
  const cloisterInfo = await (await fetch(GAME + '/info')).json(), cloisterJoin = await join('看回廊的');
  await sleep(1500);
  ok('the original cloister map loads on the server and can be joined', cloisterInfo.mapId === 'cloister' && cloisterInfo.map === 'fy_cloister' && cloisterJoin.welcome?.map === 'cloister' && cloisterJoin.snaps > 10, JSON.stringify([cloisterInfo.mapId, cloisterJoin.welcome?.map, cloisterJoin.snaps]));
  await cloisterJoin.leave(); await cmd('changelevel ' + before.map); await sleep(300);
  ok('changing back restores the map and the mode', backInfo.mapId === before.mapId && backInfo.mode === before.mode, JSON.stringify(backInfo));
  const checkPage = await fetch(GAME + '/netcheck'), checkText = await checkPage.text();
  ok('the join self-check page is served on the player port', checkPage.status === 200 && checkText.includes('/rtc/offer') && checkText.includes('联网自检'), String(checkPage.status));
  ok('the admin self-check endpoint needs the admin header', (await fetch(ADMIN + '/api/netcheck', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status === 403);
  ok('admin write without the custom header is refused', (await fetch(ADMIN + '/api/command', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"line":"status"}' })).status === 403);
  ok('admin request with a foreign Origin is refused', (await admin('/api/state', undefined, { Origin: 'http://evil.example' })).status === 403);
  ok('admin request with a foreign Host is refused (DNS rebinding)', await withHost('evil.example:' + ADMIN_PORT) === 403);
  ok('admin request with its own Host is allowed', await withHost('localhost:' + ADMIN_PORT) === 200);
  const lan = Object.values(networkInterfaces()).flat().find(item => item && item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.'))?.address;
  if (lan) { let reached = false; try { await fetch('http://' + lan + ':' + ADMIN_PORT + '/', { signal: AbortSignal.timeout(2500) }); reached = true; } catch { /* 连不上才对 */ } ok('admin page is not reachable through the network card address', !reached, lan); }
  ok('player port does not serve the admin API', (await fetch(GAME + '/api/state')).status === 404);

  // ── 玩家入口 ──
  const info = await (await fetch(GAME + '/info')).json();
  ok('/info describes the server', info.hostname === '冒烟测试服' && info.map === 'fy_cloister' && info.maxplayers === 10 && info.password === false, JSON.stringify(info));
  if (existsSync(path.join(here, '..', 'dist-net', 'index.html'))) {
    const home = await fetch(GAME + '/'), html = await home.text();
    ok('game page carries the server mark', home.status === 200 && html.includes('<meta name="houdao-server" content="1">'));
    const again = await fetch(GAME + '/', { headers: { 'If-None-Match': home.headers.get('etag') ?? '' } });
    ok('unchanged files answer 304', again.status === 304, again.status);
    const nav = await fetch(GAME + '/assets/maps/cloister/navigation.json');
    ok('map data is served', nav.status === 200 && (await nav.arrayBuffer()).byteLength > 1000);
  }
  for (const evil of ['/..%2f..%2fpackage.json', '/%2e%2e/%2e%2e/package.json', '/assets/..%5c..%5cpackage.json']) { const r = await fetch(GAME + evil); ok('path outside the page folder is refused: ' + evil, r.status === 403 || r.status === 404, r.status); }
  ok('bad offer is refused', (await fetch(GAME + '/rtc/offer', { method: 'POST', body: 'not json' })).status === 400);

  // ── 进服 ──
  const a = await join('Alice');
  ok('player joins; welcome carries hostname, rules and motd', a.id >= 0 && a.welcome.hostname === '冒烟测试服' && a.welcome.rules.c4Seconds === 25 && typeof a.welcome.motd === 'string', JSON.stringify(a.welcome?.rules));
  ok('mode comes from the server, not from the request', a.welcome.mode === 'deathmatch' && a.welcome.bots === 0, a.welcome.mode + ' bots ' + a.welcome.bots);
  await sleep(1600);
  ok('snapshots arrive', a.snaps > 20, a.snaps);
  let s = await state();
  ok('players tab lists her with identity, address and ping', s.players.length === 1 && s.players[0].name === 'Alice' && s.players[0].uid === a.uid && s.players[0].ip === '127.0.0.1' && s.players[0].ping !== null && s.players[0].ping < 120, JSON.stringify(s.players[0]));
  ok('statistics are being sampled', s.stats.length > 2 && s.stats.at(-1).fps >= 50 && s.stats.at(-1).outKb > 0, JSON.stringify(s.stats.at(-1)));
  ok('status prints her', (await cmd('status')).some(line => line.includes('"Alice"') && line.includes(a.uid)));

  // ── 规则、机器人、说话 ──
  await cmd('mp_roundtime 3'); await cmd('say hello'); await sleep(300);
  ok('rule change reaches the client', a.rules.at(-1)?.roundSeconds === 180, JSON.stringify(a.rules.at(-1)));
  ok('server say reaches the client', a.chat.includes('服务器：hello'), a.chat.join(' | '));
  await cmd('bot_quota 4'); await sleep(300); s = await state();
  ok('bot_quota 4 fills up to 4 players', s.bots === 3, s.bots + ' bots');
  ok('changes are written back to server.cfg', /mp_roundtime 3/.test(readFileSync(path.join(dir, 'server.cfg'), 'utf8')) && /bot_quota 4/.test(readFileSync(path.join(dir, 'server.cfg'), 'utf8')));

  // ── 密码 ──
  await cmd('sv_password secret');
  const b0 = await join('Bob');
  ok('wrong / missing password is refused with a reason', b0.status === 403 && b0.refusal?.error === 'bad_password', b0.status + ' ' + JSON.stringify(b0.refusal));
  const b = await join('Bob', { password: 'secret' });
  ok('right password gets in', b.id >= 0 && b.id !== a.id, b.id);
  await cmd('sv_password ""');

  // ── 踢人、封禁 ──
  ok('kick answers', (await cmd('kick Alice 测试')).some(line => line.includes('已被踢出')));
  await sleep(700);
  ok('kicked player is told why and disconnected', a.errors.includes('kicked') && a.closed, a.errors.join(','));
  s = await state();
  ok('kicked player left the list', s.players.length === 1 && s.players[0].name === 'Bob', s.players.map(p => p.name).join(','));
  await cmd('banid 0 ' + b.uid + ' kick'); await sleep(700);
  ok('banned player is disconnected', b.errors.includes('banned') && b.closed, b.errors.join(','));
  const b2 = await join('Bob', { uid: b.uid });
  ok('banned identity cannot come back', b2.status === 403 && b2.refusal?.error === 'banned', b2.status);
  ok('ban is saved to banned.cfg', readFileSync(path.join(dir, 'banned.cfg'), 'utf8').includes('banid 0.0 ' + b.uid));
  await cmd('removeid ' + b.uid);
  const b3 = await join('Bob', { uid: b.uid });
  ok('after removeid he can join again', b3.id >= 0, b3.status);

  // ── 换模式（相当于原版换地图）──
  await admin('/api/cvar', { name: 'sv_gamemode', value: 'demolition' }); await sleep(900);
  ok('mode change disconnects everyone with a changelevel notice', b3.errors.includes('changelevel') && b3.closed, b3.errors.join(','));
  const c = await join('Carol');
  ok('rejoin lands in the new mode with bots', c.welcome?.mode === 'demolition' && c.welcome?.bots === 2, JSON.stringify({ mode: c.welcome?.mode, bots: c.welcome?.bots }));
  await sleep(500);
  ok('round clock follows mp_roundtime', c.snap && c.snap.clock > 170 && c.snap.clock <= 180, c.snap?.clock);
  ok('unknown command answers like the original', (await cmd('foo'))[0] === 'Unknown command: foo');
  await c.leave(); await b3.leave(); await a.leave(); await b.leave();

  // ── 关服 ──
  await cmd('quit');
  for (let i = 0; i < 40 && !exited; i++) await sleep(100);
  ok('quit stops the program', exited);
} catch (error) {
  ok('smoke run completed', false, error?.stack ?? error);
} finally {
  if (!exited) child.kill();
}
for (const check of checks) console.log((check.pass ? 'PASS  ' : 'FAIL  ') + check.label + (check.extra && !check.pass ? '   → ' + check.extra : ''));
const failed = checks.filter(check => !check.pass).length;
console.log('\n' + (checks.length - failed) + ' / ' + checks.length + ' passed');
if (failed) console.log('\n--- server output ---\n' + output.slice(-3000));
process.exit(failed ? 1 : 0);
