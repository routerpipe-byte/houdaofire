// Tripo 3D 接口（v3）的命令行：一张图 → 带 PBR 贴图的模型，外加绑骨骼、套动作、重拓扑、转格式、分件。
// 用法：node tools/gen3d/tripo.mjs --help
// 钥匙不写在仓库里：环境变量 TRIPO_API_KEY，或文件 ./secrets/tripo.key（tsk_ 开头的一行）。
// 字段名、可选值、价格都是照 2026-11-30 读的官方文档抄的，同一天又拿文档逐项核过一遍；还没有钥匙，一个接口都没真调过。
// 请求交给 curl 发（这台机器的星链线路上 Node 自带的 fetch 会超时）；一次只发一个请求，不并发。
// 钥匙从标准输入递给 curl（-H @-）：不落盘，也不出现在命令行里。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const KEY_FILE = './secrets/tripo.key';
const HOSTS = { ov: 'https://openapi.tripo3d.ai/v3', cn: 'https://openapi.tripo3d.com/v3' };
const MODELS = { 'h3.1': 'v3.1-20260211', 'h3.0': 'v3.0-20250812', p2: 'P2-20260801', p1: 'P1-20260311' };
const ORIENT = ['+x', '-x', '-y', '+y'];
const V3_PRESETS = ['idle', 'walk', 'run', 'dive', 'climb', 'jump', 'slash', 'shoot', 'hurt', 'fall', 'turn'];
const BEAST_PRESETS = ['quadruped:walk', 'hexapod:walk', 'octopod:walk', 'serpentine:march', 'aquatic:march'];

// 选项表：接口字段名 → [类型, 说明, 默认值, 可选值]。类型：b 开关 / i 整数 / n 数 / s 字符串 / l 逗号分隔的列表 / m 可写多次。
// 命令行上把下划线写成横线（texture_quality → --texture-quality），开关用 --no-xxx 关。没写默认值的不传，由接口自己定。
const GEN = {
  model: ['s', '模型版本，可写简称 h3.1 / h3.0 / p2 / p1', 'v3.1-20260211'],
  texture: ['b', '生成贴图', true],
  pbr: ['b', '生成 PBR 贴图（底色、金属度、粗糙度、法线）', true],
  texture_quality: ['s', '贴图档次，extreme 是 8K', 'extreme', ['fast', 'standard', 'detailed', 'extreme']],
  geometry_quality: ['s', '几何档次，detailed 加 20 credits；P 系列不支持', 'detailed', ['standard', 'detailed']],
  orientation: ['s', '模型朝向对齐输入图的视角（只在有贴图时有效）', 'align_image', ['default', 'align_image']],
  texture_alignment: ['s', '贴图对齐原图还是对齐几何', 'original_image', ['original_image', 'geometry']],
  face_limit: ['i', '面数上限，不传为自适应（文档建议游戏资产 5 万～10 万，H 系列别低于 2 万）'],
  model_seed: ['i', '几何种子：同一张图同一个种子出同一个网格'],
  texture_seed: ['i', '贴图种子'],
  texture_version: ['s', '贴图模型版本，不传即 v3.5', undefined, ['v3.5-20260815', 'v3.0-20250812']],
  delight: ['b', '去掉参考图里烘焙进去的光照（接口默认关；但明写 --texture-version v3.5-20260815 又不写它时，接口默认开）'],
  auto_size: ['b', '按真实尺寸缩放，单位米'],
  quad: ['b', '输出四边面（加 5 credits，强制 FBX，不传面数时默认 1 万面；P 系列里只有 P2 支持）'],
  smart_low_poly: ['b', '手工风格低模（加 10 credits，复杂的图偶尔失败）'],
  generate_parts: ['b', '生成可编辑的分件（加 20 credits；不能带贴图，会自动关掉 texture 和 pbr）'],
  compress: ['s', '压缩几何（meshopt）；P 系列的文档里没有这一项', undefined, ['geometry']],
  export_orientation: ['s', '导出朝向；后面还要再处理的模型别设', undefined, ORIENT],
  export_uv: ['b', '生成阶段展 UV（接口默认开）'],
};
const one = (cmd, pos, cost, kind = 'model') => ({ out: pos[1], name: tag(cmd, pos[0]), head: { input: null }, inputs: [[pos[0], kind, (body, t) => { body.input = t; }]], cost });

