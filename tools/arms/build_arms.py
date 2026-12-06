"""把生成的那条右前臂（work/gen3d/arm-p2/arm-p2.model.glb，手掌摊平）做成游戏里第一人称用的几个固定手形。
用法：blender -b --python-exit-code 1 -P tools/arms/build_arms.py -- <原始.glb> <输出.glb> [--tris 每条手臂的三角面数，默认 5800] [--only 手形,手形]

做的事：
 1. 读进来、把贴图接缝上重合的点并掉。
 2. 照 skeleton.json 里的关节位置给每个点算「跟着哪根骨头动」（不用 Blender 的自动权重，不开界面时它不可靠）：
    指缝以外的部分先按「连不连在一起」分清是哪根手指，指根到指缝之间按离各手指中心线的远近匀着过渡；
    一根手指上相邻两节在关节前后各过渡一小段；拇指按离拇指中心线的远近；手腕以上跟小臂。
 3. 照 poses.json 里的角度把每个手形摆出来（自己算线性混合蒙皮，手掌不动，小臂和手指相对它转），袖子顺手拉长、收一点。
    摆之前先把手沿手心手背方向压薄（原模型的手掌有 5 厘米厚，握不住刀柄和握把）。
 4. 换到游戏的坐标、缩到真实大小（手腕到中指尖 0.19 米）：导出后是 three.js 的 x 右、y 上、z 后，
    手指朝 -z、手背朝 +y、拇指朝 -x（右手手心朝下平伸出去的样子），原点在掌心的皮面上。左手在游戏里镜像。
 5. 每个手形各自减面（手和袖子是两个壳，分开减再合并，面数大头留给手）、平滑着色，贴图缩小，导出成一个 glb：节点名 arm-<手形>，自带属性 wrist / elbow（手腕中心、袖子肘那头的中心，同一套坐标）。
"""
import bpy, bmesh, sys, json, os, math
import numpy as np

args = sys.argv[sys.argv.index("--") + 1:]
SRC, OUT = args[0], args[1]
opt = lambda name, default: args[args.index(name) + 1] if name in args else default
TRIS = int(opt("--tris", 5800)); ONLY = opt("--only", "")
HERE = os.path.dirname(os.path.abspath(__file__))
SK = json.load(open(os.path.join(HERE, "skeleton.json"), encoding="utf-8"))
POSES = json.load(open(os.path.join(HERE, "poses.json"), encoding="utf-8")); POSES.pop("note", None)
FINGERS = ["index", "middle", "ring", "pinky"]
HAND_LENGTH = .19          # 手腕到中指尖，米
SLEEVE_FROM, SLEEVE_STRETCH, SLEEVE_SLIM = -.10, 1.75, .88   # 袖子从 y 多少往肘那头拉长几倍、截面收到几成
HAND_THIN, THIN_PLANE = .74, .04   # 手压薄到几成、绕原始 x 等于多少的平面压
SLEEVE_TRIS = 1300         # 每条手臂的三角面里分给袖子的（其余给手）
V = lambda p: np.array(p, float)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC, merge_vertices=True)
src = [o for o in bpy.data.objects if o.type == "MESH"][0]
bpy.context.view_layer.objects.active = src; src.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
me = src.data
N = len(me.vertices)
co = np.empty(N * 3); me.vertices.foreach_get("co", co); co = co.reshape(N, 3)
edges = np.empty(len(me.edges) * 2, int); me.edges.foreach_get("vertices", edges); edges = edges.reshape(-1, 2)
print("SRC verts", N, "tris", sum(len(p.vertices) - 2 for p in me.polygons), "min", co.min(0).round(3), "max", co.max(0).round(3))

sm = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))

