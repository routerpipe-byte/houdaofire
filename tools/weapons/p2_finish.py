# -*- coding: utf-8 -*-
"""
P2 霰弹枪专用的收尾：把 fit_weapon.py 的成品（整把枪一个 body）按「本来就互不相连的壳」分成 pump、bolt（规格里写了 loading-gate 的话还有它），不用布尔运算去切。
为什么不用规格里的 parts 让 fit_weapon.py 切：P2 这个模型是一块块单独的壳拼起来的（护木连拉杆一块、枪管一块、弹仓管一块、
抛壳窗里的枪机一块、托弹板一块……共 25 块），而且壳不封闭（1700 多条敞开的边）。按框去切会把穿在护木里的那段弹仓管一起切走，
布尔运算在不封闭的壳上封口也封不严。按壳分正好：护木后拉时底下的弹仓管本来就在，不用补。

不用 Blender，用 tools/py-assets 里的 Python（numpy）。分两步用，中间夹一遍 tools/weapons/tone_glb.py（它按节点名分区调贴图）：

  python p2_finish.py split <fit_weapon 的成品.glb> <规格.json> <中间.glb>
      按规格里的 shells 分零件；再按 skins 把每个零件里不同材料的面拆成临时节点（名字是「零件~材料」，比如 body~stock、pump~forend），
      这样 tone_glb.py 可以按节点名给钢和聚合物各调各的。
  python tools/weapons/tone_glb.py <中间.glb> <规格.json> <调好的.glb>
  python p2_finish.py merge <调好的.glb> <成品.glb>
      把「零件~材料」并回「零件」，成品里只有 body、pump、bolt 三个带网格的节点（三个绘制批次）和 muzzle、eject 两个空节点。

规格里用到的两项（坐标都是游戏坐标：[右, 上, 后]，米）：
  shells：{"零件名": {"within": [[右从,到],[上从,到],[后从,到]], "travel": [..]}}  一块壳的外框整个落在 within 里就归这个零件；travel 只是记进 extras。
  skins： {"材料名": {"part": "零件名", "within": 同上（可不写）, "behind": [[后,上],[后,上]]（可不写）}}
          零件里的面按贴图岛（贴图坐标连在一起的一片面）归类：一片贴图岛的外框整个落在 within 里、并且按面积过半在 behind 那条斜线的后面，就整片归这个材料。
          按贴图岛而不是按单个面分，边界正好落在模型自己的棱线上，不会出锯齿。

狙击枪第二版（specs/sniper-p2.json）加的几样，都是可选的，不写就和原来一样：
  shells 的名字可以写成「零件~分组」（比如 bolt~handle、body~stock）：split 以后是单独的节点，tone_glb.py 可以按它分区调，merge 时并回「零件」。
  shells 的规则里还可以写：
    "atLeast": [宽, 高, 长]   这块壳的外框至少这么大才算（哪项写 null 哪项不管）。大件的 within 里套着别的小壳时用它只挑出大件。
    "drop": true             圈到的壳整块扔掉（生成的模型多长出来的东西，比如第二个拉机柄）。
    "shift": [右, 上, 后]     圈到的壳整块挪这么多米。
"""
import json, struct, sys
import numpy as np

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) < 4 or sys.argv[1] not in ('split', 'merge'):
    print('用法：python p2_finish.py split <fit 成品.glb> <规格.json> <中间.glb>  |  python p2_finish.py merge <调好的.glb> <成品.glb>'); sys.exit(2)
MODE = sys.argv[1]; SRC = sys.argv[2]; OUT = sys.argv[-1]
SPEC = json.load(open(sys.argv[3], encoding='utf-8')) if MODE == 'split' else {}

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
PIECES = []                                        # (节点名, 位置, 法线, 贴图坐标, 三角面的顶点编号)
EMPTIES, EXTRAS, MATERIAL = [], {}, 0
for node in DOC['nodes']:
    if 'mesh' not in node: EMPTIES.append(node); continue
    if any(k in node for k in ('translation', 'rotation', 'scale', 'matrix')): print('失败：带网格的节点 %s 自身有变换' % node.get('name')); sys.exit(1)
    if node.get('extras'): EXTRAS[node['name']] = node['extras']
    for p in DOC['meshes'][node['mesh']]['primitives']:
        at = p['attributes']; MATERIAL = p.get('material', 0)
        PIECES.append((node['name'], accessor(at['POSITION']), accessor(at['NORMAL']), accessor(at['TEXCOORD_0']), accessor(p['indices']).reshape(-1, 3).astype(np.int64)))

