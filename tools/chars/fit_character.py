"""把图生 3D 服务给的、已经绑好骨骼的人物（Mixamo 叫法）收拾成游戏能直接用的 GLB。

用法（不开界面）：
  blender.exe -b -P pure/tools/chars/fit_character.py -- <绑好骨骼的.glb> <输出.glb>
      [--preview <预览图文件夹，绝对路径>] [--tris 12000] [--verts 8000] [--height 1.81] [--samples 40]
      [--arm 0.56] [--leg 0.81] [--rigid-red LeftArm] [--fingers 1.0] [--detail-normal 0.5]
  现在两个人物的做法：特警不带额外参数；匪徒带 --rigid-red LeftArm（左臂的红臂章）。输出放 pure/public/assets/characters/own/，
  之后把 soldierRoster.ts 里 SOLDIER_MODELS 的 bytes 改成新文件的大小。

做的事：
  1. 导入，确认只有一副骨架、一个蒙皮网格。
  2. 骨头名去掉 mixamorig: 前缀（游戏对原创人物会自己加，见 soldierRoster.ts）。
  3. 多余的骨头（*_End、手指第 4 节）的权重并回父骨头，然后删掉；留下 52 根。
  4. 转到游戏要的朝向（Blender 里脚尖朝 -Y、左手在 +X，导出后就是脚尖朝 +Z）、缩到 1.81 米、脚踩 z=0、胯在 x=y=0。
     腿骨（大腿 + 小腿）短于 --leg 的拉长到这个数（拉完整个人再缩回身高）：走路步幅跟腿骨长走，短了步幅过不了测试的下限。
     手臂（上臂 + 前臂）短于 --arm 的拉长到这个数：生成的人物手臂偏短，端枪时够不着护木，枪会被拉回胸前。
     权重修补：衣领后片不跟着脖子转；腋下躯干侧面不跟着手臂走；
     --rigid-red 指定的骨头上的红色饰物（臂章的结）整块只跟这一根骨头，伸出去的结和飘带压回臂章那一圈上。
  5. 胯、脊柱、脖子、头的骨头自身的轴摆成「X 朝左、Y 朝上、Z 朝前」：游戏抬头低头是按骨头自己的 X 轴转的（characters.ts）。
  6. 清网格（碎片、小洞）、手指加密一次（生成的手指每节只有几个顶点，一弯就成棱片）、减面（头和手少减）、每个顶点最多 4 个权重并归一。
  7. 贴图缩到 颜色 2048 / 法线 1024 / 粗糙金属 1024，粗糙度略抬高（服务给的偏亮），金属清零；一个材质。
     服务给的法线图是平的：从颜色贴图的明暗里提一层细小的凹凸叠上去（--detail-normal，头部和皮肤不加）。
  8. 可选：用 Cycles 渲染预览图（站姿三面、头/手/靴子近景、端枪的大致姿势、握拳）。
  9. 导出 GLB（不带动作、不压缩），打印一行 JSON 汇总。
保留服务生成的 A 字站姿当绑定姿势；动作用游戏现有的 locomotion.glb。
"""
import bpy, bmesh, sys, os, re, json, math, struct, time, tempfile
import numpy as np
from mathutils import Vector, Matrix, Quaternion

started = time.time()
argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def opt(name, default=None):
    return argv[argv.index(name) + 1] if name in argv else default
positional = [a for i, a in enumerate(argv) if not a.startswith('--') and (i == 0 or not argv[i - 1].startswith('--'))]
if len(positional) < 2:
    print(__doc__); sys.exit(2)
SRC, OUT = os.path.abspath(positional[0]), os.path.abspath(positional[1])
PREVIEW = opt('--preview'); PREVIEW = os.path.abspath(PREVIEW) if PREVIEW else None
TRIS = int(opt('--tris', 12000)); VERTS = int(opt('--verts', 8000)); HEIGHT = float(opt('--height', 1.81)); SAMPLES = int(opt('--samples', 40))
LEG = float(opt('--leg', .81)) * HEIGHT / 1.81
DETAIL_NORMAL = float(opt('--detail-normal', .5))     # 0 = 不加；0.5 是布纹、缝线在侧光下刚看得出起伏；到 1 头盔会像被砸出坑、皮肤像鳞片
ARM = float(opt('--arm', .56)) * HEIGHT / 1.81; RIGID_RED = opt('--rigid-red'); FINGERS_SMOOTH = float(opt('--fingers', 1.0))   # --fingers 0 不加密手指
NAME = os.path.splitext(os.path.basename(OUT))[0]
WORK = os.path.join(PREVIEW, 'tex') if PREVIEW else tempfile.mkdtemp(prefix='fitchar-')
os.makedirs(WORK, exist_ok=True); os.makedirs(os.path.dirname(OUT), exist_ok=True)
DEG = math.pi / 180
def fail(message):
    print('FIT-ERROR ' + message); sys.exit(1)
def log(*a): print('FIT', *a)

# ───────────────────────── 1. 导入 ─────────────────────────
bpy.ops.wm.read_factory_settings(use_empty=True)
# bone_heuristic='BLENDER'：骨头自身的轴原样保留，不让导入器为了好看去改
bpy.ops.import_scene.gltf(filepath=SRC, bone_heuristic='BLENDER', merge_vertices=True)
scene = bpy.context.scene
arms = [o for o in scene.objects if o.type == 'ARMATURE']
if len(arms) != 1: fail('要求正好一副骨架，实际 %d 副' % len(arms))
arm = arms[0]
skinned = [o for o in scene.objects if o.type == 'MESH' and any(m.type == 'ARMATURE' for m in o.modifiers)]
for o in [o for o in scene.objects if o not in skinned and o is not arm]: bpy.data.objects.remove(o, do_unlink=True)   # 导入器顺手建的骨头显示用小球等
if not skinned: fail('没有蒙皮网格')
def activate(obj, others=()):
    for o in scene.objects: o.select_set(o is obj or o in others)
    bpy.context.view_layer.objects.active = obj
if len(skinned) > 1:
    activate(skinned[0], skinned); bpy.ops.object.join()
body = skinned[0]; mesh = body.data
log('导入', os.path.basename(SRC), '骨头', len(arm.data.bones), '顶点', len(mesh.vertices), '三角面', sum(len(p.vertices) - 2 for p in mesh.polygons), '材质', len(mesh.materials))

# ───────────────────────── 2. 骨头名 ─────────────────────────
for b in arm.data.bones:
    new = re.sub(r'^mixamorig:?', '', b.name)
    if new != b.name:
        old = b.name; b.name = new
        if old in body.vertex_groups: body.vertex_groups[old].name = new   # 一般 Blender 会自己跟着改，这里兜底
SIDES = ('Left', 'Right'); FINGERS = ('Thumb', 'Index', 'Middle', 'Ring', 'Pinky')
KEEP = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'] + [s + n for s in SIDES for n in
        ['Shoulder', 'Arm', 'ForeArm', 'Hand'] + ['Hand%s%d' % (f, i) for f in FINGERS for i in (1, 2, 3)] + ['UpLeg', 'Leg', 'Foot', 'ToeBase']]
# 游戏必须有的（riggedSoldier.ts 的 required，加 characters.ts 里的 Spine、Spine1，加测试要的拇指）
REQUIRED = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'] + [s + n for s in SIDES for n in
            ['Arm', 'ForeArm', 'Hand', 'HandMiddle1', 'HandIndex1', 'HandPinky1', 'HandThumb1', 'UpLeg', 'Leg', 'Foot', 'ToeBase']]
missing = [n for n in REQUIRED if n not in arm.data.bones]
if missing: fail('缺少必需的骨头：%s；现有：%s' % (' '.join(missing), ' '.join(b.name for b in arm.data.bones)))
keep = [n for n in KEEP if n in arm.data.bones]

# ───────────────────────── 3. 并权重、删多余的骨头 ─────────────────────────
def kept_ancestor(bone):
    while bone and bone.name not in keep: bone = bone.parent
    return bone