const CMDS = {
  balance: { usage: 'balance', desc: '查余额（免费）', npos: [0, 0] },
  upload: { usage: 'upload <文件>', desc: '只上传一个文件，打印 file_token（免费）', npos: [1, 1] },
  status: { usage: 'status <task_id>', desc: '查一次任务，把返回的内容原样打印（免费）', npos: [1, 1] },
  download: { usage: 'download <task_id> <输出目录>', desc: '等任务出结果，把每个产物下载下来（免费；网址 5 分钟过期、产物留 7 天）', npos: [2, 2] },
  image: {
    usage: 'image <图.png|网址|file_token> <输出目录>', desc: '一张图 → 模型：上传、生成、等、下载（默认配置 70 credits）', npos: [2, 2], api: '/generation/image-to-model',
    opts: { ...GEN, enable_image_autofix: ['b', '生成前自动优化输入图'] },
    build(pos, b, g) { fixGen(b, g); return { out: pos[1], name: stem(pos[0]), head: { input: null }, inputs: [[pos[0], 'image', (body, t) => { body.input = t; }]], cost: genCost(b) }; },
  },
  multiview: {
    usage: 'multiview <正面> <背面|-> <左面|-> <右面|-> <输出目录>', desc: '多张视图 → 模型，没有的视图写 -，至少两张（价格同 image）', npos: [5, 5], api: '/generation/multiview-to-model',
    opts: GEN,
    build(pos, b, g) {
      fixGen(b, g);
      const views = ['front', 'back', 'left', 'right'].map((v, i) => [v, pos[i]]).filter(([, p]) => p !== '-');
      if (pos[0] === '-' || views.length < 2) throw die(2, '多视图：正面不能省，而且至少要两张图');
      return { out: pos[4], name: stem(pos[0]), head: { inputs: [] }, inputs: views.map(([v, p]) => [p, 'image', (body, t) => { body.inputs.push({ [v]: t }); }]), cost: genCost(b) };
    },
  },
  rigcheck: {
    usage: 'rigcheck <task_id|模型文件> <输出目录>', desc: '查一个模型能不能绑骨骼、算哪类骨架（免费；模型文件只收 glb / fbx / obj / stl）', npos: [2, 2], api: '/animations/rig-check',
    build: (pos) => one('rigcheck', pos, [0, '免费'], 'rigmodel'),
  },
  rig: {
    usage: 'rig <task_id|模型文件> <输出目录>', desc: '自动绑骨骼（25 credits；模型文件只收 glb / fbx / obj / stl）', npos: [2, 2], api: '/animations/rig',
    opts: {
      model: ['s', '绑骨模型：v3.0 人形推荐 / v2.5 非人形 / v1.0 只有人形（接口默认 v1.0）', 'v3.0-20260909', ['v1.0-20240301', 'v2.5-20260210', 'v3.0-20260909']],
      rig_type: ['s', '骨架类型（others 只有 v3.0 支持）', 'biped', ['biped', 'quadruped', 'hexapod', 'octopod', 'avian', 'serpentine', 'aquatic', 'others']],
      spec: ['s', '骨头命名，只对 biped 生效；游戏里的骨头名和 mixamo 一套（接口默认 tripo）', 'mixamo', ['tripo', 'mixamo', 'actorcore', 'unity', 'unreal', 'vrm']],
      out_format: ['s', '输出格式', 'glb', ['glb', 'fbx']],
    },
    build(pos, b, g) {
      const v3 = b.model === 'v3.0-20260909';
      if (b.rig_type !== 'biped') { if (g.spec) note('spec 只在 rig_type=biped 时生效'); else delete b.spec; }
      if (!v3 && (b.rig_type === 'others' || ['actorcore', 'unity', 'unreal', 'vrm'].includes(b.spec))) throw die(2, 'rig_type=others 和 spec=actorcore/unity/unreal/vrm 只有 v3.0-20260909 支持');
      if (b.model === 'v1.0-20240301' && b.rig_type !== 'biped') throw die(2, 'v1.0-20240301 只支持 biped');
      note('文档没确认：绑骨对输入姿势（A 字 / T 字）有没有要求，输出的静止姿势是不是输入的姿势');
      return one('rig', pos, [25, '自动绑骨骼 25'], 'rigmodel');
    },
  },
  animate: {
    usage: 'animate <绑骨任务的 task_id> <动作…> <输出目录>', desc: '给绑好骨骼的模型套现成动作，一次最多 5 个（每个 10 credits）', npos: [3, 7], api: '/animations/retarget',
    opts: {
      out_format: ['s', '输出格式', 'glb', ['glb', 'fbx']],
      animate_in_place: ['b', '原地动作：人不往前走，位移由游戏代码管（接口默认关）', true],
      export_with_geometry: ['b', '输出里带上模型（接口默认开）'],
    },
    build(pos, b) {
      const id = taskId(pos[0]), presets = pos.slice(1, -1).map((p) => (p.startsWith('preset:') ? p : 'preset:' + p));
      for (const p of presets) if (![...V3_PRESETS, ...BEAST_PRESETS].includes(p.slice(7)) && !p.startsWith('preset:biped:')) note(`${p} 不在文档列出的预设里，原样发出去`);
      if (presets.length > 1) note('文档没确认：一次套多个动作时，下载到的是一个含多段动作的文件还是别的形式');
      return { out: pos.at(-1), name: 'animate-' + id.slice(0, 8), head: { input: id, ...(presets.length > 1 ? { animations: presets } : { animation: presets[0] }) }, inputs: [], cost: [10 * presets.length, `每个动作 10 × ${presets.length} 个`] };
    },
  },
  retopo: {
    usage: 'retopo <task_id|模型文件> <输出目录>', desc: '重拓扑减面（v3.0 三角 35 / 四边 40，v2.0 30，v1.0 10 credits）', npos: [2, 2], api: '/mesh/decimate',
    opts: {
      model: ['s', 'v3.0 最新 / v2.0 智能重拓扑（接口默认）/ v1.0 基础减面', 'v3.0', ['v1.0', 'v2.0', 'v3.0']],
      face_limit: ['i', '目标面数。v3.0 / v2.0：三角 500～20000、四边 500～10000，不传为自适应；v1.0：必填，三角最多 200 万、四边最多 15 万'],
      quad: ['b', '输出四边面'],
      smart_uv: ['b', '重新展 UV（只有 v3.0 支持）'],
      bake: ['b', '把原模型的贴图烘到新网格上（接口默认开；v1.0 不支持）'],
      part_names: ['l', '只处理这些部件，逗号分隔（v1.0 不支持）'],
    },
    build(pos, b, g) {
      if (b.smart_uv && b.model !== 'v3.0') throw die(2, '--smart-uv 只能配 --model v3.0');
      if (b.model === 'v1.0' && (g.bake !== undefined || g.part_names)) throw die(2, 'v1.0 不支持 --bake 和 --part-names');
      const v1 = b.model === 'v1.0', min = v1 ? 1 : 500, max = v1 ? (b.quad ? 150000 : 2000000) : b.quad ? 10000 : 20000;
      if (v1 && b.face_limit === undefined) throw die(2, '--model v1.0 必须写 --face-limit（v2.0 / v3.0 才能不写）');
      if (b.face_limit !== undefined && (b.face_limit < min || b.face_limit > max)) throw die(2, `${b.model}${b.quad ? ' 四边面' : ' 三角面'}的 --face-limit 要在 ${min}～${max} 之间`);
      return one('retopo', pos, b.model === 'v3.0' ? [b.quad ? 40 : 35, `重拓扑 v3.0 ${b.quad ? '四边面 40' : '三角面 35'}`] : [b.model === 'v2.0' ? 30 : 10, `重拓扑 ${b.model}`]);
    },
  },
  convert: {
    usage: 'convert <task_id|模型文件> <输出目录> --format <格式>', desc: '转格式、定朝向、缩放（5 credits，动了高级参数 10）', npos: [2, 2], api: '/models/convert',
    opts: {
      format: ['s', '目标格式，必填（列表里没有 GLB，生成出来的本来就是 GLB）', undefined, ['GLTF', 'FBX', 'USDZ', 'OBJ', 'STL', '3MF']],
      quad: ['b', '转成四边面（会强制输出 FBX，不传面数时默认 1 万面）'],
      force_symmetry: ['b', '强制对称（只在 quad 时有效）'],
      face_limit: ['i', '面数上限，不传保持原样'],
      flatten_bottom: ['b', '把底部削平'],
      flatten_bottom_threshold: ['n', '削平的阈值（接口默认 0.01）'],
      texture_size: ['i', '底色贴图边长，像素（接口默认 4096）'],
      texture_format: ['s', '贴图格式（接口默认 JPEG）', undefined, ['JPEG', 'PNG', 'WEBP', 'BMP', 'DPX', 'HDR', 'OPEN_EXR', 'TARGA', 'TIFF']],
      bake: ['b', '把高级材质烘进基础贴图（接口默认开）'],
      pack_uv: ['b', '把所有 UV 打包进同一张'],
      export_vertex_colors: ['b', '导出顶点色（只有 OBJ、GLTF）'],
      pivot_to_center_bottom: ['b', '把原点移到底部正中'],
      scale_factor: ['n', '缩放倍数（接口默认 1）'],
      with_animation: ['b', '带上动作（接口默认开）'],
      animate_in_place: ['b', '原地动作'],
      part_names: ['l', '只导出这些部件，逗号分隔'],
      export_orientation: ['s', '导出朝向（接口默认 +x）', undefined, ORIENT],
      fbx_preset: ['s', 'FBX 预设（接口默认 blender）', undefined, ['blender', '3dsmax', 'mixamo', 'bake_scale']],
      texture_packaging: ['s', 'FBX 的贴图怎么给：embedded 嵌在 .fbx 里（接口默认）/ zip 另给贴图文件；只能配 --format FBX', undefined, ['embedded', 'zip']],
    },
    build(pos, b) {
      if (!b.format) throw die(2, 'convert 要写 --format GLTF|FBX|USDZ|OBJ|STL|3MF');
      if (b.texture_packaging && b.format !== 'FBX') throw die(2, '--texture-packaging 只能配 --format FBX，别的格式带上它接口会回 400');
      if (b.quad && b.format !== 'FBX') note(`文档说 quad 会强制输出 FBX，这里写的 --format ${b.format} 多半不作数`);
      if (b.export_vertex_colors && !['OBJ', 'GLTF'].includes(b.format)) throw die(2, '--export-vertex-colors 只有 OBJ、GLTF 支持');
      if (b.force_symmetry && !b.quad) note('force_symmetry 只在 quad 时有效');
      if (b.format === 'GLTF') note('文档没确认：format=GLTF 出来的是 .glb 还是 .gltf，下载时按网址或文件头认扩展名');
      if (b.export_orientation) note('文档没确认：export_orientation 的 +x 对应 glTF 的哪根轴');
      const base = { quad: false, flatten_bottom: false, flatten_bottom_threshold: 0.01, texture_size: 4096, texture_format: 'JPEG', pivot_to_center_bottom: false, scale_factor: 1 };
      const adv = [...Object.keys(base), 'face_limit'].filter((k) => b[k] !== undefined && b[k] !== base[k]);
      return one('convert', pos, adv.length ? [10, `转格式 10（动了高级参数 ${adv.join('、')}）`] : [5, '转格式 5']);
    },
  },
  segment: {
    usage: 'segment <task_id|模型文件> <输出目录>', desc: '按语义把模型切成部件（40 credits）', npos: [2, 2], api: '/mesh/segment',
    opts: {
      model: ['s', '分割模型版本（接口默认 v2.0-20260430）'],
      segmentation_granularity: ['s', '切多细（接口默认 balanced）', undefined, ['simple', 'balanced', 'detailed']],
      split_by_connectivity: ['b', '不相连的块各算一件（接口默认开）'],
      ref_image: ['s', '一张分割遮罩图（文件、网址或 file_token）；给了它，上面两项被忽略'],
    },
    build(pos, b) {
      note('文档没确认：部件在文件里怎么组织（只知道节点名形如 tripo_part_0），分割后贴图还在不在');
      const plan = one('segment', pos, [40, '语义分割 40']), ref = b.ref_image;
      if (ref) { delete b.ref_image; plan.inputs.push([ref, 'image', (body, t) => { body.ref_image = t; }]); }
      return plan;
    },
  },
};
const COMMON = {
  name: ['s', '输出文件名的前缀；image / multiview 默认取（正面）图的文件名'],
  timeout: ['i', '等结果最多等多少秒', 900],
  interval: ['n', '隔几秒查一次进度', 2],
  region: ['s', '哪个站：ov 国际站 / cn 中国站，钥匙和余额各管各的；也可用环境变量 TRIPO_REGION', undefined, ['ov', 'cn']],
  budget: ['n', '预计花费超过这么多 credits 就不发'],
  set: ['m', '直接往请求体里加字段，不做检查，可写多次：--set 字段=值（值按 JSON 解析）'],
  dry_run: ['b', '演练：只把要发的请求打印出来，不联网，也不读钥匙'],
  wait: ['b', '建完任务后等它出结果', true],
  download: ['b', '出结果后把产物下载下来', true],
  overwrite: ['b', '输出目录里已经有同名结果也照发'],
};
// 请求级错误码 → [退出码, 说明]。退出码照官方命令行的：2 参数 / 3 鉴权 / 4 余额 / 5 内容审核 / 6 任务失败或超时 / 7 网络 / 8 找不到 / 9 限流。
const CODES = {
  2: [3, '钥匙没带上，或者无效'], 1000: [1, '服务器未知错误'], 1001: [1, '服务器严重错误'], 1002: [3, '钥匙无效，或者钥匙不是这个站的（国际站 ov、中国站 cn 各管各的）'],
  1003: [2, '请求体格式不对'], 1004: [2, '有参数不合法'], 1007: [9, '请求太快，被限流'], 2000: [9, '同时在跑的任务超过上限'], 2001: [8, '找不到这个任务'],
  2002: [2, '不支持这种任务类型'], 2003: [2, '图片是空的'], 2004: [2, '图片格式不支持'], 2006: [2, '上游任务的文件过期了，或者上游任务的类型不对'],
  2008: [5, '被内容审核拒绝'], 2010: [4, '余额不够'], 2015: [2, '这个版本已经下线'], 2018: [2, '模型太复杂，没法重拓扑'], 4001: [8, '接口地址不存在'],
};

