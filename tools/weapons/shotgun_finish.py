# -*- coding: utf-8 -*-
"""
霰弹枪专用：fit_weapon.py 出完成品以后，把里面那块不要的零件（scrap）连同它的网格数据从 GLB 里删掉。

为什么要有它：生成服务在握把后面、枪托下面多做了一块竖着往下挂的板（5.8 厘米宽、3 厘米厚、往下挂 6 厘米多，
背面带一排横槽，像第二块托底板）。设定图里没有这东西，它比枪托尾还低。
fit_weapon.py 只会「切件」，不会「删东西」。所以规格（specs/shotgun.json）里把这块板圈成一个叫 scrap 的零件，
让 fit_weapon.py 照常把它从枪身上切下来、给枪身上的切口封好口；这个脚本再把 scrap 这个节点扔掉。
（先试过照 sniper_prep.py 的办法在原始模型上把那块板的点收拢成一个点：这块板背面是一排深槽，口子不是一圈，收出来是一堆碎片，放弃了。）

做法（不用 Blender，只要 Python 自带的库）：删掉节点、它的网格、网格用到的那几段数据，其余的原样照搬（贴图一个字节不动），重新编号。
要删的节点不在文件里就报错退出（多半是规格里把 scrap 删了或者改了名）。

用法（tools/py-assets 里的 Python，或者任何 Python 3）：
  python tools/weapons/shotgun_finish.py <fit_weapon.py 出的.glb> <输出.glb> [要删的节点名，默认 scrap ...]
输入和输出可以是同一个文件。
"""
import json, struct, sys

sys.stdout.reconfigure(encoding='utf-8')
if len(sys.argv) < 3: print(__doc__); sys.exit(2)
SRC, OUT, DROP = sys.argv[1], sys.argv[2], set(sys.argv[3:] or ['scrap'])

data = open(SRC, 'rb').read()
json_len = struct.unpack_from('<I', data, 12)[0]
doc = json.loads(data[20:20 + json_len]); binary = data[28 + json_len:]

gone_nodes = [i for i, node in enumerate(doc['nodes']) if node.get('name') in DROP]
missing = DROP - {doc['nodes'][i].get('name') for i in gone_nodes}
if missing: print('失败：文件里没有这些节点：%s' % '、'.join(sorted(missing))); sys.exit(1)
for i in gone_nodes:
    if doc['nodes'][i].get('children'): print('失败：节点 %s 下面还挂着别的节点，这个脚本只删叶子' % doc['nodes'][i]['name']); sys.exit(1)

def renumber(count, gone):
    """删掉 gone 里的编号以后，旧编号 → 新编号。"""
    table, k = {}, 0
    for i in range(count):
        if i not in gone: table[i] = k; k += 1
    return table

# 节点
node_map = renumber(len(doc['nodes']), set(gone_nodes))
gone_meshes = {doc['nodes'][i]['mesh'] for i in gone_nodes if 'mesh' in doc['nodes'][i]}
doc['nodes'] = [n for i, n in enumerate(doc['nodes']) if i in node_map]
for node in doc['nodes']:
    if 'children' in node: node['children'] = [node_map[c] for c in node['children'] if c in node_map]
for scene in doc['scenes']: scene['nodes'] = [node_map[c] for c in scene['nodes'] if c in node_map]

# 网格：别的节点还在用的不删
gone_meshes -= {n['mesh'] for n in doc['nodes'] if 'mesh' in n}
triangles = sum(doc['accessors'][p['indices']]['count'] // 3 for m in gone_meshes for p in doc['meshes'][m]['primitives'])
mesh_map = renumber(len(doc['meshes']), gone_meshes)
gone_accessors = {a for m in gone_meshes for p in doc['meshes'][m]['primitives'] for a in [p['indices'], *p['attributes'].values()]}
doc['meshes'] = [m for i, m in enumerate(doc['meshes']) if i in mesh_map]
for node in doc['nodes']:
    if 'mesh' in node: node['mesh'] = mesh_map[node['mesh']]

# 数据段：留下的网格还在用的不删
gone_accessors -= {a for m in doc['meshes'] for p in m['primitives'] for a in [p['indices'], *p['attributes'].values()]}
accessor_map = renumber(len(doc['accessors']), gone_accessors)
gone_views = {doc['accessors'][a]['bufferView'] for a in gone_accessors}
doc['accessors'] = [a for i, a in enumerate(doc['accessors']) if i in accessor_map]
gone_views -= {a['bufferView'] for a in doc['accessors']} | {im['bufferView'] for im in doc.get('images', []) if 'bufferView' in im}
for mesh in doc['meshes']:
    for p in mesh['primitives']:
        p['indices'] = accessor_map[p['indices']]; p['attributes'] = {k: accessor_map[v] for k, v in p['attributes'].items()}
view_map = renumber(len(doc['bufferViews']), gone_views)
chunks, views = [], []
for i, view in enumerate(doc['bufferViews']):
    if i not in view_map: continue
    raw = binary[view.get('byteOffset', 0):view.get('byteOffset', 0) + view['byteLength']]
    offset = sum(len(c) for c in chunks); chunks.append(raw + b'\0' * ((-len(raw)) % 4))
    views.append({**view, 'byteOffset': offset})
doc['bufferViews'] = views
for a in doc['accessors']: a['bufferView'] = view_map[a['bufferView']]
for im in doc.get('images', []):
    if 'bufferView' in im: im['bufferView'] = view_map[im['bufferView']]
blob = b''.join(chunks); doc['buffers'] = [{'byteLength': len(blob)}]

text = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8'); text += b' ' * ((-len(text)) % 4)
with open(OUT, 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(blob)))
    f.write(struct.pack('<I4s', len(text), b'JSON')); f.write(text); f.write(struct.pack('<I4s', len(blob), b'BIN\0')); f.write(blob)
print('删掉了 %s（%d 个三角面），%d → %d 字节，写了 %s' % ('、'.join(sorted(DROP)), triangles, len(data), 12 + 8 + len(text) + 8 + len(blob), OUT))
