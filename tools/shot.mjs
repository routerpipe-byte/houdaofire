// 不开窗口地把游戏跑起来、执行几段脚本、截图。给看不到画面的时候核对视觉效果用。
// 用系统自带的 Edge（无界面模式）通过调试端口控制，不需要另装东西。
//
// 用法：node tools/shot.mjs <网址> <步骤文件.json>
// 步骤文件是一个数组，每一项是下面之一：
//   {"eval": "一段在页面里执行的 JavaScript（可以用 await）"}   执行结果会打印出来
//   {"wait": 1500}                                               等多少毫秒
//   {"until": "一个表达式", "timeout": 60000}                    一直等到表达式为真
//   {"shot": "D:/某处/图.png", "clip": [x, y, 宽, 高]}           截图，clip 可省
//   {"key": "KeyF", "hold": 60}                                  真实地按一下键（hold 是按住多少毫秒）；{"keydown": …} / {"keyup": …} 分开按和松
//   {"text": "bind f buy"}                                       往当前输入框里打字
//   {"clickOn": "CSS 选择器", "button": "left", "at": 0.5}        真实地点某个元素（at 是横向点在哪，0～1）
//   {"click": [x, y], "button": "left"}                          真实地点一下鼠标；{"wheel": [x, y, deltaY]} 滚轮
//   {"profile": 10000, "top": 30}                               抓这么多毫秒的 CPU 剖析，打印自身耗时最多的函数（用开发服务器 npx vite 跑，函数名才看得懂）；加 "by": "own" 再按「是我们哪个函数叫的」归总
// 窗口默认 1280×720、缩放 1。要按真实屏幕测帧率时用环境变量改：SHOT_SIZE=1440x900@2（宽x高@系统缩放倍数）；SHOT_DARK=1 按深色模式截；SHOT_CPU=3 把页面的处理器压慢 3 倍（模拟忙的电脑、帧不均匀）；SHOT_HEADED=1 开真的全屏窗口量真实帧率；EDGE_PATH 换成别的浏览器（比如 Chrome）
// SHOT_SERVE=http://127.0.0.1:5196=D:/某处/dist;D:/某处/public  对这个站点的请求不走网络，按顺序从这几个目录里找文件答复（验打包结果、不依赖开发服务器时用）；SHOT_NETLOG=文件 把这些请求每个记一行
// SHOT_TIMEOUT=毫秒 整个脚本最多跑多久（默认 15 分钟）；SHOT_FRESH=1 先清空浏览器资料目录；SHOT_TMP 改临时目录的位置（默认 pure/.tmp/shot）
import {spawn, spawnSync} from 'node:child_process';
import {mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, rmSync, existsSync, appendFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

const [url, stepsFile] = process.argv.slice(2);
if (!url || !stepsFile) { console.error('用法：node tools/shot.mjs <网址> <步骤文件.json>'); process.exit(2); }
const steps = JSON.parse(readFileSync(stepsFile, 'utf8'));
const [, SHOT_W = '1280', SHOT_H = '720', SHOT_DPR = '1'] = /^(\d+)x(\d+)(?:@([\d.]+))?$/.exec(process.env.SHOT_SIZE ?? '') ?? [];
const EDGE = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
// ---- 浏览器的资料目录和临时文件 ----
// 2026-12-01 把 C 盘写满过：原来每截一次图在 %TEMP% 下新建一个 shot-XXXXXX 资料目录（50～60 MB），Edge 没死透就删不掉；
// Edge 自己还往 %TEMP% 丢 scoped_dir*、msedge_url_fetcher*、<uuid>.tmp。一天攒了十几 GB。现在的做法：
//   1. 全放在工程里的 pure/.tmp/shot/（D 盘，.gitignore 里排除了），SHOT_TMP 可改；系统临时目录一个字节不写（Edge 的 TEMP / TMP 也指进来）
//   2. 资料目录复用：slot-0、slot-1…… 每个同时只给一个截图进程用（slot-N.lock 里记着占用它的进程号）；同时跑几个就占几个，跑完不删、下次接着用，
//      所以总量 = 同时跑的最多个数 × 一个资料目录。每次开头把页面所在站点的本地存储清掉，结果和全新资料目录一样。SHOT_FRESH=1 强制先清空资料目录
//   3. 退出时（正常、出错、被 Ctrl+C、超时都走同一个 cleanup）：把 Edge 连同子进程杀干净 → 删 Edge 的临时文件 → 资料目录超过 300 MB 就整个删 → 放掉占用
//   4. 整个脚本最多跑 SHOT_TIMEOUT 毫秒（默认 15 分钟）：以前有一次卡住，Edge 挂了 19 个小时没人收
// 不要把这个文件拷一份去改（拷走的副本不会跟着修）：缺功能就加到这里，或者 import 它。
const tmpRoot = process.env.SHOT_TMP || join(fileURLToPath(new URL('..', import.meta.url)), '.tmp', 'shot');
mkdirSync(tmpRoot, {recursive: true});
const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
const killTree = pid => { if (!pid) return; if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {stdio: 'ignore'}); else try { process.kill(pid, 'SIGKILL'); } catch { /* 已经没了 */ } };
const remove = dir => { try { rmSync(dir, {recursive: true, force: true, maxRetries: 12, retryDelay: 250}); return true; } catch { return false; } };
const sizeOf = dir => { let total = 0; try { for (const entry of readdirSync(dir, {withFileTypes: true})) { const file = join(dir, entry.name); total += entry.isDirectory() ? sizeOf(file) : statSync(file).size; } } catch { /* 正在变的目录，算个大概就行 */ } return total; };
let slot, lock;
for (let i = 0; i < 64 && !slot; i++) {
  const dir = join(tmpRoot, 'slot-' + i), file = dir + '.lock';
  const take = () => { try { writeFileSync(file, String(process.pid), {flag: 'wx'}); slot = dir; lock = file; return true; } catch { return false; } };
  if (take()) break;
  // 有人占着：占用它的截图进程要是已经不在了（被强杀、崩了），把它留下的 Edge 杀掉，接手
  let owner = 0, browser = 0; try { [owner, browser] = readFileSync(file, 'utf8').split(' ').map(Number); } catch { /* 刚好被别人删了 */ }
  if (owner && alive(owner)) continue;
  killTree(browser); try { rmSync(file, {force: true}); } catch { /* 让给别人 */ }
  take();
}
if (!slot) { console.error('截图的资料目录 64 个全被占着：' + tmpRoot); process.exit(1); }
const profile = join(slot, 'profile'), edgeTemp = join(slot, 'temp');
if (process.env.SHOT_FRESH) remove(profile);
remove(edgeTemp); mkdirSync(profile, {recursive: true}); mkdirSync(edgeTemp, {recursive: true});
const port = 9300 + Math.floor(Math.random() * 400);
// SHOT_HEADED=1：开一个真的全屏窗口（会出现在屏幕上），量真实的帧率用；这时不改窗口大小和缩放，用屏幕本来的
const HEADED = !!process.env.SHOT_HEADED;
const edge = spawn(EDGE, [HEADED ? '--start-fullscreen' : '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, `--window-size=${SHOT_W},${SHOT_H}`, '--no-first-run',
  '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--enable-unsafe-swiftshader', '--disable-component-update', '--disable-background-networking', '--no-default-browser-check', 'about:blank'],
  {stdio: 'ignore', env: {...process.env, TEMP: edgeTemp, TMP: edgeTemp}});
