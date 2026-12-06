# -*- coding: utf-8 -*-
"""
把一把或两把枪的 GLB 画成正侧面轮廓（从射手右手边看，枪口朝右），叠在一张带米尺的图上。
用来比新枪和游戏里现有的那把对得齐不齐：枪膛轴线、扳机、握把、弹匣、枪口。不用 Blender，几秒出图。

用法（tools/py-assets 里的 Python，要 numpy 和 pillow）：
  python tools/weapons/side_overlay.py <输出.png> <旧.glb> [新.glb] [--top] [--px 1800] [--mark 名字=右,上,后 ...]

  旧枪画成半透明的蓝色，新枪画成半透明的橙色，两把重合的地方发灰紫；名叫 magazine / bolt / pump 的零件颜色深一档。
  每把枪的 muzzle、eject 空节点画成小十字。--mark 可以再加几个点（游戏坐标 [右, 上, 后]，米），比如现有的握点。
  --top 改画顶面（从上往下看，枪口朝右，画面下方是射手右手边）。
  网格每 0.05 米一条细线、0.1 米一条粗线，标的是游戏坐标：横向是「后」（枪口那头是负数），纵向是「上」。
最后打印每把枪、每个零件在这个面上的范围。
"""
import json, struct, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding='utf-8')
args = sys.argv[1:]
def option(name, default=None):
    return args[args.index(name) + 1] if name in args else default
TOP = '--top' in args
WIDTH = int(option('--px', 1800))
MARKS = [(a.split('=')[0], [float(v) for v in a.split('=')[1].split(',')]) for i, a in enumerate(args) if i and args[i - 1] == '--mark']
files = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] not in ('--px', '--mark'))]
if len(files) < 2: print(__doc__); sys.exit(2)
OUT, GLBS = files[0], files[1:3]

