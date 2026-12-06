// 对讲机音色和 wav 读写：genradio.mjs（单句）和 genvoice.mjs（成批）共用，两边出来的音色是同一套算法。

/** 读 wav（8 / 16 / 24 位整数或 32 位浮点），多声道只取第一个声道。返回 -1～1 的采样。 */
export function readWav(raw) {
  if (raw.subarray(0, 4).toString() !== 'RIFF') throw new Error('not a wav: ' + raw.subarray(0, 400).toString());
  let offset = 12, rate = 24000, channels = 1, bits = 16, float = false, data = null;
  while (offset + 8 <= raw.length) {
    const id = raw.subarray(offset, offset + 4).toString(), size = raw.readUInt32LE(offset + 4);
    if (id === 'fmt ') { float = raw.readUInt16LE(offset + 8) === 3; channels = raw.readUInt16LE(offset + 10); rate = raw.readUInt32LE(offset + 12); bits = raw.readUInt16LE(offset + 22); }
    if (id === 'data') { data = raw.subarray(offset + 8, Math.min(raw.length, offset + 8 + (size === 0xffffffff ? raw.length : size))); break; }
    offset += 8 + size + (size & 1);
  }
  if (!data) throw new Error('wav has no data chunk');
  const bytes = bits / 8, x = new Float32Array(Math.floor(data.length / bytes / channels));
  const get = float ? (o) => data.readFloatLE(o) : bits === 8 ? (o) => (data[o] - 128) / 128 : bits === 16 ? (o) => data.readInt16LE(o) / 32768 : (o) => data.readIntLE(o, bytes) / 2 ** (bits - 1);
  for (let i = 0; i < x.length; i++) x[i] = get(i * bytes * channels);
  return { rate, channels, bits, x };
}

/** 掐头去尾（去掉开头结尾的静音），头上留 10 毫秒、尾上留 60 毫秒 */
export function trimSilence(x, rate) {
  const loud = (v) => Math.abs(v) > .02;
  let a = 0, b = x.length - 1; while (a < b && !loud(x[a])) a++; while (b > a && !loud(x[b])) b--;
  return x.subarray(Math.max(0, a - Math.round(rate * .01)), Math.min(x.length, b + Math.round(rate * .06)));
}

const biquad = (rate, kind, f, q) => {
  const w = 2 * Math.PI * f / rate, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q);
  const b = kind === 'hp' ? [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2] : [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
  const a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  return (s) => { const y = new Float32Array(s.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < s.length; i++) { const v = (b[0] * s[i] + b[1] * x1 + b[2] * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = s[i]; y2 = y1; y1 = v; y[i] = v; } return y; };
};

/** 对讲机音色：只留 350～3200Hz，压一压动态，轻微过载，垫一点底噪，头尾各一下按键声。出来的峰值不超过 0.8。 */
export function radioFx(x, rate) {
  for (const f of [biquad(rate, 'hp', 380, .8), biquad(rate, 'hp', 380, .8), biquad(rate, 'lp', 3100, .8), biquad(rate, 'lp', 3100, .8)]) x = f(x);
  let env = 0; const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 1e-6);
  for (let i = 0; i < x.length; i++) {
    const v = x[i] / peak, level = Math.abs(v); env = level > env ? level : env * .9995;
    x[i] = Math.tanh(v / Math.max(.25, env) * 1.6) * .8;
  }
  let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296) * 2 - 1;
  const click = (n) => Float32Array.from({ length: n }, (_, i) => rnd() * .5 * Math.exp(-i / (rate * .006)));
  const head = click(Math.round(rate * .04)), tail = click(Math.round(rate * .05));
  const y = new Float32Array(head.length + x.length + tail.length);
  y.set(head, 0); for (let i = 0; i < x.length; i++) y[head.length + i] = x[i] + rnd() * .012; y.set(tail, head.length + x.length);
  return biquad(rate, 'lp', 3400, .7)(y);
}

/** 换采样率：加窗的 sinc 插值；往低了换时顺带把新采样率一半以上的频率滤掉，不会折回来变成杂音 */
export function resample(x, from, to, half = 16) {
  if (from === to) return x;
  const step = from / to, cut = Math.min(1, to / from), span = Math.ceil(half / cut), y = new Float32Array(Math.floor(x.length / step));
  for (let i = 0; i < y.length; i++) {
    const t = i * step, c = Math.floor(t); let sum = 0, norm = 0;
    for (let k = Math.max(0, c - span + 1); k <= Math.min(x.length - 1, c + span); k++) {
      const d = t - k, u = Math.PI * d * cut, s = (u === 0 ? 1 : Math.sin(u) / u) * (.5 + .5 * Math.cos(Math.PI * d / span));
      sum += x[k] * s; norm += s;
    }
    y[i] = sum / (norm || 1);
  }
  return y;
}

/** 峰值和平均响度（均方根），都是 0～1 的线性值 */
export function levels(x) {
  let peak = 0, sum = 0; for (const v of x) { peak = Math.max(peak, Math.abs(v)); sum += v * v; }
  return { peak, rms: Math.sqrt(sum / Math.max(1, x.length)) };
}

/** 写单声道 PCM wav：16 位，或者 8 位（原版 CS 电台录音的格式，无符号） */
export function encodeWav(x, rate, bits = 16, gain = 1) {
  const bytes = bits / 8, pcm = Buffer.alloc(44 + x.length * bytes);
  pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + x.length * bytes, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(rate, 24); pcm.writeUInt32LE(rate * bytes, 28); pcm.writeUInt16LE(bytes, 32); pcm.writeUInt16LE(bits, 34); pcm.write('data', 36); pcm.writeUInt32LE(x.length * bytes, 40);
  for (let i = 0; i < x.length; i++) {
    const v = Math.max(-1, Math.min(1, x[i] * gain));
    if (bits === 8) pcm[44 + i] = Math.max(0, Math.min(255, Math.round(v * 127) + 128)); else pcm.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return pcm;
}