try { writeFileSync(lock, `${process.pid} ${edge.pid ?? 0}`); } catch { /* 记不上也能跑 */ }
let cleaned = false;
const cleanup = () => {
  if (cleaned) return; cleaned = true;
  killTree(edge.pid);
  remove(edgeTemp);
  if (sizeOf(profile) > 300 * 1048576) remove(profile);
  try { rmSync(lock, {force: true}); } catch { /* 下一个进程会按「占用者已不在」接手 */ }
};
process.on('exit', cleanup);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => { cleanup(); process.exit(1); });
setTimeout(() => { console.error('截图超时，强行收尾'); cleanup(); process.exit(1); }, +(process.env.SHOT_TIMEOUT ?? 900000)).unref();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let failed = false;
try {
  let target;
  for (let i = 0; i < 60 && !target; i++) {
    await sleep(250);
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); } catch { /* 还没起来 */ }
  }
  if (!target) throw new Error('Edge 没有起来');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let nextId = 1; const waiting = new Map();
  const [, serveOrigin, serveDirs] = /^(https?:[^=]+)=(.+)$/.exec(process.env.SHOT_SERVE ?? '') ?? [];
  const MIME = {html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', glb: 'model/gltf-binary', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', wasm: 'application/wasm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', woff2: 'font/woff2', webmanifest: 'application/manifest+json'};
  const answer = paused => { let path = decodeURIComponent(new URL(paused.request.url).pathname); if (path.endsWith('/')) path += 'index.html';
    const file = serveDirs.split(';').map(dir => dir + path).find(f => existsSync(f) && statSync(f).isFile());
    if (process.env.SHOT_NETLOG) appendFileSync(process.env.SHOT_NETLOG, (file ? '200 ' : '404 ') + paused.request.url + '\n');
    const params = file ? {requestId: paused.requestId, responseCode: 200, responseHeaders: [{name: 'Content-Type', value: MIME[file.split('.').pop().toLowerCase()] ?? 'application/octet-stream'}, {name: 'Cache-Control', value: 'no-store'}], body: readFileSync(file).toString('base64')} : {requestId: paused.requestId, responseCode: 404, responseHeaders: [{name: 'Content-Type', value: 'text/plain'}], body: ''};
    socket.send(JSON.stringify({id: nextId++, method: 'Fetch.fulfillRequest', params})); };
  socket.onmessage = event => { const message = JSON.parse(event.data); if (message.method === 'Fetch.requestPaused') return answer(message.params); const done = waiting.get(message.id); if (done) { waiting.delete(message.id); done(message); } };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, m => m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)); socket.send(JSON.stringify({id, method, params})); });
  const run = async expression => {
    const result = await send('Runtime.evaluate', {expression: `(async()=>{${expression}})()`, awaitPromise: true, returnByValue: true});
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  await send('Page.enable'); await send('Runtime.enable');
  if (serveOrigin) await send('Fetch.enable', {patterns: [{urlPattern: serveOrigin + '/*'}]});
  if (!HEADED) await send('Emulation.setDeviceMetricsOverride', {width: +SHOT_W, height: +SHOT_H, deviceScaleFactor: +SHOT_DPR, mobile: false});
  if (process.env.SHOT_CPU) await send('Emulation.setCPUThrottlingRate', {rate: +process.env.SHOT_CPU});
  if (process.env.SHOT_DARK) await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: 'dark'}]});
  // 资料目录是复用的：把这个站点上次留下的本地存储、数据库、缓存存储、离线脚本清掉，页面看到的和全新浏览器一样
  try { await send('Storage.clearDataForOrigin', {origin: new URL(url).origin, storageTypes: 'all'}); } catch { /* 文件网址之类没有站点的，不用清 */ }
  await send('Page.navigate', {url});
  for (const step of steps) {
    if ('wait' in step) await sleep(step.wait);
    else if ('until' in step) {
      const end = Date.now() + (step.timeout ?? 60000); let ok = false;
      while (Date.now() < end && !(ok = await run(`return !!(${step.until})`).catch(() => false))) await sleep(300);
      if (!ok) throw new Error(`等不到：${step.until}`);
    }
    else if ('eval' in step) console.log(JSON.stringify(await run(step.eval)));
    // 真实按键和鼠标（页面里 isTrusted 为 true，和人按的一样）：code 用浏览器的键码，如 KeyF、Digit3、Backquote
    else if ('keydown' in step) await send('Input.dispatchKeyEvent', {type: 'rawKeyDown', code: step.keydown, key: step.keydown});
    else if ('keyup' in step) await send('Input.dispatchKeyEvent', {type: 'keyUp', code: step.keyup, key: step.keyup});
    else if ('key' in step) { await send('Input.dispatchKeyEvent', {type: 'rawKeyDown', code: step.key, key: step.key}); await sleep(step.hold ?? 60); await send('Input.dispatchKeyEvent', {type: 'keyUp', code: step.key, key: step.key}); }
    else if ('text' in step) await send('Input.insertText', {text: step.text});
    else if ('click' in step) { const [x, y] = step.click, button = step.button ?? 'left'; await send('Input.dispatchMouseEvent', {type: 'mousePressed', x, y, button, clickCount: 1}); await sleep(step.hold ?? 60); await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x, y, button, clickCount: 1}); }
    else if ('clickOn' in step) { const at = await run(`const e=document.querySelector(${JSON.stringify(step.clickOn)});if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.left+r.width*${step.at ?? 0.5},r.top+r.height/2]`); if (!at) throw new Error(`找不到：${step.clickOn}`); const button = step.button ?? 'left'; await send('Input.dispatchMouseEvent', {type: 'mousePressed', x: at[0], y: at[1], button, clickCount: 1}); await sleep(step.hold ?? 60); await send('Input.dispatchMouseEvent', {type: 'mouseReleased', x: at[0], y: at[1], button, clickCount: 1}); }
    else if ('wheel' in step) await send('Input.dispatchMouseEvent', {type: 'mouseWheel', x: step.wheel[0], y: step.wheel[1], deltaX: 0, deltaY: step.wheel[2]});
    else if ('profile' in step) {
      await send('Profiler.enable'); await send('Profiler.setSamplingInterval', {interval: 200}); await send('Profiler.start');
      await sleep(step.profile);
      const {profile} = await send('Profiler.stop');
      const self = new Map(), byId = new Map(profile.nodes.map(node => [node.id, node]));
      const total = profile.timeDeltas.reduce((a, b) => a + b, 0);
      profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame, key = (f.functionName || '(匿名)') + '  ' + f.url.split('/').slice(-2).join('/').split('?')[0] + ':' + (f.lineNumber + 1); self.set(key, (self.get(key) ?? 0) + profile.timeDeltas[i]); });
      const rows = [...self].sort((a, b) => b[1] - a[1]).slice(0, step.top ?? 30);
      // "by": "own" —— 把时间算到调用链上最近的一个「我们自己的函数」头上（库里的函数不算），看是谁叫库干了这么多活
      if (step.by === 'own') {
        const parent = new Map(); for (const node of profile.nodes) for (const child of node.children ?? []) parent.set(child, node.id);
        const ours = f => f.url && !f.url.includes('/deps/') && !f.url.includes('node_modules') && !/^(chunk|three)/.test(f.url.split('/').pop());
        const label = f => (f.functionName || '(匿名)') + '  ' + f.url.split('/').slice(-2).join('/').split('?')[0] + ':' + (f.lineNumber + 1) + ':' + (f.columnNumber + 1);
        const owner = new Map();
        profile.samples.forEach((id, i) => { let at = id, lib = ''; while (at !== undefined && !ours(byId.get(at).callFrame)) { if (!lib && byId.get(at).callFrame.url) lib = byId.get(at).callFrame.functionName; at = parent.get(at); }
          const key = at === undefined ? '(' + (byId.get(id).callFrame.functionName || '?') + ')' : label(byId.get(at).callFrame) + (step.split ? '  ← ' + (lib || '自身') : ''); owner.set(key, (owner.get(key) ?? 0) + profile.timeDeltas[i]); });
        console.log('按我们自己的函数归总：'); for (const [key, micros] of [...owner].sort((a, b) => b[1] - a[1]).slice(0, step.top ?? 30)) console.log('  ' + (micros / 1000).toFixed(0).padStart(6) + ' ms  ' + (micros / total * 100).toFixed(1).padStart(5) + '%  ' + key);
      }
      console.log('剖析 ' + (total / 1000).toFixed(0) + ' 毫秒，自身耗时最多的：'); for (const [key, micros] of rows) console.log('  ' + (micros / 1000).toFixed(0).padStart(6) + ' ms  ' + (micros / total * 100).toFixed(1).padStart(5) + '%  ' + key);
    }
    else if ('shot' in step) {
      const clip = step.clip ? {x: step.clip[0], y: step.clip[1], width: step.clip[2], height: step.clip[3], scale: 1} : undefined;
      const {data} = await send('Page.captureScreenshot', {format: 'png', ...(clip ? {clip} : {})});
      writeFileSync(step.shot, Buffer.from(data, 'base64')); console.log('截图', step.shot);
    }
  }
  socket.close();
} catch (error) { failed = true; console.error(String(error?.stack ?? error)); }
finally { cleanup(); }
process.exit(failed ? 1 : 0);
