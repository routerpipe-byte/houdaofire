# -*- coding: utf-8 -*-
"""
整理好的枪（fit_weapon.py 和各把枪自己的收尾脚本的产物）的最后一遍，三件事，都由规格里的 tone 一项说了算：
  1. 调贴图：压掉金属上的疙瘩、棱边上一圈发白的磨损线、颗粒噪点，按零件分区改颜色和质感。
  2. 局部收细（tone.slim）：生成的模型有的地方比真枪粗一圈（霰弹枪的枪托），手握不住，把这一段沿一个方向压窄。
  3. 补零件（tone.add）：往某个节点里加圆柱（狙击枪的栓体：原模型里没有，拉栓时得有东西从机匣里出来）。
  另有两样可选的（2026-12-01 晚修 P2 三把枪时加的，规格里不写就和原来一字节不差）：tone.stretch 局部拉长一段直管（狙击枪的枪管）；分区里的 checker 画防滑纹（手枪握把）。
  修复第 2 轮又加了两样，同样是不写就不起作用：tone.add 里的 lens 把补的圆片画成镜片（狙击镜）；tone.scale 最后整把等比缩放（手枪）。另外 stretch 做完会把 extras 里的全长改成实际的。
不用 Blender，用 tools/py-assets 里的 Python（要 pillow、numpy）。

用法：
  python tools/weapons/tone_glb.py <整理好的.glb> <规格.json> <输出.glb> [--stats]
  规格里的 tone 一项说怎么调（每一项的意思见 specs/README.md「最后一遍调贴图」）；没有 tone 就原样拷过去。
  --stats 只打印三张贴图现在的数（粗糙度、金属度、亮度的分布），不写文件。

输入要用没调过的那一份（work/weapons/pretone/<代号>.glb），不要拿调过的再调一遍：颜色图是有损压缩，多压一遍多糊一点。
"""
import json, struct, sys, io
import numpy as np
from PIL import Image

sys.stdout.reconfigure(encoding='utf-8')
ARGS = [a for a in sys.argv[1:] if not a.startswith('--')]
if len(ARGS) < 3:
    print('用法：python tone_glb.py <整理好的.glb> <规格.json> <输出.glb> [--stats]'); sys.exit(2)
SRC, SPEC_PATH, OUT = ARGS[:3]
SPEC = json.load(open(SPEC_PATH, encoding='utf-8'))
TONE = SPEC.get('tone', {})

# ---------------------------------------------------------------- 读 GLB
raw = open(SRC, 'rb').read()
length = struct.unpack_from('<I', raw, 12)[0]
DOC = json.loads(raw[20:20 + length].decode('utf-8'))
BIN = bytearray(raw[20 + length + 8:])
def view_bytes(index):
    v = DOC['bufferViews'][index]; start = v.get('byteOffset', 0)
    return bytes(BIN[start:start + v['byteLength']])
def floats(index):
    """一个存小数的 accessor，直接指着缓冲区（改它就是改文件里的数）。只认 Blender 导出的那种：一个 accessor 独占一段、不交错。"""
    a = DOC['accessors'][index]; v = DOC['bufferViews'][a['bufferView']]
    if a['componentType'] != 5126 or v.get('byteStride') or a.get('byteOffset', 0): raise SystemExit('失败：网格数据不是预期的排法（要一个 accessor 独占一段小数）')
    width = {'VEC2': 2, 'VEC3': 3}[a['type']]
    return np.ndarray((a['count'], width), np.float32, BIN, v.get('byteOffset', 0))
def nodes_named(names):
    names = names if isinstance(names, list) else [names]
    found = [n for n in DOC['nodes'] if 'mesh' in n and n.get('name') in names]
    if len(found) != len(names): raise SystemExit(f'失败：文件里没有这些节点：{names}')
    return found
def accessor(index):
    a = DOC['accessors'][index]; v = DOC['bufferViews'][a['bufferView']]
    kind = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[a['componentType']]
    width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    start = v.get('byteOffset', 0) + a.get('byteOffset', 0); stride = v.get('byteStride') or np.dtype(kind).itemsize * width
    data = np.ndarray((a['count'], width), kind, BIN, start, (stride, np.dtype(kind).itemsize)).astype(np.float64)
    if a.get('normalized'): data /= np.iinfo(kind).max
    return data

