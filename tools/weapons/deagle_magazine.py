# -*- coding: utf-8 -*-
"""
给整理好的沙鹰（fit_weapon.py 的成品）补一根弹匣身。

为什么要补：生成的模型是一张实心的皮，弹匣只有露在握把底下的那块底板。换弹时游戏把 magazine 整个抽出来，
只有一块底板掉下去不像话。fit_weapon.py 的 plug 只能把封口笔直往上顶，握把是斜的，顶不了几厘米就从握把后面戳出来；
同目录的 pistol_parts.py 能做斜的弹匣身，但它的底是平的，沙鹰的底板是斜的（前低后高差 4 毫米，底板只有 2 毫米厚），
平底要么从底板下面露出来、要么和底板之间留一条缝。所以这里单做一个：弹匣身的底顺着底板的斜度走，藏在底板里面。

做法照 pistol_parts.py：一根顺着握把斜度的圆角长方柱，侧壁只用贴图上现成的一个像素上色（颜色、粗糙度、金属度都取那一点），
顶面用封口那块暗色（没做托弹板和子弹），不新增贴图、材质和绘制批次。在原位时它整根藏在握把里面（材质是单面的，从外面看不见）。
各项尺寸写在规格文件的 deagleMagazine 里（fit_weapon.py 不读这一项），每一项的意思见 specs/deagle.json 的 _说明。

用法（tools/py-assets 里的 Python，要 numpy 和 pillow；不用 Blender）：
  python tools/weapons/deagle_magazine.py <fit_weapon.py 的成品.glb> <规格.json> <输出.glb>
输入和输出可以是同一个文件。已经补过的文件（magazine 的 extras 里有 deagleMagazine）不会再补第二遍。
坐标都是游戏坐标 [右, 上, 后]，米，枪口朝「前」（后是负数）。
"""
import io, json, math, struct, sys
import numpy as np
from PIL import Image

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) < 4: print(__doc__); sys.exit(2)
SOURCE, SPEC_PATH, OUT = sys.argv[1:4]
SPEC = json.load(open(SPEC_PATH, encoding='utf-8'))['deagleMagazine']

def fail(message):
    print('DEAGLE_MAGAZINE 失败：' + message); sys.exit(1)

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
if 'deagleMagazine' in node('magazine').get('extras', {}): fail('这个文件已经补过弹匣身了，要重做请从 fit_weapon.py 的成品开始')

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
    return spot.tolist()
def steel_spot(where):
    """在某个零件的一块表面上挑一个有代表性的像素：亮度排在这一块的第 shade 百分位（默认 50，中位数），周围一小圈颜色又均匀（不挑到划痕、高光边上）。
    where = {"node": 节点名, "box": [[右0, 右1], [上0, 上1], [后0, 后1]], "shade": 50}。返回它的贴图坐标（像素正中）和那一点的颜色、粗糙度、金属度。"""
    part = primitive(where['node']); p, uv = read(part['attributes']['POSITION']), read(part['attributes']['TEXCOORD_0'])
    inside = np.all([(p[:, k] >= where['box'][k][0]) & (p[:, k] <= where['box'][k][1]) for k in range(3)], axis=0)
    h, w = COLOUR.shape[:2]; oh, ow = ORM.shape[:2]
    rows, cols = texel(COLOUR, uv); inside &= (rows > 3) & (rows < h - 4) & (cols > 3) & (cols < w - 4)       # 贴图边上的像素不要（取样时会和对面的边混在一起）
    if inside.sum() < 8: fail(f'{where["node"]} 在 {where["box"]} 里只有 {inside.sum()} 个点，挑不出上色用的像素，检查 deagleMagazine 里的 colorFrom')
    rows, cols = rows[inside], cols[inside]; shade = COLOUR[rows, cols].mean(axis=1); middle = np.percentile(shade, where.get('shade', 50))
    def rough(r, c):                                   # 周围 5×5 的颜色起伏，加上金属粗糙图上对应位置 3×3 的起伏
        ro, co = r * oh // h, c * ow // w
        return COLOUR[max(r - 2, 0):r + 3, max(c - 2, 0):c + 3].reshape(-1, 3).std(axis=0).max() + ORM[max(ro - 1, 0):ro + 2, max(co - 1, 0):co + 2].reshape(-1, 3).std(axis=0).max()
    best = int(np.argmin([abs(s - middle) + 2 * rough(r, c) for s, r, c in zip(shade, rows, cols)])); r, c = rows[best], cols[best]
    ro, co = r * oh // h, c * ow // w
    return {'uv': [(c + .5) / w, (r + .5) / h], 'colour': COLOUR[r, c].round(3).tolist(), 'roughness': round(float(ORM[ro, co, 1]), 2), 'metalness': round(float(ORM[ro, co, 2]), 2), 'candidates': int(inside.sum())}