let DRY = false, BASE = HOSTS.ov, TIMEOUT = 900, INTERVAL = 2, KEY = '', step = 0;
const started = Date.now();
const die = (exit, message, kind) => Object.assign(new Error(message), { exit, kind });
const note = (message) => console.error('注意：' + message);
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const dash = (k) => k.replace(/_/g, '-');
const stem = (p) => path.basename(p.split('?')[0]).replace(/\.[^.]+$/, '');
const isUrl = (s) => /^https?:\/\//i.test(s);
const isFile = (p) => fs.existsSync(p) && fs.statSync(p).isFile();
const tag = (cmd, arg) => `${cmd}-${isUrl(arg) || isFile(arg) ? stem(arg) : arg.slice(0, 8)}`;
function taskId(s) { if (isUrl(s) || isFile(s) || !/^[\w-]{6,}$/.test(s)) throw die(2, `这里要的是 task_id，不是文件也不是网址：${s}`); return s; }

// 生成类参数之间的约束（照文档），不合的在本机就拦下，不拿去试接口。
function fixGen(b, g) {
  const lower = b.model.toLowerCase();
  b.model = MODELS[lower] ?? Object.values(MODELS).find((m) => m.toLowerCase() === lower) ?? b.model;
  const p2 = /^P2/i.test(b.model), p1 = /^P1/i.test(b.model);
  if (p1 || p2) {
    for (const k of ['smart_low_poly', 'generate_parts', 'geometry_quality']) if (g[k] !== undefined && g[k] !== false) throw die(2, `P 系列不支持 --${dash(k)}`);
    delete b.geometry_quality;
    if (g.compress) throw die(2, 'P 系列的文档里没有 compress 这个字段，没有发请求（硬要试就用 --set compress=geometry）');
    if (b.quad && !p2) throw die(2, 'P 系列里只有 P2 支持 --quad');
  }
  if (b.generate_parts) {
    for (const k of ['texture', 'pbr', 'quad', 'smart_low_poly']) if (g[k]) throw die(2, `--generate-parts 不能和 --${dash(k)} 一起用`);
    b.texture = false;
    note('分件模式不能带贴图，已自动设 texture=false、pbr=false。文档没确认：分件在文件里怎么组织（只知道节点名形如 tripo_part_0）');
  }
  if (b.texture === false) {
    if (g.pbr) throw die(2, '--pbr 会强制生成贴图，不能和 --no-texture 一起用');
    b.pbr = false;
    for (const k of ['texture_quality', 'orientation', 'texture_alignment']) if (g[k] === undefined) delete b[k];   // 只跟贴图有关的默认值不发
  }
  const h = /^v3\.[01]-/.test(b.model);   // H 系列的上限：四边面 15 万；三角面精细几何 200 万，标准几何 v3.1 是 150 万、v3.0 是 100 万
  const range = p2 ? [48, b.quad ? 25000 : 50000] : p1 ? [50, 20000] : b.smart_low_poly ? [500, b.quad ? 10000 : 20000]
    : h ? [1, b.quad ? 150000 : b.geometry_quality === 'detailed' ? 2000000 : b.model.startsWith('v3.1') ? 1500000 : 1000000] : null;
  if (range && b.face_limit !== undefined && (b.face_limit < range[0] || b.face_limit > range[1])) throw die(2, `这个配置下 --face-limit 要在 ${range[0]}～${range[1]} 之间`);
  if (h && !b.smart_low_poly && b.face_limit < 20000) note('文档建议 H 系列的 face_limit 别低于 20000；要低模用 --smart-low-poly 或 P 系列');
  if (b.texture !== false && b.texture_version === 'v3.5-20260815' && g.delight === undefined) note('明写了 texture_version=v3.5-20260815 又没写 --delight / --no-delight：这种写法接口默认去光照（delight=true）');
  if (!Object.values(MODELS).includes(b.model)) note(`模型版本 ${b.model} 不在文档列的四个里（v2.5-20250123 从 2026-12-01 起下线），原样发出去`);
  if (b.quad) note(`quad：${b.face_limit === undefined && h ? '没写 --face-limit，接口默认 1 万面。' : ''}文档说强制输出 FBX，model_url 是不是直接给 .fbx 没确认，下载时按网址或文件头认扩展名`);
  if (b.export_orientation) note('文档没确认：export_orientation 的 +x 对应 glTF 的哪根轴；文档还说后面要再处理（贴图、绑骨、转格式）的模型别设它');
  if (b.auto_size) note('文档没确认：auto_size 的实际效果');
}
// 图生模型、多视图生模型的价格（定价页）：按贴图档次的基础价 + 加项。
function genCost(b) {
  const tq = b.texture === false ? 0 : ({ detailed: 2, extreme: 3 }[b.texture_quality] ?? 1);
  const tier = ['无贴图', 'standard/fast 贴图', 'detailed 贴图', 'extreme 贴图'][tq];
  if (/^P2/i.test(b.model)) return [100 + 10 * tq, `P2 ${tier} ${100 + 10 * tq}（quad 加不加价文档没写）`];
  if (/^P1/i.test(b.model)) return [40 + 10 * tq, `P1 ${tier} ${40 + 10 * tq}${tq > 1 ? '（这一档定价页没单列，是照更新日志里「P2 的贴图加价同 P1」反推的）' : ''}`];
  if (!/^v3\./.test(b.model)) return null;
  const parts = [[20 + 10 * tq, 'H 系列 ' + tier]];
  if (b.geometry_quality === 'detailed') parts.push([20, '精细几何']);
  if (b.quad) parts.push([5, '四边面']);
  if (b.smart_low_poly) parts.push([10, '低模']);
  if (b.generate_parts) parts.push([20, '分件']);
  return [parts.reduce((s, p) => s + p[0], 0), parts.map(([n, w]) => `${w} ${n}`).join(' + ')];
}