material = DOC['materials'][0]
pbr = material.get('pbrMetallicRoughness', {})
def image_of(texture_info):
    if not texture_info: return None
    texture = DOC['textures'][texture_info['index']]
    return texture.get('extensions', {}).get('EXT_texture_webp', {}).get('source', texture.get('source'))
SLOTS = {'baseColor': image_of(pbr.get('baseColorTexture')), 'normal': image_of(material.get('normalTexture')), 'orm': image_of(pbr.get('metallicRoughnessTexture'))}
PIX = {}                                           # 类别 → 高×宽×通道 的小数（0~1），第 0 行是图的最上面一行（和 glTF 的贴图坐标一致）
for kind, index in SLOTS.items():
    if index is None: continue
    image = Image.open(io.BytesIO(view_bytes(DOC['images'][index]['bufferView'])))
    PIX[kind] = np.asarray(image.convert('RGB'), np.float32) / 255
LUMA = np.array([.2126, .7152, .0722], np.float32)
METAL0 = PIX['orm'][:, :, 2].copy() if 'orm' in PIX else None    # 调之前的金属度：regions 里的 metal 按它圈（调过以后钢和木头就分不出来了）

if '--stats' in sys.argv:
    q = lambda a: [round(float(v), 3) for v in np.percentile(a, [5, 25, 50, 75, 95])]
    if 'orm' in PIX: print('粗糙度 5/25/50/75/95%', q(PIX['orm'][:, :, 1]), ' 金属度', q(PIX['orm'][:, :, 2]))
    if 'baseColor' in PIX: print('颜色图亮度', q(PIX['baseColor'] @ LUMA))
    if 'normal' in PIX: print('法线图左右、上下起伏（绝对值）', q(np.abs(PIX['normal'][:, :, :2] * 2 - 1)))
    sys.exit(0)

# ---------------------------------------------------------------- 贴图上每个像素画的是枪的哪儿
GRID = 1024
NODE_NAMES, POSITION, NODE = [], np.zeros((GRID, GRID, 3), np.float32), np.full((GRID, GRID), -1, np.int16)
def rasterize():
    """把每个三角面画到贴图坐标里，记下每个像素对应的位置（游戏坐标：右、上、后，米）和它属于哪个节点。"""
    for node in DOC['nodes']:
        if 'mesh' not in node: continue
        NODE_NAMES.append(node.get('name', '')); tag = len(NODE_NAMES) - 1
        for primitive in DOC['meshes'][node['mesh']]['primitives']:
            co = accessor(primitive['attributes']['POSITION']); uv = accessor(primitive['attributes']['TEXCOORD_0']) * GRID
            index = accessor(primitive['indices']).astype(np.int64).reshape(-1, 3)
            for a, b, c in index:
                p = uv[[a, b, c]]; x0, y0 = np.floor(p.min(axis=0)).astype(int) - 1; x1, y1 = np.ceil(p.max(axis=0)).astype(int) + 1
                x0, y0, x1, y1 = max(x0, 0), max(y0, 0), min(x1, GRID), min(y1, GRID)
                if x1 <= x0 or y1 <= y0: continue
                e1, e2 = p[1] - p[0], p[2] - p[0]; det = e1[0] * e2[1] - e1[1] * e2[0]
                if abs(det) < 1e-9:
                    POSITION[y0:y1, x0:x1] = co[a]; NODE[y0:y1, x0:x1] = np.where(NODE[y0:y1, x0:x1] < 0, tag, NODE[y0:y1, x0:x1]); continue
                xs, ys = np.meshgrid(np.arange(x0, x1) + .5 - p[0][0], np.arange(y0, y1) + .5 - p[0][1])
                v = (xs * e2[1] - ys * e2[0]) / det; w = (ys * e1[0] - xs * e1[1]) / det; u = 1 - v - w
                hit = (u >= -.6) & (v >= -.6) & (w >= -.6)          # 边上放宽半个多像素，贴图岛的边不漏
                if not hit.any(): continue
                u, v, w = np.clip(u, 0, 1)[hit], np.clip(v, 0, 1)[hit], np.clip(w, 0, 1)[hit]; total = (u + v + w)[:, None]
                POSITION[y0:y1, x0:x1][hit] = (u[:, None] * co[a] + v[:, None] * co[b] + w[:, None] * co[c]) / total
                NODE[y0:y1, x0:x1][hit] = tag
    known = NODE >= 0
    for _ in range(8):                             # 贴图岛外面那几圈补边也算进去（缩小的贴图会取到那儿）
        for shift in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            near = np.roll(known, shift, (0, 1)) & ~known
            POSITION[near] = np.roll(POSITION, shift, (0, 1))[near]; NODE[near] = np.roll(NODE, shift, (0, 1))[near]; known |= near