merged = {}
for b in arm.data.bones:
    if b.name in keep: continue
    target = kept_ancestor(b.parent)
    if not target: fail('骨头 %s 上面没有可以接收权重的骨头' % b.name)
    merged[b.name] = target.name
def read_weights():
    names = [g.name for g in body.vertex_groups]
    return [{names[e.group]: e.weight for e in v.groups if e.weight > 0} for v in mesh.vertices]
def write_weights(weights, limit=4):
    """每个顶点只留最大的 limit 个权重并归一；没权重的顶点报错。"""
    for g in list(body.vertex_groups): body.vertex_groups.remove(g)
    groups = {n: body.vertex_groups.new(name=n) for n in keep}; cut = 0
    for i, w in enumerate(weights):
        top = sorted(w.items(), key=lambda kv: -kv[1])[:limit]; total = sum(x for _, x in top)
        if total <= 0: fail('顶点 %d 没有权重' % i)
        cut += len(w) > limit
        for n, x in top: groups[n].add([i], x / total, 'REPLACE')
    return cut
weights = read_weights(); moved = 0
for w in weights:
    for n in [n for n in w if n not in keep]:
        if n not in merged: fail('顶点组 %s 对不上任何骨头' % n)
        w[merged[n]] = w.get(merged[n], 0) + w.pop(n); moved += 1
write_weights(weights)
activate(arm); bpy.ops.object.mode_set(mode='EDIT')
for eb in list(arm.data.edit_bones):
    eb.use_connect = False
    if eb.name not in keep: arm.data.edit_bones.remove(eb)
bpy.ops.object.mode_set(mode='OBJECT')
log('删掉骨头', len(merged), '根（', ' '.join(sorted(merged)), '），挪了', moved, '个顶点权重；剩', len(arm.data.bones), '根')

# ───────────────────────── 4. 朝向、尺寸、落地 ─────────────────────────
def head_world(name): return arm.matrix_world @ arm.data.bones[name].head_local
# 朝向按「左右方向」定（两胯、两肩的连线），比用脚尖稳：脚尖常常是外八、左右还不一样。脚尖只用来核对前后。
left = head_world('LeftUpLeg') - head_world('RightUpLeg') + head_world('LeftArm') - head_world('RightArm'); left.z = 0
toes = sum(((head_world(s + 'ToeBase') - head_world(s + 'Foot')) for s in SIDES), Vector()); toes.z = 0
if left.length < 1e-4 or toes.length < 1e-4: fail('朝向量不出来')
forward = left.normalized().cross(Vector((0, 0, 1)))
if forward.dot(toes) <= 0: fail('左右和前后对不上：按左右骨头推出来的正面和脚尖方向相反（来源模型是镜像的？）。不做镜像。')
yaw = math.atan2(-1, 0) - math.atan2(forward.y, forward.x)          # 把正面转到 -Y
R = Matrix.Rotation(yaw, 4, 'Z')
co = np.array([(R @ body.matrix_world @ v.co)[:] for v in mesh.vertices])
factor = HEIGHT / (co[:, 2].max() - co[:, 2].min())
hips = R @ head_world('Hips')
M = Matrix.Translation((-hips.x * factor, -hips.y * factor, -co[:, 2].min() * factor)) @ Matrix.Scale(factor, 4) @ R
mesh.transform(M @ body.matrix_world); arm.data.transform(M @ arm.matrix_world)
body.matrix_parent_inverse = Matrix.Identity(4); body.matrix_world = Matrix.Identity(4); arm.matrix_world = Matrix.Identity(4)
for o in (arm, body): o.location = (0, 0, 0); o.rotation_mode = 'XYZ'; o.rotation_euler = (0, 0, 0); o.scale = (1, 1, 1)
bpy.context.view_layer.update(); mesh.update()
P = lambda n: arm.data.bones[n].head_local.copy()
if P('LeftHand').x <= 0 or P('RightHand').x >= 0: fail('左右对不上：转正后左手应在 +X（左手 x=%.3f）。不做镜像，请检查来源模型。' % P('LeftHand').x)
if P('LeftToeBase').y >= P('LeftFoot').y: fail('脚尖没朝 -Y')
log('转 %.1f 度，放大 %.4f 倍' % (yaw / DEG, factor))

# ───────────────────────── 4a. 腿骨长度 ─────────────────────────
# 游戏里走路的步幅约等于腿骨（大腿 + 小腿）长的 1.85 倍，测试要求步幅大于 1.45 米。生成的特警腿骨只有 0.793 米，步幅 1.462，只多出 0.8%。
# 短于 --leg 的：沿骨头方向把大腿、小腿各拉长同样的比例，脚整个跟着往下挪；然后整个人落回地面、缩回原来的身高（上身因此略小一点）。
weights = read_weights(); leg_stretched = {}
leg_chain = {s: (P(s + 'Leg') - P(s + 'UpLeg')).length + (P(s + 'Foot') - P(s + 'Leg')).length for s in SIDES}
if min(leg_chain.values()) < LEG - .0005:
    # 腿拉长 grow 以后人高了 grow，再缩回 HEIGHT，要让缩完的腿骨正好是 LEG：(腿 + grow) × HEIGHT / (HEIGHT + grow) = LEG
    grow = (LEG - min(leg_chain.values())) * HEIGHT / (HEIGHT - LEG)
    for s in SIDES:
        Hp, K, A = P(s + 'UpLeg'), P(s + 'Leg'), P(s + 'Foot'); l1, l2 = (K - Hp).length, (A - K).length
        k = (l1 + l2 + grow) / (l1 + l2)
        u, f = (K - Hp).normalized(), (A - K).normalized(); move_knee = u * (l1 * (k - 1)); move_ankle = move_knee + f * (l2 * (k - 1))
        for i, v in enumerate(mesh.vertices):
            w = weights[i]; wu, wf = w.get(s + 'UpLeg', 0), w.get(s + 'Leg', 0); wa = w.get(s + 'Foot', 0) + w.get(s + 'ToeBase', 0)
            if wu + wf + wa <= 0: continue
            p = v.co.copy()
            v.co = p + u * (min(max((p - Hp).dot(u), 0), l1) * (k - 1)) * wu + (move_knee + f * (min(max((p - K).dot(f), 0), l2) * (k - 1))) * wf + move_ankle * wa
        activate(arm); bpy.ops.object.mode_set(mode='EDIT')
        for eb in arm.data.edit_bones:
            move = move_knee if eb.name == s + 'Leg' else move_ankle if eb.name in (s + 'Foot', s + 'ToeBase') else None
            if move is not None: eb.head = eb.head + move; eb.tail = eb.tail + move
        bpy.ops.object.mode_set(mode='OBJECT'); leg_stretched[s] = round(k, 4)
    mesh.update()
    co = np.array([v.co[:] for v in mesh.vertices]); low = float(co[:, 2].min())
    back = Matrix.Scale(HEIGHT / (float(co[:, 2].max()) - low), 4) @ Matrix.Translation((0, 0, -low))
    mesh.transform(back); arm.data.transform(back); bpy.context.view_layer.update(); mesh.update()
    log('腿骨拉长到 %.3f 米：' % LEG, leg_stretched, '拉完', {s: round((P(s + 'Leg') - P(s + 'UpLeg')).length + (P(s + 'Foot') - P(s + 'Leg')).length, 4) for s in SIDES})