function parseArgs(argv, opts) {
  const all = { ...opts, ...COMMON }, pos = [], given = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { pos.push(argv[i]); continue; }
    let [flag, val] = argv[i].slice(2).split(/=(.*)/s, 2);
    let key = flag.replace(/-/g, '_'), off = false;
    if (!all[key] && key.startsWith('no_') && all[key.slice(3)]?.[0] === 'b') { key = key.slice(3); off = true; }
    if (!all[key]) throw die(2, `不认识的选项 --${flag}（加 --help 看这个子命令的全部选项）`);
    const [type, , , choices] = all[key];
    if (type === 'b') {
      if (val !== undefined && val !== 'true' && val !== 'false') throw die(2, `--${flag} 是开关，只能写 --${flag}、--no-${flag} 或 --${flag}=true|false`);
      given[key] = off ? false : val !== 'false'; continue;
    }
    val ??= argv[++i];
    if (val === undefined) throw die(2, `--${flag} 后面要跟一个值`);
    if (choices) { const hit = choices.find((c) => c.toLowerCase() === val.toLowerCase()); if (!hit) throw die(2, `--${flag} 只能是 ${choices.join(' / ')}，不能是 ${val}`); val = hit; }
    if (type === 'i' && !/^-?\d+$/.test(val) || type === 'n' && !Number.isFinite(+val)) throw die(2, `--${flag} 要的是${type === 'i' ? '整数' : '数'}，不是 ${val}`);
    if (type === 'm') (given[key] ??= []).push(val);
    else given[key] = type === 'i' || type === 'n' ? +val : type === 'l' ? val.split(',').map((s) => s.trim()).filter(Boolean) : val;
  }
  return { pos, given };
}

