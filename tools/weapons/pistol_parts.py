# -*- coding: utf-8 -*-
"""
给整理好的手枪（fit_weapon.py 的成品）补两样 fit_weapon.py 做不出来的东西：

  1. 枪管：套筒往后退的时候，枪管应该留在原地从套筒前面露出来。生成的模型是一张实心的皮，套筒里面没有枪管，
     fit_weapon.py 只会「切」不会「添」，套筒一退前面就空了。这里在枪膛轴线上加一根圆管（带枪口端面和一段内膛），算在 body 里，不跟着套筒动。
  2. 弹匣身：生成的模型只有露在握把外面的弹匣底板。fit_weapon.py 的 plug 只能把封口笔直往上顶，
     握把是斜的，顶不了几厘米就从握把后面戳出来。这里加一根顺着握把斜度的弹匣身（圆角长方柱，顶面是暗色），算在 magazine 里。

两样东西都只用贴图上现成的一个像素上色（颜色、粗糙度、金属度都取那一点），不新增贴图、材质和绘制批次。
各项尺寸写在规格文件的 pistolParts 里（fit_weapon.py 不读这一项），每一项的意思见规格文件的 _说明。

用法（tools/py-assets 里的 Python，要 numpy 和 pillow；不用 Blender）：
  python tools/weapons/pistol_parts.py <fit_weapon.py 的成品.glb> <规格.json> <输出.glb>
输入和输出可以是同一个文件。已经补过的文件（body 的 extras 里有 pistolParts）不会再补第二遍。
坐标都是游戏坐标 [右, 上, 后]，米，枪口朝「前」（后是负数）。
"""
import io, json, math, struct, sys
import numpy as np
from PIL import Image

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) < 4: print(__doc__); sys.exit(2)
SOURCE, SPEC_PATH, OUT = sys.argv[1:4]
SPEC = json.load(open(SPEC_PATH, encoding='utf-8'))['pistolParts']

def fail(message):
    print('PISTOL_PARTS 失败：' + message); sys.exit(1)

