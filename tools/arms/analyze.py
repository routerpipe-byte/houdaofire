"""量原始手臂：有几块互不相连的壳；把手指根以外的部分按连通分成几根手指，打印每根手指沿长度方向的中心线和粗细。
build_arms.py 里辅助骨架的关节位置就是照这里打印的数定的。
用法：blender -b -P tools/arms/analyze.py -- <模型.glb> [切在 y 多少，默认 0.325]"""
import bpy, sys
import numpy as np
args = sys.argv[sys.argv.index("--") + 1:]
cut = float(args[1]) if len(args) > 1 else .325
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=args[0])
o = [o for o in bpy.data.objects if o.type == "MESH"][0]; me = o.data
co = np.array([o.matrix_world @ v.co for v in me.vertices])
edges = np.array([e.vertices[:] for e in me.edges])

def components(mask):
    """mask 里的点按边连通分组，返回每个点的组号（不在 mask 里的是 -1）"""
    parent = np.arange(len(co))
    def find(a):
        while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for a, b in edges:
        if mask[a] and mask[b]:
            ra, rb = find(a), find(b)
            if ra != rb: parent[ra] = rb
    roots = np.array([find(i) if mask[i] else -1 for i in range(len(co))])
    return roots

# 位置重合的点先并起来（贴图接缝处模型是断开的）
key = np.round(co / 1e-5).astype(np.int64); _, inv = np.unique(key, axis=0, return_inverse=True)
inv = inv.ravel(); first = {}
weld = []
for i, k in enumerate(inv):
    if k in first: weld.append((first[k], i))
    else: first[k] = i
if weld: edges = np.concatenate([edges, np.array(weld)])
print("verts", len(co), "welded pairs", len(weld))
roots = components(np.ones(len(co), bool))
ids, counts = np.unique(roots, return_counts=True)
print("SHELLS", len(ids))
for i, c in sorted(zip(ids, counts), key=lambda t: -t[1])[:20]:
    s = co[roots == i]; print("  shell n=%5d min %s max %s" % (c, s.min(0).round(3), s.max(0).round(3)))
roots = components(co[:, 1] > cut)
ids, counts = np.unique(roots[roots >= 0], return_counts=True)
print("BEYOND y>", cut)
for i, c in sorted(zip(ids, counts), key=lambda t: -t[1])[:8]:
    s = co[roots == i]
    if c < 40: continue
    print(" part n=%5d min %s max %s" % (c, s.min(0).round(3), s.max(0).round(3)))
    # 主轴
    mean = s.mean(0); u, sv, vt = np.linalg.svd(s - mean, full_matrices=False); axis = vt[0] * np.sign(vt[0][1])
    t = (s - mean) @ axis
    print("   axis", axis.round(3), "len", round(t.max() - t.min(), 3), "tip", (mean + axis * t.max()).round(3))
    for k in range(8):
        a = t.min() + (t.max() - t.min()) * k / 8; b = t.min() + (t.max() - t.min()) * (k + 1) / 8
        q = s[(t >= a) & (t < b)]
        if len(q): print("   %d c %s  x %.3f..%.3f  z %.3f..%.3f" % (k, q.mean(0).round(3), q[:, 0].min(), q[:, 0].max(), q[:, 2].min(), q[:, 2].max()))