# ───────────────────────── 4b. 手臂长度 ─────────────────────────
# 生成的人物手臂偏短（上臂 + 前臂 0.50～0.54 米；游戏里现役人物 0.56 米）。短了端长枪时左手够不着护木，
# 游戏会把整把枪拉回胸前，右手腕贴着胸口、前臂插进胸挂。这里沿骨头方向把上臂、前臂各拉长同样的比例，手整个跟着平移。
weights = read_weights(); stretched = {}
for s in SIDES:
    S, E, Wr = P(s + 'Arm'), P(s + 'ForeArm'), P(s + 'Hand'); l1, l2 = (E - S).length, (Wr - E).length
    k = ARM / (l1 + l2)
    if k <= 1.002: continue
    u, f = (E - S).normalized(), (Wr - E).normalized(); move_elbow = u * (l1 * (k - 1)); move_wrist = move_elbow + f * (l2 * (k - 1))
    for i, v in enumerate(mesh.vertices):
        w = weights[i]; wu, wf = w.get(s + 'Arm', 0), w.get(s + 'ForeArm', 0); wh = sum(x for n, x in w.items() if n.startswith(s + 'Hand'))
        if wu + wf + wh <= 0: continue
        p = v.co.copy()
        v.co = p + u * (min(max((p - S).dot(u), 0), l1) * (k - 1)) * wu + (move_elbow + f * (min(max((p - E).dot(f), 0), l2) * (k - 1))) * wf + move_wrist * wh
    activate(arm); bpy.ops.object.mode_set(mode='EDIT')
    for eb in arm.data.edit_bones:
        move = move_elbow if eb.name == s + 'ForeArm' else move_wrist if eb.name.startswith(s + 'Hand') else None
        if move is not None: eb.head = eb.head + move; eb.tail = eb.tail + move       # 整根平移，骨头自身的轴不变
    bpy.ops.object.mode_set(mode='OBJECT'); stretched[s] = round(k, 4)
mesh.update()
if stretched: log('手臂拉长到 %.3f 米：' % ARM, stretched)

# ───────────────────────── 4c. 权重修补 ─────────────────────────
def pixels_of(image):
    a = np.empty(image.size[0] * image.size[1] * 4, dtype=np.float32); image.pixels.foreach_get(a)
    return a.reshape(image.size[1], image.size[0], 4)
def find_images(material):
    """从导入的材质里按连线找出颜色、法线、粗糙金属三张图。"""
    found = {}
    for link in material.node_tree.links:
        node, to = link.from_node, link.to_socket.name
        if node.type == 'TEX_IMAGE' and to == 'Base Color': found['color'] = node.image
        if node.type == 'TEX_IMAGE' and link.to_node.type == 'NORMAL_MAP': found['normal'] = node.image
        if node.type == 'TEX_IMAGE' and link.to_node.type in ('SEPARATE_COLOR', 'SEPRGB'): found['orm'] = node.image
    return found
weights = read_weights()
# 衣领、背心后片：在头骨头以下、比脖子靠后 8.5 厘米以上的顶点是衣服，不是脖子。它们带着脖子、头的权重时，一仰头（向前扑倒）就翘起一个角。
neck_at, head_at = P('Neck'), P('Head'); collar = 0
for i, v in enumerate(mesh.vertices):
    w = weights[i]; share = w.get('Neck', 0) + w.get('Head', 0)
    if share > 0 and v.co.z < head_at.z and v.co.y - neck_at.y > .085 * HEIGHT / 1.81:
        w.pop('Neck', None); w.pop('Head', None); w['Spine2'] = w.get('Spine2', 0) + share; collar += 1
# 腋下：生成的人物是 A 字站姿，手臂贴着身体，躯干侧面（背心侧片）有一圈顶点带着上臂的权重。手臂一举高（握手雷），这圈顶点被上臂拎起来，
# 腋下到上臂内侧拉出一条背心颜色的带子。判断办法：在上臂轴线靠身体的一侧、而表面是朝外（朝着手臂）的顶点属于躯干；手臂内侧的表面是朝着身体的。
# 这些顶点的上臂、前臂权重改给脊柱（原来有脊柱权重的按原比例，没有的给 Spine2）。
armpit = 0
for s in SIDES:
    S, E = P(s + 'Arm'), P(s + 'ForeArm'); u = (E - S).normalized()
    medial = Vector((-1 if s == 'Left' else 1, 0, 0)); medial = (medial - u * medial.dot(u)).normalized()     # 垂直于上臂、指向身体
    for i, v in enumerate(mesh.vertices):
        w = weights[i]; share = w.get(s + 'Arm', 0) + w.get(s + 'ForeArm', 0)
        if share <= 0: continue
        rel = v.co - S; t = rel.dot(u)
        if t < -.06 or t > .26 or (rel - u * t).dot(medial) <= .01 or v.normal.dot(medial) >= -.25: continue
        w.pop(s + 'Arm', None); w.pop(s + 'ForeArm', None)
        spine = {n: x for n, x in w.items() if n in ('Spine', 'Spine1', 'Spine2')}; total = sum(spine.values())
        if total > 0:
            for n, x in spine.items(): w[n] = x + share * x / total
        else: w['Spine2'] = share
        armpit += 1
# 臂章的结和飘带是伸出手臂表面的一小团，顶点之间权重差一点，手臂一转就被扯成尖刺：整团只跟一根骨头。
rigid = 0
if RIGID_RED:
    if RIGID_RED not in keep: fail('--rigid-red 指定的骨头不存在：' + RIGID_RED)
    import colorsys
    colour_px = pixels_of(find_images(mesh.materials[0])['color']); th, tw = colour_px.shape[:2]
    uv = mesh.uv_layers.active.data; red = set()
    for loop in mesh.loops:
        r, g, b = colour_px[int(uv[loop.index].uv.y % 1 * (th - 1)), int(uv[loop.index].uv.x % 1 * (tw - 1)), :3]
        h, sat, val = colorsys.rgb_to_hsv(float(r), float(g), float(b))
        if (h < .04 or h > .94) and sat > .5 and val > .15: red.add(loop.vertex_index)
    side = 'Left' if RIGID_RED.startswith('Left') else 'Right'
    for i in red:
        w = weights[i]
        if w.get(RIGID_RED, 0) + w.get(side + 'ForeArm', 0) >= .5: weights[i] = {RIGID_RED: 1.0}; rigid += 1
    # 飘带垂在身体旁边的那几个顶点带的是躯干的权重，上面没算进去：手臂一抬，它们留在原地，从臂章到躯干拉出一条红线。
    # 顺着网格的边，把和这团连着的红色顶点也收进来。
    grown = {i for i in red if weights[i] == {RIGID_RED: 1.0}}; frontier = list(grown); linked = {}
    for e in mesh.edges:
        x, y = e.vertices
        if x in red and y in red: linked.setdefault(x, []).append(y); linked.setdefault(y, []).append(x)
    while frontier:
        for y in linked.get(frontier.pop(), ()):
            if y not in grown: grown.add(y); frontier.append(y); weights[y] = {RIGID_RED: 1.0}; rigid += 1
    # 结和飘带垂到肘下面，又只跟上臂：一屈肘（端枪）它们就直挺挺地从肘后伸出去，像几根尖刺。
    # 把这团顶点压回臂章那一圈上：离袖子表面的高度压到一厘米多，沿手臂方向超出臂章上下沿的部分收到 1.2 厘米以内。
    # 只挪顶点、不删面（删面会在袖子上留洞）；压完是一圈红布带一个小结。
    S, E = P(RIGID_RED), P(side + 'ForeArm'); u = (E - S).normalized()
    def cylinder(p):
        rel = p - S; t = rel.dot(u); radial = rel - u * t; return t, radial.length, radial
    band = [i for i in red if weights[i] == {RIGID_RED: 1.0}]
    if len(band) >= 20:
        band_t = np.array([cylinder(mesh.vertices[i].co)[0] for i in band]); band_r = np.array([cylinder(mesh.vertices[i].co)[1] for i in band])
        mid_lo, mid_hi = np.percentile(band_t, 25), np.percentile(band_t, 75)
        sleeve = [cylinder(v.co)[1] for i, v in enumerate(mesh.vertices) if i not in red and weights[i].get(RIGID_RED, 0) >= .5 and mid_lo <= cylinder(v.co)[0] <= mid_hi]
        radius = float(np.median(sleeve)) if len(sleeve) >= 8 else float(np.percentile(band_r, 20))
        flat = band_t[band_r <= radius + .012]
        lo, hi = (np.percentile(flat, 5), np.percentile(flat, 95)) if len(flat) >= 10 else (mid_lo, mid_hi)
        soft = lambda x, room: room * (1 - math.exp(-x / room))                    # 超出的部分平滑地收到 room 以内
        pressed = 0
        for i in band:
            v = mesh.vertices[i]; t, r, radial = cylinder(v.co)
            t2 = hi + soft(t - hi, .012) if t > hi else lo - soft(lo - t, .012) if t < lo else t
            r2 = radius + min(r - radius, .006 + .2 * (r - radius)) if r > radius else r
            if abs(t2 - t) > 1e-5 or abs(r2 - r) > 1e-5:
                v.co = S + u * t2 + (radial / r * r2 if r > 1e-6 else radial); pressed += 1
        mesh.update()
        log('臂章：袖子半径 %.3f，臂章沿手臂 %.3f～%.3f 米，压回 %d / %d 个顶点（原来最高离袖子 %.3f 米、最远垂到 %.3f 米）' % (radius, lo, hi, pressed, len(band), float(band_r.max()) - radius, float(band_t.max())))
        # 生成的贴图在红臂章周围的袖子上渗了一圈鲜绿色（红的补色）。臂章上下 8 厘米以内、跟着这条手臂的面，在贴图上各占一小块：
        # 这些小块里绿得比红多一成以上的像素，绿压回和红差不多、蓝再压低一点，就是袖子本来的橄榄色。红的地方不受影响。
        near = [i for i, v in enumerate(mesh.vertices) if weights[i].get(RIGID_RED, 0) + weights[i].get(side + 'ForeArm', 0) >= .3 and lo - .08 <= cylinder(v.co)[0] <= hi + .08]
        near = set(near); recoloured = 0
        for poly in mesh.polygons:
            if not all(v in near for v in poly.vertices): continue
            us = [uv[l].uv.x % 1 * (tw - 1) for l in poly.loop_indices]; vs = [uv[l].uv.y % 1 * (th - 1) for l in poly.loop_indices]
            x0, x1, y0, y1 = max(0, int(min(us)) - 2), min(tw, int(max(us)) + 3), max(0, int(min(vs)) - 2), min(th, int(max(vs)) + 3)
            if x1 - x0 > tw // 8 or y1 - y0 > th // 8: continue                     # 跨了贴图接缝的面，框会罩住半张图：不碰
            block = colour_px[y0:y1, x0:x1]; green = block[..., 1] > block[..., 0] * 1.1
            if green.any():
                recoloured += int(green.sum())
                block[..., 1] = np.where(green, block[..., 0] * 1.03, block[..., 1]); block[..., 2] = np.where(green, np.minimum(block[..., 2], block[..., 0] * .72), block[..., 2])
        if recoloured:
            source = find_images(mesh.materials[0])['color']; source.pixels.foreach_set(np.ascontiguousarray(colour_px, dtype=np.float32).ravel()); source.update()
        log('臂章周围的绿色渗色：改了', recoloured, '个像素（原图', tw, '×', th, '）')
    del colour_px