def polyline(P, pts):
    """每个点到折线的最近距离，和它在折线上的位置（从起点量的长度；两头按首尾两段的延长线算，可以是负的或超过全长）"""
    best = np.full(len(P), 1e9); arc = np.zeros(len(P)); start = 0.
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]; ab = b - a; L = np.linalg.norm(ab); t = (P - a) @ ab / (L * L)
        tc = np.clip(t, 0, 1); d = np.linalg.norm(P - (a + tc[:, None] * ab), axis=1)
        s = np.where((i == 0) & (t < 0) | (i == len(pts) - 2) & (t > 1), t, tc) * L + start
        closer = d < best; best = np.where(closer, d, best); arc = np.where(closer, s, arc); start += L
    return best, arc

def groups(mask):
    """mask 里的点按边连通分组，返回每个点的组号（不在里面的是 -1）"""
    parent = np.arange(N)
    def find(a):
        while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
        return a
    for a, b in edges[mask[edges[:, 0]] & mask[edges[:, 1]]]:
        ra, rb = find(a), find(b)
        if ra != rb: parent[ra] = rb
    return np.array([find(i) if mask[i] else -1 for i in range(N)])

# 袖子是单独的一块壳（连同袖口上的小零碎）：整块都在手腕以上。它和手分开减面，各有各的预算，再并回一个网格
shell = groups(np.ones(N, bool)); isSleeve = np.zeros(N, bool)
for c in np.unique(shell):
    members = shell == c
    if co[members, 1].max() < .03: isSleeve |= members
print("sleeve verts", int(isSleeve.sum()), "hand verts", int((~isSleeve).sum()))


# 生成出来的手偏厚（手指 3 厘米厚、2.2 厘米宽，掌心到手背 5 厘米），握拳时手指圈不出放刀柄的空当。
# 把手（不含袖子）沿手心—手背方向压薄到 HAND_THIN，手腕以上渐变回原样；关节位置跟着一起压。
thin = lambda p: np.concatenate([(THIN_PLANE + (p[..., :1] - THIN_PLANE) * (1 - (1 - HAND_THIN) * sm(0., .09, p[..., 1:2]))), p[..., 1:]], -1)
co[~isSleeve] = thin(co[~isSleeve])
for key in ("wrist", "palm", "thumb", "index", "middle", "ring", "pinky"): SK[key] = thin(np.array(SK[key], float)).tolist()

# ---- 权重 ----
BONES = ["forearm", "hand"] + [f"thumb{i}" for i in range(3)] + [f"{f}{i}" for f in FINGERS for i in range(3)]
W = np.zeros((N, len(BONES))); B = {n: i for i, n in enumerate(BONES)}
chains = {f: [V(p) for p in SK[f]] for f in FINGERS + ["thumb"]}

# 拇指：离拇指中心线近、又在掌心这一面的点
dT, sT = polyline(co, chains["thumb"]); LT = [np.linalg.norm(chains["thumb"][i + 1] - chains["thumb"][i]) for i in range(3)]
thumbShare = sm(.058, .036, dT) * sm(.042, .022, co[:, 0]) * sm(-.25 * LT[0], .55 * LT[0], sT)
# 拇指尖那一截离食指够远，整块都算拇指（不然手套拇指背面靠手背那边的点会被上面 x 的门槛漏掉）
thumbShare = np.maximum(thumbShare, sm(.05, .035, dT) * sm(LT[0] * .9, LT[0] * 1.15, sT))
u1 = sm(LT[0] - .022, LT[0] + .022, sT); u2 = sm(LT[0] + LT[1] - .018, LT[0] + LT[1] + .018, sT)
W[:, B["thumb0"]] = thumbShare * (1 - u1); W[:, B["thumb1"]] = thumbShare * u1 * (1 - u2); W[:, B["thumb2"]] = thumbShare * u1 * u2

# 四指：指缝以外按连通分清是谁的
WEB = .325
comp = groups((co[:, 1] > WEB) & (thumbShare < .5)); label = np.full(N, -1)
for c in np.unique(comp[comp >= 0]):
    members = comp == c
    if members.sum() < 150: continue
    center = co[members].mean(0); label[members] = int(np.argmin([polyline(center[None], chains[f])[0][0] for f in FINGERS]))