function loadKey() {
  if (KEY) return KEY;
  let k = (process.env.TRIPO_API_KEY ?? '').trim();
  if (!k) try { const raw = fs.readFileSync(KEY_FILE); k = raw.toString(raw[0] === 0xff && raw[1] === 0xfe ? 'utf16le' : 'utf8').trim(); } catch { /* 没有这个文件，下面统一报 */ }   // PowerShell 的 > 存出来是 UTF-16
  if (!k) throw die(3, `没找到 Tripo 的钥匙。两种给法任选一种：\n  1. 设环境变量 TRIPO_API_KEY\n  2. 把钥匙（tsk_ 开头，单独一行）存成 ${KEY_FILE}\n钥匙在 ${BASE === HOSTS.cn ? 'https://developers.tripo3d.com/zh/keys' : 'https://developers.tripo3d.ai/zh/keys（中国站是 developers.tripo3d.com，要加 --region cn）'} 创建，只显示一次。想先看看会发什么请求，加 --dry-run。`);
  if (!/^[\x21-\x7e]+$/.test(k)) throw die(3, '钥匙里有空格、换行或别的怪字符（也可能是文件编码不对），应该是单独一行英文数字、中间没有空白');
  if (!k.startsWith('tsk_')) note('钥匙不是 tsk_ 开头，和文档写的格式不一样，照样试');
  return (KEY = k);
}
const redact = (s) => (KEY ? String(s).split(KEY).join('tsk_***') : String(s));

function curl(args, input) {
  try { return { out: execFileSync('curl', ['-sS', '--connect-timeout', '20', ...args], { maxBuffer: 1 << 28, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] }) }; }
  catch (e) { if (e.code === 'ENOENT') throw die(1, '找不到 curl'); return { err: (e.stderr?.toString() || e.message).trim().slice(0, 300) }; }
}

