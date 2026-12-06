// 调原创手臂时看图用：把游戏定格在拿着某件武器的画面，再把第一人称小场景的镜头挪到两只手周围各拍一张，拼成一张总览。
// 用法：node tools/arms/look.mjs <武器代号> <输出.png> [--url 附加网址参数] [--set "先在页面里执行的一段 JS"] [--views fp,lh-left,…] [--cell 640x360] [--cols 3]
// 例：node tools/arms/look.mjs rifle work/arms/rifle.png --set "__ownArms.table.rifle.right.turn=[-.3,.1,-1.57]"
//     node tools/arms/look.mjs pistol work/arms/pistol-reload.png --url "capture=reload&reloadProgress=0.4"
// 开发服务器要已经在 5196 端口跑着（SHOT_BASE 可改）。截图走 tools/shot.mjs，单张图放在 work/arms/look/ 下。
import {spawnSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join, basename} from 'node:path';

const pure = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [weapon, out, ...rest] = process.argv.slice(2);
if (!weapon || !out) { console.error('用法：node tools/arms/look.mjs <武器代号> <输出.png> [--url …] [--set …] [--views …]'); process.exit(2); }
const opt = (name, fallback) => rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback;
// 每个视图：看哪只手（left / right / 两手中间 mid）、镜头相对它在哪儿（小场景的坐标：x 右、y 上、z 朝镜头）
const VIEWS = {
  'fp': null,
  'lh-left': ['left', [-.30, .08, .04]], 'lh-right': ['left', [.30, .10, .04]], 'lh-below': ['left', [-.04, -.30, .10]], 'lh-top': ['left', [0, .32, .08]], 'lh-front': ['left', [-.06, .06, -.32]],
  'rh-left': ['right', [-.30, .05, -.04]], 'rh-right': ['right', [.30, .05, 0]], 'rh-below': ['right', [0, -.30, .08]], 'rh-rear': ['right', [.03, .06, .32]], 'rh-top': ['right', [0, .32, .06]],
  'mid-left': ['mid', [-.5, .12, .1]], 'mid-right': ['mid', [.5, .12, .1]],
};
const names = opt('--views', 'fp,lh-left,lh-right,lh-below,rh-left,rh-right,rh-rear,lh-top,mid-left').split(',');
const [cw, ch] = opt('--cell', '640x360').split('x').map(Number);
const dir = join(pure, 'work', 'arms', 'look'); mkdirSync(dir, {recursive: true});
const tag = basename(out).replace(/\.\w+$/, '');
const files = names.map(name => join(dir, `${tag}.${name}.png`).replaceAll('\\', '/'));
const steps = [
  {until: 'window.__houdao&&window.__houdao.weapons', timeout: 90000},
  {wait: 2500},
  {eval: `${opt('--set', '')};return {own:!!window.__ownArms,shapes:window.__ownArms&&__ownArms.arms.shapes,visible:window.__ownArms&&__ownArms.arms.group.visible,pose:__houdao.weapons[${JSON.stringify(weapon)}].userData.pose.phase}`},
];
names.forEach((name, i) => {
  const view = VIEWS[name]; if (view === undefined) throw new Error('没有这个视图：' + name);
  steps.push({eval: view ? `const c=__houdao.weaponCamera,r=__houdao.weapons[${JSON.stringify(weapon)}].userData.rig,V=c.position.constructor;
    const L=r.left.getWorldPosition(new V()),R=r.right.getWorldPosition(new V()),t=${JSON.stringify(view[0])}==='left'?L:${JSON.stringify(view[0])}==='right'?R:L.clone().add(R).multiplyScalar(.5);
    c.position.set(t.x+${view[1][0]},t.y+${view[1][1]},t.z+${view[1][2]});c.up.set(0,1,0);c.lookAt(t);return 1`
    : 'const c=__houdao.weaponCamera;c.position.set(0,0,0);c.rotation.set(0,0,0);return 1'});
  steps.push({wait: 350}, {shot: files[i]});
});
const stepsFile = join(dir, tag + '.steps.json'); writeFileSync(stepsFile, JSON.stringify(steps, null, 1));
const base = process.env.SHOT_BASE || 'http://127.0.0.1:5196';
const url = `${base}/?debug=1&windowed=1&map=cloister&own=1&${opt('--url', 'capture=active-play')}&weapon=${weapon}`;
const shot = spawnSync(process.execPath, [join(pure, 'tools', 'shot.mjs'), url, stepsFile], {encoding: 'utf8'});
console.log((shot.stdout || '').split('\n').filter(line => line.startsWith('{')).join('\n')); if (shot.status) { console.error(shot.stdout, shot.stderr); process.exit(1); }
const python = process.env.PYTHON || 'python';
const sheet = spawnSync(python, [join(pure, 'tools', 'art', 'contact.py'), out, String(Math.min(Number(opt('--cols', 3)), names.length)), String(cw), String(ch), ...files.map((file, i) => `${file}|${weapon} ${names[i]}`)], {encoding: 'utf8'});
console.log(sheet.stdout || sheet.stderr);
