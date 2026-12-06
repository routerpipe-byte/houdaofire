// 用用户自己的接口（OpenAI 兼容）生成一张图。
// 用法：node tools/art/genimg.mjs <模型> <输出.png> <提示词文件.txt> [尺寸，默认 1024x1024]
// 钥匙不写在仓库里：读 ./secrets/newapi.key（或环境变量 NEWAPI_KEY）。
import fs from 'node:fs';
import path from 'node:path';

const [model, out, promptFile, size = '1024x1024'] = process.argv.slice(2);
if (!model || !out || !promptFile) { console.error('usage: genimg.mjs <model> <out.png> <prompt.txt> [size]'); process.exit(2); }
const base = process.env.NEWAPI_BASE || 'https://api.example.com';
const key = process.env.NEWAPI_KEY || fs.readFileSync('./secrets/newapi.key', 'utf8').trim();
const prompt = fs.readFileSync(promptFile, 'utf8').trim();

const started = Date.now();
// Node 自带的 fetch 在这台机器上连这个域名会超时（curl 正常），所以请求交给 curl 发。
import { execFileSync } from 'node:child_process';
import os from 'node:os';
const tmp = path.join(os.tmpdir(), 'genimg-' + process.pid);
fs.writeFileSync(tmp + '.req', JSON.stringify({ model, prompt, n: 1, size, response_format: 'b64_json', ...JSON.parse(process.env.GENIMG_EXTRA || '{}') }));
fs.writeFileSync(tmp + '.hdr', 'Authorization: Bearer ' + key);
const curl = (args) => execFileSync('curl', ['-sS', '-m', '300', ...args], { maxBuffer: 1 << 28 });
let text;
try {
  text = curl(['-X', 'POST', base + '/v1/images/generations', '-H', 'content-type: application/json', '-H', '@' + tmp + '.hdr', '--data-binary', '@' + tmp + '.req']).toString('utf8');
} finally { fs.rmSync(tmp + '.req', { force: true }); fs.rmSync(tmp + '.hdr', { force: true }); }
const response = { ok: true, status: 200 };
let body;
try { body = JSON.parse(text); } catch { console.error('http', response.status, text.slice(0, 400)); process.exit(1); }
const item = body.data?.[0];
if (body.error || !item) { console.error('http', response.status, JSON.stringify(body).slice(0, 600)); process.exit(1); }
let bytes;
if (item.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
else if (item.url) bytes = curl(['-L', item.url]);
else { console.error('no image in reply', JSON.stringify(body).slice(0, 400)); process.exit(1); }
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, bytes);
console.log(JSON.stringify({ model, out, bytes: bytes.length, seconds: +((Date.now() - started) / 1000).toFixed(1), usage: body.usage ?? null }));