# ---------------------------------------------------------------- 读 GLB
data = open(SOURCE, 'rb').read()
json_length = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + json_length]); binary = data[28 + json_length:]
VIEWS = [binary[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']] for v in doc['bufferViews']]   # 每个数据块的字节，改过的整块换掉，最后重新排
KINDS = {5126: '<f4', 5123: '<u2', 5125: '<u4'}
def read(index):
    a = doc['accessors'][index]
    return np.frombuffer(VIEWS[a['bufferView']], KINDS[a['componentType']]).reshape(a['count'], -1).copy()
def node(name):
    found = next((n for n in doc['nodes'] if n.get('name') == name), None)
    if found is None: fail(f'成品里没有 {name} 节点，先用 fit_weapon.py 整理')
    return found
def primitive(name):
    parts = doc['meshes'][node(name)['mesh']]['primitives']
    if len(parts) != 1 or set(parts[0]['attributes']) != {'POSITION', 'NORMAL', 'TEXCOORD_0'}: fail(f'{name} 的网格不是预期的样子（一个批次，只有位置、法线、贴图坐标）')
    return parts[0]
if 'pistolParts' in node('body').get('extras', {}): fail('这个文件已经补过枪管和弹匣身了，要重做请从 fit_weapon.py 的成品开始')

def texture(slot):
    image = doc['images'][doc['textures'][slot['index']]['extensions']['EXT_texture_webp']['source']]
    return np.asarray(Image.open(io.BytesIO(VIEWS[image['bufferView']])).convert('RGB')).astype(np.float64) / 255
material = doc['materials'][0]
COLOUR, ORM = texture(material['pbrMetallicRoughness']['baseColorTexture']), texture(material['pbrMetallicRoughness']['metallicRoughnessTexture'])
def texel(image, uv):                              # 贴图坐标 → 像素（行, 列）；glTF 的贴图坐标原点在左上角
    h, w = image.shape[:2]
    return np.clip((np.atleast_2d(uv)[:, 1] * h).astype(int), 0, h - 1), np.clip((np.atleast_2d(uv)[:, 0] * w).astype(int), 0, w - 1)

# ---------------------------------------------------------------- 挑上色用的像素
def dark_spot():
    """封口用的那块暗色在贴图的哪儿：fit_weapon.py 把所有封口的贴图坐标都挤在那一点上，所以 body 里贴图坐标最扎堆的地方就是它。"""
    uv = read(primitive('body')['attributes']['TEXCOORD_0'])
    cells, counts = np.unique(np.round(uv * 500).astype(int), axis=0, return_counts=True)
    spot = uv[(np.round(uv * 500).astype(int) == cells[counts.argmax()]).all(axis=1)].mean(axis=0)
    shade = COLOUR[texel(COLOUR, spot)][0].mean()
    if shade > .1: fail(f'没找到封口用的暗色（贴图坐标最扎堆的那一点亮度 {shade:.2f}，不暗）。fit_weapon.py 的 capColor 是不是被关了')
    return spot
def steel_spot(where):
    """在某个零件的一块表面上挑一个有代表性的像素：亮度接近这一块的中位数，周围一小圈颜色又均匀（不挑到划痕、高光边上）。
    where = {"node": 节点名, "box": [[右0, 右1], [上0, 上1], [后0, 后1]], "shade": 50}。shade 是要这一块里亮度排第百分之几的，
    默认 50（中位数），想要亮一点的钢色就调大。返回它的贴图坐标（像素正中）。"""
    part = primitive(where['node']); p, uv = read(part['attributes']['POSITION']), read(part['attributes']['TEXCOORD_0'])
    inside = np.all([(p[:, k] >= where['box'][k][0]) & (p[:, k] <= where['box'][k][1]) for k in range(3)], axis=0)
    h, w = COLOUR.shape[:2]; oh, ow = ORM.shape[:2]
    rows, cols = texel(COLOUR, uv); inside &= (rows > 3) & (rows < h - 4) & (cols > 3) & (cols < w - 4)       # 贴图边上的像素不要（取样时会和对面的边混在一起）
    if inside.sum() < 8: fail(f'{where["node"]} 在 {where["box"]} 里只有 {inside.sum()} 个点，挑不出上色用的像素，检查 pistolParts 里的 colorFrom')
    rows, cols = rows[inside], cols[inside]; shade = COLOUR[rows, cols].mean(axis=1); middle = np.percentile(shade, where.get('shade', 50))
    def rough(r, c):                                   # 周围 5×5 的颜色起伏，加上金属粗糙图上对应位置 3×3 的起伏
        a = COLOUR[max(r - 2, 0):r + 3, max(c - 2, 0):c + 3].reshape(-1, 3).std(axis=0).max()
        ro, co = r * oh // h, c * ow // w
        return a + ORM[max(ro - 1, 0):ro + 2, max(co - 1, 0):co + 2].reshape(-1, 3).std(axis=0).max()
    score = [abs(s - middle) + 2 * rough(r, c) for s, r, c in zip(shade, rows, cols)]
    best = int(np.argmin(score)); r, c = rows[best], cols[best]
    ro, co = r * oh // h, c * ow // w
    found = {'uv': [(c + .5) / w, (r + .5) / h], 'colour': COLOUR[r, c].round(3).tolist(), 'roughness': round(float(ORM[ro, co, 1]), 2), 'metalness': round(float(ORM[ro, co, 2]), 2), 'candidates': int(inside.sum())}
    return found

# ---------------------------------------------------------------- 往一个零件里添三角面
ADDED = {}
class Shape:
    """攒一批新的点和三角面。每个点：位置、法线、贴图坐标。三角面的朝向按法线自动摆正（材质是单面的，摆反了就看不见）。"""
    def __init__(self): self.p, self.n, self.uv, self.tri = [], [], [], []
    def point(self, position, normal, uv):
        length = math.sqrt(sum(v * v for v in normal)); self.p.append(position); self.n.append([v / length for v in normal]); self.uv.append(uv); return len(self.p) - 1
    def face(self, a, b, c):
        pa, pb, pc = (np.array(self.p[i]) for i in (a, b, c)); facing = np.cross(pb - pa, pc - pa)
        if np.linalg.norm(facing) < 1e-12: return                                  # 退化成一条线的不要
        self.tri.append([a, b, c] if facing @ (np.array(self.n[a]) + self.n[b] + self.n[c]) > 0 else [a, c, b])
    def quad(self, a, b, c, d): self.face(a, b, c); self.face(a, c, d)
def attach(name, shape):
    """把 shape 接到 name 这个零件的网格后面，数据块整块换掉。"""
    part = primitive(name)
    for key, extra, kind in (('POSITION', shape.p, '<f4'), ('NORMAL', shape.n, '<f4'), ('TEXCOORD_0', shape.uv, '<f4')):
        a = doc['accessors'][part['attributes'][key]]; merged = np.vstack([read(part['attributes'][key]), np.array(extra, np.float32)]).astype(kind)
        if key == 'POSITION': base, a['min'], a['max'] = a['count'], merged.min(axis=0).tolist(), merged.max(axis=0).tolist()
        VIEWS[a['bufferView']] = merged.tobytes(); a['count'] = len(merged)
    a = doc['accessors'][part['indices']]
    if base + len(shape.p) > 65535 and a['componentType'] == 5123: fail(f'{name} 的点数超过 65535，索引要换成 32 位，这个脚本没做')
    merged = np.concatenate([read(part['indices']).ravel(), (np.array(shape.tri) + base).ravel()]).astype(KINDS[a['componentType']])
    VIEWS[a['bufferView']] = merged.tobytes(); a['count'] = len(merged)
    ADDED[name] = len(shape.tri)

DARK = dark_spot().tolist()
REPORT = {'dark': [round(v, 5) for v in DARK]}

# ---------------------------------------------------------------- 1. 枪管（留在 body 里，套筒退的时候它不动）
if SPEC.get('barrel'):
    b = SPEC['barrel']; muzzle = node('muzzle')['translation']
    steel = steel_spot(b['colorFrom']); REPORT['barrel'] = steel
    cx, cy = 0.0, muzzle[1]                                  # 轴线：左右正中，高度就是 muzzle 节点的高度
    front, back = muzzle[2] + b['frontInset'], b['back']    # 前端面比套筒的枪口端面缩进一点，套筒在原位时它藏在里面
    outer, inner, sides = b['radius'], b['bore'], b.get('sides', 16)
    deep = front + b['boreDepth']                            # 内膛做到多深（再往里是一块暗色的底）
    shape = Shape(); ring = [(math.cos(2 * math.pi * k / sides), math.sin(2 * math.pi * k / sides)) for k in range(sides)]
    at = lambda radius, c, s, z: [cx + radius * c, cy + radius * s, z]
    wall = [(shape.point(at(outer, c, s, front), [c, s, 0], steel['uv']), shape.point(at(outer, c, s, back), [c, s, 0], steel['uv'])) for c, s in ring]            # 外壁
    face = [(shape.point(at(outer, c, s, front), [0, 0, -1], steel['uv']), shape.point(at(inner, c, s, front), [0, 0, -1], steel['uv'])) for c, s in ring]       # 枪口端面（一圈环）
    bore = [(shape.point(at(inner, c, s, front), [-c, -s, 0], DARK), shape.point(at(inner, c, s, deep), [-c, -s, 0], DARK)) for c, s in ring]                    # 内膛（朝里）
    floor = [shape.point(at(inner, c, s, deep), [0, 0, -1], DARK) for c, s in ring]                                                                               # 内膛的底
    for k in range(sides):
        j = (k + 1) % sides
        shape.quad(wall[k][0], wall[j][0], wall[j][1], wall[k][1]); shape.quad(face[k][0], face[j][0], face[j][1], face[k][1]); shape.quad(bore[k][0], bore[j][0], bore[j][1], bore[k][1])
        if 0 < k < sides - 1: shape.face(floor[0], floor[k], floor[k + 1])
    attach('body', shape)
    REPORT['barrel'].update({'axis': [cx, round(cy, 4)], 'front': round(front, 4), 'back': back, 'radius': outer, 'bore': inner})

# ---------------------------------------------------------------- 2. 弹匣身（算在 magazine 里，跟着弹匣一起抽出来）
if SPEC.get('magazine'):
    m = SPEC['magazine']; steel = steel_spot(m['colorFrom']); REPORT['magazine'] = steel
    lean = m['lean']                                         # 每往上 1 米往前挪多少米（握把的斜度）；游戏里弹匣也要顺着这个斜度抽
    bottom, top, a, half, corner = m['bottom'], m['top'], m['halfLength'], m['halfWidth'], m['corner']
    outline = []                                             # 截面：圆角长方形，每个角 3 个点；(右, 后, 朝外的方向)
    for sx, sz, turn in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
        for step in (0, 45, 90):
            angle = math.radians(turn + step); outline.append((sx * (half - corner) + corner * math.cos(angle), sz * (a - corner) + corner * math.sin(angle), math.cos(angle), math.sin(angle)))
    shape = Shape(); slide_z = lambda y: m['center'] - lean * (y - bottom)       # 这个高度上截面中心的「后」坐标
    # 侧壁是斜的：法线要按斜度往上抬一点（切变的逆转置），不然明暗不对
    low = [shape.point([x, bottom, slide_z(bottom) + z], [nx, lean * nz, nz], steel['uv']) for x, z, nx, nz in outline]
    high = [shape.point([x, top, slide_z(top) + z], [nx, lean * nz, nz], steel['uv']) for x, z, nx, nz in outline]
    lid = [shape.point([x, top, slide_z(top) + z], [0, 1, 0], DARK) for x, z, _, _ in outline]                     # 顶面：暗色（没做托弹板和子弹）
    count = len(outline)
    for k in range(count):
        j = (k + 1) % count; shape.quad(low[k], low[j], high[j], high[k])
        if 0 < k < count - 1: shape.face(lid[0], lid[k], lid[k + 1])
    attach('magazine', shape)
    REPORT['magazine'].update({'bottom': bottom, 'top': top, 'centreAtBottom': m['center'], 'centreAtTop': round(slide_z(top), 4), 'lean': lean})

# ---------------------------------------------------------------- 写回去
node('body').setdefault('extras', {})['pistolParts'] = {'tool': 'pistol_parts.py', 'addedTriangles': ADDED}
chunks, offset = [], 0
for view, raw in zip(doc['bufferViews'], VIEWS):             # 数据块挨个重新排，每块按 4 字节对齐
    view['byteOffset'], view['byteLength'] = offset, len(raw)
    chunks.append(raw + b'\0' * (-len(raw) % 4)); offset += len(chunks[-1])
body = b''.join(chunks); doc['buffers'][0]['byteLength'] = len(body)
text = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * (-len(text) % 4)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(text) + 8 + len(body)))
    f.write(struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(body), 0x004E4942) + body)
total = sum(doc['accessors'][p['indices']]['count'] // 3 for mesh in doc['meshes'] for p in mesh['primitives'])
REPORT.update({'out': OUT, 'bytes': 28 + len(text) + len(body), 'addedTriangles': ADDED, 'triangles': total})
print('PISTOL_PARTS_SUMMARY ' + json.dumps(REPORT, ensure_ascii=False))