// 发一个接口请求，返回响应里的 data。safe=true 表示重发也不会多花钱（查询、上传）：网络错误和 5xx 退避重试，最多发 5 次。
// 建任务的请求不自动重发（响应丢了任务也可能已经建成）；4xx 一律不重试。演练时只打印、不联网。
function request(method, route, { body, file, safe = method === 'GET' } = {}) {
  const url = BASE + route, text = body && JSON.stringify(body, null, 2);
  const form = file && `file=@"${file.replace(/(["\\])/g, '\\$1')}";filename=${path.basename(file).replace(/[^\w.-]/g, '_')}`;   // 路径加引号（防 , ;），报给服务器的文件名只留英文数字
  if (DRY) {
    console.log(`\n[${++step}] ${method} ${url}\n    Authorization: Bearer tsk_***（钥匙不打印）`);
    if (file) console.log(`    Content-Type: multipart/form-data\n    ${form}（${fs.statSync(file).size} 字节）`);
    if (text) console.log('    Content-Type: application/json\n' + text);
    return { file_token: `<第 ${step} 步返回的 file_token>`, task_id: `<第 ${step} 步返回的 task_id>` };
  }
  const key = loadKey(), req = path.join(os.tmpdir(), `tripo-${process.pid}-${Date.now()}.json`);   // 临时文件里只有请求体，没有钥匙
  for (let i = 0; ; i++) {
    let r;
    try {
      const args = ['-m', file ? '900' : '120', '-X', method, url, '-H', '@-', '-w', '\n%{http_code} %header{retry-after}'];   // -H @-：鉴权头从标准输入读
      if (text) { fs.writeFileSync(req, text); args.push('-H', 'Content-Type: application/json', '--data-binary', '@' + req); }
      if (file) args.push('-F', form);
      r = curl(args, `Authorization: Bearer ${key}\n`);
    } finally { fs.rmSync(req, { force: true }); }
    const m = r.err ? null : /^([\s\S]*)\n(\d{3}) ?(.*)$/.exec(r.out.toString('utf8'));
    const http = m ? +m[2] : 0;
    if (!m || http >= 500) {
      const what = m ? `服务器出错 HTTP ${http}：${m[1].slice(0, 300)}` : `网络错误：${r.err ?? '没收到完整的响应'}`;
      if (safe && i < 4) { console.error(redact(`${what}\n${2 ** i} 秒后重试（第 ${i + 1} 次）`)); sleep(1000 * 2 ** i); continue; }
      throw die(7, what + (safe ? '' : '\n没有自动重发：这个请求可能已经把任务建成了。先跑 balance 看冻结的额度有没有涨，再决定要不要重发。'), 'net');
    }
    let j;
    try { j = JSON.parse(m[1]); } catch { throw die(1, `HTTP ${http}，返回的不是 JSON：${m[1].slice(0, 300)}`); }
    if (http >= 400 || j.code !== 0) {
      const [exit, zh] = CODES[j.code] ?? [1, '文档的错误码表里没有这个'];
      throw die(exit, `接口拒绝了：HTTP ${http}，code=${j.code}（${zh}）\n原文：${j.message ?? ''}${j.suggestion ? '；建议：' + j.suggestion : ''}${j.request_id ? '；request_id=' + j.request_id : ''}\n${/^\d+$/.test(m[3]) ? `服务器说 ${m[3]} 秒后再试（Retry-After）。` : ''}4xx 不自动重试。`);
    }
    return j.data;
  }
}

// 本机文件 → 先检查，返回一个「调用时才上传」的函数；网址、task_id、file_token 原样用。这样所有输入都查过了才开始联网。
const UP = { image: [['.png', '.jpg', '.jpeg'], 20], model: [['.glb', '.gltf', '.fbx', '.obj', '.stl'], 150], rigmodel: [['.glb', '.fbx', '.obj', '.stl'], 150] };
function input(arg, kind) {
  if (isUrl(arg)) return () => arg;
  if (!isFile(arg)) {
    if (/[\\/]/.test(arg) || /\.[a-z0-9]{2,5}$/i.test(arg)) throw die(2, `找不到文件：${arg}`);
    return () => arg;
  }
  const [exts, mb] = UP[kind], file = path.resolve(arg).replace(/\\/g, '/'), size = fs.statSync(file).size;
  if (!exts.includes(path.extname(file).toLowerCase())) throw die(2, `${arg}：这里能上传的只有 ${exts.join(' ')}${kind === 'image' ? '（webp 先转成 png，或者直接给图的网址）' : ''}`);
  if (!size || size > mb << 20) throw die(2, `${arg}：文件是空的，或者超过 ${mb} MB`);
  return () => {
    const token = request('POST', '/files', { file, safe: true })?.file_token;
    if (!token) throw die(1, `上传 ${arg} 的返回里没有 file_token`);
    return token;
  };
}

// 查任务直到出结果。进度只占一行；网络一时不通接着等，4xx 直接停。返回最后一次查到的任务（成功、失败都返回）。
function wait(id) {
  if (DRY) { request('GET', '/tasks/' + id); console.log(`    每 ${INTERVAL} 秒查一次，到 success / failed / cancelled 为止，最多等 ${TIMEOUT} 秒`); return null; }
  const t0 = Date.now(), tty = process.stdout.isTTY;
  for (let shown = ''; ;) {
    let t = null;
    try { t = request('GET', '/tasks/' + id); } catch (e) {
      if (e.exit === 9) e.message += `\n任务本身没有取消，还在跑。过一会儿用这条命令接着取：tripo.mjs download ${id} <输出目录>`;
      if (e.kind !== 'net') throw e;
    }
    const secs = Math.round((Date.now() - t0) / 1000), line = t ? `任务 ${t.status} ${t.progress ?? 0}%` : '这一次没查到（网络），接着等';
    if (tty) process.stdout.write(`\r${line}，已等 ${secs} 秒      `); else if (line !== shown) console.log(`${line}，已等 ${secs} 秒`);
    shown = line;
    if (['success', 'failed', 'cancelled', 'banned', 'expired'].includes(t?.status)) { if (tty) process.stdout.write('\n'); return t; }
    if (secs >= TIMEOUT) throw die(6, `${tty ? '\n' : ''}等了 ${secs} 秒还没出结果，任务没有取消。之后用这条命令接着取：tripo.mjs download ${id} <输出目录>`);
    sleep(INTERVAL * 1000);
  }
}

