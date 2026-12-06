// 成批配音：照 tools/art/voice-lines.json 一句一句请用户自己的接口（OpenAI 兼容的 /v1/audio/speech）念出 mp3，
// 再在本机解码（mp3towav.py）、加对讲机音色（radiofx.mjs）、换成游戏现有语音的格式和响度，写成 wav。
// 用法（在仓库根目录下）：node tools/art/genvoice.mjs [选项]
//   --dry-run          只打印要发的请求，不联网、不读钥匙
//   --only 名1,名2      只做这几句（重名的写「组/名」，比如 radio/com_go）
//   --group radio      只做一组：radio / announcer
//   --model 名字  --voice 声音编号      默认用 voice-lines.json 里 defaults 的
//   --force            已经有的也重新请求、重新做
//   --reprocess        不联网，只把已经拿到的 mp3 重新加工一遍
//   --tags             把 delivery 变成 [shouts] 这类提示放在句子前面（这个接口上没验证过，默认不加）
//   --alt              播报念 altText（另一套说法）而不是现在放的那句
//   --unused           连代码里没用到的句子也做
//   --limit N          这一次最多发 N 个请求（先出一两句样品时用）
//   --pause 秒          两次请求之间停多久，默认 3
//   --out 目录          默认 tools/art/out/v2/voice；不直接写进 public，等人听过再拷
//   --rate 22050  --bits 8|16  --rms 0.105   输出格式和响度；不给就照台词表（默认和现有文件一样）
// 规矩（都是踩过的坑）：
//   - 请求里只带 model、input、voice、response_format 四项。ElevenLabs 的模型不认 instructions，带一次报 400，接口那头就把这条线路下掉。
//   - 一次一个、一个接一个发；只要有一次不是 200 或回来的不是音频，立刻停下把错误打出来，不重试。
//   - 钥匙读环境变量 NEWAPI_KEY 或 ./secrets/newapi.key；请求交给 curl 发（Node 自带的 fetch 连这个域名会超时）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readWav, trimSilence, radioFx, resample, levels, encodeWav } from './radiofx.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FLAGS = ['dry-run', 'force', 'reprocess', 'tags', 'alt', 'unused'], VALUES = ['only', 'group', 'model', 'voice', 'limit', 'pause', 'out', 'rate', 'bits', 'rms'];
const args = process.argv.slice(2), opt = {};
for (let i = 0; i < args.length; i++) {
  const name = args[i].replace(/^--/, '');
  if (args[i].startsWith('--') && FLAGS.includes(name)) opt[name] = true;
  // 要带值的参数后面必须真有一个值：--model --dry-run 这种写法要拦下，不然 --dry-run 被当成模型名，请求就真发出去了
  else if (args[i].startsWith('--') && VALUES.includes(name) && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) opt[name] = args[++i];
  else { console.error('不认识的参数，或者它后面缺了值：' + args[i] + '（用法见文件开头）'); process.exit(2); }
}
const list = JSON.parse(fs.readFileSync(path.join(HERE, 'voice-lines.json'), 'utf8'));
const model = opt.model || list.defaults.model, voice = opt.voice || list.defaults.voice;
const outDir = path.resolve(opt.out || path.join(HERE, 'out/v2/voice')), pause = Number(opt.pause ?? 3), limit = opt.limit === undefined ? Infinity : Number(opt.limit);
const outRate = Number(opt.rate || list.defaults.sampleRate), bits = Number(opt.bits || list.defaults.bits);
if (![8, 16].includes(bits) || !(outRate > 0) || !(pause >= 0)) { console.error('--bits 只能是 8 或 16，--rate、--pause 要是数'); process.exit(2); }
// --limit 写错（不是数）时不能当成「不限」，那样会把全部请求都发出去
if (!(limit === Infinity || (Number.isInteger(limit) && limit >= 0)) || (opt.rms !== undefined && !(Number(opt.rms) > 0))) { console.error('--limit 要是不小于 0 的整数，--rms 要是大于 0 的数'); process.exit(2); }
const base = process.env.NEWAPI_BASE || 'https://api.example.com';
const PYTHON = process.env.PY_ASSETS || 'python';

// 挑出这次要做的句子
const only = opt.only ? opt.only.split(',').map((s) => s.trim()).filter(Boolean) : null;
const named = (l) => only && (only.includes(l.key) || only.includes(l.group + '/' + l.key));
const lines = list.lines.filter((l) => (!opt.group || l.group === opt.group) && (only ? named(l) : opt.unused || l.used));
const missing = (only || []).filter((n) => !list.lines.some((l) => n === l.key || n === l.group + '/' + l.key));
if (missing.length || (opt.group && !list.lines.some((l) => l.group === opt.group))) { console.error('台词表里没有：' + (missing.join('、') || opt.group)); process.exit(2); }

// delivery → 句子前面的提示（只有 --tags 时加；ElevenLabs v3 / v4 的方括号提示，这个接口上没验证过）
const TAGS = { shouted: '[shouts]', urgent: '[urgent]', calm: '[calm]', firm: '[firm]' };
const spoken = (l) => {
  const text = (opt.alt && l.altText) || l.say || l.text;
  return opt.tags ? [...l.delivery.split(',').map((d) => TAGS[d.trim()]).filter(Boolean), text].join(' ') : text;
};
// 原始 mp3 按「模型 + 声音 + 念的话」起名：同一句话（比如电台和播报的 Go go go）只请求一次，用的是同一条录音
const rawFile = (l) => path.join(outDir, 'raw', `${model}-${voice.slice(0, 8)}-${spoken(l).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}.mp3`);
const wavFile = (l) => path.join(outDir, l.group, l.key + '.wav');
const sleep = (seconds) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, seconds * 1000);
const isMp3 = (b) => b.length > 1000 && (b.subarray(0, 3).toString() === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0));

