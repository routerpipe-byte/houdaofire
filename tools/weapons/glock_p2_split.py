# -*- coding: utf-8 -*-
"""
P2 Glock 专用的分零件：把 fit_weapon.py 的成品（整把枪一个 body）分成 body、bolt（整个套筒）、magazine，不用布尔运算。
照 pistol_p2_split.py 抄的（那是 USP 位置那把手枪的，别人在用，所以另存一份不去动它），规则和它完全一样，只多了 tubes 一项，
规格里读的是 glockSplit。各条规则的解释见 pistol_p2_split.py 开头，这里只写不一样的：

  square：[{"wall": 侧壁半宽, "top": 顶面原来的半宽, "topTo": 顶面改成多宽, "from": 倒角从多高开始, "to": 顶面的高度, "center": 左右中线（可不写）}]
          套筒顶两肩的大倒角收小（修复第 2 轮加的）：侧壁以上、顶面以下那一段按高度往外推，顶面从 top 宽变成 topTo 宽，从后面看是方的不是拱的。
          只动套筒本体（最大那块壳里归 bolt 的点），照门、准星不动。这是「只等比缩放」的例外，见 glock-p2.json 的 _说明。
          里面可以再写 "flush": [{"y": [上从, 到], "z": [后从, 到], "from": 半宽}]：侧壁上刻进去的槽填平（这个范围里半宽在 from 和 wall 之间的点推到侧壁上）。
          P2 的套筒尾防滑槽是刻在网格上的，减面以后歪歪扭扭像拉丝；填平以后改用 tone 分区里的 stripes 在贴图上画直槽。

  tubes： [{"axis": [右, 上], "radius": 半径, "z": [后从, 到], "node": "body"}]
          三个角都在这根轴线（平行于枪膛）周围 radius 以内、三个角的「后」都在 z 范围里、而且不是朝着轴线的面（朝前朝后的端面也算），不管别的规则怎么判都归 node。
          Glock 的模型在套筒前端有一截真的枪管（半径 7.15 毫米的圆柱加枪口端面），外面紧贴着套筒上那个孔的内壁（前端半径 7.55）。
          枪管要留在枪身上不跟套筒走，两样东西只差 0.4 毫米，用长方的范围（keep）分不开，所以按离轴线多远来分。

  prisms：[{"node": 节点名, "x": [右从, 到], "bottom": [上, 后从, 后到], "top": [上, 后从, 后到], "colorAt": [右, 上, 后], "colorNode": 节点名（可不写）}]
          补一根斜着的方柱（12 个三角面）：底面和顶面都是水平的长方形，前后位置各写各的。颜色和 plates 一样取 colorNode 表面上离 colorAt 最近的那个点。
          Glock 的弹匣只做到握把口里面 1 厘米，顶上是敞开的；用它顺着弹匣的斜度往上补一截弹匣身，抽出来才像一根弹匣。

用法（和手枪一样分三步，中间夹一遍 tone_glb.py）：
  python glock_p2_split.py split <fit_weapon 的成品.glb> <规格.json> <中间.glb>
  python tools/weapons/tone_glb.py <中间.glb> <规格.json> <调好的.glb>
  python tools/weapons/p2_finish.py merge <调好的.glb> <成品.glb>
"""
import json, struct, sys
import numpy as np

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) != 5 or sys.argv[1] != 'split':
    print('用法：python glock_p2_split.py split <fit 成品.glb> <规格.json> <中间.glb>'); sys.exit(2)
SRC, OUT = sys.argv[2], sys.argv[4]
SPEC = json.load(open(sys.argv[3], encoding='utf-8')); RULE = SPEC['glockSplit']