write_weights(weights)
log('权重修补：衣领后片', collar, '个顶点改跟 Spine2；腋下', armpit, '个顶点不再跟手臂；', RIGID_RED or '（没指定饰物）', rigid, '个顶点整块跟一根骨头')

# ───────────────────────── 5. 骨头自身的轴 ─────────────────────────
# 游戏对 Hips / Spine2 / Neck / Head 用的是「绕骨头自己的 X、Y、Z 轴转」（抬头低头、挨打晃动），
# 所以这几根要和 Mixamo 一样：X 朝人物左边、Y 朝上、Z 朝前。服务给的是 X 朝前，不改的话抬头会变成歪头。
activate(arm); bpy.ops.object.mode_set(mode='EDIT')
for n in ('Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'):
    eb = arm.data.edit_bones[n]; eb.tail = eb.head + Vector((0, 0, max(eb.length, .03))); eb.align_roll(Vector((0, -1, 0)))
for s in SIDES:
    for n in ('Arm', 'ForeArm'): arm.data.edit_bones[s + n].align_roll(Vector((0, 1, 0)))   # 手臂：Z 朝后，同 Mixamo
bpy.ops.object.mode_set(mode='OBJECT')
for n in ('Hips', 'Spine2', 'Head'):
    axes = arm.data.bones[n].matrix_local.to_3x3()      # 骨架坐标里的三根轴（按列）
    if (axes.col[0] - Vector((1, 0, 0))).length > 1e-3 or (axes.col[1] - Vector((0, 0, 1))).length > 1e-3: fail('骨头 %s 的轴没摆正' % n)

# ───────────────────────── 6. 清网格、减面 ─────────────────────────
def region_of(w):
    """按权重最大的骨头分区：头、手、其余。"""
    n = max(w, key=w.get)
    return 'head' if n in ('Head', 'Neck') else 'hand' if 'Hand' in n else 'body'
def region_tris():
    weights = read_weights(); count = {'head': 0, 'hand': 0, 'body': 0}
    for p in mesh.polygons:
        regions = [region_of(weights[v]) for v in p.vertices]; count[max(set(regions), key=regions.count)] += len(p.vertices) - 2
    return count
bm = bmesh.new(); bm.from_mesh(mesh)
# 碎片：和主体不连着的小块（少于 40 个顶点）
seen, parts = set(), []
for v in bm.verts:
    if v.index in seen: continue
    stack, part = [v], [v]; seen.add(v.index)
    while stack:
        x = stack.pop()
        for e in x.link_edges:
            y = e.other_vert(x)
            if y.index not in seen: seen.add(y.index); stack.append(y); part.append(y)
    parts.append(part)
parts.sort(key=len, reverse=True)
scraps = [v for part in parts[1:] if len(part) < 40 for v in part]
# 生成服务偶尔在人物旁边多造一块东西（街头枪手脚边多出过一根圆柱）。--drop-part "x,y,z,半径"（可用分号写多个）：
# 重心落在这个球里的非主体大块整块删掉。坐标是这一步的坐标（米，脚踩 z=0，脚尖朝 -Y，左手在 +X）；每个大块的重心会打在日志里。
DROP = [tuple(float(x) for x in item.split(',')) for item in (opt('--drop-part') or '').split(';') if item.strip()]
for part in parts[1:]:
    if len(part) < 40: continue
    c = sum((v.co for v in part), Vector()) / len(part); lo = Vector([min(v.co[i] for v in part) for i in range(3)]); hi = Vector([max(v.co[i] for v in part) for i in range(3)])
    hit = any((c - Vector(d[:3])).length <= d[3] for d in DROP)
    log('不连着的大块：顶点', len(part), '重心', [round(x, 3) for x in c], '大小', [round(x, 3) for x in hi - lo], '→ 删掉' if hit else '')
    if hit: scraps += part
bmesh.ops.delete(bm, geom=scraps, context='VERTS')
bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges[:])
# 小洞：把洞口一圈顶点并到中心（不新建面，贴图坐标不用补）
def boundary_loops():
    edges = [e for e in bm.edges if e.is_boundary]; left = set(edges); loops = []
    while left:
        e = left.pop(); loop = [e]; grow = True
        while grow:
            grow = False
            for x in list(left):
                if any(v in x.verts for y in loop for v in y.verts): left.discard(x); loop.append(x); grow = True
        loops.append(loop)
    return loops
holes = boundary_loops(); closed = 0
for loop in holes:
    verts = list({v for e in loop for v in e.verts}); centre = sum((v.co for v in verts), Vector()) / len(verts)
    size = max((v.co - centre).length for v in verts)
    log('洞口：%d 条边，中心 (%.3f, %.3f, %.3f)，半径 %.1f 毫米' % (len(loop), centre.x, centre.y, centre.z, size * 1000))
    if len(loop) <= 12 and size < .02: bmesh.ops.pointmerge(bm, verts=verts, merge_co=centre); closed += 1
