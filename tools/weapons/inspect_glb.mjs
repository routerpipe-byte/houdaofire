// 看一把枪的 GLB 里有什么，并按游戏的约定查一遍。不依赖 three，只读文件头里的 JSON。
//
// 用法：node tools/weapons/inspect_glb.mjs <枪.glb> [--kind shotgun] [--length 0.88] [--max-triangles 25000] [--json]
//   --kind           枪的代号。shotgun 查的活动件是 pump，其余查 magazine 和 bolt
//   --length         规格里的全长（米），给了就核对
//   --max-triangles  面数预算，给了就核对
//   --json           只输出机器可读的结果
// 有不合约定的地方：逐条列出来，退出码 1。只是提醒的不影响退出码。
//
// 约定（见 game/docs/status.md「全套原创素材：重启」和 src/render/weapons.ts）：
//   单位米，+Y 朝上，枪口朝 -Z，+X 是射手右手边，枪膛轴线在 x=0，原点在握把顶部、扳机后方；
//   节点 body / magazine / bolt（霰弹枪是 pump）自身不带变换，空节点 muzzle（不带旋转）、eject；
//   贴图只能是 png / jpeg / webp，不能用 Draco、meshopt、KTX2（游戏的加载器没挂解码器）。
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf('--' + name); return i < 0 ? undefined : args[i + 1]; };
const file = args.find((a, i) => !a.startsWith('--') && !(args[i - 1] ?? '').match(/^--(kind|length|max-triangles)$/));
if (!file) { console.error('用法：node tools/weapons/inspect_glb.mjs <枪.glb> [--kind shotgun] [--length 0.88] [--max-triangles 25000] [--json]'); process.exit(2); }
const kind = option('kind') ?? 'rifle', wantLength = Number(option('length')), maxTriangles = Number(option('max-triangles')), asJson = args.includes('--json');

const bytes = fs.readFileSync(file);
if (bytes.toString('ascii', 0, 4) !== 'glTF') { console.error('不是 GLB 文件：' + file); process.exit(1); }
const jsonLength = bytes.readUInt32LE(12);
const doc = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8')), bin = bytes.subarray(28 + jsonLength);