def blur(a, radius):
    """模糊（a 是 高×宽 或 高×宽×3 的小数）：方框模糊做三遍，接近高斯模糊。"""
    r = max(1, int(round(radius))); a = a.astype(np.float32)
    for _ in range(3):
        for axis in (0, 1):
            pad = [(r + 1, r) if k == axis else (0, 0) for k in range(a.ndim)]
            total = np.cumsum(np.pad(a, pad, mode='edge'), axis=axis, dtype=np.float64)
            count = a.shape[axis]
            a = ((np.take(total, np.arange(2 * r + 1, 2 * r + 1 + count), axis=axis) - np.take(total, np.arange(count), axis=axis)) / (2 * r + 1)).astype(np.float32)
    return a
def sized(mask, shape):
    """1024 格的遮罩缩放到某张贴图的大小。"""
    if mask.shape == tuple(shape): return mask
    return np.asarray(Image.fromarray(mask.astype(np.float32), 'F').resize((shape[1], shape[0]), Image.BILINEAR), np.float32)
def remap(v, rule):                                # {"scale", "bias", "min", "max", "set"}：先乘再加，夹在 min~max 之间；写了 set 就直接是这个数
    if 'set' in rule: return np.full_like(v, rule['set'])
    return np.clip(v * rule.get('scale', 1) + rule.get('bias', 0), rule.get('min', 0), rule.get('max', 1))
def region_mask(region):
    """这一块管贴图上的哪些像素（0~1）。node 是节点名，box 是游戏坐标里的范围 [[右从,到],[上从,到],[后从,到]]，哪头写 null 哪头敞开。"""
    mask = NODE >= 0
    if region.get('node'):
        names = region['node'] if isinstance(region['node'], list) else [region['node']]
        mask &= np.isin(NODE, [i for i, n in enumerate(NODE_NAMES) if n in names])
    if region.get('metal') and METAL0 is not None:      # metal：[从, 到]，按调之前的金属度圈（哪头写 null 哪头敞开）。木托步枪的钢件 0.86、木头 0.1，一刀就分开
        low, high = region['metal']; metal = sized(METAL0, (GRID, GRID))
        if low is not None: mask &= metal >= low
        if high is not None: mask &= metal <= high
    for axis, span in enumerate(region.get('box') or []):
        if not span: continue
        if span[0] is not None: mask &= POSITION[:, :, axis] >= span[0]
        if span[1] is not None: mask &= POSITION[:, :, axis] <= span[1]
    return np.clip(blur(mask.astype(np.float32), region.get('feather', 1.5)), 0, 1)