bmesh.ops.dissolve_degenerate(bm, dist=1e-6, edges=bm.edges[:])
bmesh.ops.triangulate(bm, faces=bm.faces[:])
# 手指加密：生成的手指每节只有 3～30 个顶点，截面是三角形，一弯就成一片片棱角。把手指上的面各切一刀并往外鼓一点（平滑细分），
# 截面变圆、每节多出一圈顶点。只动「三个顶点都主要跟手指骨头」的面，手掌和手腕不动；权重、贴图坐标由细分自己插值。
deform = bm.verts.layers.deform.verify(); group_names = [g.name for g in body.vertex_groups]
def bm_bone(v):
    d = v[deform]; return group_names[max(d.keys(), key=lambda k: d[k])] if len(d) else ''
is_finger = {v: bool(re.search(r'Hand(Thumb|Index|Middle|Ring|Pinky)[123]$', bm_bone(v))) for v in bm.verts}
finger_faces = [f for f in bm.faces if all(is_finger[v] for v in f.verts)]
finger_tris = len(finger_faces)
if finger_faces and FINGERS_SMOOTH > 0:
    bmesh.ops.subdivide_edges(bm, edges=list({e for f in finger_faces for e in f.edges}), cuts=1, smooth=FINGERS_SMOOTH, use_grid_fill=True)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
for f in bm.faces: f.smooth = True
for e in bm.edges: e.smooth = True
other_parts = [len(p) for p in parts[1:] if len(p) >= 40]
bm.to_mesh(mesh); bm.free()
for a in ('custom_normal', 'sharp_edge', 'sharp_face'):
    if a in mesh.attributes: mesh.attributes.remove(mesh.attributes[a])   # 减面后旧的自定义法线对不上，改用平滑法线
mesh.update()
log('清网格：删碎片顶点', len(scraps), '，并掉小洞', closed, '/', len(holes), '；另有不连着的大块', other_parts, '；手指上', finger_tris, '个面', '加密了一次' if FINGERS_SMOOTH > 0 else '没加密')
before = region_tris(); tris_before = sum(before.values())

def gltf_vertex_count():
    """导出后的顶点数：同一个顶点在贴图接缝两边要拆开算。"""
    uv = np.empty(len(mesh.loops) * 2, dtype=np.float32); mesh.uv_layers.active.data.foreach_get('uv', uv)
    vi = np.empty(len(mesh.loops), dtype=np.int32); mesh.loops.foreach_get('vertex_index', vi)
    keys = np.concatenate([vi[:, None].astype(np.int64), np.round(uv.reshape(-1, 2) * 16384).astype(np.int64)], 1)
    return len(np.unique(keys, axis=0))
def decimate(target, protect):
    """折叠式减面。权重组 fit_decimate：1 = 照常减，越小越不减（头、手）。"""
    weights = read_weights()
    group = body.vertex_groups.get('fit_decimate') or body.vertex_groups.new(name='fit_decimate')
    for i, w in enumerate(weights):
        w.pop('fit_decimate', None); group.add([i], protect[region_of(w)], 'REPLACE')
    mod = body.modifiers.new('fit_decimate', 'DECIMATE'); mod.decimate_type = 'COLLAPSE'; mod.use_collapse_triangulate = True
    mod.vertex_group = 'fit_decimate'; mod.vertex_group_factor = 1.0; mod.ratio = min(1, target / len(mesh.polygons))
    body.modifiers.move(len(body.modifiers) - 1, 0)
    with bpy.context.temp_override(object=body, active_object=body, selected_objects=[body]):
        bpy.ops.object.modifier_apply(modifier=mod.name)
    body.vertex_groups.remove(body.vertex_groups['fit_decimate'])
source_mesh = mesh.copy(); target = TRIS
PROTECT = {'head': .35, 'hand': .2, 'body': 1.0}
for attempt in range(12):
    if attempt:
        old = body.data; body.data = source_mesh.copy(); bpy.data.meshes.remove(old)
    mesh = body.data
    if len(mesh.polygons) > target: decimate(target, PROTECT)
    mesh = body.data; count = gltf_vertex_count()
    if len(mesh.polygons) <= TRIS and (not VERTS or count <= VERTS or target <= TRIS * .7): break
    target = int(target * .96)       # 顶点数还超：再少要一点面
bpy.data.meshes.remove(source_mesh)
mesh.name = NAME; body.name = NAME
cut = write_weights([{k: v for k, v in w.items() if k in keep} for w in read_weights()])
after = region_tris()
log('减面：%d → %d 个三角面（头 %d→%d，手 %d→%d，其余 %d→%d），导出顶点约 %d，%d 个顶点砍到 4 个权重' % (
    tris_before, len(mesh.polygons), before['head'], after['head'], before['hand'], after['hand'], before['body'], after['body'], count, cut))

# ───────────────────────── 7. 贴图、材质 ─────────────────────────
def shrink(a, size):
    """整数倍缩小用取平均（最干净）；不是整数倍就先不缩。"""
    k = a.shape[0] // size
    if k <= 1 or a.shape[0] % size or a.shape[1] % size or a.shape[0] != a.shape[1]: return a
    return a.reshape(size, k, size, k, 4).mean((1, 3))
def save_image(name, a, fmt, quality, colour):
    image = bpy.data.images.new(name, a.shape[1], a.shape[0], alpha=False)
    image.colorspace_settings.name = 'sRGB' if colour else 'Non-Color'
    a = a.copy(); a[..., 3] = 1; image.pixels.foreach_set(np.ascontiguousarray(a, dtype=np.float32).ravel())
    path = os.path.join(WORK, name + ('.jpg' if fmt == 'JPEG' else '.png'))
    image.filepath_raw = path; image.file_format = fmt; image.save(quality=quality)
    bpy.data.images.remove(image)
    image = bpy.data.images.load(path); image.name = name; image.colorspace_settings.name = 'sRGB' if colour else 'Non-Color'
    return image