// ---------------------------------------------------------------- 矩阵（按列存，和 glTF 一样）
const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const mul = (a, b) => { const o = new Array(16).fill(0); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
function local(n) {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1], [sx, sy, sz] = n.scale ?? [1, 1, 1], [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [(1 - 2 * (y * y + z * z)) * sx, (2 * (x * y + z * w)) * sx, (2 * (x * z - y * w)) * sx, 0, (2 * (x * y - z * w)) * sy, (1 - 2 * (x * x + z * z)) * sy, (2 * (y * z + x * w)) * sy, 0,
    (2 * (x * z + y * w)) * sz, (2 * (y * z - x * w)) * sz, (1 - 2 * (x * x + y * y)) * sz, 0, tx, ty, tz, 1];
}
const apply = (m, p) => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
const same = (a, b, eps = 1e-5) => a.every((v, i) => Math.abs(v - b[i]) < eps);
const r4 = v => +v.toFixed(4);

// ---------------------------------------------------------------- 节点、网格
const nodes = doc.nodes ?? [], world = new Array(nodes.length), parent = new Array(nodes.length).fill(-1);
const visit = (i, m) => { world[i] = mul(m, local(nodes[i])); for (const c of nodes[i].children ?? []) { parent[c] = i; visit(c, world[i]); } };
const roots = doc.scenes?.[doc.scene ?? 0]?.nodes ?? [];
for (const root of roots) visit(root, IDENT);
const empty = () => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
const grow = (b, p) => { for (let i = 0; i < 3; i++) { b.min[i] = Math.min(b.min[i], p[i]); b.max[i] = Math.max(b.max[i], p[i]); } };
const info = nodes.map(() => ({ triangles: 0, primitives: 0, box: empty(), own: 0 }));
const total = { triangles: 0, primitives: 0, box: empty() }, problems = [], hints = [];
nodes.forEach((n, i) => {
  if (n.mesh === undefined || !world[i]) return;
  for (const p of doc.meshes[n.mesh].primitives) {
    const pos = doc.accessors[p.attributes.POSITION], count = p.indices !== undefined ? doc.accessors[p.indices].count : pos.count;
    const triangles = (p.mode ?? 4) === 4 ? count / 3 : 0;
    const scale = pos.normalized ? ({ 5120: 1 / 127, 5121: 1 / 255, 5122: 1 / 32767, 5123: 1 / 65535 }[pos.componentType] ?? 1) : 1;
    total.triangles += triangles; total.primitives++; info[i].own += triangles;
    for (let c = 0; c < 8; c++) {
      const corner = apply(world[i], [0, 1, 2].map(k => (c >> k & 1 ? pos.max[k] : pos.min[k]) * scale));
      grow(total.box, corner); for (let a = i; a >= 0; a = parent[a]) grow(info[a].box, corner);
    }
    for (let a = i; a >= 0; a = parent[a]) { info[a].triangles += triangles; info[a].primitives++; }
    const material = doc.materials?.[p.material];
    const textured = material && (material.pbrMetallicRoughness?.baseColorTexture || material.normalTexture || material.pbrMetallicRoughness?.metallicRoughnessTexture);
    if (textured && p.attributes.TEXCOORD_0 === undefined) problems.push(`节点 ${n.name} 用了带贴图的材质，但网格没有贴图坐标`);
    if (p.extensions?.KHR_draco_mesh_compression) problems.push(`节点 ${n.name} 的网格用了 Draco 压缩，游戏读不了`);
  }
});

// ---------------------------------------------------------------- 贴图
function imageSize(b, mime) {
  if (mime === 'image/png') return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (mime === 'image/webp') {
    const chunk = b.toString('ascii', 12, 16);
    if (chunk === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
    if (chunk === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
    if (chunk === 'VP8L') { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
  }
  if (mime === 'image/jpeg') for (let at = 2; at < b.length;) {
    const marker = b[at + 1], size = b.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [b.readUInt16BE(at + 7), b.readUInt16BE(at + 5)];
    at += 2 + size;
  }
  return [0, 0];
}
function webpKind(b) {                             // 逐块找图像数据：VP8L 是无损，VP8 是有损（前面可能还有透明通道等别的块）
  for (let at = 12; at + 8 <= b.length; at += 8 + b.readUInt32LE(at + 4) + (b.readUInt32LE(at + 4) & 1)) {
    const chunk = b.toString('ascii', at, at + 4);
    if (chunk === 'VP8L') return '无损';
    if (chunk === 'VP8 ') return '有损';
  }
  return '';
}
const images = (doc.images ?? []).map((im, i) => {
  if (im.bufferView === undefined) { problems.push(`第 ${i} 张贴图没有打包在文件里（uri: ${im.uri}）`); return { index: i, uri: im.uri }; }
  const view = doc.bufferViews[im.bufferView], data = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const size = imageSize(data, im.mimeType);
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(im.mimeType)) problems.push(`第 ${i} 张贴图是 ${im.mimeType}，游戏只认 png / jpeg / webp`);
  if (size.some(v => v & (v - 1))) hints.push(`第 ${i} 张贴图 ${size.join('×')} 的边长不是 2 的整数次方`);
  if (Math.max(...size) > 2048) hints.push(`第 ${i} 张贴图 ${size.join('×')} 超过 2048`);
  return { index: i, name: im.name, mime: im.mimeType, bytes: view.byteLength, size, webp: im.mimeType === 'image/webp' ? webpKind(data) : undefined };
});
const imageOf = t => { if (t === undefined) return undefined; const tex = doc.textures[t.index]; return tex.source ?? tex.extensions?.EXT_texture_webp?.source ?? tex.extensions?.KHR_texture_basisu?.source; };
const materials = (doc.materials ?? []).map(m => ({
  name: m.name, baseColor: imageOf(m.pbrMetallicRoughness?.baseColorTexture), metallicRoughness: imageOf(m.pbrMetallicRoughness?.metallicRoughnessTexture),
  normal: imageOf(m.normalTexture), occlusion: imageOf(m.occlusionTexture), emissive: imageOf(m.emissiveTexture),
  factors: { metallic: m.pbrMetallicRoughness?.metallicFactor ?? 1, roughness: m.pbrMetallicRoughness?.roughnessFactor ?? 1 },
  alphaMode: m.alphaMode ?? 'OPAQUE', doubleSided: !!m.doubleSided, extensions: Object.keys(m.extensions ?? {}),
}));
const gpuBytes = Math.round(images.reduce((sum, im) => sum + (im.size ? im.size[0] * im.size[1] * 4 * 4 / 3 : 0), 0));

// ---------------------------------------------------------------- 按约定查
const find = name => nodes.findIndex((n, i) => n.name === name && world[i]);
const banned = ['KHR_draco_mesh_compression', 'EXT_meshopt_compression', 'KHR_texture_basisu'];
for (const ext of new Set([...(doc.extensionsUsed ?? []), ...(doc.extensionsRequired ?? [])])) if (banned.includes(ext)) problems.push(`用了扩展 ${ext}，游戏的加载器没挂它的解码器，会直接报错`);
if (images.some(im => im.mime === 'image/webp') && !(doc.extensionsUsed ?? []).includes('EXT_texture_webp')) problems.push('有 webp 贴图但没声明 EXT_texture_webp');

const movers = kind === 'shotgun' ? ['pump'] : kind === 'knife' ? [] : ['magazine', 'bolt'];
const solid = kind === 'knife' ? [] : ['body', ...movers];
for (const name of solid) {
  const i = find(name);
  if (i < 0) { problems.push(`缺节点 ${name}` + (movers.includes(name) ? '（游戏会补一个空的，但它动的时候什么也看不到）' : '')); continue; }
  if (!info[i].triangles) problems.push(`节点 ${name} 里没有三角面`);
  if (!same(world[i], IDENT)) problems.push(`节点 ${name} 自身（或它的上级）带了位移/旋转/缩放；约定是不带变换，几何直接放在枪的坐标里`);
}
const box = total.box, size = box.max.map((v, i) => v - box.min[i]);
let muzzleAt, ejectAt;
if (kind !== 'knife' && total.triangles) {
  if (!(size[2] > size[1] && size[2] > size[0])) problems.push(`最长的方向不是 Z（尺寸 ${size.map(r4)}）；约定是枪管沿 Z、枪口朝 -Z`);
  if (size[1] < size[0]) hints.push(`枪的宽度（X，${r4(size[0])}）比高度（Y，${r4(size[1])}）还大，朝上的轴可能错了`);
  if (size[2] < .12 || size[2] > 1.6) problems.push(`全长 ${r4(size[2])} 米不像一把枪（单位应该是米）`);
  if (wantLength && Math.abs(size[2] - wantLength) > .002) problems.push(`全长 ${r4(size[2])} 米，规格要的是 ${wantLength} 米`);
  if (!(box.min[2] < 0 && box.max[2] > 0 && box.min[1] < 0 && box.max[1] > 0)) problems.push(`原点不在枪的范围里（包围盒 ${box.min.map(r4)} → ${box.max.map(r4)}）；约定是原点在握把顶部、扳机后方`);
  const m = find('muzzle'), e = find('eject');
  if (m < 0) problems.push('缺节点 muzzle（游戏会退回用代码里写死的枪口位置，新枪对不上）');
  else {
    muzzleAt = world[m].slice(12, 15);
    if (!same(world[m].slice(0, 12), IDENT.slice(0, 12))) problems.push('节点 muzzle 带了旋转或缩放；枪口焰沿它自己的 -Z 喷，必须不带旋转');
    if (Math.abs(muzzleAt[0]) > .001) problems.push(`枪口不在 x=0（x=${r4(muzzleAt[0])}）；枪膛轴线必须在正中，否则枪管不指准星`);
    if (Math.abs(muzzleAt[2] - box.min[2]) > .02) problems.push(`枪口节点（z=${r4(muzzleAt[2])}）不在枪的最前端（z=${r4(box.min[2])}）；前后可能反了`);
    if (muzzleAt[1] < box.min[1] + size[1] * .45) problems.push(`枪口的高度（y=${r4(muzzleAt[1])}）在枪的下半截；上下可能反了`);
  }
  if (e < 0) problems.push('缺节点 eject（游戏会退回用一个写死的抛壳位置）');
  else {
    ejectAt = world[e].slice(12, 15);
    if (ejectAt[0] <= 0) hints.push(`抛壳口在 x=${r4(ejectAt[0])}，不在右手边（+X）`);
    if (ejectAt.some((v, i) => v < box.min[i] - .01 || v > box.max[i] + .01)) problems.push(`抛壳口 ${ejectAt.map(r4)} 在枪的范围外面`);
  }
  if (Math.abs((box.min[0] + box.max[0]) / 2) > .012) hints.push(`枪左右不居中（x 从 ${r4(box.min[0])} 到 ${r4(box.max[0])}）；有拉机柄时偏一点正常，偏多了要看`);
}
if (maxTriangles && total.triangles > maxTriangles) problems.push(`三角面 ${total.triangles} 超过预算 ${maxTriangles}`);
if (total.primitives > 3) hints.push(`绘制批次 ${total.primitives} 个，预算是 3 个以内（三件共用一套材质）`);
for (const m of materials) {
  if (m.doubleSided) hints.push(`材质 ${m.name} 是双面的，预算建议单面`);
  if (m.alphaMode !== 'OPAQUE') hints.push(`材质 ${m.name} 不是不透明的（${m.alphaMode}）`);
}
if (doc.animations?.length) hints.push(`带了 ${doc.animations.length} 段动作；枪的换弹、拉栓全是代码动的，不需要`);

// ---------------------------------------------------------------- 输出
const tidy = b => Number.isFinite(b.min[0]) ? { min: b.min.map(r4), max: b.max.map(r4) } : null;
const result = {
  file: path.basename(file), bytes: bytes.length, generator: doc.asset?.generator, kind,
  extensionsUsed: doc.extensionsUsed ?? [], extensionsRequired: doc.extensionsRequired ?? [],
  triangles: total.triangles, primitives: total.primitives, bounds: tidy(box), length: r4(size[2] || 0),
  nodes: nodes.map((n, i) => ({ name: n.name, parent: parent[i] < 0 ? null : nodes[parent[i]].name, at: world[i] ? world[i].slice(12, 15).map(r4) : null,
    triangles: info[i].own, primitives: n.mesh === undefined ? 0 : doc.meshes[n.mesh].primitives.length, bounds: tidy(info[i].box), extras: n.extras })),
  muzzle: muzzleAt?.map(r4), eject: ejectAt?.map(r4), materials, images, textureGpuBytesWithMips: gpuBytes, problems, hints,
};
if (asJson) console.log(JSON.stringify(result, null, 1));
else {
  console.log(`${result.file}  ${bytes.length} 字节（${(bytes.length / 1048576).toFixed(2)} MiB）  生成器：${result.generator}`);
  console.log(`三角面 ${total.triangles}  绘制批次 ${total.primitives}  全长 ${result.length} 米  扩展：用到 [${result.extensionsUsed}] 必需 [${result.extensionsRequired}]`);
  if (result.bounds) console.log(`包围盒 ${result.bounds.min} → ${result.bounds.max}（游戏坐标：右、上、后）`);
  console.log('节点：');
  const show = (i, depth) => {
    const n = nodes[i], k = info[i], own = local(n);
    const parts = [`${'  '.repeat(depth + 1)}${n.name ?? '(没名字)'}`];
    if (n.mesh !== undefined) parts.push(`网格 ${k.own} 面 / ${doc.meshes[n.mesh].primitives.length} 批`, `范围 ${tidy(k.box).min} → ${tidy(k.box).max}`);
    else if (!(n.children ?? []).length) parts.push(`空节点，位置 ${world[i].slice(12, 15).map(r4)}`);
    if (!same(own, IDENT)) parts.push(same(own.slice(0, 12), IDENT.slice(0, 12)) ? '只有位移' : '带旋转或缩放');
    if (n.extras) parts.push('extras ' + JSON.stringify(n.extras));
    console.log(parts.join('  '));
    for (const c of n.children ?? []) show(c, depth + 1);
  };
  for (const root of roots) show(root, 0);
  console.log('材质：');
  for (const m of materials) console.log(`  ${m.name}: 颜色图 ${m.baseColor ?? '无'}  金属粗糙图 ${m.metallicRoughness ?? '无'}  法线图 ${m.normal ?? '无'}  遮蔽图 ${m.occlusion ?? '无'}  金属 ${r4(m.factors.metallic)} 粗糙 ${r4(m.factors.roughness)}  ${m.alphaMode}${m.doubleSided ? ' 双面' : ' 单面'}${m.extensions.length ? '  ' + m.extensions : ''}`);
  console.log(`贴图（显存约 ${(gpuBytes / 1048576).toFixed(1)} MiB，含多级缩小图）：`);
  for (const im of images) console.log(`  ${im.index}: ${im.name ?? ''}  ${im.size?.join('×')}  ${im.mime?.replace('image/', '')}${im.webp ? '（' + im.webp + '）' : ''}  ${im.bytes} 字节`);
  for (const h of hints) console.log('提醒：' + h);
  for (const p of problems) console.log('不合约定：' + p);
  console.log(problems.length ? `结论：有 ${problems.length} 处不合约定` : '结论：合约定');
}
process.exit(problems.length ? 1 : 0);