// output 里所有的网址，连嵌套的一起：[[字段名去掉 _url, 网址], …]
const urlsOf = (o, pre = '') => Object.entries(o ?? {}).flatMap(([k, v]) => (typeof v === 'string' && isUrl(v) ? [[pre + k.replace(/_url$/, ''), v]] : v && typeof v === 'object' ? urlsOf(v, pre + k + '.') : []));
function sniff(file) {
  const h = Buffer.alloc(96), fd = fs.openSync(file, 'r');
  fs.readSync(fd, h, 0, 96, 0); fs.closeSync(fd);
  const s = h.toString('latin1'), zip = () => (/\.usd[acz]?/i.test(s) ? '.usdz' : /Content_Types|_rels\/|3D\//.test(s) ? '.3mf' : '.zip');   // zip 的第一个条目名从第 30 字节起
  return s.startsWith('glTF') ? '.glb' : s.startsWith('\x89PNG') ? '.png' : s.startsWith('\xff\xd8') ? '.jpg' : s.startsWith('Kaydara FBX') ? '.fbx' : s.startsWith('PK') ? zip()
    : s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP' ? '.webp' : s.trimStart().startsWith('{') ? '.gltf' : '.bin';
}
// 下载一个产物（签名网址，不带钥匙）。扩展名先看网址，网址里没有就看文件头。
function fetchFile(url, base) {
  for (let i = 0; ; i++) {
    const r = curl(['-m', '900', '-L', '-o', base + '.part', '-w', '%{http_code}', url]), http = r.err ? 0 : +r.out.toString();
    if (http >= 200 && http < 300) break;
    fs.rmSync(base + '.part', { force: true });
    if (http >= 400 && http < 500) throw die(http === 404 ? 8 : 1, `下载被拒绝（HTTP ${http}）。签名网址大约 5 分钟过期，重跑 download <task_id> <输出目录> 会拿到新网址。`);
    if (i >= 4) throw die(7, `下载失败：${r.err ?? 'HTTP ' + http}`);
    console.error(`下载没成（${r.err ?? 'HTTP ' + http}），${2 ** i} 秒后重试`); sleep(1000 * 2 ** i);
  }
  const ext = path.extname(new URL(url).pathname).toLowerCase(), dest = base + (/^\.[a-z0-9]{2,5}$/.test(ext) ? ext : sniff(base + '.part'));
  fs.rmSync(dest, { force: true }); fs.renameSync(base + '.part', dest);
  return dest;
}
// 任务原样存成 <名字>.task.json，成功的话把每个产物下载成 <名字>.<字段名>.<扩展名>，最后打印一行汇总。
function finish(t, out, name, get) {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, name + '.task.json'), JSON.stringify(t, null, 2));
  if (t.status !== 'success') throw die(6, `任务没成（${t.status}）：error_code=${t.error_code ?? '没给'}，${t.error_message ?? '没给原因'}。失败不收费。任务原样存在 ${out}/${name}.task.json`);
  if (t.files_expired) note('这个任务的产物已经过期（只留 7 天），下不到了');
  const files = get ? urlsOf(t.output).map(([k, u]) => fetchFile(u, path.join(out, `${name}.${k.replace(/[^\w.-]/g, '_')}`)).replace(/\\/g, '/')) : [];
  const rest = Object.fromEntries(Object.entries(t.output ?? {}).filter(([k, v]) => !urlsOf({ [k]: v }).length));
  console.log(JSON.stringify({ task_id: t.task_id, type: t.type, credits_consumed: t.credits_consumed ?? null, seconds: Math.round((Date.now() - started) / 1000), files, output: rest }));
}

// 要建任务的子命令共用的流程：拼请求体 → 报价 → 上传输入 → 建任务 → 等 → 下载。
function runTask(cmd, c, pos, given) {
  const b = {};
  for (const [k, [, , dflt]] of Object.entries(c.opts ?? {})) { const v = given[k] ?? dflt; if (v !== undefined) b[k] = v; }
  const plan = c.build(pos, b, given), out = path.resolve(plan.out).replace(/\\/g, '/'), name = given.name ?? plan.name;
  const thunks = plan.inputs.map(([arg, kind, put]) => [input(arg, kind), put]);
  const extra = {};
  for (const s of given.set ?? []) {
    const [k, v] = s.split(/=(.*)/s, 2);
    if (!k || v === undefined) throw die(2, `--set 要写成 字段=值：${s}`);
    try { extra[k] = JSON.parse(v); } catch { extra[k] = v; }
  }
  if (given.set) note(`--set 加的字段不做检查，原样发出去：${Object.keys(extra).join('、')}（下面的报价没算它们）`);
  const cost = plan.cost;
  console.log(cost ? `预计花费：${cost[0]} credits（约 $${(cost[0] / 100).toFixed(2)}）= ${cost[1]}。${cost[0] ? '失败或取消不收费。' : ''}` : '预计花费：文档里查不到这个配置的价格。');
  if (given.budget !== undefined && (!cost || cost[0] > given.budget)) throw die(2, `超过 --budget ${given.budget}（或者价格不明），没有发请求`);
  if (!given.overwrite && fs.existsSync(path.join(out, name + '.request.json'))) throw die(2, `${out} 里已经有 ${name} 的结果了。换个 --name，或者加 --overwrite。没有发请求。`);
  if (DRY) console.log('演练：下面是会依次发出的请求，一个都不会真发。');
  const body = { ...plan.head, ...b };
  for (const [get, put] of thunks) put(body, get());
  Object.assign(body, extra);
  const { task_id } = request('POST', c.api, { body }) ?? {};
  if (!task_id) throw die(1, '建任务的返回里没有 task_id。任务可能已经建成：先跑 balance 看冻结的额度，别急着重发。');
  if (!DRY) {
    fs.mkdirSync(out, { recursive: true });   // 任务编号先落盘：后面断了也能用 download 接着取
    fs.writeFileSync(path.join(out, name + '.request.json'), JSON.stringify({ time: new Date().toISOString(), command: cmd, url: BASE + c.api, body, task_id }, null, 2));
    console.log(`任务已建：${task_id}（请求存在 ${out}/${name}.request.json）`);
  }
  if (given.wait === false) return;
  const t = wait(task_id);
  if (!DRY) return finish(t, out, name, given.download !== false);
  if (given.download !== false) console.log(`\n[${++step}] GET <任务 output 里的每个网址>（签名网址，不带钥匙；output 里没有网址就没有这一步）\n    存成 ${out}/${name}.<字段名>.<扩展名>，比如 model_url → ${name}.model.glb`);
  console.log(`\n任务返回的内容会原样存成 ${out}/${name}.task.json，请求存成 ${name}.request.json`);
}