/** 发一个请求，把 mp3 存到 dest。出任何岔子都直接停掉整个脚本。 */
function request(body, dest) {
  const key = process.env.NEWAPI_KEY || fs.readFileSync('./secrets/newapi.key', 'utf8').trim();
  const tmp = path.join(os.tmpdir(), 'genvoice-' + process.pid);
  fs.writeFileSync(tmp + '.req', JSON.stringify(body)); fs.writeFileSync(tmp + '.hdr', 'Authorization: Bearer ' + key);
  const hide = (text) => text.replaceAll(key, '***');   // 打印出来的东西里不许带钥匙
  let info, raw, failed;
  try {
    info = execFileSync('curl', ['-sS', '-m', '120', '-X', 'POST', base + '/v1/audio/speech', '-H', 'content-type: application/json', '-H', '@' + tmp + '.hdr',
      '--data-binary', '@' + tmp + '.req', '-o', tmp + '.out', '-w', '%{http_code} %{content_type}'], { encoding: 'utf8' }).trim();
    raw = fs.readFileSync(tmp + '.out');
  } catch (error) { failed = String(error.stderr || error.message).slice(0, 600);
  } finally { for (const ext of ['.req', '.hdr', '.out']) fs.rmSync(tmp + ext, { force: true }); }
  // 等上面把临时文件（.hdr 里是钥匙）删掉再退出：在 catch 里直接 process.exit 的话 finally 不会跑，钥匙就留在临时目录里了
  if (failed !== undefined) { console.error('请求没发成（网络或 curl 出错），停下，不重试：\n' + hide(failed)); process.exit(1); }
  if (!info.startsWith('200 ') || !isMp3(raw)) {
    console.error(`接口没给音频（${hide(info)}，${raw.length} 字节），停下，不重试。它回的是：\n` + hide(raw.subarray(0, 600).toString())); process.exit(1);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, raw);
  fs.appendFileSync(path.join(outDir, 'genvoice-log.jsonl'), JSON.stringify({ time: new Date().toISOString(), ...body, raw: path.relative(outDir, dest).replaceAll('\\', '/'), bytes: raw.length }) + '\n');
}

/** mp3 → 解码 → 掐头去尾 → 对讲机音色 → 换采样率 → 调到目标响度 → wav */
function finish(line, src, dest) {
  const tmp = path.join(os.tmpdir(), `genvoice-${process.pid}.wav`);
  let wav;
  try { execFileSync(PYTHON, [path.join(HERE, 'mp3towav.py'), src, tmp], { stdio: ['ignore', 'ignore', 'inherit'] }); wav = readWav(fs.readFileSync(tmp)); } finally { fs.rmSync(tmp, { force: true }); }
  let x = trimSilence(wav.x, wav.rate); if (line.radioFx) x = radioFx(x, wav.rate);
  x = resample(x, wav.rate, outRate);
  // 响度照现有的那个文件（没有就用现有文件的中位数 0.105），峰值不许超过 0.98
  const now = levels(x), target = Number(opt.rms || line.measured?.rms || .105), gain = Math.min(target / now.rms, .98 / now.peak);
  const pcm = encodeWav(x, outRate, bits, gain);
  fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.writeFileSync(dest, pcm);
  return { seconds: +(x.length / outRate).toFixed(2), peak: +(now.peak * gain).toFixed(3), rms: +(now.rms * gain).toFixed(4), bytes: pcm.length };
}

let sent = 0, made = 0;
const have = new Set();   // 这一次已经请求过（演练时：打算请求）的 mp3，同一句话不发第二遍
const unique = [...new Set(lines.map(spoken))], chars = unique.reduce((n, t) => n + t.length, 0);   // 同一句话只念一次，字符数按不重复的算
console.log(`${opt['dry-run'] ? '【演练，不联网】' : ''}选中 ${lines.length} 句（不重复的 ${unique.length} 句，共 ${chars} 个字符）；模型 ${model}，声音 ${voice}；输出 ${outRate}Hz ${bits} 位 → ${outDir}`);
if (opt.tags) console.log('注意：带了 --tags，方括号提示在这个接口上没验证过，先拿一句试。');
for (const line of lines) {
  const id = line.group + '/' + line.key, src = rawFile(line), dest = wavFile(line), body = { model, input: spoken(line), voice, response_format: 'mp3' };
  if (fs.existsSync(dest) && !opt.force && !opt.reprocess) { console.log(`跳过 ${id}：已经有 ${path.relative(outDir, dest)}（要重做加 --force）`); continue; }
  const need = !opt.reprocess && !have.has(src) && (opt.force || !fs.existsSync(src));
  if (need && sent >= limit) { console.log(`到 --limit ${limit} 了，剩下的下次再做`); break; }
  if (need) { sent++; have.add(src); }
  if (opt['dry-run']) { console.log(`${id}  ${need ? 'POST ' + base + '/v1/audio/speech ' + JSON.stringify(body) : '不发请求，用 raw/' + path.basename(src)}`); continue; }
  if (need) { if (sent > 1) sleep(pause); request(body, src); }
  if (!fs.existsSync(src)) { console.log(`跳过 ${id}：还没有它的 mp3（${path.basename(src)}）`); continue; }
  console.log(JSON.stringify({ line: id, text: body.input, out: path.relative(outDir, dest).replaceAll('\\', '/'), ...finish(line, src, dest) })); made++;
}
console.log(opt['dry-run'] ? `演练结束：真跑的话会发 ${sent} 个请求。` : `发了 ${sent} 个请求，做出 ${made} 个 wav。还没有人听过，听过再往 public 里拷。`);
