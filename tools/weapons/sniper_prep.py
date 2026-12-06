# -*- coding: utf-8 -*-
"""
狙击枪专用：在交给 fit_weapon.py 之前，把生成的原始模型上多出来的拉机柄抹掉。

为什么要有它：生成服务给这把枪做了三个拉机柄——右下一个（闭锁的位置，留着），右上一个（竖在枪机尾上，
设定图里画的「拉开」的样子），左边还镜像出一个。右下那个又多了一根从枪托侧面直插过来的直杆。
第一人称是从左后上方看枪，多出来的这几样正对着镜头。fit_weapon.py 只会「切件」，不会「删东西」，所以单写这个小脚本。

做法（不用 Blender，只要 numpy；贴图、材质原样照搬，一个字节不动）：
  下面每个「区」圈住一样要抹掉的东西。区里的点全部收拢到一个点（to，一般取它的根部），
  整个收没了的三角面丢掉，只剩一个角被收走的三角面就成了盖住根部那圈口子的一把小扇子，
  扇子的贴图坐标沿用口子边上的，颜色和周围接得上。模型仍然是一张封闭的皮。
  区 = 方框（box）∩ 半空间（planes，可选）里，从 seed 那个点出发、沿着网格连得到的那一片；
  这样方框可以画得宽松，不会误伤旁边没连着的东西（比如瞄准镜）。
  夹在两个区之间的点（它所在的面另外两个角分属两个区）自动并入较近的那个区。

坐标：全部用「量框的那一轮」的游戏坐标 [右, 上, 后]（米，全长 1.12、枪膛高 0.061）。
那一轮比现在的成品靠前 3 毫米（后来把扳机对到旧枪上挪过）：成品里的 后 = 这里的 后 + 0.003，右、上不变。
FRAME 是那一轮 fit_weapon.py 汇总里的 matrix 换算出来的「原始网格坐标 → 游戏坐标」，写死在这里，
所以以后改规格（改全长、改枪管框）不影响这个脚本抹掉的是哪儿。原始模型重新生成过的话，FRAME 和各区都要重量。

用法（tools/py-assets 里的 Python）：
  python tools/weapons/sniper_prep.py <原始.glb> <输出.glb>
"""
import json, struct, sys
import numpy as np

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) < 3: print(__doc__); sys.exit(2)
SRC, OUT = sys.argv[1], sys.argv[2]

# 原始网格坐标（glTF 里 POSITION 存的数，还没乘节点的矩阵）→ 量框那一轮的游戏坐标
FRAME = np.array([[1.1424489, -0.001401, 0.0035596, 0.002415], [0.0013981, 1.142454, 0.0011531, 0.031233],
                  [-0.0035605, -0.001149, 1.1424499, -0.12152], [0.0, 0.0, 0.0, 1.0]])
EXPECT_VERTICES = 24893   # 原始模型的点数；对不上说明模型换过了，下面的数都不能用

REGIONS = [
    # 左边镜像出来的拉机柄：一根直杆加一个球，从枪托左侧面（右 = -0.034）伸出去 5.5 厘米
    {'name': '左侧拉机柄', 'box': [[-0.12, 0.0, 0.04], [-0.0342, 0.08, 0.12]], 'seed': [-0.073, 0.040, 0.079], 'to': [-0.0338, 0.040, 0.079]},
    # 右上那个竖着的拉机柄：杆从枪机尾的右上角斜着往右上伸（和水平面成 36 度），球在瞄准镜目镜右边。
    # 半空间：沿杆的方向 (0.809, 0.588) 量，过了 0.0575（杆根，大约 右 0.022、上 0.067）才算；枪机尾本身最远到 0.052，不动。
    # to 取在杆根往里 1 毫米多：收出来的是一个略凹的小平面，不是一个尖
    {'name': '右上拉机柄', 'box': [[0.012, 0.066, 0.10], [0.11, 0.125, 0.16]], 'planes': [[0.809, 0.588, 0.0, 0.0575]],
     'seed': [0.078, 0.100, 0.137], 'to': [0.0215, 0.0660, 0.1215]},
    # 右下拉机柄多出来的那根直杆（从枪托侧面 上 = 0.014 的地方直插到球上）。它是两头都连着东西的一座桥，
    # 所以分里外两段，各往自己那头收：里段收到枪托侧面上（那儿的侧面在 右 0.032 上下），外段收到直杆、弯杆、球三样交汇的那个角上，中间断开。
    # 外段的 to 特意取在口子的边上而不是中间：口子一圈各点都连到边上一个点，盖出来是平的；取在中间的话弯杆底下会拖出几片薄翅。
    # 上限 0.0238 是直杆和上面那根弯杆之间的分界（弯杆最低到 0.0245），弯杆不动
    {'name': '直杆里段', 'box': [[0.0348, -0.002, 0.06], [0.042, 0.0238, 0.085]], 'seed': [0.038, 0.012, 0.0725], 'to': [0.0322, 0.013, 0.0735]},
    {'name': '直杆外段', 'box': [[0.042, -0.002, 0.06], [0.0645, 0.0238, 0.085]], 'seed': [0.046, 0.014, 0.0725], 'to': [0.0645, 0.0238, 0.0725]},
]