seeds = np.where(label >= 0)[0]
print("finger seeds", [int((label == i).sum()) for i in range(4)])
# 没分到的点（铆钉之类的小碎块、指缝附近）跟离它最近的已分好的点走
todo = np.where((label < 0) & (co[:, 1] > .27))[0]; near = np.empty(len(todo), int)
for i in range(0, len(todo), 512):
    chunk = co[todo[i:i + 512]]; near[i:i + 512] = seeds[np.argmin(((chunk[:, None, :] - co[seeds][None]) ** 2).sum(2), axis=1)]
hard = np.zeros((N, 4)); hard[seeds, label[seeds]] = 1; hard[todo, label[near]] = 1
dist = np.stack([polyline(co, chains[f])[0] for f in FINGERS], 1); arcs = np.stack([polyline(co, chains[f])[1] for f in FINGERS], 1)
soft = np.exp(-(dist / .022) ** 2); soft /= soft.sum(1, keepdims=True) + 1e-12
mix = sm(.285, .325, co[:, 1])[:, None]; share = soft * (1 - mix) + hard * mix
rest = 1 - thumbShare
for k, f in enumerate(FINGERS):
    L = [np.linalg.norm(chains[f][i + 1] - chains[f][i]) for i in range(3)]; s = arcs[:, k]
    a0 = sm(-.034, .03, s); a1 = sm(L[0] - .02, L[0] + .02, s); a2 = sm(L[0] + L[1] - .016, L[0] + L[1] + .016, s)
    W[:, B[f + "0"]] = rest * share[:, k] * a0 * (1 - a1); W[:, B[f + "1"]] = rest * share[:, k] * a0 * a1 * (1 - a2); W[:, B[f + "2"]] = rest * share[:, k] * a0 * a1 * a2
left = 1 - W.sum(1); hand = sm(.025, .085, co[:, 1])
W[:, B["hand"]] = left * hand; W[:, B["forearm"]] = left * (1 - hand)
assert abs(W.sum(1) - 1).max() < 1e-6

# ---- 摆手形 ----
def rot(axis, deg):
    a = V(axis) / np.linalg.norm(axis); t = math.radians(deg); K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    return np.eye(3) + math.sin(t) * K + (1 - math.cos(t)) * K @ K

def about(point, R):
    M = np.eye(4); M[:3, :3] = R; M[:3, 3] = point - R @ point; return M

def pose_matrices(pose):
    M = {"hand": np.eye(4)}
    wrist = V(SK["wrist"]); w = pose["wrist"]; along = V(SK["wrist"]) - V(SK["elbow"])
    # 手掌不动，小臂反着转
    R = rot([0, 0, 1], w.get("flex", 0)) @ rot([1, 0, 0], w.get("dev", 0))
    M["forearm"] = about(wrist, R.T @ rot(along, w.get("twist", 0)))
    for f in FINGERS:
        p = chains[f]; flex0, flex1, flex2, spread, twist = (list(pose["fingers"][f]) + [0, 0])[:5]
        d = p[1] - p[0]; hinge = np.cross([1, 0, 0], d); hinge /= np.linalg.norm(hinge)
        M[f + "0"] = about(p[0], rot([1, 0, 0], spread) @ rot(hinge, flex0) @ rot(d, twist))
        M[f + "1"] = M[f + "0"] @ about(p[1], rot(hinge, flex1)); M[f + "2"] = M[f + "1"] @ about(p[2], rot(hinge, flex2))
    parent = np.eye(4)
    for i in range(3):
        R = np.eye(3)
        for axis, deg in pose["thumb"][i]: R = R @ rot(axis, deg)
        parent = parent @ about(chains["thumb"][i], R); M[f"thumb{i}"] = parent
    return M

def posed(pose):
    M = pose_matrices(pose); h = np.concatenate([co, np.ones((N, 1))], 1); out = np.zeros((N, 3))
    for name, i in B.items(): out += W[:, i:i + 1] * (h @ M[name].T)[:, :3]
    tf = lambda name, p: (M[name] @ np.append(V(p), 1))[:3]
    return out, tf