def tone(rule, mask):
    """按一组规则改三张贴图，mask（1024 格，0~1）圈出改哪儿。"""
    if 'baseColor' in PIX:
        px = PIX['baseColor']; m = sized(mask, px.shape[:2])[:, :, None]; rgb = px.copy(); scale = px.shape[0] / 1024
        if rule.get('calm'):                       # 压颗粒噪点：往模糊后的颜色靠
            rgb = rgb + (blur(rgb, rule.get('calmRadius', 3) * scale) - rgb) * rule['calm']
        if rule.get('edgeWear'):                   # 压棱边上发白的磨损线：比周围亮出来的那一截打折
            wear = rule['edgeWear']; lum = rgb @ LUMA; around = blur(lum, wear.get('radius', 6) * scale)
            over = np.clip(lum - around - wear.get('above', .02), 0, None)
            rgb = rgb * ((lum - over * wear.get('amount', .5)) / np.maximum(lum, 1e-4))[:, :, None]
        if rule.get('flatten'):                    # 压大块的深浅斑：每个像素除以它周围一大圈的平均亮度（只算圈里的），细划痕留着
            flat = rule['flatten']; lum = rgb @ LUMA; weight = sized(mask, lum.shape); r = flat.get('radius', 20) * scale
            around = blur(lum * weight, r) / np.maximum(blur(weight, r), 1e-3); mean = float((lum * weight).sum() / max(weight.sum(), 1e-6))
            rgb = rgb * (np.clip(mean / np.maximum(around, 1e-3), .4, 2.5) ** flat.get('amount', .6))[:, :, None]
        if rule.get('tint'):                       # 整块换成一个颜色，明暗变化留 tintDetail 成（0 是纯色）
            lum = rgb @ LUMA; weight = sized(mask, lum.shape); mean = float((lum * weight).sum() / max(weight.sum(), 1e-6))
            detail = np.clip(lum / max(mean, 1e-4), .35, 2.2) ** rule.get('tintDetail', .5)
            target = np.array(rule['tint'], np.float32) * detail[:, :, None]
            rgb = rgb + (target - rgb) * rule.get('tintMix', 1)
        if rule.get('checker'):                    # 防滑纹：按表面在枪上的位置画两组斜着交叉的细沟（手枪第二版修复第 1 轮加的）。只压暗颜色，不动法线
            ck = rule['checker']; p, q = ck.get('axes', [1, 2]); pitch = ck.get('pitch', .003); width = ck.get('width', .28)
            a = (POSITION[:, :, p] + POSITION[:, :, q]) / pitch; b = (POSITION[:, :, p] - POSITION[:, :, q]) / pitch
            groove = np.maximum(np.abs(a - np.round(a)) < width / 2, np.abs(b - np.round(b)) < width / 2).astype(np.float32)
            rgb = rgb * (1 - ck.get('depth', .4) * sized(blur(groove, ck.get('soft', 1)), rgb.shape[:2]))[:, :, None]
        grey = (rgb @ LUMA)[:, :, None]
        rgb = np.clip((grey + (rgb - grey) * rule.get('saturation', 1)) * rule.get('colorGain', 1), 0, rule.get('colorMax', 1))
        PIX['baseColor'] = px + (rgb - px) * m
    if 'orm' in PIX:
        px = PIX['orm']; m = sized(mask, px.shape[:2]); rough, metal = px[:, :, 1], px[:, :, 2]
        if rule.get('calm'): rough = rough + (blur(rough, rule.get('calmRadius', 3) * px.shape[0] / 1024) - rough) * rule['calm']
        new_rough = remap(rough, rule.get('roughness', {})); new_metal = remap(metal, rule.get('metalness', {}))
        px[:, :, 1] = px[:, :, 1] + (new_rough - px[:, :, 1]) * m; px[:, :, 2] = px[:, :, 2] + (new_metal - px[:, :, 2]) * m
    if 'normal' in PIX and rule.get('normalStrength', 1) != 1:
        px = PIX['normal']; m = sized(mask, px.shape[:2]); n = px * 2 - 1
        n[:, :, :2] *= (1 + (rule['normalStrength'] - 1) * m)[:, :, None]
        n[:, :, 2] = np.sqrt(np.clip(1 - (n[:, :, :2] ** 2).sum(axis=2), .01, 1))
        PIX['normal'] = n / np.linalg.norm(n, axis=2, keepdims=True) * .5 + .5

REPORT = {'id': SPEC.get('id'), 'regions': []}
VIEW_DATA = {}                                     # 整段换掉的缓冲区：bufferView 编号 → 新的字节

# ---------------------------------------------------------------- 局部收细
def smooth(t):
    t = np.clip(t, 0, 1); return t * t * (3 - 2 * t)
for rule in TONE.get('slim', []):
    # 沿 along 这个方向（0 右、1 上、2 后）从 from 到 to 逐渐压窄到 factor 倍；写了 until、end 的话，从 until 到 end 再逐渐放回原样。
    # 压的是 axis 这个方向，以 center 为中线。法线跟着改。
    axis, along, factor = rule.get('axis', 0), rule['along'], rule['factor']; moved = 0
    for node in nodes_named(rule['node']):
        for primitive in DOC['meshes'][node['mesh']]['primitives']:
            co = floats(primitive['attributes']['POSITION']); normal = floats(primitive['attributes']['NORMAL']) if 'NORMAL' in primitive['attributes'] else None
            weight = smooth((co[:, along] - rule['from']) / (rule['to'] - rule['from']))
            if 'until' in rule: weight *= 1 - smooth((co[:, along] - rule['until']) / (rule['end'] - rule['until']))
            scale = 1 + (factor - 1) * weight
            co[:, axis] = rule.get('center', 0) + (co[:, axis] - rule.get('center', 0)) * scale
            if normal is not None:
                normal[:, axis] /= scale; normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
            a = DOC['accessors'][primitive['attributes']['POSITION']]; a['min'], a['max'] = co.min(axis=0).tolist(), co.max(axis=0).tolist(); moved += int((weight > 0).sum())
    REPORT.setdefault('slim', []).append({'node': rule['node'], 'points': moved})