# ---------- 读 ----------
data = open(SRC, 'rb').read()
json_len = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + json_len]); binary = data[28 + json_len:]
def view_bytes(index):
    v = doc['bufferViews'][index]; return binary[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
def accessor(index, kind, width):
    a = doc['accessors'][index]; v = doc['bufferViews'][a['bufferView']]
    assert not v.get('byteStride') or v['byteStride'] == np.dtype(kind).itemsize * width, '没料到的交错存法'
    return np.frombuffer(binary, kind, a['count'] * width, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, width)
assert len(doc['meshes']) == 1 and len(doc['meshes'][0]['primitives']) == 1, '原始模型应该只有一块网格'
prim = doc['meshes'][0]['primitives'][0]; attr = prim['attributes']
assert set(attr) == {'POSITION', 'NORMAL', 'TEXCOORD_0'}, '没料到的顶点属性：%s' % sorted(attr)
assert doc['accessors'][prim['indices']]['componentType'] == 5125
pos = accessor(attr['POSITION'], '<f4', 3).astype(np.float64); nor = accessor(attr['NORMAL'], '<f4', 3).copy(); uv = accessor(attr['TEXCOORD_0'], '<f4', 2).copy()
tri = accessor(prim['indices'], '<u4', 1).reshape(-1, 3).astype(np.int64)
if len(pos) != EXPECT_VERTICES: print('失败：原始模型有 %d 个点，这个脚本是照 %d 个点的那一版量的' % (len(pos), EXPECT_VERTICES)); sys.exit(1)
game = pos @ FRAME[:3, :3].T + FRAME[:3, 3]
to_raw = np.linalg.inv(FRAME)

# ---------- 圈区 ----------
# 贴图接缝上同一个位置有几个点，连通性要按位置算
_, weld = np.unique(np.round(pos, 6), axis=0, return_inverse=True); weld = weld.ravel()
welded_tri = weld[tri]
count = weld.max() + 1
edges = np.concatenate([welded_tri[:, [0, 1]], welded_tri[:, [1, 2]], welded_tri[:, [2, 0]]])
welded_game = np.zeros((count, 3)); welded_game[weld] = game
region_of = np.full(count, -1)
for number, region in enumerate(REGIONS):
    lo, hi = np.array(region['box'])
    inside = np.all((welded_game >= lo) & (welded_game <= hi), axis=1) & (region_of < 0)
    for nx, ny, nz, d in region.get('planes', []): inside &= welded_game @ np.array([nx, ny, nz]) >= d
    if not inside.any(): print('失败：「%s」的框里没有点' % region['name']); sys.exit(1)
    candidates = np.flatnonzero(inside)
    seed = candidates[np.argmin(np.linalg.norm(welded_game[candidates] - np.array(region['seed']), axis=1))]
    usable = edges[inside[edges[:, 0]] & inside[edges[:, 1]]]
    picked = np.zeros(count, bool); picked[seed] = True; frontier = np.array([seed])
    while len(frontier):   # 沿着网格的边往外漫，漫不出框
        near = np.concatenate([usable[np.isin(usable[:, 0], frontier), 1], usable[np.isin(usable[:, 1], frontier), 0]])
        frontier = np.unique(near[~picked[near]]); picked[frontier] = True
    region_of[picked] = number
    box = welded_game[picked]
    print('%s：收走 %d 个点（框里一共 %d 个），范围 右 %.4f~%.4f 上 %.4f~%.4f 后 %.4f~%.4f' % (region['name'], picked.sum(), inside.sum(),
          box[:, 0].min(), box[:, 0].max(), box[:, 1].min(), box[:, 1].max(), box[:, 2].min(), box[:, 2].max()))

# 夹在两个区之间的点（它所在的某个面另外两个角分属两个区）并入较近的那个区，不然两个区断开的地方会留下豁口
targets = np.array([r['to'] for r in REGIONS])
while True:
    corner_region = region_of[welded_tri]
    mixed = np.array([len(set(r[r >= 0])) > 1 for r in corner_region]) & ((corner_region >= 0).sum(axis=1) == 2)
    between = np.unique(welded_tri[mixed][corner_region[mixed] < 0])
    if not len(between): break
    for v in between:
        region_of[v] = int(np.argmin(np.linalg.norm(targets - welded_game[v], axis=1)))
        print('夹在两个区之间的点 右 %.4f 上 %.4f 后 %.4f 并入「%s」' % (*welded_game[v], REGIONS[region_of[v]]['name']))

# ---------- 收拢 ----------
corner_region = region_of[welded_tri]            # 每个三角面三个角各在哪个区（-1 = 不在）
taken = (corner_region >= 0).sum(axis=1)
keep = taken == 0; fan = taken == 1              # 两个角以上被收走的面收成了一条线或一个点，丢掉
new_pos, new_nor, new_uv = [pos], [nor], [uv]; fan_tri = tri[fan].copy(); base = len(pos)
for row, (corners, regions) in enumerate(zip(fan_tri, corner_region[fan])):
    moved = int(np.flatnonzero(regions >= 0)[0]); target = np.array(REGIONS[regions[moved]]['to'])
    point = to_raw[:3, :3] @ target + to_raw[:3, 3]
    others = [corners[(moved + 1) % 3], corners[(moved + 2) % 3]]
    normal = np.cross(pos[others[0]] - point, pos[others[1]] - point); length = np.linalg.norm(normal)
    normal = normal / length if length > 1e-12 else nor[others[0]]
    new_pos.append(point[None]); new_nor.append(normal[None].astype(np.float32)); new_uv.append(uv[others[0]][None])   # 贴图坐标沿用口子边上的
    fan_tri[row, moved] = base + row
pos2 = np.concatenate(new_pos); nor2 = np.concatenate(new_nor); uv2 = np.concatenate(new_uv); tri2 = np.concatenate([tri[keep], fan_tri])
used = np.unique(tri2); remap = np.full(len(pos2), -1); remap[used] = np.arange(len(used))
pos2, nor2, uv2, tri2 = pos2[used].astype('<f4'), nor2[used].astype('<f4'), uv2[used].astype('<f4'), remap[tri2].astype('<u4')
print('三角面 %d → %d（丢掉 %d，其中 %d 个改成了盖口子的扇子面）；点 %d → %d' % (len(tri), len(tri2), len(tri) - len(tri2), fan.sum(), len(pos), len(pos2)))
after = pos2.astype(np.float64) @ FRAME[:3, :3].T + FRAME[:3, 3]
print('范围（量框那一轮的游戏坐标）：右 %.4f~%.4f 上 %.4f~%.4f 后 %.4f~%.4f；原来 右 %.4f~%.4f' % (after[:, 0].min(), after[:, 0].max(),
      after[:, 1].min(), after[:, 1].max(), after[:, 2].min(), after[:, 2].max(), game[:, 0].min(), game[:, 0].max()))
# 是不是还封闭：按位置焊起来以后，每条边应该恰好连着两个面
def open_edges(points, faces):
    _, w = np.unique(np.round(points.astype(np.float64), 6), axis=0, return_inverse=True); f = w.ravel()[faces.astype(np.int64)]
    e = np.sort(np.concatenate([f[:, [0, 1]], f[:, [1, 2]], f[:, [2, 0]]]), axis=1); e = e[e[:, 0] != e[:, 1]]
    return int((np.unique(e, axis=0, return_counts=True)[1] != 2).sum())
print('不是恰好连着两个面的边：原来 %d 条，现在 %d 条' % (open_edges(pos, tri), open_edges(pos2, tri2)))

# ---------- 写 ----------
chunks, views = [], []
def add_view(raw):
    offset = sum(len(c) for c in chunks); pad = (-len(raw)) % 4
    chunks.append(bytes(raw) + b'\0' * pad); views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(raw)}); return len(views) - 1
