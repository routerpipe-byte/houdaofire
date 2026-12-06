# -*- coding: utf-8 -*-
"""
刀专用：fit_weapon.py 出完中间文件以后，把它改成游戏里刀的样子。

为什么要有它（fit_weapon.py 做不了的三件事）：
  1. 坐标不一样。fit_weapon.py 出的是「枪」的坐标（刀尖像枪口一样朝 -Z、刀背朝上）；游戏里的刀
     （src/render/knifeModel.ts、knifeMotion.ts）是刀尖朝 +Y、刀面在 XY 平面里、刀刃朝 -X、握柄中心在原点。
     这里把顶点和法线直接转过去（枪的 [右, 上, 后] → 刀的 [上, -后, -右]），节点自身不带旋转。
  2. 节点不一样。刀要的是和现有 classic-knife.glb 同一套空节点：muzzle（刀尖）、grip-center、guard、blade-base、pommel，
     外加游戏按名字找的 magazine / bolt / pump / eject（刀用不上，放在原点）。
  3. 材质要分段调。fit_weapon.py 的 material 只会按原图的金属度把贴图分成「金属 / 其它」两类；生成服务把刀身标成了
     非金属（金属度 0.05 上下），和橡胶握柄落在同一类里，没法单独把刀身调成钢。这里按位置分段
     （规格里 knifeFinish.regions，沿刀长方向的一段一段），只改那一段的面在贴图上占的像素。
另外可选：thinBlade 把刀身单独压薄（生成的刀身有 16 毫米厚）。这是不等比的改动，成品默认不用，只用来出对比用的另一版。

用法（tools/py-assets 里的 Python，要 numpy 和 pillow；不用 Blender）：
  python tools/weapons/knife_finish.py <fit_weapon.py 出的.glb> <规格.json> <输出.glb> [--tex <目录>] [--thin]
  --tex   三张成品贴图另存一份到哪儿（不写就不存）
  --thin  按规格里的 knifeFinish.thinBlade 把刀身压薄（不写这个参数就不压）
中间文件的颜色图要是无损的（规格里 colorQuality 写 100），这里统一压一次有损，免得压两遍。
规格里 knifeFinish 每一项的意思见 specs/knife.json 的 _说明。最后打印一行 KNIFE_FINISH_SUMMARY 开头的 JSON。
"""
import io, json, os, struct, sys
import numpy as np
from PIL import Image

sys.stdout.reconfigure(encoding='utf-8')
args = sys.argv[1:]
files = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] != '--tex')]
if len(files) < 3: print(__doc__); sys.exit(2)
SRC, SPEC_PATH, OUT = files[:3]
TEX = args[args.index('--tex') + 1] if '--tex' in args else None
SPEC = json.load(open(SPEC_PATH, encoding='utf-8')); FIN = SPEC['knifeFinish']
NOTES = []
def fail(message): print('KNIFE_FINISH 失败：' + message); sys.exit(1)

# ---------------------------------------------------------------- 读 GLB
TYPES = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}; WIDTHS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}
class Glb:
    def __init__(self, path):
        data = open(path, 'rb').read(); n = struct.unpack_from('<I', data, 12)[0]
        self.doc = json.loads(data[20:20 + n]); self.binary = data[28 + n:]
    def accessor(self, index):
        a = self.doc['accessors'][index]; view = self.doc['bufferViews'][a['bufferView']]
        kind = np.dtype(TYPES[a['componentType']]); width = WIDTHS[a['type']]
        start = view.get('byteOffset', 0) + a.get('byteOffset', 0); stride = view.get('byteStride', 0) or kind.itemsize * width
        raw = np.frombuffer(self.binary, np.uint8, stride * (a['count'] - 1) + kind.itemsize * width, start)
        rows = np.lib.stride_tricks.as_strided(raw, (a['count'], kind.itemsize * width), (stride, 1))
        out = np.ascontiguousarray(rows).view(kind).reshape(a['count'], width).astype(np.float64)
        if a.get('normalized'): out /= np.iinfo(kind).max
        return out
    def view_bytes(self, index):
        view = self.doc['bufferViews'][index]; return self.binary[view.get('byteOffset', 0):view.get('byteOffset', 0) + view['byteLength']]