# ---------------------------------------------------------------- 局部拉长（狙击枪第二版修复第 1 轮加的，不写就什么都不做）
for rule in TONE.get('stretch', []):
    # 沿 along 这个方向（0 右、1 上、2 后），from 到 to 之间的那一段均匀拉长（或缩短）by 米：from 那头不动，to 那头和它外面的东西整个挪 by。
    # 只动 node 里列的节点；empties 里列的空节点（枪口）在 to 外面的话跟着挪。只该用在一根直管上（枪管）：直管拉长看不出变形。
    along, start, end, by = rule['along'], rule['from'], rule['to'], rule['by']; moved = 0
    for node in nodes_named(rule['node']):
        for primitive in DOC['meshes'][node['mesh']]['primitives']:
            co = floats(primitive['attributes']['POSITION']); normal = floats(primitive['attributes']['NORMAL']) if 'NORMAL' in primitive['attributes'] else None
            t = np.clip((co[:, along] - start) / (end - start), 0, 1); inside_span = (t > 0) & (t < 1)
            co[:, along] += by * t
            if normal is not None:                     # 拉长的那一段里，法线沿这个方向的分量按比例变小
                normal[inside_span, along] /= 1 + by / (end - start); normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
            a = DOC['accessors'][primitive['attributes']['POSITION']]; a['min'], a['max'] = co.min(axis=0).tolist(), co.max(axis=0).tolist(); moved += int((t > 0).sum())
    for node in DOC['nodes']:
        if 'mesh' not in node and node.get('name') in rule.get('empties', []):
            at = list(node.get('translation', [0, 0, 0])); at[along] += by * float(np.clip((at[along] - start) / (end - start), 0, 1)); node['translation'] = at
    REPORT.setdefault('stretch', []).append({'node': rule['node'], 'points': moved})

if TONE.get('stretch') and any(rule['along'] == 2 for rule in TONE['stretch']):
    # 拉长以后把 extras 里记的全长改成实际的（原来的数是摆正缩放时的，挪到 fitLengthMeters），省得看文件的人被旧数误导
    spans = [DOC['accessors'][p['attributes']['POSITION']] for n in DOC['nodes'] if 'mesh' in n for p in DOC['meshes'][n['mesh']]['primitives']]
    actual = round(max(a['max'][2] for a in spans) - min(a['min'][2] for a in spans), 4)
    for node in DOC['nodes']:
        fit = node.get('extras', {}).get('weaponFit')
        if fit and 'lengthMeters' in fit: fit.setdefault('fitLengthMeters', fit['lengthMeters']); fit['lengthMeters'] = actual
    REPORT['lengthMeters'] = actual

PAINTED = []                                       # paint 涂过的空地：(行, 列, 边长)，按 1024 格算
def paint_swatch(paint):
    """在贴图上找一块没有面用到（离贴图岛 8 格以外）、别的 paint 也没占的方形空地（按 1024 格算，边长从 10 格试到 3 格），三张图都涂上，返回它正中的贴图坐标。"""
    free = (NODE < 0).astype(np.int32)
    for row, col, n in PAINTED: free[row:row + n, col:col + n] = 0
    total = np.pad(free, ((1, 0), (1, 0))).cumsum(axis=0).cumsum(axis=1)
    for size in (10, 8, 6, 4, 3):
        full = total[size:, size:] - total[:-size, size:] - total[size:, :-size] + total[:-size, :-size] == size * size
        if full.any(): break
    else: raise SystemExit('失败：贴图上找不到一块空地给 paint 用')
    row, col = np.unravel_index(np.argmax(full), full.shape); PAINTED.append((int(row), int(col), size))
    for kind, value in (('baseColor', paint['color']), ('orm', [1, paint.get('roughness', .5), paint.get('metalness', 0)]), ('normal', [.5, .5, 1])):
        if kind in PIX: k = PIX[kind].shape[0] // GRID; PIX[kind][row * k:(row + size) * k, col * k:(col + size) * k] = np.array(value, np.float32)
    return [(col + size / 2) / GRID, (row + size / 2) / GRID]