TYPES = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}
WIDTHS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
def read_glb(path):
    """返回 [(节点名链, 三角形顶点 N×3×3，游戏坐标)]，以及 {空节点名: 位置}。"""
    data = open(path, 'rb').read()
    n = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + n]); binary = data[28 + n:]
    def accessor(index):
        a = doc['accessors'][index]; view = doc['bufferViews'][a['bufferView']]
        kind, width = np.dtype(TYPES[a['componentType']]), WIDTHS[a['type']]
        start = view.get('byteOffset', 0) + a.get('byteOffset', 0); stride = view.get('byteStride', 0) or kind.itemsize * width
        raw = np.frombuffer(binary, np.uint8, stride * (a['count'] - 1) + kind.itemsize * width, start)
        rows = np.lib.stride_tricks.as_strided(raw, (a['count'], kind.itemsize * width), (stride, 1))
        out = np.ascontiguousarray(rows).view(kind).reshape(a['count'], width).astype(np.float64)
        if a.get('normalized'): out /= np.iinfo(kind).max
        return out
    def local(node):
        if 'matrix' in node: return np.array(node['matrix'], float).reshape(4, 4).T
        x, y, z, w = node.get('rotation', [0, 0, 0, 1]); s = node.get('scale', [1, 1, 1]); m = np.eye(4)
        m[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                              [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * np.array(s)
        m[:3, 3] = node.get('translation', [0, 0, 0]); return m
    pieces, empties = [], {}
    def walk(index, parent, names):
        node = doc['nodes'][index]; world = parent @ local(node); names = names + [node.get('name', '')]
        if 'mesh' in node:
            for prim in doc['meshes'][node['mesh']]['primitives']:
                if prim.get('mode', 4) != 4: continue
                p = accessor(prim['attributes']['POSITION']); p = p @ world[:3, :3].T + world[:3, 3]
                tri = accessor(prim['indices']).astype(int).reshape(-1, 3) if 'indices' in prim else np.arange(len(p)).reshape(-1, 3)
                pieces.append((names, p[tri]))
        elif not node.get('children'): empties[node.get('name', '')] = world[:3, 3]
        for child in node.get('children', []): walk(child, world, names)
    for root in doc['scenes'][doc.get('scene', 0)]['nodes']: walk(root, np.eye(4), [])
    return pieces, empties

GUNS = [read_glb(path) for path in GLBS]
# 画面：横轴 = -后（枪口朝右），纵轴 = 上；顶面时纵轴 = -右（画面下方是右手边）
H = (lambda p: -p[..., 2])
V = (lambda p: -p[..., 0]) if TOP else (lambda p: p[..., 1])
every = np.concatenate([t.reshape(-1, 3) for pieces, _ in GUNS for _, t in pieces])
h0, h1, v0, v1 = H(every).min(), H(every).max(), V(every).min(), V(every).max()
pad = .04; h0, h1, v0, v1 = h0 - pad, h1 + pad, v0 - pad, v1 + pad
scale = WIDTH / (h1 - h0); HEIGHT = round((v1 - v0) * scale)
X = lambda h: (h - h0) * scale
Y = lambda v: (v1 - v) * scale

canvas = Image.new('RGBA', (WIDTH, HEIGHT), (245, 245, 245, 255))
COLOURS = [((40, 90, 200), (15, 40, 120)), ((235, 120, 20), (150, 60, 0))]      # 每把枪：枪身色、活动件色
MOVERS = ('magazine', 'bolt', 'pump')
for (pieces, _), (plain, moving) in zip(GUNS, COLOURS):
    layer = Image.new('L', (WIDTH, HEIGHT), 0); draw = ImageDraw.Draw(layer)
    for names, tris in pieces:
        shade = 150 if any(n in MOVERS for n in names) else 90
        for t in tris: draw.polygon([(X(H(q)), Y(V(q))) for q in t], fill=shade)
    mask = np.asarray(layer)
    for value, colour in ((90, plain), (150, moving)):
        tint = Image.new('RGBA', (WIDTH, HEIGHT), colour + (0,)); tint.putalpha(Image.fromarray(((mask == value) * 120).astype(np.uint8)))
        canvas = Image.alpha_composite(canvas, tint)

draw = ImageDraw.Draw(canvas)
try: FONT = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)      # 默认字体没有中文
except OSError: FONT = ImageFont.load_default()
k = np.ceil(h0 / .05)
while k * .05 <= h1:                                # 竖线：标「后」的坐标
    major = int(k) % 2 == 0; x = X(k * .05); draw.line([x, 0, x, HEIGHT], fill=(0, 0, 0, 70 if major else 28))
    if major: draw.text((x + 2, 2), f'{-k * .05:+.1f}', fill=(0, 0, 0, 255), font=FONT)
    k += 1
k = np.ceil(v0 / .05)
while k * .05 <= v1:
    major = int(k) % 2 == 0; y = Y(k * .05); draw.line([0, y, WIDTH, y], fill=(0, 0, 0, 70 if major else 28))
    if major: draw.text((2, y + 2), f'{(-k if TOP else k) * .05:+.1f}', fill=(0, 0, 0, 255), font=FONT)
    k += 1
def cross(point, colour, label):
    x, y = X(H(np.array(point))), Y(V(np.array(point)))
    draw.line([x - 9, y, x + 9, y], fill=colour, width=2); draw.line([x, y - 9, x, y + 9], fill=colour, width=2); draw.text((x + 5, y + 3), label, fill=colour, font=FONT)
for (_, empties), (plain, moving), tag in zip(GUNS, COLOURS, ('旧', '新')):
    for name in ('muzzle', 'eject'):
        if name in empties: cross(empties[name], moving + (255,), f'{tag} {name}')
for name, point in MARKS: cross(point, (200, 0, 0, 255), name)
draw.text((8, HEIGHT - 24), ('顶面' if TOP else '右侧面') + '：蓝 = 旧，橙 = 新，重合处发灰；横向是「后」（米，枪口那头为负），纵向是「' + ('右」（画面下方为正）' if TOP else '上」'), fill=(0, 0, 0, 255), font=FONT)
canvas.convert('RGB').save(OUT)

for path, (pieces, empties), tag in zip(GLBS, GUNS, ('旧', '新')):
    print(f'{tag} {path}')
    groups = {}
    for names, tris in pieces:
        key = next((n for n in names if n in MOVERS), 'body'); groups.setdefault(key, []).append(tris.reshape(-1, 3))
    whole = np.concatenate([t for g in groups.values() for t in g])
    print('  整体  右 %.4f~%.4f  上 %.4f~%.4f  后 %.4f~%.4f  全长 %.4f' % (*np.c_[whole.min(0), whole.max(0)].ravel(), np.ptp(whole[:, 2])))
    for key, g in groups.items():
        p = np.concatenate(g); print('  %-8s 右 %.4f~%.4f  上 %.4f~%.4f  后 %.4f~%.4f' % (key, *np.c_[p.min(0), p.max(0)].ravel()))
    for name, point in empties.items(): print('  空节点 %-7s [%.4f, %.4f, %.4f]' % (name, *point))
print('写了', OUT, (WIDTH, HEIGHT))
