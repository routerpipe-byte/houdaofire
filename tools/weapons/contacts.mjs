// 给一把整理好的枪（fit_weapon.py 的成品）量「手贴在哪儿」，打印可以直接贴进 src/render/ownWeapons.ts 的那一项。
//
// 用法：node tools/weapons/contacts.mjs <成品.glb> --kind rifle [--ref work/rifle-old.glb] [--points 候选点.json] [--profile] [--json]
//   --kind     枪的代号（rifle、m4、smg、shotgun、sniper、deagle、pistol、glock）
//   --ref      游戏里现有的那一把（重做时先把它拷一份到 work/，做全新的枪不给）。给了就先量候选点在旧枪上离表面多远，再在新枪上保持同样的距离
//              （第三人称的握点本来就不贴着表面，离多远是当初对着人物的手调出来的）。不给就直接贴到表面上。
//   --points   自己给候选点：{"viewRight":[x,y,z], …}，只写要改的几个，其余用下面表里的
//   --profile  把护木一带每 1 厘米一片的最低点和宽度打印出来（托枪的手落在哪一段看这个）
//   --json     只输出机器可读的结果
//
// 候选点从哪儿来：游戏里现有那把枪的数（src/render/classicHandContacts.ts 的 CLASSIC_VIEW_CONTACTS，
// src/render/weapons.ts 的 importedSupport / primaryGripSocket / SNOW_RELOAD）。新枪是按「握把、扳机、枪膛和旧枪重合」整理的，
// 所以旧数的上下、前后大体还对，差的是表面在哪儿——新枪比旧枪厚。本工具做的就是把每个点沿固定方向挪到新枪的表面上：
//   扣扳机的手（viewRight、heldGrip）  从右往左找握把的右侧面，只改 x
//   托枪的手（viewLeft、heldSupport）  长枪从下往上找护木的底面，只改 y；候选点落在护木外面（那儿只有枪管）时先挪回护木里
//                                      手枪从左往右找握把的左侧面，只改 x
//   抓弹匣的手（mag）                  从左往右找弹匣的左侧面，只改 x
//   拉栓的手（rack）                   枪栓（霰弹枪是护木）上离候选点最近的那个点（木托步枪例外，见下面表上的说明）；候选点离枪栓 3 厘米以上（旧枪的拉柄不在这儿）就取枪栓往一侧伸得最远的那一头
// 量出来的只是初稿：进游戏用 ?debug=1&windowed=1&capture=active-play&weapon=<代号> 看着调（做法见 ownWeapons.ts 开头）。
import fs from 'node:fs';
import * as THREE from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf('--' + name); return i < 0 ? undefined : args[i + 1]; };
const file = args.find((a, i) => !a.startsWith('--') && !(args[i - 1] ?? '').match(/^--(kind|ref|points)$/));
const kind = option('kind'), refFile = option('ref'), asJson = args.includes('--json');
if (!file || !kind) { console.error('用法：node tools/weapons/contacts.mjs <成品.glb> --kind rifle [--ref 旧的.glb] [--points 候选点.json] [--profile] [--json]'); process.exit(2); }
const HANDGUNS = new Set(['deagle', 'pistol', 'glock']), handgun = HANDGUNS.has(kind);