def add_cylinders():
    """tone.add：往节点里加圆柱。from、to 是两头的圆心（游戏坐标），radius 半径，sides 多少条边；
    颜色取 colorAt 那个点（node 节点表面上离 point 最近的地方）在贴图上的那个像素，整根一个颜色。
    可选（狙击枪第二版加的）：写 "box": [[右从,到],[上从,到],[后从,到]] 代替 from/to/radius，补的是一个长方块；
    写 "paint": {"color": [r,g,b], "metalness": 数, "roughness": 数} 代替 colorAt：在贴图上找一小块没有面用到的空地涂成这个颜色，补的东西都指到那儿
    （弹匣顶上的子弹是黄铜色，枪上别处没有这个颜色可借）。"""
    for rule in TONE.get('add', []):
        node = nodes_named(rule['node'])[0]; primitive = DOC['meshes'][node['mesh']]['primitives'][0]
        if set(primitive['attributes']) - {'POSITION', 'NORMAL', 'TEXCOORD_0'}: raise SystemExit('失败：要加东西的节点带着别的顶点数据，没法照样补')
        if rule.get('paint'): uv = paint_swatch(rule['paint'])
        else:
            at = rule['colorAt']; tags = [i for i, n in enumerate(NODE_NAMES) if n == at.get('node', rule['node'])]
            gap = np.where(np.isin(NODE, tags), ((POSITION - np.array(at['point'], np.float32)) ** 2).sum(axis=2), np.inf)
            row, col = np.unravel_index(np.argmin(gap), gap.shape); uv = [(col + .5) / GRID, (row + .5) / GRID]
        if rule.get('lens') and rule.get('paint') and 'baseColor' in PIX:
            # 镜片（修复第 2 轮加的）：那块空地不涂纯色，画成中间亮、边上一圈暗、左上一道斜着的高光；圆片上的点按自己在圆片上的位置指到这块图上
            row, col, size = PAINTED[-1]; k = PIX['baseColor'].shape[0] // GRID; n = size * k; lens = rule['lens']
            v, u = np.meshgrid((np.arange(n) + .5 - n / 2) / (.42 * n), (np.arange(n) + .5 - n / 2) / (.42 * n), indexing='ij')
            rim = smooth((np.hypot(u, v) - lens.get('rimFrom', .5)) / (1 - lens.get('rimFrom', .5)))[:, :, None]
            glint = np.exp(-((u + v + lens.get('glintAt', .55)) / lens.get('glintWidth', .38)) ** 2)[:, :, None] * (1 - rim) * lens.get('glintAmount', .6)
            colour = np.array(rule['paint']['color'], np.float32) * (1 - lens.get('rim', .6) * rim)
            PIX['baseColor'][row * k:(row + size) * k, col * k:(col + size) * k] = colour + (np.array(lens.get('glint', [.6, .66, .8]), np.float32) - colour) * glint
        if rule.get('box'):                        # 长方块：六个面各四个点，法线朝外
            (x0, x1), (y0, y1), (z0, z1) = rule['box']; co, normal, faces = [], [], []
            for axis in range(3):
                for side in (0, 1):
                    span = [(x0, x1), (y0, y1), (z0, z1)]; fixed = span[axis][side]; p, q = [k for k in range(3) if k != axis]; out = [0, 0, 0]; out[axis] = 1 if side else -1
                    quad = []
                    for i, j in ((0, 0), (1, 0), (1, 1), (0, 1)):
                        c = [0, 0, 0]; c[axis] = fixed; c[p] = span[p][i]; c[q] = span[q][j]; quad.append(c)
                    if np.dot(np.cross(np.subtract(quad[1], quad[0]), np.subtract(quad[2], quad[0])), out) < 0: quad.reverse()
                    base_quad = len(co); co += quad; normal += [out] * 4; faces += [[base_quad, base_quad + 1, base_quad + 2], [base_quad, base_quad + 2, base_quad + 3]]
            co, normal = np.array(co, np.float64), np.array(normal, np.float64)
        else:
            a, b = np.array(rule['from'], np.float64), np.array(rule['to'], np.float64); d = (b - a) / np.linalg.norm(b - a); n = rule.get('sides', 16); r = rule['radius']
            u = np.cross(d, [0, 1, 0] if abs(d[1]) < .9 else [1, 0, 0]); u /= np.linalg.norm(u); v = np.cross(d, u)
            ring = np.array([np.cos(t) * u + np.sin(t) * v for t in np.arange(n) * 2 * np.pi / n])
            co = np.concatenate([a + ring * r, b + ring * r, a + ring * r, b + ring * r]); normal = np.concatenate([ring, ring, np.tile(-d, (n, 1)), np.tile(d, (n, 1))])
            faces = []
            for k in range(n):
                j = (k + 1) % n; faces += [[k, j, n + j], [k, n + j, n + k]]
                if 0 < k < n - 1: faces += [[2 * n, 2 * n + k + 1, 2 * n + k], [3 * n, 3 * n + k, 3 * n + k + 1]]
        def grow(index, extra):
            acc = DOC['accessors'][index]; view = DOC['bufferViews'][acc['bufferView']]
            kind = {5123: np.uint16, 5125: np.uint32, 5126: np.float32}[acc['componentType']]
            old = np.frombuffer(VIEW_DATA.get(acc['bufferView'], view_bytes(acc['bufferView'])), kind)
            new = np.concatenate([old, np.asarray(extra).astype(kind).ravel()]); VIEW_DATA[acc['bufferView']] = new.tobytes(); acc['count'] += len(extra)
            return new
        base = DOC['accessors'][primitive['attributes']['POSITION']]['count']
        if base + len(co) > 65535 and DOC['accessors'][primitive['indices']]['componentType'] == 5123: raise SystemExit('失败：加完以后点数超过 65535，这个节点的索引放不下')
        uvs = np.tile(uv, (len(co), 1))
        if rule.get('lens') and rule.get('paint') and not rule.get('box'):      # 圆片上每个点在镜片图上的位置：右对右、上对上
            spread = np.tile(ring[:, :2], (4, 1)) * (.42 * PAINTED[-1][2] / GRID); uvs = uvs + spread * np.array([1, -1])
        all_co = grow(primitive['attributes']['POSITION'], co).reshape(-1, 3); grow(primitive['attributes']['NORMAL'], normal); grow(primitive['attributes']['TEXCOORD_0'], uvs)
        index = DOC['accessors'][primitive['indices']]
        kind = {5123: np.uint16, 5125: np.uint32}[index['componentType']]
        old = np.frombuffer(VIEW_DATA.get(index['bufferView'], view_bytes(index['bufferView'])), kind)
        VIEW_DATA[index['bufferView']] = np.concatenate([old, (np.array(faces) + base).astype(kind).ravel()]).tobytes(); index['count'] += len(faces) * 3
        acc = DOC['accessors'][primitive['attributes']['POSITION']]; acc['min'], acc['max'] = all_co.min(axis=0).tolist(), all_co.max(axis=0).tolist()
        REPORT.setdefault('add', []).append({'node': rule['node'], 'triangles': len(faces), 'colorUv': [round(c, 4) for c in uv]})

