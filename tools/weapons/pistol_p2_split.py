# -*- coding: utf-8 -*-
"""
P2 手枪专用的分零件：把 fit_weapon.py 的成品（整把枪一个 body）分成 body、bolt（整个套筒）、magazine，不用布尔运算。

为什么不能直接用 p2_finish.py 的 shells：P2 手枪按「共用一个点」算只有 11 块壳，套筒、底把、弹匣全粘在最大的那一块里。
量下来（work/weapons/pistol-p2/tools/comp.py、bridge.py）：
  - 按「共用一条边」算，弹匣是单独的一块（818 面，握把里面有完整的弹匣身），照门、准星、击锤、扳机、几个拨杆也各是一块；
  - 套筒和底把还连着，但只在几处：枪口下面那段（复进簧筒）和防尘盖是同一根管子接下来的，套筒后脸和底把尾部有一圈连着的面，
    中间沿着那条缝只有零星几条共用的边。套筒底、底把顶各有各的面，所以按面归类就行，不用切三角面。

用 tools/py-assets 里的 Python（numpy）。分两步用，中间夹一遍 tools/weapons/tone_glb.py：

  python pistol_p2_split.py split <fit_weapon 的成品.glb> <规格.json> <中间.glb>
  python tools/weapons/tone_glb.py <中间.glb> <规格.json> <调好的.glb>
  python tools/weapons/p2_finish.py merge <调好的.glb> <成品.glb>        （把「零件~材料」并回「零件」，和霰弹枪用的是同一步）

规格里的 pistolSplit 一项（坐标都是游戏坐标 [右, 上, 后]，米；范围 [[右从,到],[上从,到],[后从,到]]，哪头写 null 哪头敞开）：
  blocks：{"节点名": [范围, ...]}   按「共用一条边」连成的一块，外框整个落在其中一个范围里，就整块归这个节点。
          节点名可以带「~材料」（比如 body~steel），tone_glb.py 好按节点名单独调，最后由 merge 并回去。
  seam：  {"above": 高度, "ahead": 后, "flat": 余量}   没被 blocks 圈走的面里：面心在 ahead 前面的（枪口下面那段）归 bolt；
          面心高于 above 的归 bolt；三个角的高度都在 above ± flat 之内的面看朝向：朝下的是套筒底（bolt），朝上的是底把顶（body）。
  keep：  [范围, ...]   面心落在这些范围里的面不管上面怎么判都留在 body（套筒后面粘着的底把尾部）。
  take：  [范围, ...]   面心落在这些范围里的面不管上面怎么判都归 bolt（keep 比它优先）。
  cut：   [{"box": 范围, "y": 高度}]   面心落在 box 里、又跨着这个高度的面（blocks 圈走的不算）在这个高度切成两半：上半归 bolt，下半归 body。
          套筒后脸正中那道击锤槽的两片侧壁是一上一下通着的大三角面，不切的话套筒后退时后脸下面挂着两颗尖牙。
  skins： {"节点名~材料": [范围, ...]}   分完以后，这个节点里面心落在范围里的面改挂到「节点名~材料」下面（给 tone_glb.py 分区用）。
  plates：[{"node": 节点名, "y": 高度, "x": [右从, 到], "z": [后从, 到], "up": true/false, "colorAt": [右, 上, 后]}]
          补一块水平的平板（两个三角面），朝上或朝下，颜色取 node 表面上离 colorAt 最近的那个点的贴图坐标。
          套筒后退以后底把顶上露出来的洞、套筒底的洞用它盖。
  travel：只记进 extras 给接入的人看。
"""
import json, struct, sys
import numpy as np

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) != 5 or sys.argv[1] != 'split':
    print('用法：python pistol_p2_split.py split <fit 成品.glb> <规格.json> <中间.glb>'); sys.exit(2)
SRC, OUT = sys.argv[2], sys.argv[4]
SPEC = json.load(open(sys.argv[3], encoding='utf-8')); RULE = SPEC['pistolSplit']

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

# ---------------------------------------------------------------- 写回去：贴图原样带走，网格数据重排
EXTRAS['body'].setdefault('weaponFit', {})['travel'] = RULE.get('travel', {}); EXTRAS['body']['weaponFit']['finish'] = 'pistol_p2_split.py'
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
print('PISTOL_P2_SPLIT_SUMMARY ' + json.dumps(REPORT, ensure_ascii=False))
