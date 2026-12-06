# -*- coding: utf-8 -*-
"""
把一把或两把刀的 GLB 画成轮廓叠在一张带米尺的图上：上半张是刀面（刀尖朝右、刀背朝上），下半张是从刀背往下看的厚度。
用来比新刀和游戏里现有的那把对得齐不齐：握柄、护手、刀身根部、刀尖。不用 Blender，几秒出图。
（枪用 side_overlay.py；刀的坐标不一样：刀尖朝 +Y、刀刃朝 -X、厚度沿 Z、握柄中心在原点，所以单写一个。）

用法（tools/py-assets 里的 Python，要 numpy 和 pillow）：
  python tools/weapons/knife_overlay.py <输出.png> <旧.glb> [新.glb] [--px 1800]
  旧刀画成半透明的蓝色，新刀画成半透明的橙色，重合的地方发灰紫。每把刀的 muzzle（刀尖）、guard、blade-base、pommel 空节点画成小十字。
  网格每 0.01 米一条细线、0.05 米一条粗线，标的是刀的坐标：横向是 y（沿刀长，原点在握柄中心），纵向上半张是 x（刀背为正）、下半张是 z。
最后打印每把刀的范围和几个空节点的位置。
"""
import json, struct, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

sys.stdout.reconfigure(encoding='utf-8')
args = sys.argv[1:]
WIDTH = int(args[args.index('--px') + 1]) if '--px' in args else 1800
files = [a for i, a in enumerate(args) if not a.startswith('--') and (i == 0 or args[i - 1] != '--px')]
if len(files) < 2: print(__doc__); sys.exit(2)
OUT, GLBS = files[0], files[1:3]

TYPES = {5120: 'b', 5121: 'B', 5122: 'h', 5123: 'H', 5125: 'I', 5126: 'f'}
WIDTHS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}
def read_glb(path):
    """返回三角形顶点 N×3×3（带上节点的变换），以及 {空节点名: 位置}。"""
    data = open(path, 'rb').read(); n = struct.unpack_from('<I', data, 12)[0]
    doc = json.loads(data[20:20 + n]); binary = data[28 + n:]
    def accessor(index):
        a = doc['accessors'][index]; view = doc['bufferViews'][a['bufferView']]
        kind, width = np.dtype(TYPES[a['componentType']]), WIDTHS[a['type']]
        start = view.get('byteOffset', 0) + a.get('byteOffset', 0); stride = view.get('byteStride', 0) or kind.itemsize * width
        raw = np.frombuffer(binary, np.uint8, stride * (a['count'] - 1) + kind.itemsize * width, start)
        rows = np.lib.stride_tricks.as_strided(raw, (a['count'], kind.itemsize * width), (stride, 1))
        return np.ascontiguousarray(rows).view(kind).reshape(a['count'], width).astype(np.float64)
    def local(node):
        if 'matrix' in node: return np.array(node['matrix'], float).reshape(4, 4).T
        x, y, z, w = node.get('rotation', [0, 0, 0, 1]); m = np.eye(4)
        m[:3, :3] = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                              [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]]) * np.array(node.get('scale', [1, 1, 1]))
        m[:3, 3] = node.get('translation', [0, 0, 0]); return m
    pieces, empties = [], {}
    def walk(index, parent):
        node = doc['nodes'][index]; world = parent @ local(node)
        if 'mesh' in node:
            for prim in doc['meshes'][node['mesh']]['primitives']:
                p = accessor(prim['attributes']['POSITION']); p = p @ world[:3, :3].T + world[:3, 3]
                pieces.append(p[accessor(prim['indices']).astype(int).reshape(-1, 3)])
        elif not node.get('children'): empties[node.get('name', '')] = world[:3, 3]
        for child in node.get('children', []): walk(child, world)
    for root in doc['scenes'][doc.get('scene', 0)]['nodes']: walk(root, np.eye(4))
    return np.concatenate(pieces), empties

knives = [read_glb(path) for path in GLBS]
points = np.concatenate([tri.reshape(-1, 3) for tri, _ in knives])
y0, y1 = points[:, 1].min() - .02, points[:, 1].max() + .02          # 横向：沿刀长
half_x, half_z = np.abs(points[:, 0]).max() + .012, np.abs(points[:, 2]).max() + .012
scale = WIDTH / (y1 - y0); H1, H2 = int(2 * half_x * scale), int(2 * half_z * scale)
image = Image.new('RGB', (WIDTH, H1 + H2 + 8), (250, 250, 250))
try: font = ImageFont.truetype('C:/Windows/Fonts/msyh.ttc', 15)
except OSError: font = ImageFont.load_default()
COLOURS = [(40, 110, 220), (235, 120, 20)]
MARKS = ('muzzle', 'guard', 'blade-base', 'pommel')
for top, half, axis, label in ((0, half_x, 0, '刀面：上 = 刀背（+x）'), (H1 + 8, half_z, 2, '从刀背往下看：厚度（z）')):
    panel = Image.new('RGB', (WIDTH, int(2 * half * scale)), (255, 255, 255)); draw = ImageDraw.Draw(panel)
    to_px = lambda along, across: ((along - y0) * scale, (half - across) * scale)
    for k in range(int(np.floor(y0 * 100)), int(np.ceil(y1 * 100)) + 1):                # 竖线：沿刀长每 1 厘米
        x = to_px(k / 100, 0)[0]; draw.line([(x, 0), (x, panel.height)], fill=(170, 170, 170) if k % 5 == 0 else (232, 232, 232), width=1)
        if k % 5 == 0: draw.text((x + 3, 2), '%.2f' % (k / 100), fill=(110, 110, 110), font=font)
    for k in range(-int(half * 100), int(half * 100) + 1):                               # 横线：每 1 厘米
        y = to_px(0, k / 100)[1]; draw.line([(0, y), (WIDTH, y)], fill=(120, 120, 120) if k == 0 else (232, 232, 232), width=1)
    for (tri, empties), colour in zip(knives, COLOURS):
        layer = Image.new('L', panel.size, 0); pen = ImageDraw.Draw(layer)
        for t in tri: pen.polygon([to_px(v[1], v[axis]) for v in t], fill=255)
        panel.paste(Image.blend(panel, Image.new('RGB', panel.size, colour), .45), mask=layer)
        draw = ImageDraw.Draw(panel)
        for name in MARKS:
            if name in empties:
                x, y = to_px(empties[name][1], empties[name][axis]); draw.line([(x - 7, y), (x + 7, y)], fill=colour, width=2); draw.line([(x, y - 7), (x, y + 7)], fill=colour, width=2)
    draw.text((6, panel.height - 22), label, fill=(60, 60, 60), font=font)
    image.paste(panel, (0, top))
legend = ImageDraw.Draw(image)
for i, (path, colour) in enumerate(zip(GLBS, COLOURS)): legend.text((WIDTH - 520, 24 + i * 20), ('旧（蓝）：' if i == 0 and len(GLBS) > 1 else '新（橙）：' if i else '') + path.replace('\\', '/').split('/')[-1], fill=colour, font=font)
image.save(OUT)
r4 = lambda v: [round(float(k), 4) for k in v]
for path, (tri, empties) in zip(GLBS, knives):
    q = tri.reshape(-1, 3)
    print(path, '范围', r4(q.min(0)), '→', r4(q.max(0)), ' '.join('%s %s' % (name, r4(empties[name])) for name in MARKS if name in empties))
print('写了', OUT, image.size)