function help(only) {
  const line = ([k, [type, desc, dflt, choices]]) => {
    const flag = `--${dash(k)}` + (type === 'b' ? '' : choices ? ` <${choices.join('|')}>` : type === 'i' || type === 'n' ? ' <数>' : ' <值>');
    return `    ${flag}\n        ${desc}${dflt === undefined ? '' : dflt === true ? `（默认开，--no-${dash(k)} 关）` : `（默认 ${dflt}）`}`;
  };
  const L = ['Tripo 3D 接口（v3）命令行。用法：node tools/gen3d/tripo.mjs <子命令> [参数…] [--选项…]', '', '子命令：'];
  for (const c of Object.values(CMDS)) L.push(`  ${c.usage}\n      ${c.desc}`);
  L.push('', `钥匙：环境变量 TRIPO_API_KEY，或文件 ${KEY_FILE}（tsk_ 开头的一行）。脚本不打印钥匙，也不把它写进任何文件。`,
    '价格：1 credit = 0.01 美元，建任务前会先报价；失败或取消不收费。图生模型（H 系列）：无贴图 20 / standard 30 / detailed 40 / extreme 50，',
    '      精细几何 +20、四边面 +5、低模 +10、分件 +20。P1 40～70，P2 100～130。',
    '重试：只有查询、上传、下载在网络错误或 5xx 时退避重试；建任务的请求和所有 4xx（含 429 限流、并发满）都不自动重发。',
    '输出：<输出目录>/<名字>.request.json（发的请求和 task_id）、<名字>.task.json（任务原样）、<名字>.<字段名>.<扩展名>（每个产物）。',
    '动作名可以省掉 preset: 前缀。v3.0 骨架的人形动作：' + V3_PRESETS.join(' ') + '；v1.0 骨架的要写 biped:idle 这种。',
    '注意：所有字段都照官方文档抄的，还没有真调过；头一回用先加 --dry-run 看请求。', '', '通用选项：', ...Object.entries(COMMON).map(line));
  for (const [n, c] of Object.entries(CMDS)) if (c.opts && (!only || only === n) && !(n === 'multiview' && !only)) L.push('', `${n === 'image' && !only ? 'image / multiview 的选项（multiview 没有 --enable-image-autofix）' : n + ' 的选项'}：`, ...Object.entries(c.opts).map(line));
  console.log(L.join('\n'));
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2), c = CMDS[cmd];
  if (!cmd || ['help', '--help', '-h'].includes(cmd)) return help();
  if (!c) throw die(2, `没有 ${cmd} 这个子命令。--help 看全部。`);
  if (rest.includes('--help') || rest.includes('-h')) return help(cmd);
  const { pos, given } = parseArgs(rest, c.opts ?? {});
  if (pos.length < c.npos[0] || pos.length > c.npos[1]) throw die(2, `参数个数不对。用法：tripo.mjs ${c.usage}\n  ${c.desc}`);
  const region = given.region ?? process.env.TRIPO_REGION ?? 'ov';
  if (!HOSTS[region]) throw die(2, `TRIPO_REGION 只能是 ov 或 cn，不能是 ${region}`);
  BASE = HOSTS[region];
  const local = process.env.TRIPO_BASE;   // 只给本机的假服务器自测用；别的地址一律不认，免得钥匙被发到别处
  if (local) { if (!/^http:\/\/127\.0\.0\.1:\d+\/v3$/.test(local)) throw die(2, 'TRIPO_BASE 只能是 http://127.0.0.1:<端口>/v3（本机自测用）'); BASE = local; }
  DRY =!!given.dry_run; TIMEOUT = given.timeout ?? TIMEOUT; INTERVAL = Math.max(1, given.interval ?? INTERVAL);
  if (c.api) return runTask(cmd, c, pos, given);
  if (DRY) console.log('演练：下面是会依次发出的请求，一个都不会真发。');
  if (cmd === 'balance') {
    const d = request('GET', '/account/balance');
    if (!DRY) console.log(`可用 ${d.balance} credits（$${d.balance_amount ?? (d.balance / 100).toFixed(2)}），进行中的任务冻结 ${d.frozen} credits\n${JSON.stringify(d)}`);
  } else if (cmd === 'upload') {
    const kind = UP.image[0].includes(path.extname(pos[0]).toLowerCase()) ? 'image' : 'model';
    if (!isFile(pos[0])) throw die(2, `找不到文件：${pos[0]}`);
    console.log(JSON.stringify({ file: pos[0], file_token: input(pos[0], kind)() }));
  } else if (cmd === 'status') {
    const t = request('GET', '/tasks/' + taskId(pos[0]));
    if (!DRY) console.log(JSON.stringify(t, null, 2));
  } else if (cmd === 'download') {
    const id = taskId(pos[0]), out = path.resolve(pos[1]).replace(/\\/g, '/'), t = wait(id);
    if (!DRY) return finish(t, out, given.name ?? `${t.type ?? 'task'}-${id.slice(0, 8)}`, true);
    console.log(`\n[${++step}] GET <任务 output 里的每个网址>（签名网址，不带钥匙）\n    存成 ${out}/${given.name ?? '<任务类型>-' + id.slice(0, 8)}.<字段名>.<扩展名>，任务原样存成同名的 .task.json`);
  }
}

try { main(); } catch (e) {
  if (e.exit === undefined) throw e;
  console.error(redact(e.message));
  process.exit(e.exit);
}