rawY = co[:, 1].copy()
# 袖子拉长、收细：在摆手形之前对小臂上的点做（沿原始的 y），只动完全跟小臂的那部分
axisX = lambda y: np.interp(y, [V(SK["elbow"])[1], 0], [V(SK["elbow"])[0], .01]); axisZ = lambda y: np.interp(y, [V(SK["elbow"])[1], 0], [V(SK["elbow"])[2], -.025])
sleeve = sm(.02, -.03, co[:, 1]) * (W[:, B["forearm"]] > .999)
slim = 1 - (1 - SLEEVE_SLIM) * sleeve * sm(-.02, -.2, co[:, 1])
co[:, 0] = axisX(co[:, 1]) + (co[:, 0] - axisX(co[:, 1])) * slim; co[:, 2] = axisZ(co[:, 1]) + (co[:, 2] - axisZ(co[:, 1])) * slim
co[:, 1] = np.where(co[:, 1] < SLEEVE_FROM, SLEEVE_FROM + (co[:, 1] - SLEEVE_FROM) * SLEEVE_STRETCH, co[:, 1])
elbowRaw = V(SK["elbow"]); elbowRaw[1] = SLEEVE_FROM + (elbowRaw[1] - SLEEVE_FROM) * SLEEVE_STRETCH

# 掌心皮面：掌心那一点附近、不属于拇指的点里最靠掌心一侧的
palm = V(SK["palm"]); nearPalm = (np.hypot(co[:, 1] - palm[1], co[:, 2] - palm[2]) < .02) & (thumbShare < .05)
palm[0] = np.percentile(co[nearPalm, 0], 3); print("palm surface x", round(palm[0], 4))
SCALE = HAND_LENGTH / (V(SK["middle"][3])[1] - V(SK["wrist"])[1])
TO_GAME = np.array([[0, 0, -1], [0, 1, 0], [1, 0, 0]], float)   # 原始 → Blender 里的最终朝向（导出时 Blender 的 y 变成 three 的 -z、z 变成 y）
final = lambda p: (TO_GAME @ (np.asarray(p) - palm).T).T * SCALE
three = lambda p: [round(float(v), 5) for v in (p[0], p[2], -p[1])]
print("scale", round(SCALE, 4))

# 贴图缩小
for image in bpy.data.images:
    if not image.size[0]: continue
    target = 1024 if "ORM" in image.name else 2048
    if image.size[0] > target: image.scale(target, target)
    print("image", image.name, tuple(image.size))

