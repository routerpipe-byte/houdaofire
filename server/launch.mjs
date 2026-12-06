// 启动服务器.bat 调的就是它：关掉黑窗口的「快速编辑」→ 打包游戏页面 → 启动服务器，三步都由这一个一直开着的程序带着做。
//
// 为什么不直接写在 bat 里：Windows 的黑窗口默认开着「快速编辑」，鼠标在窗口里点一下就进入「选择」状态（标题栏前面多出「选择」两个字），
// 里面的程序整个被暂停，按回车或 Esc 才继续。双击 bat 时第二下很容易正好点在新弹出来的窗口上，看起来就是「启动到一半必须按回车」
// （2026-11-26 用户碰到的）；服务器跑着的时候不小心点一下窗口，服务器也会停住。
// 这个开关只能由窗口里的程序去关，而 bat（cmd）在每条命令结束后会把它改回去——实测：一个小程序关掉以后，下一条命令再看又是开的。
// 所以要有一个从头开到尾的程序去关它：就是这个文件。它叫 tools/no-quickedit.ps1 去关，关完一直保持到窗口关闭；只影响这一个窗口。
//
//   node server/launch.mjs [--open] [--port … 等传给 server/dedicated.ts 的参数]
// 退出码：服务器的退出码原样带出去（2 是已经有一个在运行了）；3 是游戏页面没打包出来。
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);

if (process.platform === 'win32') {
  const helper = path.join(root, 'tools', 'no-quickedit.ps1'), powershell = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper];
  // stdio 要原样交给它：它改的是这个窗口的输入端
  try { spawnSync('powershell', powershell, { stdio: 'inherit', timeout: 20000, windowsHide: true }); } catch { /* 关不掉不影响启动 */ }
  // 自检用：HOUDAO_QUICKEDIT_REPORT=某个文件，就把关完以后的状态写进去
  if (process.env.HOUDAO_QUICKEDIT_REPORT) {
    try { writeFileSync(process.env.HOUDAO_QUICKEDIT_REPORT, String(spawnSync('powershell', [...powershell, '-Show'], { stdio: ['inherit', 'pipe', 'inherit'], timeout: 20000 }).stdout ?? '').trim() + '\n'); } catch { /* 只是自检 */ }
  }
}

console.log('正在准备游戏页面（几秒钟）……');
spawnSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', 'dist-net'], { stdio: ['inherit', 'ignore', 'ignore'] });
if (!existsSync(path.join(root, 'dist-net', 'index.html'))) process.exit(3);

console.log('\n服务器正在启动，管理界面会自动在浏览器里打开：http://127.0.0.1:1234/');
console.log('这个黑窗口就是服务器：开着它服务器就在运行，关掉它服务器就停。\n');
// 服务器程序自己出错退出了（不是正常停的）就自动再起来（2026-11-27 安全审查后加的：程序里已经有兜底，这是最后一道，接的是内存用光这类兜不住的）。
// 不重启的情况：正常停（退出码 0）、已经有一个在运行（2）、被人结束的（Ctrl+C、关窗口）、起来不到 30 秒就退（多半是配置问题，重启也没用）、
// 10 分钟里已经重启过 5 次。重启时不再开浏览器、不再问密码。
const restarts = [];
function run(first) {
  const startedAt = Date.now(), args = first ? process.argv.slice(2) : process.argv.slice(2).filter(item => item !== '--open' && item !== '--adminpass');
  const server = spawn(process.execPath, ['--import', 'tsx', path.join('server', 'dedicated.ts'), ...args], { stdio: 'inherit', env: first ? process.env : { ...process.env, HOUDAO_NO_PROMPT: '1' } });
  server.on('exit', (code, signal) => {
    const now = Date.now(), recent = restarts.filter(at => now - at < 600000);
    const stopped = code === 0 || code === 2 || ['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGHUP'].includes(signal ?? '');
    if (stopped || now - startedAt < 30000 || recent.length >= 5) process.exit(code ?? 1);
    restarts.push(now);
    console.log('\n服务器程序出错退出了（退出码 ' + (code ?? signal) + '），3 秒后自动重新启动……\n');
    setTimeout(() => run(false), 3000);
  });
  server.on('error', () => process.exit(1));
}
run(true);
