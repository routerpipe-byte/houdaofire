// 把 Tripo 套好动作的人物文件整理成游戏用的「动作来源」文件（替掉 Mixamo 的 locomotion.glb）。
// 用法：node tools/chars/make_locomotion.mjs <Tripo 动作.glb> <输出.glb> [--yaw 度] [--measure 另一个.glb]
// 做的事：去掉贴图和材质（只留骨架、蒙皮网格、动作），动作改名 Idle / Walk / Run，
// 补一段 TPose（骨架的绑定姿态，重定向时当基准），按 --yaw 把整个人转到和旧文件同一个朝向。
import fs from 'node:fs';
import * as THREE from 'three';

const args = process.argv.slice(2), flag = n => { const i = args.indexOf('--' + n); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const yaw = Number(flag('yaw') ?? 0), measure = flag('measure');
// 人质用：--height 米（整个人缩到这个身高、脚踩 y=0）、--crouch（补一段蹲姿 Crouch）、--keep-materials（留着贴图和材质）
const height = Number(flag('height') ?? 0); const sw = n => { const i = args.indexOf('--' + n); if (i < 0) return false; args.splice(i, 1); return true; };
const crouch = sw('crouch'), keepMaterials = sw('keep-materials');
const [input, output] = args;
const pad4 = n => (n + 3) & ~3;
function readGlb(file) {
  const b = fs.readFileSync(file), n = b.readUInt32LE(12);
  return { json: JSON.parse(b.subarray(20, 20 + n).toString('utf8')), bin: b.subarray(20 + n + 8, 20 + n + 8 + b.readUInt32LE(20 + n)) };
}
function worldMatrices(json) {
  const parent = new Map(); json.nodes.forEach((n, i) => (n.children || []).forEach(c => parent.set(c, i)));
  const local = json.nodes.map(n => n.matrix ? new THREE.Matrix4().fromArray(n.matrix) : new THREE.Matrix4().compose(new THREE.Vector3(...(n.translation || [0, 0, 0])), new THREE.Quaternion(...(n.rotation || [0, 0, 0, 1])), new THREE.Vector3(...(n.scale || [1, 1, 1]))));
  const cache = new Map(), world = i => { if (!cache.has(i)) cache.set(i, parent.has(i) ? world(parent.get(i)).clone().multiply(local[i]) : local[i].clone()); return cache.get(i); };
  return i => world(i);
}
function facing(json) {
  const world = worldMatrices(json), find = re => json.nodes.findIndex(n => re.test(n.name || ''));
  const p = i => new THREE.Vector3().setFromMatrixPosition(world(i));
  const foot = p(find(/LeftFoot$/)), toe = p(find(/LeftToeBase$/)), hips = p(find(/Hips$/)), head = p(find(/Head$/)), l = p(find(/LeftArm$/)), r = p(find(/RightArm$/));
  const r3 = v => v.toArray().map(x => +x.toFixed(3));
  return { toeDir: r3(toe.clone().sub(foot).normalize()), up: r3(head.clone().sub(hips).normalize()), leftToRight: r3(r.clone().sub(l).normalize()), hipHeight: +hips.y.toFixed(3) };
}
if (measure) console.log('对照文件', measure, JSON.stringify(facing(readGlb(measure).json)));

const { json, bin } = readGlb(input);
console.log('输入', JSON.stringify(facing(json)));
// 去掉贴图和材质
if (!keepMaterials) for (const mesh of json.meshes || []) for (const prim of mesh.primitives) { delete prim.material; for (const k of Object.keys(prim.attributes)) if (/^(TEXCOORD|COLOR|TANGENT)/.test(k)) delete prim.attributes[k]; }
if (!keepMaterials) { delete json.materials; delete json.textures; delete json.images; delete json.samplers; delete json.extensionsUsed; delete json.extensionsRequired; }
// 动作改名
const rename = { idle: 'Idle', walk: 'Walk', run: 'Run' };
for (const a of json.animations) a.name = rename[a.name.toLowerCase().replace(/^preset:/, '')] ?? a.name;
// 整个人转向：给场景根套一层
const jointCount = json.nodes.length;
if (yaw || height) {
  const scene = json.scenes[json.scene || 0], q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw * Math.PI / 180);
  const node = { name: 'Facing', rotation: q.toArray(), children: scene.nodes };
  if (height) { // 身高和脚底从网格的顶点范围量（绑定姿态）
    let lo = Infinity, hi = -Infinity; for (const mesh of json.meshes) for (const p of mesh.primitives) { const a = json.accessors[p.attributes.POSITION]; lo = Math.min(lo, a.min[1]); hi = Math.max(hi, a.max[1]); }
    const s = height / (hi - lo); node.scale = [s, s, s]; node.translation = [0, -lo * s, 0];
  }
  json.nodes.push(node); scene.nodes = [json.nodes.length - 1];
}
// TPose：每根骨头两帧绑定姿态
const chunks = []; let extra = 0;
const addView = buffer => { const offset = bin.length + extra; chunks.push(buffer); extra += buffer.length; json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buffer.length }); return json.bufferViews.length - 1; };
const f32 = values => { const b = Buffer.alloc(pad4(values.length * 4)); values.forEach((v, i) => b.writeFloatLE(v, i * 4)); return b; };
const timeView = addView(f32([0, 1 / 30]));
json.accessors.push({ bufferView: timeView, componentType: 5126, count: 2, type: 'SCALAR', min: [0], max: [1 / 30] }); const timeAcc = json.accessors.length - 1;
const tpose = { name: 'TPose', samplers: [], channels: [] };
for (const joint of json.skins[0].joints) {
  const n = json.nodes[joint], add = (path, type, v) => {
    const view = addView(f32([...v, ...v])); json.accessors.push({ bufferView: view, componentType: 5126, count: 2, type });
    tpose.samplers.push({ input: timeAcc, output: json.accessors.length - 1, interpolation: 'LINEAR' }); tpose.channels.push({ sampler: tpose.samplers.length - 1, target: { node: joint, path } });
  };
  add('translation', 'VEC3', n.translation || [0, 0, 0]); add('rotation', 'VEC4', n.rotation || [0, 0, 0, 1]); add('scale', 'VEC3', n.scale || [1, 1, 1]);
}
json.animations.push(tpose);
if (crouch) json.animations.push(crouchClip());
// 蹲姿：拿 Idle 第一帧当底，大腿往前抬、小腿往后折、胯往下放到脚还踩在原来的高度，上身略前倾。全在世界坐标里算，不依赖骨头自己的轴。
function crouchClip() {
  const idle = json.animations.find(a => a.name === 'Idle'), objs = json.nodes.map(n => { const o = new THREE.Object3D(); if (n.translation) o.position.fromArray(n.translation); if (n.rotation) o.quaternion.fromArray(n.rotation); if (n.scale) o.scale.fromArray(n.scale); return o; });
  json.nodes.forEach((n, i) => (n.children || []).forEach(c => objs[i].add(objs[c])));
  const read = (acc, i, size) => { const a = json.accessors[acc], v = json.bufferViews[a.bufferView], off = (v.byteOffset || 0) + (a.byteOffset || 0) + i * size * 4; return Array.from({ length: size }, (_, k) => bin.readFloatLE(off + k * 4)); };
  for (const c of idle.channels) { const s = idle.samplers[c.sampler], o = objs[c.target.node]; if (c.target.path === 'rotation') o.quaternion.fromArray(read(s.output, 0, 4)); else if (c.target.path === 'translation') o.position.fromArray(read(s.output, 0, 3)); }
  const root = objs.find(o => !o.parent && o.children.length) ?? objs[0]; const top = o => { while (o.parent) o = o.parent; return o; };
  const find = re => objs[json.nodes.findIndex(n => re.test(n.name || ''))], upd = () => { for (const o of objs) if (!o.parent) o.updateMatrixWorld(true); };
  upd(); const wp = o => o.getWorldPosition(new THREE.Vector3());
  const hips = find(/Hips$/), lateral = wp(find(/RightUpLeg$/)).sub(wp(find(/LeftUpLeg$/))).normalize(), forward = wp(find(/LeftToeBase$/)).sub(wp(find(/LeftFoot$/))).setY(0).normalize();
  const footY = wp(find(/LeftFoot$/)).y;
  const turn = (bone, angle) => { upd(); const d = new THREE.Quaternion().setFromAxisAngle(lateral, angle), w = bone.getWorldQuaternion(new THREE.Quaternion()), p = bone.parent.getWorldQuaternion(new THREE.Quaternion()); bone.quaternion.copy(p.invert().multiply(d.multiply(w))).normalize(); };
  // 绕左右轴转：正角度让骨头末端往前还是往后，用膝盖的位置试出来
  const probe = find(/LeftUpLeg$/), knee = find(/LeftLeg$/), keep = probe.quaternion.clone(); turn(probe, .3); upd(); const sign = wp(knee).sub(wp(probe)).dot(forward) > 0 ? 1 : -1; probe.quaternion.copy(keep);
  for (const side of ['Left', 'Right']) { const up = find(new RegExp(side + 'UpLeg$')), leg = find(new RegExp(side + 'Leg$')), foot = find(new RegExp(side + 'Foot$')); upd(); const footWorld = foot.getWorldQuaternion(new THREE.Quaternion());
    turn(up, sign * 1.25); turn(leg, -sign * 2.05); upd(); foot.quaternion.copy(leg.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(footWorld)).normalize(); }
  turn(find(/Spine$/), sign * .22); turn(find(/Neck$/), -sign * .15);
  upd(); const drop = wp(find(/LeftFoot$/)).y - footY, world = wp(hips); world.y -= drop; hips.position.copy(hips.parent.worldToLocal(world));
  const clip = { name: 'Crouch', samplers: [], channels: [] };
  for (const joint of json.skins[0].joints) { const o = objs[joint]; for (const [path, type, v] of [['translation', 'VEC3', o.position.toArray()], ['rotation', 'VEC4', o.quaternion.toArray()]]) {
    const view = addView(f32([...v, ...v])); json.accessors.push({ bufferView: view, componentType: 5126, count: 2, type });
    clip.samplers.push({ input: timeAcc, output: json.accessors.length - 1, interpolation: 'LINEAR' }); clip.channels.push({ sampler: clip.samplers.length - 1, target: { node: joint, path } }); } }
  return clip;
}
// 重新打包：只留还被引用的数据
const full = Buffer.concat([bin, ...chunks]), used = new Set();
for (const a of json.accessors) if (a.bufferView !== undefined) used.add(a.bufferView);
// 没被任何网格、蒙皮、动作引用的存取器（比如删掉的贴图坐标）不带
const live = new Set();
for (const mesh of json.meshes || []) for (const p of mesh.primitives) { Object.values(p.attributes).forEach(i => live.add(i)); if (p.indices !== undefined) live.add(p.indices); }
for (const s of json.skins || []) if (s.inverseBindMatrices !== undefined) live.add(s.inverseBindMatrices);
for (const a of json.animations) for (const s of a.samplers) { live.add(s.input); live.add(s.output); }
for (const im of json.images || []) if (im.bufferView !== undefined) used.add(im.bufferView);
const accMap = new Map(); json.accessors = json.accessors.filter((a, i) => live.has(i) && (accMap.set(i, accMap.size), true));
for (const mesh of json.meshes || []) for (const p of mesh.primitives) { for (const k of Object.keys(p.attributes)) p.attributes[k] = accMap.get(p.attributes[k]); if (p.indices !== undefined) p.indices = accMap.get(p.indices); }
for (const s of json.skins || []) if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices = accMap.get(s.inverseBindMatrices);
for (const a of json.animations) for (const s of a.samplers) { s.input = accMap.get(s.input); s.output = accMap.get(s.output); }
const viewMap = new Map(), parts = []; let size = 0;
json.bufferViews = json.bufferViews.filter((v, i) => {
  if (!json.accessors.some(a => a.bufferView === i) && !(json.images || []).some(im => im.bufferView === i)) return false;
  const piece = full.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength), padded = Buffer.alloc(pad4(piece.length)); piece.copy(padded);
  viewMap.set(i, viewMap.size); v.byteOffset = size; parts.push(padded); size += padded.length; return true;
});
for (const a of json.accessors) a.bufferView = viewMap.get(a.bufferView);
for (const im of json.images || []) if (im.bufferView !== undefined) im.bufferView = viewMap.get(im.bufferView);
const outBin = Buffer.concat(parts); json.buffers = [{ byteLength: outBin.length }];
json.asset = { version: '2.0', generator: 'houdao make_locomotion (Tripo preset animations)' };
let text = Buffer.from(JSON.stringify(json), 'utf8'); text = Buffer.concat([text, Buffer.alloc(pad4(text.length) - text.length, 0x20)]);
const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + text.length + 8 + outBin.length, 8);
const h1 = Buffer.alloc(8); h1.writeUInt32LE(text.length, 0); h1.writeUInt32LE(0x4e4f534a, 4);
const h2 = Buffer.alloc(8); h2.writeUInt32LE(outBin.length, 0); h2.writeUInt32LE(0x004e4942, 4);
fs.writeFileSync(output, Buffer.concat([head, h1, text, h2, outBin]));
console.log('输出', output, fs.statSync(output).size, '字节', JSON.stringify(facing(readGlb(output).json)), json.animations.map(a => a.name).join(' '));