# ---- 袖子颜色拉平 ----
# 生成出来的袖子朝手背那面是浅灰、朝手心那面几乎全黑（服务自己编的背面）。游戏里托护木的手是手心朝上的，
# 握把的手是侧着的，于是换一把枪袖子就换一个颜色。这里只对袖子的贴图做：把大片的明暗拉到同一个灰度，褶皱这些细节留着。
# 第一版是在贴图平面上做模糊求「大片明暗」，结果贴图是打碎了排的，相邻的碎片互相串，游戏里袖子成了一片片浅灰三角；现在按三维位置求。
SLEEVE_TONE = float(opt("--sleeve-tone", .2))
def flatten_sleeve():
    bsdf = next(n for n in me.materials[0].node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    img = bsdf.inputs["Base Color"].links[0].from_node.image; w, h = img.size
    px = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(px); px = px.reshape(h, w, 4)
    uv = np.empty(len(me.loops) * 2); me.uv_layers.active.data.foreach_get("uv", uv); uv = uv.reshape(-1, 2)
    lv = np.empty(len(me.loops), int); me.loops.foreach_get("vertex_index", lv)
    me.calc_loop_triangles(); tl = np.empty(len(me.loop_triangles) * 3, int); me.loop_triangles.foreach_get("loops", tl); tl = tl.reshape(-1, 3)
    onSleeve = isSleeve[lv[tl[:, 0]]]; lum = px[..., :3] @ np.array([.3, .59, .11], np.float32)
    # 每个袖子上的点：它周围一小片布（三维空间里 3 厘米上下，不是贴图上的邻居——贴图是打碎了排的）平均有多亮
    T = tl[onSleeve]; P = uv[T] * [w, h] - .5; cen = P.mean(1)
    triLum = lum[np.clip(cen[:, 1].round().astype(int), 0, h - 1), np.clip(cen[:, 0].round().astype(int), 0, w - 1)]
    vs = np.where(isSleeve)[0]; slot = np.full(N, -1); slot[vs] = np.arange(len(vs))
    acc = np.zeros(len(vs)); cnt = np.zeros(len(vs))
    for k in range(3): np.add.at(acc, slot[lv[T[:, k]]], triLum); np.add.at(cnt, slot[lv[T[:, k]]], 1)
    own = acc / np.maximum(cnt, 1); pos = co[vs]; low = np.empty(len(vs))
    for i in range(0, len(vs), 256):
        wgt = np.exp(-((pos[i:i + 256, None, :] - pos[None]) ** 2).sum(2) / (2 * .03 ** 2)) * (cnt > 0); low[i:i + 256] = (wgt * own).sum(1) / wgt.sum(1)
    print("sleeve tone before", np.percentile(low, [5, 25, 50, 75, 95]).round(3))
    vGain = np.clip(SLEEVE_TONE / np.maximum(low, .03), .4, 6)
    gain = np.ones((h, w)); done = np.zeros((h, w), bool)
    def paint(tris, slack, gains):
        for (a, b, c), g in zip(uv[tris] * [w, h] - .5, gains):
            x0, x1 = int(max(0, math.floor(min(a[0], b[0], c[0]) - slack))), int(min(w - 1, math.ceil(max(a[0], b[0], c[0]) + slack)))
            y0, y1 = int(max(0, math.floor(min(a[1], b[1], c[1]) - slack))), int(min(h - 1, math.ceil(max(a[1], b[1], c[1]) + slack)))
            area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if x1 < x0 or y1 < y0 or abs(area) < 1e-9: continue
            X, Y = np.meshgrid(np.arange(x0, x1 + 1), np.arange(y0, y1 + 1)); inside = np.ones(X.shape, bool); bary = []
            for p, q in ((b, c), (c, a), (a, b)):
                e = (q[0] - p[0]) * (Y - p[1]) - (q[1] - p[1]) * (X - p[0]); bary.append(e / area)
                inside &= np.sign(area) * e / (math.hypot(q[0] - p[0], q[1] - p[1]) + 1e-9) >= -slack
            if g is None: gain[y0:y1 + 1, x0:x1 + 1][inside] = 1; done[y0:y1 + 1, x0:x1 + 1] |= inside; continue
            value = np.clip(bary[0] * g[0] + bary[1] * g[1] + bary[2] * g[2], min(g), max(g))
            gain[y0:y1 + 1, x0:x1 + 1][inside] = value[inside]; done[y0:y1 + 1, x0:x1 + 1] |= inside
    G = vGain[slot[lv[T]]]
    paint(T, 2.5, G); paint(tl[~onSleeve], .5, [None] * int((~onSleeve).sum())); paint(T, .5, G)   # 先连边上多涂一圈（防接缝），手那边的贴图不许碰，最后袖子自己的三角面按准的再涂一遍
    # 碎片之间的留边也要跟着改（游戏里缩小了采样会采到留边，不改就是一圈圈浅灰的边）：往外一圈圈地抄旁边已经定好的值
    for _ in range(16):
        todo = ~done; total = np.zeros((h, w)); n = np.zeros((h, w))
        for axis, step in ((0, 1), (0, -1), (1, 1), (1, -1)):
            total += np.roll(gain * done, step, axis); n += np.roll(done, step, axis)
        fill = todo & (n > 0); gain[fill] = total[fill] / n[fill]; done |= fill
    grey = lum[..., None] * gain[..., None]                      # 顺手去掉偏色：袖子是中性的灰
    px[..., :3] = np.where((done & (gain != 1))[..., None], np.clip(grey, 0, 1), px[..., :3])
    after = px[..., :3] @ np.array([.3, .59, .11], np.float32)
    print("sleeve tone after", np.percentile(after[np.clip(cen[:, 1].round().astype(int), 0, h - 1), np.clip(cen[:, 0].round().astype(int), 0, w - 1)], [5, 25, 50, 75, 95]).round(3))
    img.pixels.foreach_set(px.ravel()); img.update(); img.pack()
    dump = opt("--dump-tex", "")
    if dump: img.save(filepath=os.path.abspath(dump))
flatten_sleeve()

def part(obj, keep, budget, name):
    """复制 obj，只留 keep 里的点，减到 budget 个三角面"""
    piece = obj.copy(); piece.data = obj.data.copy(); piece.name = name; bpy.context.scene.collection.objects.link(piece)
    bm = bmesh.new(); bm.from_mesh(piece.data); bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if not keep[v.index]], context="VERTS"); bm.to_mesh(piece.data); bm.free()
    tris = sum(len(q.vertices) - 2 for q in piece.data.polygons)
    bpy.ops.object.select_all(action="DESELECT"); piece.select_set(True); bpy.context.view_layer.objects.active = piece
    mod = piece.modifiers.new("decimate", "DECIMATE"); mod.ratio = min(1, budget / tris); mod.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
    return piece