def groups_of(keys, tri):
    """顶点按 keys（每个顶点一行）相同的算同一个点，连在一起的三角面分成一组一组；返回每个三角面的组号。"""
    _, same = np.unique(keys, axis=0, return_inverse=True); same = same.ravel(); t = same[tri]
    parent = np.arange(same.max() + 1)
    def find(a):
        while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for a, b, c in t:
        ra, rb, rc = find(a), find(b), find(c); parent[rb] = ra; parent[rc] = ra
    return np.array([find(a) for a in t[:, 0]])
def inside(box, low, high):
    """low~high 这个范围是不是整个落在 box（[[从,到]×3]，哪头是 None 哪头敞开）里。"""
    return all((b is None or ((b[0] is None or low[k] >= b[0]) and (b[1] is None or high[k] <= b[1]))) for k, b in enumerate(box))

REPORT = {'mode': MODE, 'nodes': {}}
if MODE == 'split':
    if len(PIECES) != 1: print('失败：split 要的是 fit_weapon.py 不带 parts 出的成品（只有一个 body）'); sys.exit(1)
    _, pos, nrm, uv, tri = PIECES[0]
    corner = pos[tri]                                                  # 三角面 × 3 个角 × 3
    area = np.linalg.norm(np.cross(corner[:, 1] - corner[:, 0], corner[:, 2] - corner[:, 0]), axis=1) / 2; centre = corner.mean(axis=1)
    shell = groups_of(pos.view(np.uint32).reshape(len(pos), 3), tri)   # 互不相连的壳（位置完全一样的顶点算同一个点）
    chart = groups_of(np.c_[pos.view(np.uint32).reshape(len(pos), 3), uv.view(np.uint32).reshape(len(uv), 2)], tri)   # 贴图岛
    part = np.full(len(tri), 'body', object); REPORT['shells'] = len(np.unique(shell))
    for s in np.unique(shell):
        pick = shell == s; low, high = corner[pick].reshape(-1, 3).min(axis=0), corner[pick].reshape(-1, 3).max(axis=0)
        owners = [name for name, rule in SPEC.get('shells', {}).items() if inside(rule['within'], low, high)
                  and all(m is None or high[k] - low[k] >= m for k, m in enumerate(rule.get('atLeast') or []))]
        if len(owners) > 1: print('失败：有一块壳同时落在 %s 的 within 里（范围 %s ~ %s）' % ('、'.join(owners), low.round(4).tolist(), high.round(4).tolist())); sys.exit(1)
        if owners: part[pick] = owners[0]
    for name in SPEC.get('shells', {}):
        if not (part == name).any(): print('失败：shells 里的 %s 没有圈到任何一块壳，检查 within' % name); sys.exit(1)
    skin = np.full(len(tri), '', object)
    for name, rule in SPEC.get('skins', {}).items():
        want = part == rule['part']; ok = np.ones(len(tri), bool)
        if rule.get('behind'):                                         # 斜线：过两个点 [后, 上]，线后面（后 更大）的才算
            (z0, y0), (z1, y1) = rule['behind']; ok &= centre[:, 2] > z0 + (centre[:, 1] - y0) * (z1 - z0) / (y1 - y0)
        hit = 0
        for c in np.unique(chart[want]):
            pick = (chart == c) & want; span = corner[pick].reshape(-1, 3)
            if rule.get('within') and not inside(rule['within'], span.min(axis=0), span.max(axis=0)): continue
            if area[pick & ok].sum() > area[pick].sum() * .5: skin[pick] = name; hit += 1
        if not hit: print('失败：skins 里的 %s 没有圈到任何面，检查 within / behind' % name); sys.exit(1)
    label = np.array([p + ('~' + s if s else '') for p, s in zip(part, skin)], object)
    PIECES = []
    for name in sorted(set(label)):
        faces = tri[label == name]; used, local = np.unique(faces, return_inverse=True)
        rule = next((r for n, r in SPEC.get('shells', {}).items() if name == n or name.startswith(n + '~')), {})
        if rule.get('drop'): REPORT.setdefault('dropped', {})[name] = len(faces); continue
        PIECES.append((name, pos[used] + np.array(rule.get('shift', [0, 0, 0]), np.float32), nrm[used], uv[used], local.reshape(-1, 3)))
    EXTRAS.setdefault('body', {}).setdefault('weaponFit', {})['travel'] = {name.split('~')[0]: rule['travel'] for name, rule in SPEC.get('shells', {}).items() if rule.get('travel')}
    EXTRAS['body']['weaponFit']['finish'] = 'p2_finish.py'