// 现有那几把枪的数，原样抄来（2026-11-30）。heldGrip 没写的几把在旧 GLB 的 extras 里（weaponSockets.primaryGrip），给了 --ref 会自己读。
// 木托步枪（rifle）第一人称原来用的是另一把枪（cs16-ak47.glb，手臂连在枪上），坐标原点和现在这套不一样：
// 它的掌心点 左 [0,.0015,-.2715]、右 [.0105,-.050,.020]，换到现在这套坐标大约是上移 0.030（枪膛高 0.036 → 0.066）、前移 0.040（扳机护圈对齐）；
// 右手照这样算出来偏高（食指搭到机匣上去了），进游戏看着又往下挪了 2 厘米、往后挪了 8 毫米，下面是调过的。
// 拉栓：这把枪的拉机柄在右侧，第一人称里手伸过去就被枪挡住看不见了；所以照原版的样子，手搭在机匣左壁靠上的位置（rackSide: 'left' 就是这个意思）。
const CLASSIC = {
  rifle: { viewLeft: [0, .0315, -.3115], viewRight: [.0105, -.040, -.012], heldGrip: [.038, -.060, -.020], heldSupport: [-.015, -.023, -.405], mag: [-.02, -.069, -.205], rack: [-.026, .09, -.20], rackSide: 'left' },
  m4: { viewLeft: [-.006, .029533, -.330], viewRight: [.013123, -.055, .030], heldSupport: [-.012, .012, -.330], mag: [-.024, -.090, -.120], rack: [-.030, .083, .040] },
  smg: { viewLeft: [0, .028826, -.315], viewRight: [.015272, -.065, -.090], heldGrip: [.038, -.065, -.090], heldSupport: [-.012, -.010, -.315], mag: [-.028, -.115, -.250], rack: [-.034, .078, -.356] },
  shotgun: { viewLeft: [0, .014989, -.430], viewRight: [.017375, .020, .065], heldSupport: [-.010, .004, -.430], rack: [0, .004, -.430] },
  sniper: { viewLeft: [0, .015319, -.260], viewRight: [.010500, -.045, .115], heldSupport: [-.010, -.055, -.380], mag: [-.029, -.023, -.012], rack: [.065, .060, .015] },
  deagle: { viewLeft: [-.024, -.023, 0], viewRight: [.014762, -.023001, -.011958], heldGrip: [.014762, -.023001, -.011958], heldSupport: [-.039, -.015, -.030], mag: [-.002, -.065, .010], rack: [-.026, .078, .009] },
  pistol: { viewLeft: [-.024, -.025, .012], viewRight: [.017847, -.025, 0], heldGrip: [.020, -.025, .000], heldSupport: [-.039, -.015, -.030], mag: [-.002, -.093, .008], rack: [-.033, .083, .006] },
  glock: { viewLeft: [-.024, -.023, .043], viewRight: [.015, -.023, .031], heldGrip: [.015, -.023, .031], heldSupport: [-.039, -.015, .010], mag: [-.002, -.066, .042], rack: [-.024, .068, .027] },
};
// 这几个候选点不是在 --ref 那把枪上量的（见上面 rifle 的说明），不跟旧枪比距离，直接贴表面
const NOT_ON_REF = { rifle: ['viewLeft', 'viewRight', 'mag', 'rack'] };
if (!CLASSIC[kind]) { console.error('不认识的代号：' + kind + '（刀不走这个工具）'); process.exit(2); }

