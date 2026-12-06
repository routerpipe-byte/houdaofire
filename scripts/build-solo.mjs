// 打单机上线版的包：打开就是主菜单，选玩法，和机器人对战。
// 和 npm run build 是同一份程序，差别：结果放在 dist-solo/（不和本机试玩用的 dist/ 混）；带 VITE_SOLO=1，页面里没有联机入口，
// 只发自己这个地址下的静态文件（src/main.ts 的 SOLO_BUILD）；包里带一份署名说明 CREDITS.txt。
// 用法：npm run build:solo   结果在 dist-solo/，整个目录原样放到任何能发静态文件的地方（要 https，离线缓存才会生效）。
import { execSync } from 'node:child_process';
import { readdir, stat, writeFile } from 'node:fs/promises';

const OUT = 'dist-solo';
process.env.VITE_SOLO = '1';
execSync(`npx vite build --outDir ${OUT}`, { stdio: 'inherit', env: process.env });
// 用到的别人的素材要署名（枪声爆炸是 CC BY 3.0），随包带一份
await writeFile(`${OUT}/CREDITS.txt`, [
  '猴岛行动',
  '',
  '人物、手臂、武器、手雷、炸弹、人质、地图「回廊」、界面、配音、脚步 / 命中 / 界面声 / 背景音乐：本项目制作。',
  '',
  '用到的别人的素材：',
  '- 枪声、爆炸声：Michel Baradari (apollo-music.de)，来自 OpenGameArt，CC BY 3.0（https://creativecommons.org/licenses/by/3.0/），本项目做过加工。',
  '- 换弹、机械声：SpringySpringo，来自 OpenGameArt，CC0。',
  '- 贴图、光照图：Poly Haven (polyhaven.com)，CC0。',
  '',
].join('\n'));
execSync(`node scripts/build-sw.mjs ${OUT}`, { stdio: 'inherit', env: process.env });

async function walk(dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = dir + '/' + entry.name;
    if (entry.isDirectory()) files.push(...await walk(path)); else files.push(path);
  }
  return files;
}
const files = await walk(OUT);
let bytes = 0, largest = { path: '', size: 0 };
for (const path of files) { const { size } = await stat(path); bytes += size; if (size > largest.size) largest = { path, size }; }
console.log(`Solo build: ${files.length} files, ${(bytes / 1048576).toFixed(1)} MB; largest ${largest.path} ${(largest.size / 1048576).toFixed(1)} MB`);