if len(mesh.materials) != 1: fail('要求一个材质，实际 %d 个' % len(mesh.materials))
src_images = find_images(mesh.materials[0])
if 'color' not in src_images: fail('材质里找不到颜色贴图')
texture_info = {}
color = shrink(pixels_of(src_images['color']), 2048)
tex_color = save_image(NAME + '-color', color, 'JPEG', 90, True); texture_info['color'] = [color.shape[1], color.shape[0], os.path.getsize(tex_color.filepath)]
tex_normal = tex_orm = None
if 'normal' in src_images:
    # 服务给的法线图几乎是平的（偏离正上方的标准差只有 0.02～0.04），2048 白占下载和显存，缩到 1024
    n = shrink(pixels_of(src_images['normal']), 1024); v = n[..., :3] * 2 - 1
    v /= np.maximum(np.linalg.norm(v, axis=2, keepdims=True), 1e-6)                                 # 缩小后重新归一
    if DETAIL_NORMAL > 0:
        # 服务给的法线图是平的，布纹、缝线、扣具的起伏全画死在颜色贴图的明暗里，灯光怎么变它们都不变。
        # 这里把颜色贴图的亮度当高度（亮 = 凸），只留细节（减掉 9 像素范围的平均，大块的明暗不算），求斜率叠到法线上。
        # 这是「从颜色图估凹凸」的土办法，不是从高模烘出来的真细节：能让布料在侧光下有起伏，但凹凸的方向不保证都对。
        size = n.shape[0]; k = color.shape[0] // size
        lum = (color[..., 0] * .299 + color[..., 1] * .587 + color[..., 2] * .114).reshape(size, k, size, k).mean((1, 3)) if k >= 1 and color.shape[0] == size * k else None
        if lum is not None:
            pad = 4; wide = np.pad(lum, pad, mode='edge'); total = np.cumsum(np.cumsum(np.pad(wide, ((1, 0), (1, 0))), 0), 1); w = 2 * pad + 1
            blur = (total[w:, w:] - total[:-w, w:] - total[w:, :-w] + total[:-w, :-w]) / (w * w)
            height = np.clip(lum - blur, -.08, .08)
            # 两处不加：头部（头盔是光面的，加了像被砸出坑；脸和头套也不该起疙瘩）和皮肤（加了像鳞片）。
            # 头部按「三个顶点都主要跟头、脖子骨头」的面在贴图上占的小块算；皮肤按颜色算（偏橙、够亮、够鲜）。
            keep_detail = np.ones((size, size), dtype=np.float32); head_weights = read_weights(); uv_now = mesh.uv_layers.active.data
            for poly in mesh.polygons:
                if not all(region_of(head_weights[i]) == 'head' for i in poly.vertices): continue
                us = [uv_now[l].uv.x % 1 * (size - 1) for l in poly.loop_indices]; vs = [uv_now[l].uv.y % 1 * (size - 1) for l in poly.loop_indices]
                x0, x1, y0, y1 = max(0, int(min(us)) - 2), min(size, int(max(us)) + 3), max(0, int(min(vs)) - 2), min(size, int(max(vs)) + 3)
                if x1 - x0 <= size // 8 and y1 - y0 <= size // 8: keep_detail[y0:y1, x0:x1] = 0
            small = color.reshape(size, k, size, k, 4).mean((1, 3)); r_, g_, b_ = small[..., 0], small[..., 1], small[..., 2]
            keep_detail[(r_ > .25) & (r_ > g_ * 1.25) & (g_ > b_ * 1.1)] = 0
            du = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .5; dv = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .5   # 行号往上就是贴图的 V 往上
            v[..., 0] -= du * keep_detail * 14 * DETAIL_NORMAL; v[..., 1] -= dv * keep_detail * 14 * DETAIL_NORMAL      # 乘在斜率上，不乘在高度上：免得在不加的那块边上凭空多出一道棱
            v /= np.maximum(np.linalg.norm(v, axis=2, keepdims=True), 1e-6)
            log('法线细节：强度 %.2f，叠完偏离正上方的标准差 %.3f' % (DETAIL_NORMAL, float(np.sqrt((v[..., 0] ** 2 + v[..., 1] ** 2).mean()))))
    n[..., :3] = v * .5 + .5
    # 法线也只能用 JPEG：无损 PNG 一张就 1.5～3 MB，整个文件超 3 MB。代价是 JPEG 的色度减半，细小的凹凸会糊一点。
    tex_normal = save_image(NAME + '-normal', n, 'JPEG', 95, False); texture_info['normal'] = [n.shape[1], n.shape[0], os.path.getsize(tex_normal.filepath)]
rough_stats = None
if 'orm' in src_images:
    o = shrink(pixels_of(src_images['orm']), 1024); rough = o[..., 1]
    # 服务给的粗糙度偏低（中位约 0.6，装备上低到 0.3），游戏的太阳一照黑装备泛灰发亮。整体抬高一些：0→0.35，1→0.95。
    # （原先压到 0.55～0.95，头盔、护目镜、靴子和布料成了一个质感；放宽后材质之间还分得开。）
    fixed = .35 + .60 * rough
    rough_stats = {'before': [round(float(np.percentile(rough, p)), 3) for p in (5, 50, 95)], 'after': [round(float(np.percentile(fixed, p)), 3) for p in (5, 50, 95)],
                   'metal_before_p95': round(float(np.percentile(o[..., 2], 95)), 3)}
    o[..., 0] = 1; o[..., 1] = fixed; o[..., 2] = 0          # 遮蔽本来就是全白；金属本来接近 0，清零免得留下一块块暗斑
    tex_orm = save_image(NAME + '-orm', o, 'JPEG', 88, False); texture_info['orm'] = [o.shape[1], o.shape[0], os.path.getsize(tex_orm.filepath)]
for old in list(mesh.materials): bpy.data.materials.remove(old)
mesh.materials.clear()
mat = bpy.data.materials.new(NAME); mat.use_nodes = True; mat.use_backface_culling = True
nt = mat.node_tree; nt.nodes.clear()
out = nt.nodes.new('ShaderNodeOutputMaterial'); bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled'); nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
def tex_node(image):
    node = nt.nodes.new('ShaderNodeTexImage'); node.image = image; return node
nt.links.new(tex_node(tex_color).outputs['Color'], bsdf.inputs['Base Color'])
bsdf.inputs['Metallic'].default_value = 0; bsdf.inputs['Roughness'].default_value = .8
if tex_orm:
    sep = nt.nodes.new('ShaderNodeSeparateColor'); nt.links.new(tex_node(tex_orm).outputs['Color'], sep.inputs['Color'])
    nt.links.new(sep.outputs['Green'], bsdf.inputs['Roughness']); nt.links.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])
if tex_normal:
    nm = nt.nodes.new('ShaderNodeNormalMap'); nt.links.new(tex_node(tex_normal).outputs['Color'], nm.inputs['Color']); nt.links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
mesh.materials.append(mat)
for im in list(bpy.data.images):
    if im.users == 0: bpy.data.images.remove(im)

# ───────────────────────── 8. 自检 ─────────────────────────
weights = read_weights(); per_bone = {n: 0 for n in keep}
for w in weights:
    for n in w: per_bone[n] += 1
dist = lambda a, b: (P(a) - P(b)).length
checks = {}
for s in SIDES:
    leg = dist(s + 'UpLeg', s + 'Leg') + dist(s + 'Leg', s + 'Foot'); checks[s + 'LegChain'] = round(leg, 4)
    # 走路步幅约等于腿骨长的 1.85 倍，测试要求步幅大于 1.45 米（ownCharacters.test.ts）：腿骨 0.79 米刚好踩线，留出余量按 0.80 米卡
    if leg < .80 * HEIGHT / 1.81: fail(s + ' 腿骨（大腿 + 小腿）只有 %.3f 米，短于 0.80 米，走路步幅会不够' % leg)
    d = P(s + 'ForeArm') - P(s + 'Arm'); checks[s + 'ArmDroopDeg'] = round(math.degrees(math.atan2(-d.z, math.hypot(d.x, d.y))), 1)
    checks[s + 'ArmLength'] = round(dist(s + 'Arm', s + 'ForeArm') + dist(s + 'ForeArm', s + 'Hand'), 4)
    checks[s + 'ThumbToHand'] = round(dist(s + 'HandThumb1', s + 'Hand'), 4)
    along = (P(s + 'HandMiddle1') - P(s + 'Hand')).normalized(); across = (P(s + 'HandIndex1') - P(s + 'HandPinky1')).normalized()
    checks[s + 'PalmBasis'] = round(along.cross(across).length, 3)
    checks[s + 'WristToMiddle'] = round(dist(s + 'Hand', s + 'HandMiddle1'), 4); checks[s + 'IndexToPinky'] = round(dist(s + 'HandIndex1', s + 'HandPinky1'), 4)
    if arm.data.bones[s + 'ToeBase'].parent.name != s + 'Foot' or dist(s + 'ToeBase', s + 'Foot') < .02: fail(s + 'ToeBase 必须直接挂在 Foot 下面且有偏移')
    if arm.data.bones[s + 'HandMiddle1'].parent.name != s + 'Hand': fail(s + 'HandMiddle1 必须直接挂在 Hand 下面')
    if checks[s + 'ThumbToHand'] >= .08: fail(s + ' 拇指根离手腕太远')
    if checks[s + 'PalmBasis'] <= .3: fail(s + ' 手掌三个定位点几乎在一条线上')
    # 鞋底：脚踝以下 7.5 厘米内的顶点要主要跟着 小腿/脚/脚尖（characters.ts 靠这个找鞋底）
    ankle = P(s + 'Foot').z; sole = [i for i, v in enumerate(mesh.vertices) if v.co.z < ankle + .075 and (v.co.x > 0) == (s == 'Left')]
    owned = sum(1 for i in sole if sum(weights[i].get(s + n, 0) for n in ('Leg', 'Foot', 'ToeBase')) >= .5)
    checks[s + 'SoleVerts'] = [owned, len(sole)]
    if owned < 30: fail(s + ' 鞋底顶点没跟着腿和脚')