source = Glb(SRC); doc = source.doc
solid = [n for n in doc['nodes'] if 'mesh' in n]
if len(solid) != 1 or len(doc['meshes'][solid[0]['mesh']]['primitives']) != 1: fail('中间文件里应该只有一个网格、一个批次（刀没有活动件，规格里不要写 parts）')
if any(k in solid[0] for k in ('translation', 'rotation', 'scale', 'matrix')): fail('中间文件的网格节点带了变换')
prim = doc['meshes'][solid[0]['mesh']]['primitives'][0]
P = source.accessor(prim['attributes']['POSITION'])                  # 枪的坐标 [右, 上, 后]
N = source.accessor(prim['attributes']['NORMAL'])
UV = source.accessor(prim['attributes']['TEXCOORD_0'])
TRI = source.accessor(prim['indices']).astype(np.int64).reshape(-1, 3)
material = doc['materials'][prim['material']]
def image_of(texture_info):
    texture = doc['textures'][texture_info['index']]
    return doc['images'][texture.get('extensions', {}).get('EXT_texture_webp', {}).get('source', texture.get('source'))]
SLOTS = {'baseColor': material['pbrMetallicRoughness']['baseColorTexture'], 'orm': material['pbrMetallicRoughness']['metallicRoughnessTexture'], 'normal': material['normalTexture']}
PIX = {kind: np.asarray(Image.open(io.BytesIO(source.view_bytes(image_of(info)['bufferView']))).convert('RGB')).astype(np.float32) / 255 for kind, info in SLOTS.items()}
if len({px.shape[:2] for px in PIX.values()}) != 1 or PIX['orm'].shape[0] != PIX['orm'].shape[1]: fail('三张贴图要一样大、是正方形（规格里 textureSize 三项写一样的数）')
SIZE = PIX['orm'].shape[0]

# ---------------------------------------------------------------- 1. 转到刀的坐标（可选：先把刀身压薄）
THIN = FIN.get('thinBlade') if '--thin' in args else None
if THIN:                                               # 在枪的坐标里压：厚度是「右」那根轴，刀的 y 是枪的「后」取负
    t = np.clip((-THIN['from'] - P[:, 2]) / THIN.get('ramp', .004), 0, 1); t = t * t * (3 - 2 * t)   # 从护手前面一点开始，几毫米内过渡到压薄的厚度，护手本身不动
    factor = 1 + (THIN['factor'] - 1) * t
    P[:, 0] *= factor; N[:, 0] /= factor; N /= np.linalg.norm(N, axis=1, keepdims=True)
    NOTES.append('刀身压薄到原来的 %s（不等比，只用于对比版）' % THIN['factor'])
turn = lambda v: np.stack([v[:, 1], -v[:, 2], -v[:, 0]], axis=1)       # 枪 [右, 上, 后] → 刀 [上, -后, -右]（是纯旋转，面的朝向不变）
P, N = turn(P), turn(N)
tip = P[P[:, 1].argmax()]

# ---------------------------------------------------------------- 2. 按位置分段调材质
def remap(v, rule):                                    # 和 fit_weapon.py 的写法一样：先乘 scale 再加 bias，最后夹在 min~max 之间
    if not rule: return v
    return np.clip(v * rule.get('scale', 1) + rule.get('bias', 0), rule.get('min', 0), rule.get('max', 1))
def raster(triangles, grow):
    """这些面在贴图上盖住了哪些像素（像素中心离面不超过 grow 个像素的都算）。贴图坐标的原点在左上角。"""
    mask = np.zeros((SIZE, SIZE), bool)
    for t in UV[triangles] * SIZE:
        x0, y0 = np.maximum(np.floor(t.min(0) - grow).astype(int), 0); x1, y1 = np.minimum(np.ceil(t.max(0) + grow).astype(int), SIZE)
        if x1 <= x0 or y1 <= y0: continue
        area = (t[1, 0] - t[0, 0]) * (t[2, 1] - t[0, 1]) - (t[1, 1] - t[0, 1]) * (t[2, 0] - t[0, 0])
        if abs(area) < 1e-9: continue
        xs, ys = np.meshgrid(np.arange(x0, x1) + .5, np.arange(y0, y1) + .5)
        inside = np.ones(xs.shape, bool)
        for a, b in ((0, 1), (1, 2), (2, 0)):
            edge = t[b] - t[a]; length = np.hypot(*edge) or 1
            inside &= (edge[0] * (ys - t[a, 1]) - edge[1] * (xs - t[a, 0])) / length * (1 if area > 0 else -1) >= -grow
        mask[y0:y1, x0:x1] |= inside
    return mask