replaced = {doc['accessors'][prim['indices']]['bufferView']: tri2.tobytes(), doc['accessors'][attr['POSITION']]['bufferView']: pos2.tobytes(),
            doc['accessors'][attr['NORMAL']]['bufferView']: nor2.tobytes(), doc['accessors'][attr['TEXCOORD_0']]['bufferView']: uv2.tobytes()}
for index in range(len(doc['bufferViews'])): add_view(replaced.get(index, view_bytes(index)))   # 贴图那几段原样照搬，顺序不变
doc['bufferViews'] = views
def update(index, array, bounds):
    a = doc['accessors'][index]; a['count'] = int(array.size if array.ndim == 1 else len(array)); a.pop('byteOffset', None)
    if bounds: a['min'] = [float(v) for v in np.atleast_2d(array).reshape(a['count'], -1).min(0)]; a['max'] = [float(v) for v in np.atleast_2d(array).reshape(a['count'], -1).max(0)]
update(prim['indices'], tri2.ravel(), True); update(attr['POSITION'], pos2, True); update(attr['NORMAL'], nor2, True); update(attr['TEXCOORD_0'], uv2, True)
blob = b''.join(chunks); doc['buffers'] = [{'byteLength': len(blob)}]
doc.setdefault('asset', {})['extras'] = {'sniperPrep': '抹掉了：' + '、'.join(r['name'] for r in REGIONS)}
text = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * ((-len(text)) % 4)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)))
    f.write(struct.pack('<I4s', len(text), b'JSON')); f.write(text); f.write(struct.pack('<I4s', len(blob), b'BIN\0')); f.write(blob)
print('写了 %s（%d 字节）' % (OUT, 12 + 8 + len(text) + 8 + len(blob)))