checks['HipsHeight'] = round(P('Hips').z, 4); checks['AnkleHeight'] = round(P('LeftFoot').z, 4)
empty = [n for n in REQUIRED if per_bone[n] == 0]
co = np.array([v.co[:] for v in mesh.vertices]); bounds = [[round(float(x), 4) for x in co.min(0)], [round(float(x), 4) for x in co.max(0)]]
log('自检', json.dumps(checks, ensure_ascii=False)); log('没有顶点的必需骨头', empty)

# ───────────────────────── 9. 预览图（Cycles） ─────────────────────────
def setup_render():
    scene.render.engine = 'CYCLES'; scene.cycles.device = 'CPU'; scene.cycles.samples = SAMPLES
    try: scene.cycles.use_denoising = True
    except Exception: pass
    for vt in ('Filmic', 'AgX', 'Standard'):
        try: scene.view_settings.view_transform = vt; break
        except Exception: pass
    scene.render.image_settings.file_format = 'PNG'; scene.render.film_transparent = False
    # 光照按游戏的来：天空半球光 1.35（天 #d1e4f1 地 #947655）、太阳 2.8（#ffe2b6）
    world = bpy.data.worlds.new('fit'); scene.world = world; world.use_nodes = True; wn = world.node_tree; wn.nodes.clear()
    wo = wn.nodes.new('ShaderNodeOutputWorld'); bg = wn.nodes.new('ShaderNodeBackground'); ramp = wn.nodes.new('ShaderNodeValToRGB')
    geo = wn.nodes.new('ShaderNodeNewGeometry'); sep = wn.nodes.new('ShaderNodeSeparateXYZ'); mp = wn.nodes.new('ShaderNodeMapRange')
    wn.links.new(geo.outputs['Incoming'], sep.inputs[0]); wn.links.new(sep.outputs['Z'], mp.inputs[0]); mp.inputs[1].default_value = 1; mp.inputs[2].default_value = -1
    wn.links.new(mp.outputs[0], ramp.inputs[0]); ramp.color_ramp.elements[0].color = (.29, .18, .09, 1); ramp.color_ramp.elements[1].color = (.64, .77, .88, 1)
    wn.links.new(ramp.outputs[0], bg.inputs['Color']); bg.inputs['Strength'].default_value = .43; wn.links.new(bg.outputs[0], wo.inputs[0])
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); scene.collection.objects.link(sun)
    sun.data.energy = 2.8; sun.data.color = (1, .76, .47); sun.data.angle = 2 * DEG
    sun.rotation_euler = (Vector((0, 0, 0)) - Vector((1.6, -2.4, 3.0))).to_track_quat('-Z', 'Y').to_euler()
    ground = bpy.data.meshes.new('ground'); ground.from_pydata([(-9, -9, 0), (9, -9, 0), (9, 9, 0), (-9, 9, 0)], [], [(0, 1, 2, 3)])
    gm = bpy.data.materials.new('ground'); gm.use_nodes = True; gm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.22, .22, .22, 1); gm.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value = .95
    ground.materials.append(gm); go = bpy.data.objects.new('ground', ground); scene.collection.objects.link(go)
    cd = bpy.data.cameras.new('cam'); cam = bpy.data.objects.new('cam', cd); scene.collection.objects.link(cam); scene.camera = cam
    return cam, cd, [sun, go, cam]
def shot(cam, cd, name, location, target, size, lens=85):
    cam.location = location; cd.lens = lens; cam.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    scene.render.resolution_x, scene.render.resolution_y = size; scene.render.resolution_percentage = 100
    scene.render.filepath = os.path.join(PREVIEW, name); bpy.ops.render.render(write_still=True); return scene.render.filepath + '.png'
def strip(paths, out_name):
    tiles = []
    for p in paths:
        im = bpy.data.images.load(p); tiles.append(pixels_of(im).copy()); bpy.data.images.remove(im); os.remove(p)
    a = np.concatenate(tiles, 1); image = bpy.data.images.new('strip', a.shape[1], a.shape[0], alpha=False)
    image.pixels.foreach_set(np.ascontiguousarray(a, dtype=np.float32).ravel()); image.filepath_raw = os.path.join(PREVIEW, out_name); image.file_format = 'PNG'; image.save(); bpy.data.images.remove(image)
def pose_point(pb, child, target):
    """在世界坐标里转 pb，让它指向子骨头的方向对准 target。"""
    bpy.context.view_layer.update()
    m = pb.matrix.copy(); origin = m.translation.copy()
    q = (child.matrix.translation - origin).normalized().rotation_difference((Vector(target) - origin).normalized())
    pb.matrix = Matrix.Translation(origin) @ q.to_matrix().to_4x4() @ Matrix.Translation(-origin) @ m; bpy.context.view_layer.update()
def pose_turn(pb, axis, angle):
    bpy.context.view_layer.update()
    m = pb.matrix.copy(); origin = m.translation.copy()
    pb.matrix = Matrix.Translation(origin) @ Matrix.Rotation(angle, 4, Vector(axis).normalized()) @ Matrix.Translation(-origin) @ m; bpy.context.view_layer.update()
def game(x, y, z): return Vector((-x, z, y))        # 游戏里的人物坐标（右 +X、上 +Y、前 -Z）→ 这里的坐标
def pose_arm(side, hand_target):
    """两段骨头的手臂解算，肘的朝向同 characters.ts 的 solveArm。"""
    pb = arm.pose.bones; s = 'Left' if side < 0 else 'Right'; upper, lower, hand = pb[s + 'Arm'], pb[s + 'ForeArm'], pb[s + 'Hand']
    bpy.context.view_layer.update(); shoulder = upper.matrix.translation.copy()
    l1 = (lower.matrix.translation - shoulder).length; l2 = (hand.matrix.translation - lower.matrix.translation).length
    line = Vector(hand_target) - shoulder; d = min(max(line.length, abs(l1 - l2) + .001), (l1 + l2) * .995); line.normalize()
    along = (l1 * l1 + d * d - l2 * l2) / (2 * d); height = math.sqrt(max(0, l1 * l1 - along * along))
    bend = game(side * .85, -1, .25); bend = (bend - line * bend.dot(line)).normalized()
    pose_point(upper, lower, shoulder + line * along + bend * height); pose_point(lower, hand, shoulder + line * d)
def pose_fist(side, angles):
    """照 characters.ts 的 curlFingers：除拇指外，手下面每一节都绕手掌横向再弯 angle。"""
    pb = arm.pose.bones; s = 'Left' if side < 0 else 'Right'; bpy.context.view_layer.update()
    hand = pb[s + 'Hand'].matrix.translation; finger = (pb[s + 'HandMiddle1'].matrix.translation - hand).normalized()
    across = (pb[s + 'HandIndex1'].matrix.translation - pb[s + 'HandPinky1'].matrix.translation).normalized() * (1 if side < 0 else -1)
    axis = (across - finger * across.dot(finger)).normalized()
    for f in ('Index', 'Middle', 'Ring', 'Pinky'):
        for i in (1, 2, 3):
            if s + 'Hand%s%d' % (f, i) in pb: pose_turn(pb[s + 'Hand%s%d' % (f, i)], axis, -angles[i - 1])
def pose_reset():
    for pb in arm.pose.bones: pb.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()