RETEXTURE = bool(set(TONE) - {'slim', 'add', 'stretch', 'scale'}) or any(rule.get('paint') for rule in TONE.get('add', []))      # 只收细、只补零件的话贴图一个字节不动（颜色图是有损压缩，能不重压就不重压）；补的东西要涂颜色（paint）时除外
if TONE.get('add') and not RETEXTURE:
    rasterize(); add_cylinders()
if RETEXTURE:
    # 封口那块暗色（fit_weapon.py 涂的：法线是平的、粗糙度 0.95、不是金属）先找出来，后面单独上色，别的规则不碰它
    cap = None
    if 'orm' in PIX and 'normal' in PIX and 'baseColor' in PIX:
        flat = np.abs(PIX['normal'] - np.array([.5, .5, 1], np.float32)).max(axis=2) < .012
        dull = (np.abs(PIX['orm'][:, :, 1] - .95) < .012) & (PIX['orm'][:, :, 2] < .004) & (PIX['orm'][:, :, 0] > .99)
        cap = sized(flat.astype(np.float32), (GRID, GRID)) * sized(dull.astype(np.float32), (GRID, GRID)) > .99
    rasterize()
    add_cylinders()
    everything = (NODE >= 0).astype(np.float32)
    keep = {k: v.copy() for k, v in PIX.items()} if cap is not None and cap.any() else None
    tone(TONE, everything)
    for region in TONE.get('regions', []):
        mask = region_mask(region); tone(region, mask)
        REPORT['regions'].append({'name': region.get('name'), 'texels': int((mask > .5).sum())})
        if not (mask > .5).any(): print(f'提醒：tone.regions 里「{region.get("name")}」没有圈到任何表面，检查 node 和 box')
    if keep:
        for kind, px in PIX.items():
            m = sized(cap.astype(np.float32), px.shape[:2])[:, :, None] > .5
            PIX[kind] = np.where(m, keep[kind], px)
        if TONE.get('capColor'):
            m = sized(cap.astype(np.float32), PIX['baseColor'].shape[:2])[:, :, None] > .5
            PIX['baseColor'] = np.where(m, np.array(TONE['capColor'], np.float32), PIX['baseColor'])
        REPORT['capTexels'] = int(cap.sum())
    levels = SPEC.get('ormLevels', 64)
    if 'orm' in PIX and levels < 256: PIX['orm'][:, :, 1:3] = np.round(PIX['orm'][:, :, 1:3] * (levels - 1)) / (levels - 1)

