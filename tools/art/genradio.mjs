// 电台喊话：用用户自己的接口（OpenAI 兼容的 /v1/audio/speech）念一句话，再在本机加工成对讲机的音色。
// 用法：node tools/art/genradio.mjs <模型> <声音> <输出.wav> "要念的话"
// 钥匙读 ./secrets/newapi.key（或环境变量 NEWAPI_KEY），不写进仓库。请求交给 curl 发（这台机器上 Node 自带的 fetch 连这个域名会超时）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { readWav, trimSilence, radioFx, encodeWav } from './radiofx.mjs';

const [model, voice, out, text] = process.argv.slice(2);
if (!model || !voice || !out || !text) { console.error('usage: genradio.mjs <model> <voice> <out.wav> "text"'); process.exit(2); }
const base = process.env.NEWAPI_BASE || 'https://api.example.com';
const key = process.env.NEWAPI_KEY || fs.readFileSync('./secrets/newapi.key', 'utf8').trim();
const tmp = path.join(os.tmpdir(), 'genradio-' + process.pid);
// ElevenLabs 的模型（eleven_*）不认 instructions，带了会报 400，而且接口那头会把这条线路临时下掉；声音要填它自己的声音编号。
const eleven = model.startsWith('eleven_');
fs.writeFileSync(tmp + '.req', JSON.stringify({
  model, voice, input: text, response_format: 'wav',
  ...(eleven ? {} : { instructions: 'A male tactical team leader shouting a short order over a radio. Urgent, clipped, loud, confident. No pause before speaking.' }),
}));
fs.writeFileSync(tmp + '.hdr', 'Authorization: Bearer ' + key);
let raw;
try {
  raw = execFileSync('curl', ['-sS', '-m', '120', '-X', 'POST', base + '/v1/audio/speech', '-H', 'content-type: application/json', '-H', '@' + tmp + '.hdr', '--data-binary', '@' + tmp + '.req'], { maxBuffer: 1 << 27 });
} finally { fs.rmSync(tmp + '.req', { force: true }); fs.rmSync(tmp + '.hdr', { force: true }); }
// 读 wav → 掐头去尾 → 对讲机音色（算法在 radiofx.mjs，和 genvoice.mjs 共用）→ 写 16 位 wav
let wav;
try { wav = readWav(raw); } catch (error) { console.error(error.message); process.exit(1); }
const rate = wav.rate, lp = radioFx(trimSilence(wav.x, rate), rate), pcm = encodeWav(lp, rate, 16, .9);
fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, pcm);
console.log(JSON.stringify({ out, model, voice, text, rate, seconds: +(lp.length / rate).toFixed(2), bytes: pcm.length }));