if PREVIEW:
    t = time.time(); os.makedirs(PREVIEW, exist_ok=True); cam, cd, extras = setup_render()
    mid = HEIGHT / 2; head = P('Head') + Vector((0, 0, .09)); hl, hr = P('LeftHandMiddle1'), P('RightHandMiddle1'); foot = (P('LeftToeBase') + P('RightToeBase')) / 2
    full = (520, 860)
    strip([shot(cam, cd, 'tmp-' + n, loc, (0, 0, mid), full) for n, loc in (('f', (0, -5.6, 1.0)), ('q', (3.6, -4.3, 1.1)), ('s', (5.6, 0, 1.0)), ('b', (0, 5.6, 1.0)))], 'bind.png')
    strip([shot(cam, cd, 'tmp-h1', head + Vector((0, -1.5, .02)), head, (560, 560), 100), shot(cam, cd, 'tmp-h2', head + Vector((1.05, -1.05, .1)), head, (560, 560), 100),
           shot(cam, cd, 'tmp-h3', head + Vector((-1.5, 0, 0)), head, (560, 560), 100), shot(cam, cd, 'tmp-h4', head + Vector((.3, 1.5, .1)), head, (560, 560), 100)], 'head.png')
    strip([shot(cam, cd, 'tmp-a1', hl + Vector((.75, -.35, .1)), hl, (560, 560), 100), shot(cam, cd, 'tmp-a2', hl + Vector((-.1, -.8, .05)), hl, (560, 560), 100),
           shot(cam, cd, 'tmp-a3', hr + Vector((-.75, -.35, .1)), hr, (560, 560), 100), shot(cam, cd, 'tmp-a4', hr + Vector((.1, .8, .05)), hr, (560, 560), 100)], 'hands.png')
    strip([shot(cam, cd, 'tmp-b1', foot + Vector((.9, -1.3, .45)), foot + Vector((0, .08, .1)), (560, 560), 70), shot(cam, cd, 'tmp-b2', foot + Vector((1.7, .1, .15)), foot + Vector((0, .08, .12)), (560, 560), 70),
           shot(cam, cd, 'tmp-b3', foot + Vector((-.5, 1.5, .4)), foot + Vector((0, .08, .1)), (560, 560), 70), shot(cam, cd, 'tmp-b4', (1.0, -2.2, .75), (0, 0, .55), (560, 560), 60)], 'boots-legs.png')
    strip([shot(cam, cd, 'tmp-t1', (.5, -2.3, 1.45), (0, 0, 1.2), (560, 560), 60), shot(cam, cd, 'tmp-t2', (-.6, 2.3, 1.5), (0, 0, 1.2), (560, 560), 60),
           shot(cam, cd, 'tmp-t3', (2.3, -.3, 1.3), (0, 0, 1.1), (560, 560), 60), shot(cam, cd, 'tmp-t4', (-2.3, -.4, 1.2), (0, 0, 1.0), (560, 560), 60)], 'torso.png')
    # 端步枪的大致姿势：右手在握把、左手托护木（位置是按游戏里枪的位置估的，只为看肩膀和腋下的变形）
    pose_arm(1, game(.13, 1.19, -.20)); pose_arm(-1, game(-.03, 1.24, -.52))
    chest = Vector((0, -.1, 1.25))
    strip([shot(cam, cd, 'tmp-r1', (.3, -3.0, 1.45), chest, (560, 620), 70), shot(cam, cd, 'tmp-r2', (-2.4, -1.9, 1.5), chest, (560, 620), 70),
           shot(cam, cd, 'tmp-r3', (2.4, -1.9, 1.5), chest, (560, 620), 70), shot(cam, cd, 'tmp-r4', (1.0, 2.9, 1.6), chest, (560, 620), 70),
           shot(cam, cd, 'tmp-r5', (-1.0, 2.9, 1.6), chest, (560, 620), 70)], 'rifle-pose.png')
    # 握拳（持刀时每节手指再弯 0.45～0.55 弧度）
    pose_reset(); pose_fist(-1, (.5, .5, .5)); pose_fist(1, (.5, .5, .5))
    strip([shot(cam, cd, 'tmp-f1', hl + Vector((.75, -.35, .1)), hl, (560, 560), 100), shot(cam, cd, 'tmp-f2', hl + Vector((-.1, -.8, .05)), hl, (560, 560), 100),
           shot(cam, cd, 'tmp-f3', hl + Vector((-.6, .5, -.2)), hl, (560, 560), 100), shot(cam, cd, 'tmp-f4', hr + Vector((-.75, -.35, .1)), hr, (560, 560), 100)], 'fist.png')
    # 握到底：现有 locomotion.glb 的跑步动作里手是攥紧的，每节手指相对张开的手多弯 70～100 度（量过），游戏会把这个弯度叠到新人物上
    pose_reset(); pose_fist(-1, (1.5, 1.3, 1.25)); pose_fist(1, (1.3, 1.3, 1.1))
    strip([shot(cam, cd, 'tmp-g1', hl + Vector((.75, -.35, .1)), hl, (560, 560), 100), shot(cam, cd, 'tmp-g2', hl + Vector((-.1, -.8, .05)), hl, (560, 560), 100),
           shot(cam, cd, 'tmp-g3', hl + Vector((-.6, .5, -.2)), hl, (560, 560), 100), shot(cam, cd, 'tmp-g4', hr + Vector((-.75, -.35, .1)), hr, (560, 560), 100)], 'fist-run.png')
    # 抬头低头（验骨头的轴）：Spine2、Neck、Head 绕自己的 X 轴转，应该是前后点头而不是歪头
    pose_reset()
    for n, a in (('Spine2', .30), ('Neck', .16), ('Head', .27)): arm.pose.bones[n].rotation_mode = 'XYZ'; arm.pose.bones[n].rotation_euler = (a, 0, 0)
    strip([shot(cam, cd, 'tmp-p1', (5.6, 0, 1.0), (0, 0, mid), full), shot(cam, cd, 'tmp-p2', (0, -5.6, 1.0), (0, 0, mid), full)], 'pitch.png')
    pose_reset()
    for o in extras: bpy.data.objects.remove(o, do_unlink=True)
    log('预览图 %.0f 秒 → %s' % (time.time() - t, PREVIEW))

# ───────────────────────── 10. 导出 ─────────────────────────
pose_reset()
for o in scene.objects: o.select_set(o in (arm, body))
bpy.context.view_layer.objects.active = arm
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_yup=True, export_skins=True, export_animations=False,
                          export_image_format='AUTO', export_def_bones=False, export_tangents=False, export_normals=True, export_materials='EXPORT',
                          export_draco_mesh_compression_enable=False, export_all_influences=False, export_apply=False)
data = open(OUT, 'rb').read(); jlen = struct.unpack('<I', data[12:16])[0]; gltf = json.loads(data[20:20 + jlen])
prims = [p for m in gltf['meshes'] for p in m['primitives']]
summary = {
    'file': OUT, 'bytes': len(data),
    'triangles': sum(gltf['accessors'][p['indices']]['count'] // 3 for p in prims), 'vertices': sum(gltf['accessors'][p['attributes']['POSITION']]['count'] for p in prims),
    'meshes': len(gltf['meshes']), 'primitives': len(prims), 'materials': len(gltf.get('materials', [])), 'bones': len(gltf['skins'][0]['joints']), 'skins': len(gltf['skins']),
    'images': [[im.get('mimeType'), gltf['bufferViews'][im['bufferView']]['byteLength']] for im in gltf.get('images', [])], 'textures': texture_info,
    'extensions': gltf.get('extensionsUsed', []), 'animations': len(gltf.get('animations', [])),
    'height': round(bounds[1][2] - bounds[0][2], 4), 'bounds': bounds, 'tris_by_region': {'before': before, 'after': after},
    'roughness': rough_stats, 'removed_bones': sorted(merged), 'unweighted_required_bones': empty, 'checks': checks, 'seconds': round(time.time() - started),
}
if summary['extensions']: log('注意：导出文件用了扩展', summary['extensions'])
if PREVIEW: open(os.path.join(PREVIEW, 'summary.json'), 'w', encoding='utf8').write(json.dumps(summary, ensure_ascii=False, indent=1))
print('FIT-SUMMARY ' + json.dumps(summary, ensure_ascii=False))