made = []
for name, pose in POSES.items():
    if (name not in ONLY.split(",")) if ONLY else name == "flat": continue   # 摊平的原样只在点名要时才出（核对用），游戏不用
    p, tf = posed(pose)
    whole = src.copy(); whole.data = me.copy(); bpy.context.scene.collection.objects.link(whole)
    whole.data.vertices.foreach_set("co", final(p).ravel())
    for attr in ("custom_normal", "sharp_edge", "sharp_face"):
        if attr in whole.data.attributes: whole.data.attributes.remove(whole.data.attributes[attr])
    whole.data.polygons.foreach_set("use_smooth", [True] * len(whole.data.polygons)); whole.data.update()
    tris = sum(len(q.vertices) - 2 for q in whole.data.polygons)
    obj = part(whole, ~isSleeve, TRIS - SLEEVE_TRIS, "arm-" + name); cloth = part(whole, isSleeve, SLEEVE_TRIS, "sleeve")
    handTris = sum(len(q.vertices) - 2 for q in obj.data.polygons); sleeveTris = sum(len(q.vertices) - 2 for q in cloth.data.polygons)
    bpy.ops.object.select_all(action="DESELECT"); obj.select_set(True); cloth.select_set(True); bpy.context.view_layer.objects.active = obj
    bpy.ops.object.join(); bpy.data.objects.remove(whole); obj.data.name = obj.name
    obj["wrist"] = three(final(tf("forearm", SK["wrist"]))); obj["elbow"] = three(final(tf("forearm", elbowRaw)))
    after = sum(len(q.vertices) - 2 for q in obj.data.polygons); c = np.array([v.co[:] for v in obj.data.vertices])
    print("POSE   hand tris", handTris, "sleeve tris", sleeveTris)
    print("POSE", name, "tris", tris, "->", after, "wrist", obj["wrist"][:], "elbow", obj["elbow"][:], "min", c.min(0).round(3), "max", c.max(0).round(3))
    made.append(obj)
bpy.data.objects.remove(src)
bpy.ops.object.select_all(action="DESELECT")
for obj in made: obj.select_set(True)
os.makedirs(os.path.dirname(os.path.abspath(OUT)), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_yup=True, export_apply=True, use_selection=True,
                          export_image_format="JPEG", export_jpeg_quality=90, export_extras=True, export_tangents=False)
print("WROTE", OUT, os.path.getsize(OUT))