centre = P[TRI].mean(1)[:, 1]                           # 每个面在刀长方向上的位置
REGIONS = []
for region in FIN.get('regions', []):
    low, high = [(-1e9 if v is None else v) if i == 0 else (1e9 if v is None else v) for i, v in enumerate(region['range'])]
    mine = (centre >= low) & (centre < high)
    if not mine.any(): fail('regions 里的「%s」这一段（%s）里没有面' % (region['name'], region['range']))
    mask = raster(TRI[mine], 2.5) & ~raster(TRI[~mine], .75) | raster(TRI[mine], .75) & ~raster(TRI[~mine], 0)   # 自己的面往外多涂两个像素（缩小贴图时不渗色），但不涂到别的段的面上
    orm, colour = PIX['orm'], PIX['baseColor']; before = orm[mask][:, 1:].mean(0), float(colour[mask].mean())
    orm[..., 1][mask] = remap(orm[..., 1][mask], region.get('roughness')); orm[..., 2][mask] = remap(orm[..., 2][mask], region.get('metalness'))
    c = colour[mask]
    if region.get('saturation') is not None: grey = c.mean(1, keepdims=True); c = grey + (c - grey) * region['saturation']
    c = np.clip(c * region.get('colorGain', 1), 0, 1)
    if region.get('colorMax') is not None:              # 压高光：超过这个数的部分只留四分之一（生成的贴图把刃口的反光画死在颜色里了）
        top = region['colorMax']; c = np.where(c > top, top + (c - top) * .25, c)
    colour[mask] = c
    REGIONS.append({'name': region['name'], 'triangles': int(mine.sum()), 'texels': round(float(mask.mean()), 4), 'colour': [round(before[1], 3), round(float(c.mean()), 3)],
                    'roughness': [round(float(before[0][0]), 3), round(float(orm[mask][:, 1].mean()), 3)], 'metalness': [round(float(before[0][1]), 3), round(float(orm[mask][:, 2].mean()), 3)]})

# ---------------------------------------------------------------- 3. 量几个位置，建节点
def sprinkle(corners, count, seed):
    """在这些三角形上按面积均匀撒点。"""
    a, b, c = corners[:, 0], corners[:, 1], corners[:, 2]; area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    rng = np.random.default_rng(seed); pick = rng.choice(len(corners), count, p=area / area.sum())
    u, v = np.sqrt(rng.random(count))[:, None], rng.random(count)[:, None]
    return a[pick] * (1 - u) + b[pick] * (u * (1 - v)) + c[pick] * (u * v)
S = np.vstack([sprinkle(P[TRI], 1500000, 1), P])   # 表面上撒的点加全部顶点（减面以后顶点很稀，只看顶点量不准截面）
def box(mask):
    q = S[mask]
    return {'min': [round(float(v), 5) for v in q.min(0)], 'max': [round(float(v), 5) for v in q.max(0)], 'dimensions': [round(float(v), 5) for v in np.ptp(q, axis=0)]}
at = FIN['stations']                                    # 沿刀长方向（y）的几个分界：柄尾金属帽的前沿、护手后表面、护手前表面（刀身根部）
y = S[:, 1]
section = lambda where: box(np.abs(y - where) < .001)   # 那一处 2 毫米厚的一片的外框
measurements = {
    'blade': box(y > at['bladeBase'] + .0005), 'guard': box((y > at['guardBack']) & (y < at['bladeBase'])),
    'handle': box(y < at['guardBack'] - .0005), 'pommelCap': box(y < at['pommelCap']),
    'gripCenterSection': section(0), 'gripRearSection': section(at['pommelCap'] + .004), 'gripFrontSection': section(at['guardBack'] - .008),
    'bladeMidSection': section((at['bladeBase'] + float(tip[1])) / 2),
}
r5 = lambda v: [round(float(k), 5) for k in v]
landmarks = {
    'gripCenter': [0, 0, 0], 'tip': r5(tip), 'pommelEnd': [0, round(float(P[:, 1].min()), 5), 0], 'gripStart': [0, at['pommelCap'], 0], 'gripEnd': [0, at['guardBack'], 0],
    'guardCenter': [0, round((at['guardBack'] + at['bladeBase']) / 2, 5), 0], 'bladeBase': [0, at['bladeBase'], 0],
}
extras = {
    'assetKind': 'knife', 'assetSource': 'own-knife-glb', 'assetRevision': FIN.get('revision', 'own-knife'),
    'coordinateSystem': 'metres; +Y blade tip; XY blade plane; grip centre at origin; cutting edge -X; spine +X',
    'tools': 'fit_weapon.py + knife_finish.py', 'lengthMeters': SPEC['lengthMeters'], 'landmarks': landmarks, 'measurements': measurements,
}
empty = lambda name, where=None: {'name': name, **({'translation': r5(where)} if where is not None and any(abs(v) > 0 for v in where) else {})}
nodes = [{'name': 'own-knife', 'extras': extras, 'children': list(range(1, 11))}, {'name': 'body', 'mesh': 0},
         empty('muzzle', tip), empty('grip-center'), empty('guard', landmarks['guardCenter']), empty('blade-base', landmarks['bladeBase']), empty('pommel', landmarks['pommelEnd']),
         empty('magazine'), empty('bolt'), empty('pump'), empty('eject')]