# ---------------------------------------------------------------- 读 GLB
raw = open(SRC, 'rb').read(); length = struct.unpack_from('<I', raw, 12)[0]
DOC = json.loads(raw[20:20 + length].decode('utf-8')); BIN = raw[28 + length:]
def view_bytes(i):
    v = DOC['bufferViews'][i]; return BIN[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
def accessor(i):
    a = DOC['accessors'][i]; v = DOC['bufferViews'][a['bufferView']]
    kind = {5121: 'u1', 5123: 'u2', 5125: 'u4', 5126: 'f4'}[a['componentType']]; width = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
    if v.get('byteStride') not in (None, np.dtype(kind).itemsize * width): print('失败：顶点数据是交错存的，这个脚本不认'); sys.exit(1)
    return np.frombuffer(BIN, kind, a['count'] * width, v.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(-1, width).copy()
meshed = [n for n in DOC['nodes'] if 'mesh' in n]; EMPTIES = [n for n in DOC['nodes'] if 'mesh' not in n]
if len(meshed) != 1 or len(DOC['meshes'][meshed[0]['mesh']]['primitives']) != 1: print('失败：要的是 fit_weapon.py 不带 parts 出的成品（只有一个 body）'); sys.exit(1)
if any(k in meshed[0] for k in ('translation', 'rotation', 'scale', 'matrix')): print('失败：body 节点自身有变换'); sys.exit(1)
EXTRAS = {'body': meshed[0].get('extras', {})}
prim = DOC['meshes'][meshed[0]['mesh']]['primitives'][0]; at = prim['attributes']; MATERIAL = prim.get('material', 0)
pos, nrm, uv, tri = accessor(at['POSITION']), accessor(at['NORMAL']), accessor(at['TEXCOORD_0']), accessor(prim['indices']).reshape(-1, 3).astype(np.int64)

# ---------------------------------------------------------------- 按「共用一条边」分块
_, same = np.unique(np.round(pos.astype(np.float64) / RULE.get('weld', 2e-5)).astype(np.int64), axis=0, return_inverse=True); welded = same.ravel()[tri]
parent = np.arange(len(tri))
def find(a):
    while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
    return a
seen = {}
for t, (a, b, c) in enumerate(welded):
    for e in ((a, b), (b, c), (c, a)):
        k = (min(e), max(e))
        if k in seen: parent[find(t)] = find(seen[k])
        else: seen[k] = t
block = np.array([find(t) for t in range(len(tri))])
corner = pos[tri].astype(np.float64); centre = corner.mean(axis=1)
face_normal = np.cross(corner[:, 1] - corner[:, 0], corner[:, 2] - corner[:, 0]); face_normal /= np.maximum(np.linalg.norm(face_normal, axis=1, keepdims=True), 1e-12)
def inside(box, low, high):
    return all((b is None or ((b[0] is None or low[k] >= b[0]) and (b[1] is None or high[k] <= b[1]))) for k, b in enumerate(box))
def centre_in(box):
    ok = np.ones(len(tri), bool)
    for k, b in enumerate(box):
        if b is None: continue
        if b[0] is not None: ok &= centre[:, k] >= b[0]
        if b[1] is not None: ok &= centre[:, k] <= b[1]
    return ok

label = np.full(len(tri), '', object); REPORT = {'blocks': int(len(np.unique(block))), 'byBlock': {}, 'nodes': {}}
for s in np.unique(block):
    pick = block == s; low, high = corner[pick].reshape(-1, 3).min(axis=0), corner[pick].reshape(-1, 3).max(axis=0)
    owners = [name for name, boxes in RULE.get('blocks', {}).items() if any(inside(box, low, high) for box in boxes)]
    if len(owners) > 1: print('失败：有一块同时落在 %s 的范围里（%s ~ %s）' % ('、'.join(owners), low.round(4).tolist(), high.round(4).tolist())); sys.exit(1)
    if owners: label[pick] = owners[0]; REPORT['byBlock'].setdefault(owners[0], []).append(int(pick.sum()))
for name in RULE.get('blocks', {}):
    if not (label == name).any(): print('失败：blocks 里的 %s 没有圈到任何一块，检查范围' % name); sys.exit(1)

rest = label == ''; seam = RULE['seam']; flat = seam.get('flat', 0)
bolt = (centre[:, 1] > seam['above']) | (centre[:, 2] < seam['ahead'])
if flat:                                            # 缝上下那一小段里的面：朝下的是套筒底，朝上的是底把顶
    band = (np.abs(corner[:, :, 1] - seam['above']).max(axis=1) < flat) & (centre[:, 2] >= seam['ahead'])
    bolt = np.where(band & (face_normal[:, 1] < -.5), True, np.where(band & (face_normal[:, 1] > .5), False, bolt))
    REPORT['seamFlat'] = {'down': int((rest & band & (face_normal[:, 1] < -.5)).sum()), 'up': int((rest & band & (face_normal[:, 1] > .5)).sum())}
for box in RULE.get('take', []): bolt |= centre_in(box)
for box in RULE.get('keep', []): bolt &= ~centre_in(box)
label[rest & bolt] = 'bolt'; label[rest & ~bolt] = 'body'
for tube in RULE.get('tubes', []):                  # 离一根轴线近的面（留在枪身上的那截枪管）
    radius = np.hypot(corner[:, :, 0] - tube['axis'][0], corner[:, :, 1] - tube['axis'][1]).max(axis=1)
    outward = (face_normal[:, 0] * (centre[:, 0] - tube['axis'][0]) + face_normal[:, 1] * (centre[:, 1] - tube['axis'][1])) >= 0   # 朝着轴线的面（孔的内壁）不要
    pick = (radius <= tube['radius']) & (corner[:, :, 2].min(axis=1) >= tube['z'][0]) & (corner[:, :, 2].max(axis=1) <= tube['z'][1]) & (outward | (np.abs(face_normal[:, 2]) > .7))
    if not pick.any(): print('失败：tubes 里有一项没有圈到任何面，检查 axis / radius / z'); sys.exit(1)
    label[pick] = tube['node']; rest &= ~pick; REPORT.setdefault('tubes', []).append({'node': tube['node'], 'faces': int(pick.sum())})

# ---------------------------------------------------------------- 套筒顶的大倒角收小（修复第 2 轮加的，规格里不写就什么都不做）
for rule in RULE.get('square', []):
    # P2 的套筒两肩是 6 毫米的大倒角（侧壁在 wall 处直着上到 from，再斜着收到顶面 to 高度上的 top 宽），从后面看是个拱顶，不像 Glock 的方盒子。
    # 把这一段按高度往外推：原来落在倒角线上的点，推到「wall 到 topTo」这条更陡的线上（顶面从 top 宽变成 topTo 宽），只往外推、不超过新的线。
    # 只动最大的那一块壳里归 bolt 的点（套筒本体）；照门、准星各是各的壳，不动。动过的点法线按新的面重算（原来在硬边上分开的点还是分开的）。
    main = np.bincount(block).argmax(); ids = np.unique(tri[label == 'bolt']); body_of_slide = np.isin(ids, np.unique(tri[(block == main) & (label == 'bolt')])); mid = rule.get('center', 0)
    x = pos[ids, 0].astype(np.float64) - mid; t = np.clip((pos[ids, 1] - rule['from']) / (rule['to'] - rule['from']), 0, 1)
    old = rule['wall'] - (rule['wall'] - rule['top']) * t; new = rule['wall'] - (rule['wall'] - rule['topTo']) * t
    wide = np.where(body_of_slide, np.maximum(np.abs(x), np.minimum(np.abs(x) * new / old, new)), np.abs(x))
    for flush in rule.get('flush', []):             # 侧壁上刻进去的槽填平：这个范围里比 from 靠外、又没到侧壁的点，推到侧壁（倒角那一段是推到新的斜线）上（槽底有的是单独的小壳，所以归 bolt 的点都算）
        (ya, yb), (za, zb) = flush['y'], flush['z']
        dent = (pos[ids, 1] >= ya) & (pos[ids, 1] <= yb) & (pos[ids, 2] >= za) & (pos[ids, 2] <= zb) & (np.abs(x) >= flush['from']) & (np.abs(x) < new)
        wide[dent] = new[dent]; REPORT.setdefault('flush', []).append({'points': int(dent.sum())})
    moved = int((wide - np.abs(x) > 1e-6).sum())
    pos[ids, 0] = (mid + np.sign(x) * wide).astype(pos.dtype)
    for flush in rule.get('flush', []):             # 填平以后原来的槽壁叠在侧壁上，有的翻成了朝里（单面材质下是一个个洞）：整个贴在侧壁上又朝里的面翻回来
        c = pos[tri].astype(np.float64); side = np.sign(c[:, :, 0].mean(axis=1) - mid); nx = np.cross(c[:, 1] - c[:, 0], c[:, 2] - c[:, 0])[:, 0]
        on_wall = (np.abs(c[:, :, 0] - mid) > flush['from']).all(axis=1) & (c[:, :, 1].min(axis=1) >= flush['y'][0] - 1e-4) & (c[:, :, 1].max(axis=1) <= flush['y'][1] + 1e-4) & (c[:, :, 2].min(axis=1) >= flush['z'][0] - 1e-4) & (c[:, :, 2].max(axis=1) <= flush['z'][1] + 1e-4)
        turn = on_wall & (label == 'bolt') & (nx * side < 0); tri[turn] = tri[turn][:, [0, 2, 1]]; REPORT['flush'][-1]['turned'] = int(turn.sum())
    corner = pos[tri].astype(np.float64); centre = corner.mean(axis=1); area = np.cross(corner[:, 1] - corner[:, 0], corner[:, 2] - corner[:, 0])
    face_normal = area / np.maximum(np.linalg.norm(area, axis=1, keepdims=True), 1e-12)
    total = np.zeros((len(pos), 3)); np.add.at(total, tri.ravel(), np.repeat(area, 3, axis=0))
    touched = ids[wide - np.abs(x) > 1e-6]; size = np.linalg.norm(total[touched], axis=1, keepdims=True); ok = size[:, 0] > 1e-12
    nrm[touched[ok]] = (total[touched[ok]] / size[ok]).astype(nrm.dtype)
    for flush in rule.get('flush', []):             # 填平的那一片在直壁上的点，法线直接朝正侧面：照周围的面平均的话，叠在一起的旧槽壁会把它带歪，光照下还是一道道斜纹
        flat = (pos[ids, 1] >= flush['y'][0]) & (pos[ids, 1] <= flush['y'][1]) & (pos[ids, 2] >= flush['z'][0]) & (pos[ids, 2] <= flush['z'][1]) & (np.abs(np.abs(pos[ids, 0] - mid) - new) < 2e-5)
        lean = np.where(pos[ids[flat], 1] > rule['from'] + 2e-5, (rule['wall'] - rule['topTo']) / (rule['to'] - rule['from']), 0)      # 倒角那一段的法线略朝上
        normal = np.c_[np.sign(pos[ids[flat], 0] - mid), lean, np.zeros(int(flat.sum()))]; nrm[ids[flat]] = (normal / np.linalg.norm(normal, axis=1, keepdims=True)).astype(nrm.dtype)
    REPORT.setdefault('square', []).append({'points': moved})
    if not moved: print('失败：square 里有一项一个点都没推动，检查 wall / top / from / to'); sys.exit(1)

# ---------------------------------------------------------------- 跨着缝的面在缝上切开（只切 cut 圈住的那几处）
for rule in RULE.get('cut', []):
    level = rule['y']; d = corner[:, :, 1] - level
    pick = np.where(rest & centre_in(rule['box']) & (d.max(axis=1) > 1e-5) & (d.min(axis=1) < -1e-5))[0]
    new_tri, new_label = [], []
    for f in pick:
        ids = list(tri[f]); upper, lower = [], []                      # 沿三条边走一圈，把这个面剪成缝上、缝下两个多边形
        for k in range(3):
            a, b = ids[k], ids[(k + 1) % 3]; da, db = pos[a, 1] - level, pos[b, 1] - level
            (upper if da >= 0 else lower).append(a)
            if (da >= 0) != (db >= 0):
                w = da / (da - db); pos = np.r_[pos, [pos[a] + (pos[b] - pos[a]) * w]]; uv = np.r_[uv, [uv[a] + (uv[b] - uv[a]) * w]]
                normal = nrm[a] + (nrm[b] - nrm[a]) * w; nrm = np.r_[nrm, [normal / max(np.linalg.norm(normal), 1e-9)]]
                upper.append(len(pos) - 1); lower.append(len(pos) - 1)
        for polygon, name in ((upper, 'bolt'), (lower, 'body')):
            for k in range(1, len(polygon) - 1): new_tri.append([polygon[0], polygon[k], polygon[k + 1]]); new_label.append(name)
    keep = np.ones(len(tri), bool); keep[pick] = False
    tri = np.r_[tri[keep], np.array(new_tri, np.int64).reshape(-1, 3)]; label = np.r_[label[keep], np.array(new_label, object)]; rest = np.r_[rest[keep], np.ones(len(new_tri), bool)]
    corner = pos[tri].astype(np.float64); centre = corner.mean(axis=1)
    REPORT.setdefault('cut', []).append({'faces': int(len(pick)), 'into': len(new_tri)})
    if not len(pick): print('失败：cut 里有一项没有圈到跨着缝的面，检查 box 和 y'); sys.exit(1)
for name, boxes in RULE.get('skins', {}).items():
    pick = (label == name.split('~')[0]) & np.any([centre_in(box) for box in boxes], axis=0)
    if not pick.any(): print('失败：skins 里的 %s 没有圈到任何面' % name); sys.exit(1)
    label[pick] = name

# ---------------------------------------------------------------- 补平板
PIECES = {}
for name in sorted(set(label)):
    faces = tri[label == name]; used, local = np.unique(faces, return_inverse=True)
    PIECES[name] = [pos[used], nrm[used], uv[used], local.reshape(-1, 3)]
for plate in RULE.get('plates', []):
    p, n, u, t = PIECES[plate['node']]; (x0, x1), (z0, z1), y = plate['x'], plate['z'], plate['y']
    source = PIECES[plate.get('colorNode', plate['node'])]
    colour = source[2][np.argmin(((source[0] - np.array(plate['colorAt'], np.float32)) ** 2).sum(axis=1))]
    quad = np.array([[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]], np.float32); up = plate.get('up', True)
    faces = np.array([[0, 2, 1], [0, 3, 2]] if up else [[0, 1, 2], [0, 2, 3]]) + len(p)
    PIECES[plate['node']] = [np.r_[p, quad], np.r_[n, np.tile(np.array([[0, 1 if up else -1, 0]], np.float32), (4, 1))], np.r_[u, np.tile(colour, (4, 1))], np.r_[t, faces]]
    REPORT.setdefault('plates', []).append({'node': plate['node'], 'uv': colour.round(4).tolist()})

for prism in RULE.get('prisms', []):                # 斜着的方柱：底面、顶面各是一个水平的长方形，前后可以错开（弹匣在握把里的那一截是顺着弹匣的斜度往上长的）
    p, n, u, t = PIECES[prism['node']]; (x0, x1) = prism['x']; (y0, za0, zb0), (y1, za1, zb1) = prism['bottom'], prism['top']
    source = PIECES[prism.get('colorNode', prism['node'])]
    colour = source[2][np.argmin(((source[0] - np.array(prism['colorAt'], np.float32)) ** 2).sum(axis=1))]
    ring = [np.array(c, np.float64) for c in ((x0, y0, za0), (x1, y0, za0), (x1, y0, zb0), (x0, y0, zb0), (x0, y1, za1), (x1, y1, za1), (x1, y1, zb1), (x0, y1, zb1))]
    middle = np.mean(ring, axis=0); co, normal, faces = [], [], []
    for quad in ((0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)):
        q = [ring[i] for i in quad]; face = np.cross(q[1] - q[0], q[2] - q[0]); face /= np.linalg.norm(face)
        if face @ (np.mean(q, axis=0) - middle) < 0: q = q[::-1]; face = -face           # 法线朝外，三角面的绕向跟着法线
        base = len(p) + len(co); co += q; normal += [face] * 4; faces += [[base, base + 1, base + 2], [base, base + 2, base + 3]]
    PIECES[prism['node']] = [np.r_[p, np.array(co, np.float32)], np.r_[n, np.array(normal, np.float32)], np.r_[u, np.tile(colour, (len(co), 1))], np.r_[t, np.array(faces)]]
    REPORT.setdefault('prisms', []).append({'node': prism['node'], 'uv': colour.round(4).tolist()})

# ---------------------------------------------------------------- 写回去：贴图原样带走，网格数据重排
EXTRAS['body'].setdefault('weaponFit', {})['travel'] = RULE.get('travel', {}); EXTRAS['body']['weaponFit']['finish'] = 'glock_p2_split.py'
chunks, views, accessors, meshes, nodes = [], [], [], [], []
def push(data, target=None):
    offset = sum(len(c) for c in chunks); chunks.append(data + b'\0' * ((-len(data)) % 4))
    views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(data), **({'target': target} if target else {})}); return len(views) - 1