# ---------------------------------------------------------------- 写回去
def encode(kind):
    image = Image.fromarray(np.clip(np.round(PIX[kind] * 255), 0, 255).astype(np.uint8), 'RGB'); out = io.BytesIO()
    if kind == 'baseColor': image.save(out, 'WEBP', quality=TONE.get('colorQuality', SPEC.get('colorQuality', 90)), method=6)
    else: image.save(out, 'WEBP', lossless=True, quality=100, method=6)
    return out.getvalue()
if TONE.get('scale'):
    # 整把等比缩放（修复第 2 轮加的）：{"factor": 0.9, "pivot": [右, 上, 后]}，所有网格的点和空节点（枪口、抛壳口）绕 pivot 一起缩，三个方向一个倍数。
    # 放在最后做：上面 slim、add、regions 里写的位置都还是缩之前量的，不用跟着改。extras 里的全长跟着改，原来的数挪到 fitLengthMeters。
    factor = TONE['scale']['factor']; pivot = np.array(TONE['scale'].get('pivot', [0, 0, 0]), np.float32)
    for index in sorted({p['attributes']['POSITION'] for n in DOC['nodes'] if 'mesh' in n for p in DOC['meshes'][n['mesh']]['primitives']}):
        acc = DOC['accessors'][index]; view = acc['bufferView']
        if view in VIEW_DATA: co = np.frombuffer(VIEW_DATA[view], np.float32).reshape(-1, 3).copy()
        else: co = floats(index)
        co[:] = pivot + (co - pivot) * factor
        if view in VIEW_DATA: VIEW_DATA[view] = co.tobytes()
        acc['min'], acc['max'] = co.min(axis=0).tolist(), co.max(axis=0).tolist()
    for node in DOC['nodes']:
        if 'mesh' not in node and 'translation' in node: node['translation'] = (pivot + (np.array(node['translation'], np.float32) - pivot) * factor).round(5).tolist()
        fit = node.get('extras', {}).get('weaponFit')
        if fit and 'lengthMeters' in fit: fit.setdefault('fitLengthMeters', fit['lengthMeters']); fit['lengthMeters'] = round(fit['lengthMeters'] * factor, 4); fit['scaled'] = factor
    REPORT['scale'] = factor
replaced = dict(VIEW_DATA)
if RETEXTURE: replaced.update({DOC['images'][index]['bufferView']: encode(kind) for kind, index in SLOTS.items() if index is not None})
chunks, offset = [], 0
for i, view in enumerate(DOC['bufferViews']):      # 缓冲区按原来的顺序重排一遍，换掉三张图
    data = replaced.get(i, view_bytes(i))
    view['byteOffset'], view['byteLength'] = offset, len(data)
    pad = (-len(data)) % 4; chunks.append(data + b'\0' * pad); offset += len(data) + pad
body = b''.join(chunks); DOC['buffers'][0]['byteLength'] = len(body)
text = json.dumps(DOC, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * ((-len(text)) % 4)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(body)))
    f.write(struct.pack('<I4s', len(text), b'JSON') + text + struct.pack('<I4s', len(body), b'BIN\0') + body)
REPORT['bytes'] = 12 + 8 + len(text) + 8 + len(body)
print('TONE_GLB_SUMMARY ' + json.dumps(REPORT, ensure_ascii=False))