# ---------------------------------------------------------------- 4. 贴图转 webp，写 GLB
def webp(kind):
    image = Image.fromarray(np.clip(np.rint(PIX[kind] * 255), 0, 255).astype(np.uint8), 'RGB'); out = io.BytesIO()
    if kind == 'orm' and FIN.get('ormSize', SIZE) < SIZE: image = image.resize((FIN['ormSize'], FIN['ormSize']), Image.BOX)   # 金属粗糙图可以比另外两张小一号
    if kind == 'baseColor': image.save(out, 'WEBP', quality=FIN.get('colorQuality', 90), method=6)       # 颜色图有损
    else: image.save(out, 'WEBP', lossless=True, quality=100, method=6)                                    # 法线、金属粗糙图无损
    return out.getvalue()
ORDER = ['normal', 'baseColor', 'orm']
encoded = {kind: webp(kind) for kind in ORDER}
if TEX:
    os.makedirs(TEX, exist_ok=True)
    for kind in ORDER: open(os.path.join(TEX, 'knife-%s.webp' % kind), 'wb').write(encoded[kind])
index_type = (np.uint16, 5123) if len(P) <= 65535 else (np.uint32, 5125)
chunks, views = [], []
def add(raw, target=None):
    offset = sum(len(c) for c in chunks); chunks.append(raw + b'\0' * ((-len(raw)) % 4))
    views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(raw), **({'target': target} if target else {})}); return len(views) - 1
P32, N32, UV32 = P.astype(np.float32), N.astype(np.float32), UV.astype(np.float32)
accessors = [
    {'bufferView': add(P32.tobytes(), 34962), 'componentType': 5126, 'count': len(P32), 'type': 'VEC3', 'min': [float(v) for v in P32.min(0)], 'max': [float(v) for v in P32.max(0)]},
    {'bufferView': add(N32.tobytes(), 34962), 'componentType': 5126, 'count': len(N32), 'type': 'VEC3'},
    {'bufferView': add(UV32.tobytes(), 34962), 'componentType': 5126, 'count': len(UV32), 'type': 'VEC2'},
    {'bufferView': add(TRI.astype(index_type[0]).tobytes(), 34963), 'componentType': index_type[1], 'count': TRI.size, 'type': 'SCALAR'},
]
images = [{'bufferView': add(encoded[kind]), 'mimeType': 'image/webp', 'name': 'knife-' + kind} for kind in ORDER]
out_doc = {
    'asset': {'version': '2.0', 'generator': 'houdao tools/weapons: fit_weapon.py + knife_finish.py'},
    'extensionsUsed': ['EXT_texture_webp'], 'extensionsRequired': ['EXT_texture_webp'],
    'scene': 0, 'scenes': [{'name': 'Scene', 'nodes': [0]}], 'nodes': nodes,
    'meshes': [{'name': 'knife', 'primitives': [{'attributes': {'POSITION': 0, 'NORMAL': 1, 'TEXCOORD_0': 2}, 'indices': 3, 'material': 0}]}],
    'materials': [{'name': 'weapon-knife', 'doubleSided': False, 'normalTexture': {'index': 0}, 'pbrMetallicRoughness': {'baseColorTexture': {'index': 1}, 'metallicRoughnessTexture': {'index': 2}}}],
    'textures': [{'sampler': 0, 'extensions': {'EXT_texture_webp': {'source': i}}} for i in range(3)],
    'images': images, 'samplers': [{'magFilter': 9729, 'minFilter': 9987}],
    'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': sum(len(c) for c in chunks)}],
}
if material.get('normalTexture', {}).get('scale') is not None: out_doc['materials'][0]['normalTexture']['scale'] = material['normalTexture']['scale']
blob = b''.join(chunks)
text = json.dumps(out_doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * ((-len(text)) % 4)
os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)))
    f.write(struct.pack('<I4s', len(text), b'JSON')); f.write(text); f.write(struct.pack('<I4s', len(blob), b'BIN\0')); f.write(blob)

print('KNIFE_FINISH_SUMMARY ' + json.dumps({
    'out': OUT, 'bytes': os.path.getsize(OUT), 'triangles': len(TRI), 'vertices': len(P),
    'bounds': {'min': r5(P.min(0)), 'max': r5(P.max(0))}, 'landmarks': landmarks, 'measurements': measurements, 'regions': REGIONS,
    'textures': {kind: {'size': list(Image.open(io.BytesIO(encoded[kind])).size), 'bytes': len(encoded[kind])} for kind in ORDER},
    'notes': NOTES, 'coords': '刀的坐标 [x 刀背方向, y 刀尖方向, z 厚度]，米',
}, ensure_ascii=False))