else:
    merged = {}
    for name, pos, nrm, uv, tri in PIECES:
        base = name.split('~')[0]
        if base in merged:
            p0, n0, u0, t0 = merged[base]; merged[base] = (np.r_[p0, pos], np.r_[n0, nrm], np.r_[u0, uv], np.r_[t0, tri + len(p0)])
        else: merged[base] = (pos, nrm, uv, tri)
    PIECES = [(name, *data) for name, data in sorted(merged.items())]

# ---------------------------------------------------------------- 写回去：贴图原样带走，网格数据重排
chunks, views, accessors, meshes, nodes = [], [], [], [], []
def push(data, target=None):
    offset = sum(len(c) for c in chunks); chunks.append(data + b'\0' * ((-len(data)) % 4))
    views.append({'buffer': 0, 'byteOffset': offset, 'byteLength': len(data), **({'target': target} if target else {})}); return len(views) - 1
def put(array, kind, gl, shape, bounds=False):
    a = np.ascontiguousarray(array, kind); accessors.append({'bufferView': push(a.tobytes(), 34963 if shape == 'SCALAR' else 34962), 'componentType': gl, 'count': len(a) if shape != 'SCALAR' else a.size, 'type': shape})
    if bounds: accessors[-1]['min'], accessors[-1]['max'] = a.min(axis=0).tolist(), a.max(axis=0).tolist()
    return len(accessors) - 1
for name, pos, nrm, uv, tri in PIECES:
    small = len(pos) < 65536
    primitive = {'attributes': {'POSITION': put(pos, 'f4', 5126, 'VEC3', True), 'NORMAL': put(nrm, 'f4', 5126, 'VEC3'), 'TEXCOORD_0': put(uv, 'f4', 5126, 'VEC2')},
                 'indices': put(tri.ravel(), 'u2' if small else 'u4', 5123 if small else 5125, 'SCALAR'), 'material': MATERIAL}
    meshes.append({'name': name, 'primitives': [primitive]})
    nodes.append({'name': name, 'mesh': len(meshes) - 1, **({'extras': EXTRAS[name]} if name in EXTRAS else {})})
    REPORT['nodes'][name] = {'triangles': len(tri), 'min': pos.min(axis=0).round(4).tolist(), 'max': pos.max(axis=0).round(4).tolist()}
nodes += EMPTIES
for image in DOC.get('images', []): image['bufferView'] = push(view_bytes(image['bufferView']))
body = b''.join(chunks)
DOC.update({'nodes': nodes, 'meshes': meshes, 'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(body)}], 'scenes': [{'name': 'Scene', 'nodes': list(range(len(nodes)))}], 'scene': 0})
text = json.dumps(DOC, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * ((-len(text)) % 4)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(body)))
    f.write(struct.pack('<I4s', len(text), b'JSON') + text + struct.pack('<I4s', len(body), b'BIN\0') + body)
REPORT['bytes'] = 12 + 8 + len(text) + 8 + len(body); REPORT['triangles'] = sum(len(p[4]) for p in PIECES)
print('P2_FINISH_SUMMARY ' + json.dumps(REPORT, ensure_ascii=False))