// ---------------------------------------------------------------- 读模型（只要几何，不解贴图）
async function load(path) {
  const b = fs.readFileSync(path), length = b.readUInt32LE(12), json = JSON.parse(b.subarray(20, 20 + length).toString());
  json.buffers[0].uri = 'data:application/octet-stream;base64,' + b.subarray(28 + length).toString('base64');
  json.materials = [{}]; for (const mesh of json.meshes ?? []) for (const p of mesh.primitives) p.material = 0;
  delete json.images; delete json.textures; delete json.extensionsRequired; delete json.extensionsUsed;
  globalThis.ProgressEvent ??= class {};
  const { scene } = await new GLTFLoader().parseAsync(JSON.stringify(json), '');
  scene.updateMatrixWorld(true);
  const parts = { body: [], magazine: [], bolt: [], pump: [] }, sockets = {};
  scene.traverse(o => {
    if (o.userData?.weaponSockets) Object.assign(sockets, o.userData.weaponSockets);
    if (!o.isMesh) return;
    o.material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide });
    let part = 'body'; for (let a = o; a; a = a.parent) if (a.name in parts && a.name !== 'body') { part = a.name; break; }
    parts[part].push(o);
  });
  const box = new THREE.Box3().setFromObject(scene);
  return { scene, parts, sockets, box };
}
const caster = new THREE.Raycaster();
function ray(model, names, origin, direction) {
  caster.set(new THREE.Vector3(...origin), new THREE.Vector3(...direction));
  const hits = caster.intersectObjects(names.flatMap(n => model.parts[n]), false);
  return hits[0]?.point ?? null;
}
const triangle = new THREE.Triangle(), nearestOnTriangle = new THREE.Vector3();
function nearest(model, names, point) {
  const target = new THREE.Vector3(...point), best = new THREE.Vector3(); let distance = Infinity;
  for (const mesh of names.flatMap(n => model.parts[n])) {
    const p = mesh.geometry.attributes.position, ix = mesh.geometry.index, count = ix ? ix.count : p.count;
    for (let i = 0; i < count; i += 3) {
      triangle.a.fromBufferAttribute(p, ix ? ix.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      triangle.b.fromBufferAttribute(p, ix ? ix.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld);
      triangle.c.fromBufferAttribute(p, ix ? ix.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld);
      triangle.closestPointToPoint(target, nearestOnTriangle);
      const d = nearestOnTriangle.distanceTo(target); if (d < distance) { distance = d; best.copy(nearestOnTriangle); }
    }
  }
  return distance < Infinity ? { point: best, distance } : null;
}

// 沿固定方向找表面：side 是从哪边看过去
const SIDES = { right: { axis: 0, from: 1 }, left: { axis: 0, from: -1 }, under: { axis: 1, from: -1 } };
function surface(model, names, point, side) {
  const { axis, from } = SIDES[side], origin = [...point], direction = [0, 0, 0];
  origin[axis] = from * 5; direction[axis] = -from;
  return ray(model, names, origin, direction);
}

// 护木一带每 1 厘米一片：从下往上看到的最低点、这一片有多宽。托枪的手只能落在「够宽」的那一段（枪管太细，托不住）
function forend(model, x) {
  const names = ['body', 'pump'], rows = [];
  for (let z = Math.ceil(model.box.min.z * 100) / 100; z <= 0; z += .01) {
    const bottom = surface(model, names, [x, 0, z], 'under'); if (!bottom) continue;
    const y = bottom.y + .004, l = ray(model, names, [-5, y, z], [1, 0, 0]), r = ray(model, names, [5, y, z], [-1, 0, 0]);
    rows.push({ z: +z.toFixed(2), bottom: bottom.y, width: l && r ? r.x - l.x : 0 });
  }
  return rows;
}

const model = await load(file), ref = refFile ? await load(refFile) : null;
const candidates = { ...CLASSIC[kind], ...(ref?.sockets.primaryGrip && !CLASSIC[kind].heldGrip ? { heldGrip: ref.sockets.primaryGrip } : {}),
  ...(option('points') ? JSON.parse(fs.readFileSync(option('points'), 'utf8')) : {}) };
const notes = [], result = {}, r4 = v => +v.toFixed(4), fmt = p => '[' + p.map(v => (Math.abs(v) < 5e-5 ? '0' : String(r4(v)).replace(/^(-?)0\./, '$1.'))).join(',') + ']';

function place(name, parts, side, label) {
  const candidate = candidates[name]; if (!candidate) { notes.push(`${label}（${name}）：没有候选点，跳过`); return; }
  const { axis } = SIDES[side], point = [...candidate];
  // 托长枪的手：候选点落在护木外面就挪回来，离护木的头留 3 厘米（手掌有半个巴掌宽）
  if (side === 'under') {
    const rows = forend(model, candidate[0]), widest = Math.max(...rows.filter(r => r.z < -.15).map(r => r.width)), wide = rows.filter(r => r.z < -.15 && r.width >= widest * .6);
    if (wide.length) {
      const front = wide[0].z + .03, back = wide[wide.length - 1].z - .03 > front ? wide[wide.length - 1].z - .03 : front;
      const z = Math.min(Math.max(point[2], front), back);
      if (Math.abs(z - point[2]) > 1e-6) { notes.push(`${label}（${name}）：候选点 z=${r4(point[2])} 不在护木够宽的那一段（z ${wide[0].z} ~ ${wide[wide.length - 1].z}，宽 ${r4(widest)}），挪到 z=${r4(z)}`); point[2] = z; }
    }
  }
  let offset = 0;
  if (ref && !(NOT_ON_REF[kind] ?? []).includes(name)) {
    const old = surface(ref, parts.filter(p => ref.parts[p].length), candidate, side);
    if (old) offset = candidate[axis] - old.getComponent(axis);
    else {
      // 旧枪上这个点就不对着枪身（第三人称的握点是照着人物的手调的，不是量在表面上的）：没有可比的距离，原样留着
      notes.push(`${label}（${name}）：候选点在旧枪上沿「${side}」方向碰不到枪，说明它本来就不是贴着表面量的，原样保留`);
      result[name] = point; if (!asJson) console.log(`${label.padEnd(10, '　')} ${name.padEnd(12)} 候选 ${fmt(candidate).padEnd(24)} → ${fmt(point).padEnd(24)} 原样保留`); return;
    }
  }
  // 抓弹匣：先把候选点挪到弹匣在这个高度的前后正中（弹匣是弯的，旧枪的前后位置套不上）
  if (name === 'mag') {
    const front = ray(model, parts, [0, point[1], -5], [0, 0, 1]), back = ray(model, parts, [0, point[1], 5], [0, 0, -1]);
    if (front && back) point[2] = (front.z + back.z) / 2;
  }
  let hit = surface(model, parts, point, side);
  if (!hit) {
    // 沿这个方向没碰到东西（比如候选点正好落在握把前沿外面一点）：朝最近的表面挪进去 6 毫米再找
    const near = nearest(model, parts, point), other = [0, 1, 2].filter(i => i !== axis);
    const step = other.map(i => near.point.getComponent(i) - point[i]), length = Math.hypot(...step) || 1;
    const moved = [...point]; other.forEach((i, k) => { moved[i] = near.point.getComponent(i) + step[k] / length * .006; });
    hit = surface(model, parts, moved, side);
    if (hit) { notes.push(`${label}（${name}）：候选点沿「${side}」方向碰不到枪，朝最近的表面挪了 ${r4(length + .006)} 米到 ${fmt(moved)} 再量`); other.forEach(i => { point[i] = moved[i]; }); }
    else { notes.push(`${label}（${name}）：沿「${side}」方向找不到表面，改用最近的表面点（离候选点 ${r4(near.distance)} 米）——多半要自己重给候选点`); result[name] = near.point.toArray(); return; }
  }
  point[axis] = hit.getComponent(axis) + offset;
  result[name] = point;
  if (!asJson) console.log(`${label.padEnd(10, '　')} ${name.padEnd(12)} 候选 ${fmt(candidate).padEnd(24)} → ${fmt(point).padEnd(24)} 表面在 ${r4(hit.getComponent(axis))}，离表面 ${r4(offset)}`);
}

if (!asJson) console.log(`${file}\n范围 ${fmt(model.box.min.toArray())} ~ ${fmt(model.box.max.toArray())}，全长 ${r4(model.box.max.z - model.box.min.z)}${ref ? '\n对照 ' + refFile : ''}\n`);
place('viewRight', ['body'], 'right', '第一人称右手');
place('viewLeft', handgun ? ['body'] : ['body', 'pump'], handgun ? 'left' : 'under', '第一人称左手');
place('heldGrip', ['body'], 'right', '别人眼里右手');
place('heldSupport', handgun ? ['body'] : ['body', 'pump'], handgun ? 'left' : 'under', '别人眼里左手');
if (kind !== 'shotgun') place('mag', ['magazine'], 'left', '抓弹匣');
if (candidates.rackSide) place('rack', ['body'], candidates.rackSide, '拉栓');
else {
  const part = kind === 'shotgun' ? 'pump' : 'bolt'; let found = model.parts[part].length ? nearest(model, [part], candidates.rack) : null;
  if (found) {
    const box = new THREE.Box3(); for (const mesh of model.parts[part]) box.expandByObject(mesh);
    let how = `${part} 上最近的点，离候选 ${r4(found.distance)}`;
    if (found.distance > .03 && part === 'bolt') {
      // 旧枪的拉柄不在这儿。拉柄是枪栓上往一侧伸得最远的那一头：取离中线最远 8 毫米以内那些点的中心
      const far = Math.abs(box.max.x) >= Math.abs(box.min.x) ? box.max.x : box.min.x, sum = new THREE.Vector3(), v = new THREE.Vector3(); let count = 0;
      for (const mesh of model.parts[part]) { const p = mesh.geometry.attributes.position; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld); if (Math.abs(v.x - far) < .008) { sum.add(v); count++; } } }
      sum.divideScalar(count); found = nearest(model, [part], [far, sum.y, sum.z]);
      how = `候选点离 ${part} 有 ${r4(nearest(model, [part], candidates.rack).distance)} 米（旧枪的拉柄不在这儿），改取 ${part} 往${far > 0 ? '右' : '左'}伸得最远的那一头`;
    }
    result.rack = found.point.toArray();
    // 旧枪上这个手位本来就离表面有一点距离（照着手调出来的）：新枪上保持同样的偏移
    const old = ref && ref.parts[part].length && !(NOT_ON_REF[kind] ?? []).includes('rack') ? nearest(ref, [part], candidates.rack) : null;
    if (old && old.distance < .03 && !how.startsWith('候选点离')) { result.rack = result.rack.map((v, i) => v + candidates.rack[i] - old.point.getComponent(i)); how += `，照旧枪离表面 ${r4(old.distance)}`; }
    if (!asJson) console.log(`${'拉栓'.padEnd(10, '　')} ${'rack'.padEnd(12)} 候选 ${fmt(candidates.rack).padEnd(24)} → ${fmt(result.rack).padEnd(24)} ${how}；${part} 的范围 ${fmt(box.min.toArray())} ~ ${fmt(box.max.toArray())}`);
  } else notes.push(`拉栓（rack）：模型里没有 ${part}`);
}
// 握把在掌心那个高度有多厚：共用的手是照 21 毫米厚的握把摆的手指，厚出来的部分手指会陷进去
if (result.viewRight) {
  const [, y, z] = result.viewRight, l = ray(model, ['body'], [-5, y, z], [1, 0, 0]), r = ray(model, ['body'], [5, y, z], [-1, 0, 0]);
  if (l && r) notes.push(`握把在右手掌心那个高度厚 ${r4(r.x - l.x)} 米（左 ${r4(l.x)}，右 ${r4(r.x)}）。共用的手是照 0.021 米厚的握把摆的，厚出来的那部分手指会陷进握把里`);
}
if (args.includes('--profile') && !asJson) {
  console.log('\n护木一带（x=' + (candidates.viewLeft?.[0] ?? 0) + ' 处从下往上看）：');
  for (const row of forend(model, candidates.viewLeft?.[0] ?? 0)) console.log(`  z ${row.z.toFixed(2)}  最低点 y ${row.bottom.toFixed(4)}  宽 ${row.width.toFixed(4)}`);
}

if (asJson) { console.log(JSON.stringify({ kind, file, contacts: result, notes })); process.exit(0); }
if (notes.length) console.log('\n要留意的：\n' + notes.map(n => '  - ' + n).join('\n'));
// 可以直接贴的那一项。view（构图）、换弹的行程这几样量不出来，先给一个起点
const has = name => result[name] ? fmt(result[name]) : '[0,0,0] /* 没量出来 */';
console.log(`\n贴进 src/render/ownWeapons.ts 的 OWN_WEAPON_TABLE（view、travel、rackTravel 量不出来，这里只是起点：travel / rackTravel 要和这把枪规格里 magazine / bolt 的 travel 一致，view 进游戏看着调）：\n
 ${kind}:{
  view:{x:.22,y:-.22,z:-.52},
  viewHands:{left:${has('viewLeft')},right:${has('viewRight')}},
  held:{grip:${has('heldGrip')},support:${has('heldSupport')}},${kind === 'shotgun' ? '' : `
  reload:{contact:${has('mag')},travel:[0,-.23,-.025],rotation:[0,0,Math.PI/2],rack:${has('rack')},rackTravel:${handgun ? '.037' : '.06'}},`}
 },`);