# ---------------------------------------------------------------- 弹匣身
m = SPEC; DARK = dark_spot(); steel = steel_spot(m['colorFrom'])
lean = m['lean']                                         # 每往上 1 米往前挪多少米（握把的斜度）；游戏里弹匣也是顺着这个斜度抽的
top, half, a, corner = m['top'], m['halfWidth'], m['halfLength'], m['corner']
(z0, y0), (z1, y1) = m['floor']                          # 弹匣身的底顺着这条线走（[后, 上] 两个点），要落在底板里面：比底板的封口低、比底板的底面高
slope = (y1 - y0) / (z1 - z0)
centre = lambda y: m['center'] - lean * (y - m['centerAt'])     # 这个高度上截面中心的「后」坐标
def foot(dz):
    """截面上前后偏 dz 的那条棱，顺着斜度往下延，和底线交在哪个高度。"""
    return (y0 + slope * (m['center'] + lean * m['centerAt'] + dz - z0)) / (1 + slope * lean)
outline = []                                             # 截面：圆角长方形，每个角 3 个点；(右, 后, 朝外的方向)
for sx, sz, turn in ((1, 1, 0), (-1, 1, 90), (-1, -1, 180), (1, -1, 270)):
    for step in (0, 45, 90):
        angle = math.radians(turn + step); outline.append((sx * (half - corner) + corner * math.cos(angle), sz * (a - corner) + corner * math.sin(angle), math.cos(angle), math.sin(angle)))
P, N, UV, TRI = [], [], [], []
def point(position, normal, uv):
    length = math.sqrt(sum(v * v for v in normal)); P.append(position); N.append([v / length for v in normal]); UV.append(uv); return len(P) - 1
def face(i, j, k):                                       # 三角面的朝向按法线摆正（材质是单面的，摆反了就看不见）
    facing = np.cross(np.subtract(P[j], P[i]), np.subtract(P[k], P[i]))
    if np.linalg.norm(facing) > 1e-12: TRI.append([i, j, k] if facing @ np.sum([N[i], N[j], N[k]], axis=0) > 0 else [i, k, j])
# 侧壁是斜的：法线要按斜度往上抬一点（切变的逆转置），不然明暗不对
low = [point([x, foot(z), centre(foot(z)) + z], [nx, lean * nz, nz], steel['uv']) for x, z, nx, nz in outline]
high = [point([x, top, centre(top) + z], [nx, lean * nz, nz], steel['uv']) for x, z, nx, nz in outline]
lid = [point([x, top, centre(top) + z], [0, 1, 0], DARK) for x, z, _, _ in outline]                              # 顶面：暗色
count = len(outline)
for k in range(count):
    j = (k + 1) % count; face(low[k], low[j], high[j]); face(low[k], high[j], high[k])
    if 0 < k < count - 1: face(lid[0], lid[k], lid[k + 1])

# ---------------------------------------------------------------- 接到 magazine 的网格后面，写回去
part = primitive('magazine')
for key, extra in (('POSITION', P), ('NORMAL', N), ('TEXCOORD_0', UV)):
    acc = doc['accessors'][part['attributes'][key]]; merged = np.vstack([read(part['attributes'][key]), np.array(extra, np.float32)]).astype('<f4')
    if key == 'POSITION': base, acc['min'], acc['max'] = acc['count'], merged.min(axis=0).tolist(), merged.max(axis=0).tolist()
    VIEWS[acc['bufferView']] = merged.tobytes(); acc['count'] = len(merged)
acc = doc['accessors'][part['indices']]
if base + len(P) > 65535 and acc['componentType'] == 5123: fail('magazine 的点数超过 65535，索引要换成 32 位，这个脚本没做')
merged = np.concatenate([read(part['indices']).ravel(), (np.array(TRI) + base).ravel()]).astype(KINDS[acc['componentType']])
VIEWS[acc['bufferView']] = merged.tobytes(); acc['count'] = len(merged)
node('magazine').setdefault('extras', {})['deagleMagazine'] = {'tool': 'deagle_magazine.py', 'addedTriangles': len(TRI)}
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
feet = [round(foot(z), 4) for z in (-a, a)]
print('DEAGLE_MAGAZINE_SUMMARY ' + json.dumps({'out': OUT, 'bytes': 28 + len(text) + len(body), 'addedTriangles': len(TRI), 'triangles': total, 'dark': [round(v, 5) for v in DARK], 'steel': steel,
    'top': top, 'bottomFrontBack': feet, 'centreAtTop': round(centre(top), 4), 'centreAtBottom': round(centre(sum(feet) / 2), 4), 'lean': lean}, ensure_ascii=False))