def put(array, kind, gl, shape, bounds=False):
    a = np.ascontiguousarray(array, kind); accessors.append({'bufferView': push(a.tobytes(), 34963 if shape == 'SCALAR' else 34962), 'componentType': gl, 'count': len(a) if shape != 'SCALAR' else a.size, 'type': shape})
    if bounds: accessors[-1]['min'], accessors[-1]['max'] = a.min(axis=0).tolist(), a.max(axis=0).tolist()
    return len(accessors) - 1
for name, (p, n, u, t) in PIECES.items():
    primitive = {'attributes': {'POSITION': put(p, 'f4', 5126, 'VEC3', True), 'NORMAL': put(n, 'f4', 5126, 'VEC3'), 'TEXCOORD_0': put(u, 'f4', 5126, 'VEC2')},
                 'indices': put(t.ravel(), 'u2', 5123, 'SCALAR'), 'material': MATERIAL}
    meshes.append({'name': name, 'primitives': [primitive]})
    nodes.append({'name': name, 'mesh': len(meshes) - 1, **({'extras': EXTRAS[name]} if name in EXTRAS else {})})
    REPORT['nodes'][name] = {'triangles': len(t), 'min': p.min(axis=0).round(4).tolist(), 'max': p.max(axis=0).round(4).tolist()}
nodes += EMPTIES
for image in DOC.get('images', []): image['bufferView'] = push(view_bytes(image['bufferView']))
body = b''.join(chunks)
DOC.update({'nodes': nodes, 'meshes': meshes, 'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(body)}], 'scenes': [{'name': 'Scene', 'nodes': list(range(len(nodes)))}], 'scene': 0})
text = json.dumps(DOC, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * ((-len(text)) % 4)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(body)))
    f.write(struct.pack('<I4s', len(text), b'JSON') + text + struct.pack('<I4s', len(body), b'BIN\0') + body)
REPORT['bytes'] = 12 + 8 + len(text) + 8 + len(body); REPORT['triangles'] = int(sum(len(p[3]) for p in PIECES.values()))
print('GLOCK_P2_SPLIT_SUMMARY ' + json.dumps(REPORT, ensure_ascii=False))
