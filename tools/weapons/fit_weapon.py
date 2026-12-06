# -*- coding: utf-8 -*-
"""
把「图片生成 3D」的服务吐出来的原始枪，整理成游戏能直接用的 GLB。
原始枪是什么样：一整块粘在一起的网格、朝向和大小随意、一个带贴图的材质。

用法（不开界面；--python-exit-code 1 让脚本中途出错时 Blender 也按失败退出）：
  blender.exe -b --python-exit-code 1 -P tools/weapons/fit_weapon.py -- <原始.glb> <规格.json> <输出.glb> [--preview <目录>] [--views 1,5,6] [--tex <目录>]
  --preview 的目录写完整路径；--views 只渲编号是这几个的预览图；--tex 是转好的贴图另存到哪儿（见第 6 步）。

规格文件每一项的意思见 tools/weapons/specs/README.md，样例见 specs/rifle.json（第一把在真模型上跑通的）。
导出后用 node tools/weapons/inspect_glb.mjs <输出.glb> 按游戏的约定查一遍；
用 tools/weapons/side_overlay.py 把它和游戏里现有的那把叠在一起，看握把、扳机、枪膛轴线对得齐不齐。

做的事，按顺序：
  1. 读入，所有网格并成一个，焊点，去掉碎屑；数一下有没有破洞。
  2. 摆正：点云最薄的那根主轴当左右；侧面里「从哪一面看 × 转多少度」全试一遍，和设定图轮廓
     最像的就是「枪口朝右、上面朝上」，再微调俯仰；按左右对称面校正歪斜；
     最后用枪管那一段把枪膛轴线对到正前方、放到 x=0，一轮轮转到不再动为止。不依赖原始模型本来的朝向。
  3. 按全长等比缩放；把扳机挪到规格指定的位置（写了 boreAt 的话，高度按枪膛轴线放）。
  3b. 贴图先缩到预算大小，再按规格调材质（粗糙度、金属度、颜色、法线起伏）、涂掉不要的刻字（paintOut），
     并在贴图的空地上留一块封口用的暗色。
  4. 减面到预算以内（先减面再切，切口两边才能严丝合缝；切完超了预算会调低目标重来）。贴图接缝上的点不动，
     不然平的大面上会出现一块块颜色不对的三角。
  5. 按规格里的框用布尔运算切出 magazine、bolt（有的枪还有 pump），切面就是封口，
     零件和枪身两边都是封闭的实体；封口指到贴图上那块暗色；剩下的是 body。法线照搬没减面的原模型。
  6. 建 muzzle、eject 两个空节点；贴图转成 webp（颜色图有损，法线和金属粗糙图无损），
     转好的图另存一份在 --tex 指定的目录（不写就是 <输出>-tex/；输出在 public/ 下面时不留）。
  7. 导出 GLB，打印一行 FIT_WEAPON_SUMMARY 开头的 JSON（各零件面数、范围、文件大小、提醒）。
  8. 带 --preview 时渲染一组图：右侧面（1-side）、画上了规格的右侧面（1-side-spec，对着它改规格里的数）、左侧面（1-left）、
     顶面、斜前方、第一人称机位、活动件全挪到行程尽头的侧面（5-open-side），
     以及每个活动件两张封口的近景（home 看枪身上的口子，away 看零件上的封口）。

坐标：Blender 里 +Y 朝枪口、+Z 朝上、+X 是射手右手边，单位米；导出后就是游戏的
+Y 朝上、枪口朝 -Z。规格里凡是写「游戏坐标」的（triggerAt、travel）都是 [右, 上, 后]。
规格里的「侧面分数」：把摆正后的模型正侧面（枪口朝右）的外框当成 1×1，x 从枪托 0 到枪口 1，y 从最低 0 到最高 1。
生成的模型和设定图的比例不一定一样（实测木托步枪高长比差 5%），在设定图上量的数只能当初稿，要对着 1-side-spec.png 再改一遍；
先把 barrel 的框定下来再量别的：枪管校正会把整把枪转零点几度，所有的分数跟着变。
"""
import bpy, bmesh, json, math, os, shutil, sys, tempfile
import numpy as np
from mathutils import Matrix, Vector

sys.stdout.reconfigure(encoding='utf-8')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
if len(ARGS) < 3:
    print('用法：blender -b -P fit_weapon.py -- <原始.glb> <规格.json> <输出.glb> [--preview <目录>]'); sys.exit(2)
RAW, SPEC_PATH, OUT = (os.path.abspath(p) for p in ARGS[:3])
PREVIEW = os.path.abspath(ARGS[ARGS.index('--preview') + 1]) if '--preview' in ARGS else None
VIEWS = set(ARGS[ARGS.index('--views') + 1].split(',')) if '--views' in ARGS else None      # 只渲这几张预览图（按图名开头的编号，比如 1,5,7），调规格时省时间
SPEC = json.load(open(SPEC_PATH, encoding='utf-8'))
NOTES = []                                         # 要人留意的事，最后写进汇总
BMVert = bmesh.types.BMVert

def fail(message):
    print('\n'.join(['FIT_WEAPON 失败：' + message] + ['  此前的提醒：' + note for note in NOTES])); sys.exit(1)
def game(v):                                       # Blender 坐标 → 游戏坐标
    return [round(v[0], 4), round(v[2], 4), round(-v[1], 4)]
def blender(g):                                    # 游戏坐标 → Blender 坐标
    return Vector((g[0], -g[2], g[1]))

# ---------------------------------------------------------------- 1. 读入、合并、焊点
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
bpy.ops.import_scene.gltf(filepath=RAW)
meshes = [o for o in scene.objects if o.type == 'MESH']
if not meshes: fail('原始文件里没有网格')
for o in meshes:                                   # 各自的位置先烘进网格
    world = o.matrix_world.copy(); o.parent = None; o.matrix_world = Matrix(); o.data.transform(world)
bpy.ops.object.select_all(action='DESELECT')
for o in meshes: o.select_set(True)
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1: bpy.ops.object.join()
gun = bpy.context.view_layer.objects.active
for o in [o for o in scene.objects if o is not gun]: bpy.data.objects.remove(o)
mesh = gun.data
if len(mesh.materials) != 1: NOTES.append(f'原始模型有 {len(mesh.materials)} 个材质（预期 1 个），全部保留')
RAW_TRIANGLES = sum(len(p.vertices) - 2 for p in mesh.polygons)

def islands(bm):
    """连在一起的点分成一组一组。"""
    seen, groups = set(), []
    for start in bm.verts:
        if start in seen: continue
        seen.add(start); stack, group = [start], []
        while stack:
            a = stack.pop(); group.append(a)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b not in seen: seen.add(b); stack.append(b)
        groups.append(group)
    return groups

bm = bmesh.new(); bm.from_mesh(mesh)
span = max(max(v.co[k] for v in bm.verts) - min(v.co[k] for v in bm.verts) for k in range(3))
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=span * SPEC.get('weld', 2e-5))     # 贴图接缝处的点是分开的，焊上才是一张皮
bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=span * 1e-7)
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
groups = islands(bm)
crumb = span * SPEC.get('dropIslandsBelow', 0)     # 碎屑：外框对角线比这个还短的孤岛扔掉（它们会把外框撑大，后面全跟着错）
size = lambda g: math.dist([min(v.co[k] for v in g) for k in range(3)], [max(v.co[k] for v in g) for k in range(3)])
dropped = [g for g in groups if size(g) < crumb]
if dropped: bmesh.ops.delete(bm, geom=[v for g in dropped for v in g], context='VERTS')
ISLANDS = len(groups) - len(dropped)
OPEN_EDGES = sum(1 for e in bm.edges if len(e.link_faces) != 2)      # 不是恰好夹在两个面中间的边：破洞的边沿、三个面共用的边
if OPEN_EDGES: NOTES.append(f'模型不是一张封闭的皮：有 {OPEN_EDGES} 条边不是恰好连着两个面（破洞或者重叠的壳）。布尔运算的 MANIFOLD 解法用不了，会自动换 EXACT，切口可能封不严，看「拉开」的预览图')
if ISLANDS > 1: NOTES.append(f'模型是 {ISLANDS} 块互不相连的东西，最小的一块外框对角线只有最长边的 {round(min(size(g) for g in groups if g not in dropped) / span, 4)}；是飘在外面的碎块的话会把外框撑大、所有的框跟着错，在规格里用 dropIslandsBelow 扔掉')
bm.to_mesh(mesh); bm.free()

# ---------------------------------------------------------------- 2. 摆正
def surface_points(mesh, count=400000):
    """按面积在表面上均匀撒点，再加上全部顶点（外框要准）。"""
    mesh.calc_loop_triangles()
    co = np.empty(len(mesh.vertices) * 3); mesh.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    tri = np.empty(len(mesh.loop_triangles) * 3, np.int32); mesh.loop_triangles.foreach_get('vertices', tri); tri = tri.reshape(-1, 3)
    a, b, c = co[tri[:, 0]], co[tri[:, 1]], co[tri[:, 2]]
    area = np.linalg.norm(np.cross(b - a, c - a), axis=1)
    rng = np.random.default_rng(1)
    pick = rng.choice(len(tri), count, p=area / area.sum())
    u, v = np.sqrt(rng.random(count))[:, None], rng.random(count)[:, None]
    return np.vstack([a[pick] * (1 - u) + b[pick] * (u * (1 - v)) + c[pick] * (u * v), co]), count

RAW_POINTS, SPREAD = surface_points(mesh)
M = np.eye(4)                                      # 原始坐标 → 当前坐标，一步步往上叠
def points():
    return RAW_POINTS @ M[:3, :3].T + M[:3, 3]
def apply(rotation, shift=(0, 0, 0)):
    global M
    step = np.eye(4); step[:3, :3] = rotation; step[:3, 3] = shift; M = step @ M
def toward(a, b):                                  # 把方向 a 转到方向 b 的旋转
    return np.array(Vector(a).normalized().rotation_difference(Vector(b)).to_matrix())
def pitch(degrees):
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
def robust(A, b, rounds=5):
    """最小二乘，反复剔掉偏得离谱的点（拉机柄这类不对称的东西）。"""
    keep = np.ones(len(b), bool)
    for _ in range(rounds):
        k = np.linalg.lstsq(A[keep], b[keep], rcond=None)[0]; r = np.abs(A @ k - b)
        keep = r <= max(2.5 * 1.4826 * np.median(r[keep]), 1e-9)
    return k
def cells(key, *values):
    """按格子编号分组，返回每组的编号、点数，以及每列数值的最小、最大。"""
    order = np.argsort(key, kind='stable'); key = key[order]
    start = np.flatnonzero(np.r_[True, key[1:] != key[:-1]])
    spans = [(np.minimum.reduceat(v[order], start), np.maximum.reduceat(v[order], start)) for v in values]
    return key[start], np.diff(np.r_[start, len(key)]), spans

# 2a 主轴粗摆：最薄的方向当左右（枪都是扁的）；侧面里先按最长的方向横着放，下一步再转
centre = RAW_POINTS[:SPREAD].mean(0)
axes = np.linalg.eigh(np.cov((RAW_POINTS[:SPREAD] - centre).T))[1]
long, tall = axes[:, 2], axes[:, 1]
first = np.stack([np.cross(long, tall), long, tall])
apply(first, -first @ centre)

# 2b 和设定图的轮廓比
def outline(path):
    image = bpy.data.images.load(path); w, h = image.size
    px = np.empty(w * h * 4, np.float32); image.pixels.foreach_get(px); px = px.reshape(h, w, 4)[:, :, :3]   # 第 0 行是图的最下面一行
    background = np.median(np.concatenate([px[:8].reshape(-1, 3), px[-8:].reshape(-1, 3)]), axis=0)
    mask = np.abs(px - background).max(axis=2) > SPEC.get('profileThreshold', .11)
    rows, cols = np.flatnonzero(mask.sum(1) > 1), np.flatnonzero(mask.sum(0) > 1)
    bpy.data.images.remove(image)
    return mask[rows[0]:rows[-1] + 1, cols[0]:cols[-1] + 1]
def side_grid(p, columns=320):
    """正侧面的占位格子（在自己的外框里归一），行从下往上、列从枪托到枪口。"""
    y, z = p[:, 1], p[:, 2]; ly, lz = np.ptp(y), np.ptp(z)
    shape = (max(8, round(columns * lz / ly)), columns)
    return np.histogram2d((z - z.min()) / lz, (y - y.min()) / ly, bins=shape, range=((0, 1), (0, 1)))[0] > 0
def overlap(grid):
    """和设定图轮廓的重合度（交并比，1 是完全重合）。"""
    r = REF[np.ix_(((np.arange(grid.shape[0]) + .5) * REF.shape[0] / grid.shape[0]).astype(int),
                   ((np.arange(grid.shape[1]) + .5) * REF.shape[1] / grid.shape[1]).astype(int))]
    return (grid & r).sum() / (grid | r).sum()

if not SPEC.get('profile'): fail('规格里要有 profile（正侧面设定图，枪口朝右、纯色底），靠它判断哪头是枪口')
REF = outline(os.path.join(os.path.dirname(SPEC_PATH), SPEC['profile']))

# 2c 俯仰看设定图，左右歪斜和偏移看对称面
def fit_pitch():
    p, best = points()[::3], 0
    for reach, step in ((4, 1), (1, .2), (.2, .04)):
        angles = [best + k * step for k in range(-round(reach / step), round(reach / step) + 1)]
        best = max(angles, key=lambda d: overlap(side_grid(p @ pitch(d).T)))
    apply(pitch(best)); return best
def fit_mirror():
    """侧面每个小格子里，最左和最右的中点应该都在对称面上；拟合这个面，把它转到 x=0。"""
    p = points(); x, y, z = p[:, 0], p[:, 1], p[:, 2]; step = np.ptp(y) / 200
    key, count, ((lo, hi),) = cells(((y - y.min()) / step).astype(int) * 4096 + ((z - z.min()) / step).astype(int), x)
    keep = count >= 6
    A = np.c_[np.ones(len(key)), (key // 4096 + .5) * step + y.min(), (key % 4096 + .5) * step + z.min()][keep]
    k = robust(A, ((lo + hi) / 2)[keep])           # 对称面：x = k0 + k1·y + k2·z
    turn = toward((1, -k[1], -k[2]), (1, 0, 0))
    apply(turn, -turn @ np.array([k[0], 0, 0]))
    return math.degrees(math.atan(k[1])), math.degrees(math.atan(k[2]))
fit_mirror()                                       # 先把侧面摆平，轮廓才准
# 从枪的哪一面看、在侧面里转多少度：两面 × 一整圈全试一遍，和设定图最像的那个就是「枪口朝右、上面朝上」
sample = points()[::4]
view = lambda side, degrees: pitch(degrees) @ (np.diag([-1., -1., 1.]) if side else np.eye(3))
tries = {(side, d): overlap(side_grid(sample @ view(side, d).T)) for side in (0, 1) for d in range(0, 360, 3)}
best = max(tries, key=tries.get)
rival = max(v for (side, d), v in tries.items() if side != best[0] or min((d - best[1]) % 360, (best[1] - d) % 360) > 15)
if tries[best] - rival < .03:
    fail(f'分不清哪头是枪口、哪边朝上：最像设定图的摆法重合度 {round(tries[best], 3)}，换一种摆法也有 {round(rival, 3)}，太接近。检查 profile 是不是这把枪的正侧面图')
apply(view(*best))
ALIGN = {'coarse': {'otherSide': bool(best[0]), 'turn': best[1], 'overlap': round(float(tries[best]), 3), 'rival': round(float(rival), 3)}, 'rounds': []}
for _ in range(3):
    yaw, roll = fit_mirror(); ALIGN['rounds'].append({'yaw': round(yaw, 3), 'roll': round(roll, 3), 'pitch': round(fit_pitch(), 3)})
ALIGN['overlap'] = round(float(overlap(side_grid(points()))), 3)
if ALIGN['overlap'] < .8: NOTES.append(f'摆正后侧面轮廓和设定图只重合 {ALIGN["overlap"]}（低于 0.8），模型和设定图可能对不上，按分数写的框要看图核对')

# 2d 枪管：把枪膛轴线对到正前方（+Y），并放到 x=0
def fit_barrel(rects):
    p = points(); lo, hi = p.min(0), p.max(0)
    fx, fy = (p[:, 1] - lo[1]) / (hi[1] - lo[1]), (p[:, 2] - lo[2]) / (hi[2] - lo[2])
    inside = np.zeros(len(p), bool)
    for x0, y0, x1, y1 in rects: inside |= (fx >= x0) & (fx <= x1) & (fy >= y0) & (fy <= y1)
    q = p[inside]
    if len(q) < 200: return None
    edge = lambda at: int(sum((inside & (np.abs(fy - r[at]) < .0008) & (fx >= r[0]) & (fx <= r[2])).sum() for r in rects))   # 紧贴着框的下沿（at=1）或上沿（at=3）的表面点有多少
    step = (hi[1] - lo[1]) / 400                   # 沿枪管切成薄片，每片取上下、左右的中点，连起来就是轴线
    key, count, ((x0, x1), (z0, z1)) = cells(((q[:, 1] - lo[1]) / step).astype(int), q[:, 0], q[:, 2])
    keep = count >= 12
    if keep.sum() < 6: return None
    A = np.c_[np.ones(keep.sum()), (key[keep] + .5) * step + lo[1]]
    kx, kz = robust(A, ((x0 + x1) / 2)[keep]), robust(A, ((z0 + z1) / 2)[keep])
    mid = A[:, 1].mean(); on_axis = np.array([kx[0] + kx[1] * mid, mid, kz[0] + kz[1] * mid])
    turn = toward((kx[1], 1, kz[1]), (0, 1, 0))
    apply(turn, np.array([0, mid, on_axis[2]]) - turn @ on_axis)      # 绕轴线上的一点转，顺便把轴线挪到 x=0
    return math.degrees(math.atan(kx[1])), math.degrees(math.atan(kz[1])), on_axis[0], on_axis[2], float(np.median(z1[keep] - z0[keep])), edge(1), edge(3)
BORE = None                                        # 枪膛轴线的高度（当前坐标的 z）
if SPEC.get('barrel'):
    total = [0, 0, 0]; rounds = 0
    for _ in range(10):                            # 框是按摆正以后的样子量的，头一轮枪还歪着、框会切到枪管，所以一轮轮转到不再动为止
        got = fit_barrel(SPEC['barrel'])
        if not got: break
        total = [total[0] + got[0], total[1] + got[1], total[2] + got[2]]; BORE, thick = got[3], got[4]; rounds += 1
        if max(abs(got[0]), abs(got[1])) < .005: break
    if got:
        ALIGN['barrel'] = {'yaw': round(total[0], 3), 'pitch': round(total[1], 3), 'sideShiftRaw': round(total[2], 5), 'thicknessRaw': round(thick, 5),
                           'rounds': rounds, 'lastStep': [round(got[0], 4), round(got[1], 4)], 'touching': {'bottom': got[5], 'top': got[6]}}
        if max(abs(total[0]), abs(total[1])) > 2: NOTES.append(f'枪管轴线和整体摆正的结果差了 {round(total[0], 2)}°（左右）/ {round(total[1], 2)}°（上下），超过 2°，看预览图确认 barrel 的框只圈住了枪管')
        if max(abs(got[0]), abs(got[1])) >= .02: NOTES.append(f'枪管校正转了 {rounds} 轮还没停（最后一轮还在转 {round(got[0], 3)}° / {round(got[1], 3)}°），轴线不可信，检查 barrel 的框')
        if got[5] > 3 or got[6] > 3: NOTES.append(f'barrel 的框切到了东西：紧贴着框下沿的表面点 {got[5]} 个、上沿 {got[6]} 个。框的上下沿要落在空隙里（把整根枪管包进去，又不碰通条、导气管），不然量出来的轴线是歪的（木托步枪实测歪过 0.4 度）')
    else:
        BORE = None; NOTES.append('barrel 的框里圈到的点太少，没用枪管校正；枪口高度改用规格里 muzzle 的 y')
else:
    NOTES.append('规格里没有 barrel，枪膛轴线只靠轮廓和对称面摆正，精度没有保证')

# ---------------------------------------------------------------- 3. 缩放，把扳机放到约定位置
p = points(); lo, hi = p.min(0), p.max(0)
scale = SPEC['lengthMeters'] / (hi[1] - lo[1])
M = np.diag([scale, scale, scale, 1]) @ M
lo, hi = lo * scale, hi * scale
at = SPEC.get('triggerAt', [0, .025, -.037])       # 扳机前表面在游戏里的位置（默认值量自现有的 Glock）
shift = np.array([0, -at[2] - (lo[1] + SPEC['trigger']['x'] * (hi[1] - lo[1])), at[1] - (lo[2] + SPEC['trigger']['y'] * (hi[2] - lo[2]))])
if SPEC.get('boreAt') is not None:                 # 直接指定枪膛轴线的高度（要有 barrel 才量得出轴线）；扳机的高度就随它去了
    if BORE is None: NOTES.append('规格里写了 boreAt，但没量出枪膛轴线（没写 barrel 或框里没东西），高度仍按 triggerAt 放')
    else: shift[2] = SPEC['boreAt'] - BORE * scale
apply(np.eye(3), shift); lo, hi = lo + shift, hi + shift
FY = lambda f: lo[1] + f * (hi[1] - lo[1])         # 侧面分数 x → Blender 的 y
FZ = lambda f: lo[2] + f * (hi[2] - lo[2])         # 侧面分数 y → Blender 的 z
if BORE is not None: BORE = BORE * scale + shift[2]
mesh.transform(Matrix(M.tolist())); mesh.update()
ASPECT = {'model': round((hi[2] - lo[2]) / (hi[1] - lo[1]), 4), 'profile': round(REF.shape[0] / REF.shape[1], 4)}
if abs(ASPECT['model'] / ASPECT['profile'] - 1) > .03: NOTES.append(f'模型的高长比 {ASPECT["model"]} 和设定图的 {ASPECT["profile"]} 差了 3% 以上，按分数写的框会偏')

# ---------------------------------------------------------------- 3b. 贴图：缩到预算、调材质、涂掉不要的刻字、留一块封口用的暗色
if not mesh.materials:
    mesh.materials.append(bpy.data.materials.new('plain')); NOTES.append('原始模型没有材质，给了一个空白的')
material = mesh.materials[0]
SOCKETS = {'Base Color': 'baseColor', 'Alpha': 'baseColor', 'Metallic': 'orm', 'Roughness': 'orm', 'Emission Color': 'emissive', 'Emission': 'emissive'}
def role_of(node):
    """一个图片节点顺着连线最后接到材质的哪个口上：baseColor / normal / orm / emissive。按接口认，不按色彩空间猜（自发光图也是 sRGB）。"""
    seen, todo = {node}, [node]
    while todo:
        for link in [link for out in todo.pop().outputs for link in out.links]:
            to = link.to_node
            if to.type == 'NORMAL_MAP': return 'normal'
            if to.type == 'BSDF_PRINCIPLED' and link.to_socket.name in SOCKETS: return SOCKETS[link.to_socket.name]
            if to not in seen: seen.add(to); todo.append(to)
    return 'orm' if node.image.colorspace_settings.name != 'sRGB' else 'baseColor'     # 没接到主节点上的（比如单独的遮蔽图）：不是颜色数据的都按无损处理
IMAGE_NODES = [n for n in (material.node_tree.nodes if material.node_tree else []) if n.type == 'TEX_IMAGE' and n.image]
ROLES = {}                                         # 图片 → 哪一类。同一张图接了几处的只算一次
for node in IMAGE_NODES: ROLES.setdefault(node.image, role_of(node))
LIMITS = SPEC.get('textureSize', {})
ORIGINAL_SIZE, PIXELS, OWNER = {}, {}, {}          # PIXELS：类别 → 像素（高×宽×4，0~1，第 0 行是图的最下面一行）；每类只收第一张，OWNER 是它对应的图
for image, kind in ROLES.items():                  # 先缩小再读像素：8K 的图整张读进来要 1 GB 内存
    w, h = image.size; ORIGINAL_SIZE[image] = [w, h]
    limit = LIMITS.get(kind, LIMITS.get('baseColor', max(w, h)) if kind in ('baseColor', 'emissive') else max(w, h))
    k = min(1, limit / max(w, h))
    if k < 1: image.scale(max(1, round(w * k)), max(1, round(h * k)))
    if kind not in PIXELS:
        w, h = image.size; px = np.empty(w * h * 4, np.float32); image.pixels.foreach_get(px); PIXELS[kind], OWNER[kind] = px.reshape(h, w, 4), image
BASE = PIXELS.get('baseColor')                     # 颜色图的像素，封口挑颜色用
def shade(uv):
    if BASE is None: return 0
    h, w = BASE.shape[:2]; r, g, b = BASE[int(uv.y % 1 * h) % h, int(uv.x % 1 * w) % w, :3]
    return .2126 * r + .7152 * g + .0722 * b
def fitted(a, shape):
    """把一张图按最近的像素取样成另一个大小（几张贴图大小不一样时对齐用）。"""
    rows = ((np.arange(shape[0]) + .5) * a.shape[0] / shape[0]).astype(int); cols = ((np.arange(shape[1]) + .5) * a.shape[1] / shape[1]).astype(int)
    return a[np.ix_(rows, cols)]

# 调材质（规格里的 material）。生成服务给的金属太亮太湿、法线图上全是疙瘩，在这里压下来。
# 「金属」和「其它」按原图的金属度分（0~1 之间的按比例混），各有各的一套数。
LOOK = SPEC.get('material', {})
METAL = PIXELS['orm'][:, :, 2].copy() if 'orm' in PIXELS else None      # glTF 的金属粗糙图：绿 = 粗糙度，蓝 = 金属度
def per_class(shape, pick):
    """对「金属」「其它」各算一遍 pick(那一类的规格)，再按金属度混起来。"""
    a, b = pick(LOOK.get('metal', {})), pick(LOOK.get('other', {}))
    if METAL is None: return b
    m = fitted(METAL, shape); return b + (a - b) * (m if np.ndim(a) < 3 else m[:, :, None])
def remap(v, rule):                                # {"scale", "bias", "min", "max"}：先乘再加，最后夹在 min~max 之间
    return np.clip(v * rule.get('scale', 1) + rule.get('bias', 0), rule.get('min', 0), rule.get('max', 1))
if LOOK:
    if 'orm' in PIXELS:
        orm = PIXELS['orm']; rough, metal = orm[:, :, 1].copy(), orm[:, :, 2].copy()
        orm[:, :, 1] = per_class(orm.shape[:2], lambda rule: remap(rough, rule.get('roughness', {})))
        orm[:, :, 2] = per_class(orm.shape[:2], lambda rule: remap(metal, rule.get('metalness', {})))
    if 'baseColor' in PIXELS:
        rgb = BASE[:, :, :3].copy(); grey = (rgb @ np.array([.2126, .7152, .0722], np.float32))[:, :, None]
        BASE[:, :, :3] = per_class(rgb.shape[:2], lambda rule: np.clip((grey + (rgb - grey) * rule.get('saturation', 1)) * rule.get('colorGain', 1), 0, 1))   # 直接按贴图里存的数（sRGB）算
    if 'normal' in PIXELS:
        n = PIXELS['normal'][:, :, :3] * 2 - 1
        n[:, :, :2] *= per_class(n.shape[:2], lambda rule: np.float32(rule.get('normalStrength', LOOK.get('normalStrength', 1))))[:, :, None]
        n[:, :, 2] = np.sqrt(np.clip(1 - (n[:, :, :2] ** 2).sum(axis=2), .01, 1))
        PIXELS['normal'][:, :, :3] = n / np.linalg.norm(n, axis=2, keepdims=True) * .5 + .5

def uv_triangles():
    """全部三角面：位置（N×3×3，Blender 坐标）和贴图坐标（N×3×2）。"""
    mesh.calc_loop_triangles(); count = len(mesh.loop_triangles)
    co = np.empty(len(mesh.vertices) * 3, np.float32); mesh.vertices.foreach_get('co', co)
    vert = np.empty(count * 3, np.int32); mesh.loop_triangles.foreach_get('vertices', vert)
    loop = np.empty(count * 3, np.int32); mesh.loop_triangles.foreach_get('loops', loop)
    layer = mesh.uv_layers.active
    if not layer: return co.reshape(-1, 3)[vert].reshape(-1, 3, 3), None
    uv = np.empty(len(mesh.loops) * 2, np.float32); layer.uv.foreach_get('vector', uv)
    return co.reshape(-1, 3)[vert].reshape(-1, 3, 3), uv.reshape(-1, 2)[loop].reshape(-1, 3, 2)
TRI_CO, TRI_UV = uv_triangles()
def spread(mask, steps):                           # 把一片像素往四周扩 steps 圈
    for _ in range(steps):
        grown = mask.copy(); grown[1:] |= mask[:-1]; grown[:-1] |= mask[1:]; grown[:, 1:] |= mask[:, :-1]; grown[:, :-1] |= mask[:, 1:]; mask = grown
    return mask
def texels_in(box, shape):
    """贴图上哪些像素画的是落在方块 box（Blender 坐标的低角、高角）里的表面。返回 (框里的像素, 框外别的面占着的像素, 每米多少像素)。"""
    low, high = box; h, w = shape
    near = np.all(TRI_CO.max(axis=1) >= low, axis=1) & np.all(TRI_CO.min(axis=1) <= high, axis=1)
    inside, others = np.zeros(shape, bool), np.zeros(shape, bool); area3, area2 = 0., 0.
    for co, uv in zip(TRI_CO[near].astype(np.float64), TRI_UV[near].astype(np.float64) * (w, h)):
        x0, y0 = np.floor(uv.min(axis=0)).astype(int) - 1; x1, y1 = np.ceil(uv.max(axis=0)).astype(int) + 1
        xs, ys = np.meshgrid(np.arange(max(x0, 0), min(x1, w)), np.arange(max(y0, 0), min(y1, h)))
        e1, e2 = uv[1] - uv[0], uv[2] - uv[0]; det = e1[0] * e2[1] - e1[1] * e2[0]
        if abs(det) < 1e-9 or not xs.size: continue
        px, py = xs + .5 - uv[0][0], ys + .5 - uv[0][1]
        b = (px * e2[1] - py * e2[0]) / det; c = (py * e1[0] - px * e1[1]) / det; a = 1 - b - c
        slack = 1 / max(np.sqrt(abs(det)), 1)      # 边上放宽大约一个像素，贴图坐标的缝才不会漏
        hit = (a >= -slack) & (b >= -slack) & (c >= -slack)
        point = a[..., None] * co[0] + b[..., None] * co[1] + c[..., None] * co[2]
        within = hit & np.all((point >= low) & (point <= high), axis=2)
        inside[ys[within], xs[within]] = True; others[ys[hit & ~within], xs[hit & ~within]] = True
        if within.any(): area3 += np.linalg.norm(np.cross(co[1] - co[0], co[2] - co[0])) / 2; area2 += abs(det) / 2
    return inside, others & ~inside, (np.sqrt(area2 / area3) if area3 else 0)
def local_median(px, valid, wanted, radius):
    """wanted 的每个像素，换成它周围 radius 圈以内、valid 的那些像素的中位数（细的笔画会被抹掉，大块的颜色留着）。
    返回 高×宽×3；没算的地方、周围没有 valid 像素的地方是原值。一小块一小块地算：同一片表面的像素在贴图上可能散在几十个贴图岛里。"""
    out = px[:, :, :3].copy(); h, w = valid.shape; hop = max(1, radius // 6); tile = 48     # 窗口大了就隔几个取一个，省内存
    padded = np.pad(np.where(valid[:, :, None], out, np.nan), ((radius, radius), (radius, radius), (0, 0)), constant_values=np.nan)
    for r in range(0, h, tile):
        for c in range(0, w, tile):
            want = wanted[r:r + tile, c:c + tile]
            if not want.any(): continue
            block = padded[r:r + want.shape[0] + 2 * radius, c:c + want.shape[1] + 2 * radius]
            windows = np.lib.stride_tricks.sliding_window_view(block, (2 * radius + 1, 2 * radius + 1), axis=(0, 1))[:, :, :, ::hop, ::hop]
            with np.errstate(all='ignore'): calm = np.nanmedian(windows.reshape(*want.shape, 3, -1), axis=3)
            target = out[r:r + tile, c:c + tile]; use = want & ~np.isnan(calm).any(axis=2); target[use] = calm[use]
    return out
PAINTED = []
for index, patch in enumerate(SPEC.get('paintOut', []) if TRI_UV is not None else []):
    # 涂掉不要的刻字：框里的表面，每个像素和它周围的中位数比，差得明显的（就是笔画）换成中位数；写了 "all": true 就整块都换
    x0, y0, x1, y1 = patch['rect']; depth = patch.get('depth') or [None, None]
    box = (np.array([-9 if depth[0] is None else depth[0], FY(x0), FZ(y0)]), np.array([9 if depth[1] is None else depth[1], FY(x1), FZ(y1)]))
    report = {'rect': patch['rect'], 'texels': {}, 'changed': {}}; stroke = None
    for kind in ('baseColor', 'normal', 'orm'):    # 颜色图先做：笔画在哪儿由它定，另外两张图照着换
        if kind not in PIXELS: continue
        px = PIXELS[kind]; inside, others, density = texels_in(box, px.shape[:2])
        if not inside.any(): continue
        radius = max(2, round(patch.get('radius', .005) * density))
        area = spread(inside, 3) & ~others         # 连同贴图岛外面那圈补边一起换，缩小的贴图才不会把笔画的颜色渗回来
        before = px[:, :, :3].copy(); calm = local_median(px, inside, area, radius)
        if kind == 'baseColor':
            weights = np.array([.2126, .7152, .0722], np.float32); contrast = patch.get('contrast', .07)
            share = lambda rgb: rgb / np.maximum(rgb.sum(axis=2, keepdims=True), .02)          # 三个颜色各占多少：木纹只是明暗在变，配比不变；别的颜色的笔画配比就变了
            gap = np.maximum(np.abs(before @ weights - calm @ weights), np.abs(share(before) - share(calm)).sum(axis=2) * .6)
            stroke = np.ones(area.shape, np.float32) if patch.get('all') else np.clip((gap - contrast) / (contrast * .5), 0, 1)
            for _ in range(2): stroke = np.maximum.reduce([stroke, np.roll(stroke, 1, 0), np.roll(stroke, -1, 0), np.roll(stroke, 1, 1), np.roll(stroke, -1, 1)])   # 笔画边上发虚的那一圈也算
        mix = ((fitted(stroke, area.shape) if stroke is not None else 1) * area)[:, :, None]     # 颜色图上量出来的笔画位置，搬到这张图的大小上
        px[:, :, :3] = before * (1 - mix) + calm * mix
        report['texels'][kind] = int(area.sum()); report['changed'][kind] = round(float(mix.sum() / max(area.sum(), 1)), 3)
    if not report['texels']: NOTES.append(f'paintOut 第 {index + 1} 个框里没有圈到任何表面，检查 rect 和 depth')
    PAINTED.append(report)

# 封口用的暗色：在贴图上找一块没有任何面用到的空地，涂成暗的、粗糙的、不是金属的，所有封口都指到这儿
SWATCH = None
CAP = SPEC.get('capColor', [.035, .035, .04])      # 封口的颜色（贴图里存的数，0~1）；写 false 就沿用切口一圈的颜色
if CAP and TRI_UV is not None and PIXELS:
    grid = min(min(min(px.shape[:2]) for px in PIXELS.values()), 1024)
    rng = np.random.default_rng(2)
    uv_area = np.abs(np.cross(TRI_UV[:, 1] - TRI_UV[:, 0], TRI_UV[:, 2] - TRI_UV[:, 0])).astype(np.float64) / 2
    pick = rng.choice(len(TRI_UV), grid * grid * 6, p=uv_area / uv_area.sum())          # 面里撒点（平均每个像素 6 个）
    u, v = np.sqrt(rng.random(len(pick)))[:, None], rng.random(len(pick))[:, None]
    inner = TRI_UV[pick, 0] * (1 - u) + TRI_UV[pick, 1] * (u * (1 - v)) + TRI_UV[pick, 2] * (u * v)
    t = np.linspace(0, 1, 9)[None, :, None]                                             # 三条边上再各取 9 个点，细长的面不会漏
    rims = np.concatenate([(TRI_UV[:, i, None] * (1 - t) + TRI_UV[:, (i + 1) % 3, None] * t).reshape(-1, 2) for i in range(3)])
    cell = np.clip((np.concatenate([inner, rims]) * grid).astype(int), 0, grid - 1)
    used = np.zeros((grid, grid), bool); used[cell[:, 1], cell[:, 0]] = True
    used = spread(used, 1); used[0] = used[-1] = used[:, 0] = used[:, -1] = True        # 图的四边不算空地（贴图是首尾相接着取样的）
    room, free, last = 0, ~used, None
    while free.any() and room < 48:                # 一圈圈往里收，最后剩下的就是离所有面最远的地方
        last = free; room += 1
        free = free.copy(); free[1:] &= last[:-1]; free[:-1] &= last[1:]; free[:, 1:] &= last[:, :-1]; free[:, :-1] &= last[:, 1:]
    if room >= 5:
        rows, cols = np.nonzero(last)
        centre = ((cols[len(cols) // 2] + .5) / grid, (rows[len(rows) // 2] + .5) / grid)
        fill = {'baseColor': (*CAP, 1), 'emissive': (0, 0, 0, 1), 'normal': (.5, .5, 1, 1), 'orm': (1, .95, 0, 1)}
        for kind, px in PIXELS.items():
            h, w = px.shape[:2]; half = max(1, int((room - 2) * .5 * min(h, w) / grid))  # 留两个像素的边，不碰旁边的贴图岛
            px[max(int(centre[1] * h) - half, 0):int(centre[1] * h) + half + 1, max(int(centre[0] * w) - half, 0):int(centre[0] * w) + half + 1] = fill[kind]
        SWATCH = {'uv': [round(float(c), 5) for c in centre], 'roomTexels': room, 'grid': grid}
    else: NOTES.append(f'贴图上找不到够大的空地放封口的暗色（最大的空地半径只有 {room} 个像素，要 5 个），封口沿用切口一圈的颜色')
ORM_LEVELS = SPEC.get('ormLevels', 64)             # 粗糙度、金属度各留多少级。生成服务给的图本来就带压缩噪点，256 级原样无损存要多占一倍地方，64 级肉眼看不出差别
if 'orm' in PIXELS and ORM_LEVELS < 256:
    PIXELS['orm'][:, :, 1:3] = np.round(PIXELS['orm'][:, :, 1:3] * (ORM_LEVELS - 1)) / (ORM_LEVELS - 1)
for kind, px in PIXELS.items(): OWNER[kind].pixels.foreach_set(px.ravel())       # 改过的像素写回去（色彩空间不能再动，一动 Blender 会把图清零）

# ---------------------------------------------------------------- 4. 减面
def triangles(mesh):
    return sum(len(p.vertices) - 2 for p in mesh.polygons)
budget = SPEC.get('maxTriangles'); before = triangles(mesh)
def seam_vertices():
    """贴图接缝上的点（一条边两侧的面在这条边上贴图坐标不一样），外加破洞边沿上的点。"""
    bm = bmesh.new(); bm.from_mesh(mesh); uv = bm.loops.layers.uv.active; found = set()
    for e in bm.edges:
        if len(e.link_loops) != 2: found.update(v.index for v in e.verts); continue
        if not uv: continue
        a, b = e.link_loops                        # 这条边在两个面里各有一个角：a 从 v 出发，b 的下一个角才是 v
        if (a[uv].uv - b.link_loop_next[uv].uv).length > 1e-5 or (a.link_loop_next[uv].uv - b[uv].uv).length > 1e-5: found.update(v.index for v in e.verts)
    bm.free(); return found
SEAM_GUARD = SPEC.get('seamGuard', 1)               # 减面时接缝上的点守多紧：0 不守；越大越不动它们
SEAMS = seam_vertices() if SEAM_GUARD and budget and before > budget * .95 else set()
if SEAMS:                                          # Blender 的减面会把接缝上的点并到面里去，接缝一挪，旁边的面就贴到别的贴图岛上（平的大面上出现一块块颜色不对的三角）
    group = gun.vertex_groups.new(name='可以减的点')  # 权重 1 的点随便减，0 的点不动
    group.add(range(len(mesh.vertices)), 1, 'REPLACE'); group.add(list(SEAMS), 0, 'REPLACE')
SEAMS_FROZEN = bool(SEAMS); SLIMMED_TO = 0
def slimmed(target):
    """整把枪减到 target 个三角面左右，返回新网格（摆正好的那份不动，超了预算可以换个数重来）。"""
    global SLIMMED_TO
    gun.data = mesh
    mod = gun.modifiers.new('减面', 'DECIMATE'); mod.ratio = min(1, target / before); mod.use_collapse_triangulate = True
    if SEAMS: mod.vertex_group, mod.vertex_group_factor = '可以减的点', SEAM_GUARD
    data = bpy.data.meshes.new_from_object(gun.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    gun.modifiers.clear(); SLIMMED_TO = triangles(data); return data

# ---------------------------------------------------------------- 5. 切零件、封口
SKIN = list(mesh.materials)
MARK = len(SKIN); MARKER = bpy.data.materials.new('封口记号'); mesh.materials.append(MARKER)   # 多挂一个材质槽当记号：布尔运算新长出来的面（封口）都落在这个槽里
def boolean(target, tool, operation, solver):
    """对 target 做一次布尔运算，返回算出来的新网格（target 本身不动）。"""
    mod = target.modifiers.new('切', 'BOOLEAN'); mod.operation, mod.object, mod.solver = operation, tool, solver
    result = bpy.data.meshes.new_from_object(target.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    target.modifiers.clear(); return result
def knife(boxes):
    """规格里一个零件的全部框 → 一把刀：每个框一个实心方块（Blender 坐标），几个框先并成一块，
    这样框和框挨着的地方不会留下一层夹在零件里面的封口。贴着外框边缘的那一侧伸到枪外面去。返回 (刀, [(低角, 高角), …])。"""
    far = SPEC['lengthMeters']; spans, blade = [], None
    for b in boxes:
        x0, y0, x1, y1 = b['rect']; depth = b.get('depth') or [None, None]
        low = [-far if depth[0] is None else depth[0], FY(x0) if x0 > 0 else lo[1] - far, FZ(y0) if y0 > 0 else lo[2] - far]
        high = [far if depth[1] is None else depth[1], FY(x1) if x1 < 1 else hi[1] + far, FZ(y1) if y1 < 1 else hi[2] + far]
        bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1)
        for v in bm.verts: v.co = [low[k] if v.co[k] < 0 else high[k] for k in range(3)]
        for f in bm.faces: f.material_index = MARK
        data = bpy.data.meshes.new('刀'); bm.to_mesh(data); bm.free()
        for m in SKIN + [MARKER]: data.materials.append(m)
        cube = bpy.data.objects.new('刀', data); scene.collection.objects.link(cube); spans.append((np.array(low), np.array(high)))
        if blade is None: blade = cube; continue
        joined = boolean(blade, cube, 'UNION', 'EXACT')              # 共面、重叠都交给 EXACT 解法
        old = blade.data; blade.data = joined; bpy.data.meshes.remove(old); bpy.data.objects.remove(cube); bpy.data.meshes.remove(data)
    return blade, spans
def carve(target, blade, spans, keep_inside):
    """布尔运算：留框里的（交）或留框外的（差）。三种解法挨个试，结果不对就换下一个（Blender 5.3 有的解法会悄悄把东西挖没）。"""
    for solver in ('MANIFOLD', 'EXACT', 'FLOAT'):
        result = boolean(target, blade, 'INTERSECT' if keep_inside else 'DIFFERENCE', solver)
        if len(result.polygons):
            result.calc_loop_triangles()           # 按三角形的中心查（布尔运算会出凹的多边形，它的中心可能落在外面）
            co = np.empty(len(result.vertices) * 3); result.vertices.foreach_get('co', co)
            tri = np.empty(len(result.loop_triangles) * 3, np.int32); result.loop_triangles.foreach_get('vertices', tri)
            c = co.reshape(-1, 3)[tri.reshape(-1, 3)].mean(axis=1)
            within = lambda grow: np.any([np.all((c > low - grow) & (c < high + grow), axis=1) for low, high in spans], axis=0)
            if keep_inside and within(1e-5).all() and len(result.polygons) < len(target.data.polygons): return result, solver
            if not keep_inside and not within(-1e-5).any(): return result, solver
        bpy.data.meshes.remove(result)
    return None, None
def dress(piece, name, plug=0, inward=None, inset=0):
    """给切下来的一件收尾：封口涂上切口附近的颜色、朝枪身里（inward）的封口按需要顶出一截、重算法线。返回 (网格, 每处封口的情况)。"""
    bm = bmesh.new(); bm.from_mesh(piece)
    bm.normal_update(); uv = bm.loops.layers.uv.active; seen, lids = set(), []
    flag = bm.faces.layers.int.new('封口')         # 记下哪些面是封口：它和枪身之间的那圈边要是硬边
    for start in [f for f in bm.faces if f.material_index == MARK]:
        if start in seen: continue
        seen.add(start); stack, lid = [start], []
        while stack:                               # 连在一起的封口面算一处
            f = stack.pop(); lid.append(f)
            for e in f.edges:
                for g in e.link_faces:
                    if g.material_index == MARK and g not in seen: seen.add(g); stack.append(g)
        rim = {l.vert: l[uv].uv.copy() for f in lid for corner in f.loops for l in corner.vert.link_loops if l.face.material_index != MARK} if uv else {}
        tones = sorted(rim.values(), key=shade)
        tone = Vector(SWATCH['uv']) if SWATCH else tones[int(len(tones) * .3)] if tones else Vector((0, 0))   # 贴图上留好的那块暗色；没留成就取切口一圈里偏暗的那个颜色
        area = sum(f.calc_area() for f in lid); normal = sum((f.normal * f.calc_area() for f in lid), Vector())
        corners = [v.co.copy() for f in lid for v in f.verts]
        for f in lid:
            f.material_index = 0; f[flag] = 1
            for l in (f.loops if uv else []):      # 整处封口挤在贴图的一个像素里：一块纯色
                l[uv].uv = tone + Vector((l.vert.co.y + l.vert.co.x * .37, l.vert.co.z + l.vert.co.x * .61)) * 1e-4
        rise = [f for f in lid if plug > 0 and inward and f.normal.dot(inward) > .99]
        wall = tones[len(tones) // 2] if tones else tone     # 顶出段侧壁的颜色：切口一圈里不亮不暗的那一个（每个点各用各的颜色会拉成一条条花纹）
        def lift(faces, move):
            """把一片封口面挤出去一层，新长出来的那圈侧壁整圈一个颜色。move(新的那圈点) 决定挤到哪儿。返回挤出去以后的那片面。"""
            made = bmesh.ops.extrude_face_region(bm, geom=faces)['geom']
            raised = {g for g in made if isinstance(g, BMVert)}; top = [g for g in made if isinstance(g, bmesh.types.BMFace)]
            bmesh.ops.delete(bm, geom=faces, context='FACES_ONLY'); move(raised)
            for f in {f for v in raised for f in v.link_faces}:
                if not all(v in raised for v in f.verts):
                    f.material_index = 0; f[flag] = 2
                    for l in (f.loops if uv else []): l[uv].uv = wall + Vector((l.vert.co.y + l.vert.co.x * .37, l.vert.co.z + l.vert.co.x * .61)) * 1e-4
            return top
        if rise:                                   # 朝枪身里的封口再顶出一截：零件插在枪身里的那一段
            if inset > 0:                          # 先在切面里往里收一圈做个台阶：顶出段比零件本身细，不会从枪身侧面的凹坑里戳出来
                flat = [k for k in range(3) if not inward[k]]; span = [v.co for f in rise for v in f.verts]
                low, high = [min(c[k] for c in span) for k in range(3)], [max(c[k] for c in span) for k in range(3)]
                def shrink(ring):
                    for v in ring:
                        for k in flat: v.co[k] = (low[k] + high[k]) / 2 + (v.co[k] - (low[k] + high[k]) / 2) * max(.2, 1 - 2 * inset / max(high[k] - low[k], 1e-6))
                rise = lift(rise, shrink)
            lift(rise, lambda ring: bmesh.ops.translate(bm, verts=list(ring), vec=inward * plug))
        lids.append({'area_cm2': round(area * 1e4, 2), 'flat': bool(normal.length > area * .999), 'facing': game(normal.normalized()), 'rimPoints': len(rim), 'plug': plug if rise else 0,
                     'box': [[min(c[k] for c in corners) for k in range(3)], [max(c[k] for c in corners) for k in range(3)]]})   # 封口的范围（Blender 坐标），拍近景用，不写进汇总
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.edges.ensure_lookup_table()
    hard = np.array([len({f[flag] for f in e.link_faces}) > 1 for e in bm.edges])   # 封口和枪身之间、顶出段的侧壁和封口之间
    data = bpy.data.meshes.new(name); bm.to_mesh(data); bm.free()
    if 'custom_normal' in data.attributes: data.attributes.remove(data.attributes['custom_normal'])   # 原来的法线切过、减过面就不可信了，重算
    data.polygons.foreach_set('use_smooth', [True] * len(data.polygons))
    data.set_sharp_from_angle(angle=math.radians(SPEC.get('smoothAngle', 40)))
    if hard.any():                                 # 上一句只按夹角定硬边，这里把封口那一圈补上
        sharp = data.attributes.get('sharp_edge') or data.attributes.new('sharp_edge', 'BOOLEAN', 'EDGE')
        now = np.zeros(len(data.edges), bool); sharp.data.foreach_get('value', now); sharp.data.foreach_set('value', now | hard)
    lid_faces = np.zeros(len(data.polygons), np.int32)
    if '封口' in data.attributes: data.attributes['封口'].data.foreach_get('value', lid_faces); data.attributes.remove(data.attributes['封口'])
    if SOURCE:
        # 法线照搬没减面的原模型（每个角找原模型上最近的那一点）：减面以后大三角上的明暗才和原来一样平顺，法线图也是照原来的法线烘的。封口是新长出来的面，用它自己的朝向。
        holder = bpy.data.objects.new('搬法线', data); scene.collection.objects.link(holder)
        mod = holder.modifiers.new('搬法线', 'DATA_TRANSFER'); mod.object = SOURCE; mod.use_loop_data = True; mod.data_types_loops = {'CUSTOM_NORMAL'}; mod.loop_mapping = 'POLYINTERP_NEAREST'
        moved = holder.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
        corner = np.empty(len(data.loops) * 3, np.float32); moved.corner_normals.foreach_get('vector', corner); corner = corner.reshape(-1, 3)
        own = np.empty(len(data.polygons) * 3, np.float32); data.polygons.foreach_get('normal', own); own = np.repeat(own.reshape(-1, 3), 3, axis=0)   # 全是三角面，每个面三个角
        corner[np.repeat(lid_faces > 0, 3)] = own[np.repeat(lid_faces > 0, 3)]
        bpy.data.objects.remove(holder); data.normals_split_custom_set(corner.tolist())
    for m in SKIN: data.materials.append(m)
    return data, lids

PARTS = list(SPEC.get('parts', {}).items())
SOURCE = None                                      # 没减面的原模型，搬法线用。规格里写 "keepNormals": false 就不搬，按 smoothAngle 重算
if SPEC.get('keepNormals', True) and 'custom_normal' in mesh.attributes:
    SOURCE = bpy.data.objects.new('原模型', mesh); scene.collection.objects.link(SOURCE); SOURCE.hide_render = True
def inward_of(part):
    """零件抽出来的反方向（取行程最大的那根轴），也就是它插进枪身的方向。没写行程就没有。"""
    travel = blender(part.get('travel') or [0, 0, 0]); k = max(range(3), key=lambda i: abs(travel[i]))
    if not travel[k]: return None
    v = Vector(); v[k] = -1 if travel[k] > 0 else 1; return v
def cut(target):
    """整把枪减面到 target（0 是不减）、切开、封口。返回 ({节点名: 网格}, 封口情况, 用的布尔解法)。"""
    gun.data = slimmed(target) if target else mesh.copy()
    made, caps, solvers = {}, {}, {}
    for name, part in PARTS:
        blade, spans = knife(part['boxes'])
        piece, solvers[name] = carve(gun, blade, spans, True)        # 先把框里的取出来
        if piece is None: fail(f'{name}：框里切不出东西，检查规格里它的 rect 和 depth（' + '；'.join(f'{[round(float(v), 4) for v in low]} ~ {[round(float(v), 4) for v in high]}' for low, high in spans) + '，Blender 坐标：右、前、上）')
        rest, _ = carve(gun, blade, spans, False)                    # 再从枪身上挖掉
        if rest is None: fail(f'{name}：从枪身上挖不掉这一块，三种布尔解法都不行')
        old = gun.data; gun.data = rest; bpy.data.meshes.remove(old)
        blade_data = blade.data; bpy.data.objects.remove(blade); bpy.data.meshes.remove(blade_data)
        made[name], caps[name] = dress(piece, name, part.get('plug', 0), inward_of(part), part.get('plugInset', 0))
        bpy.data.meshes.remove(piece)
    last = gun.data; made['body'], caps['body'] = dress(last, 'body')
    gun.data = mesh; bpy.data.meshes.remove(last)
    return made, caps, solvers
target = budget * .95 if budget and before > budget * .95 else 0
for attempt in range(5):                           # 切口和封口会添面，添多少事先不知道；超了预算就把减面的目标调低重来
    MADE, CAPS, SOLVERS = cut(target)
    if not budget or sum(triangles(m) for m in MADE.values()) <= budget or attempt == 4: break
    if SEAMS_FROZEN and SLIMMED_TO > target * 1.1:  # 接缝上的点太多，全冻着减不到这个数：放开，改成「最后才动它们」
        group.add(list(SEAMS), 1e-6, 'REPLACE'); SEAMS_FROZEN = False
    else: target = (target or before) * budget / sum(triangles(m) for m in MADE.values()) * .99
    for m in MADE.values(): bpy.data.meshes.remove(m)
if target: NOTES.append(f'在这里减了面：{before} → {round(target)} 再切' + (f'，贴图接缝上的 {len(SEAMS)} 个点没动（seamGuard）' if SEAMS_FROZEN else f'。贴图接缝上的点有 {len(SEAMS)} 个，全不动减不到预算，改成了最后才动它们，接缝附近的贴图可能有拉扯，看预览图' if SEAMS else '。没守贴图接缝（seamGuard 是 0），接缝附近的贴图会拉扯') + '；能让生成服务直接按面数上限出模型就别走这一步')
for name, part in PARTS:
    if part.get('plug', 0) > 0 and not any(c['plug'] for c in CAPS[name]): NOTES.append(f'{name} 要顶出一截（plug），但没有找到朝枪身里的平封口（要写 travel，且切面要和它垂直），没做')
OBJECTS = {}
for name, data in MADE.items():                    # 节点自身不带位移，几何直接放在枪的坐标里
    OBJECTS[name] = bpy.data.objects.new(name, data); scene.collection.objects.link(OBJECTS[name])
if SOURCE: bpy.data.objects.remove(SOURCE)
bpy.data.objects.remove(gun); bpy.data.meshes.remove(mesh)

# ---------------------------------------------------------------- 6. 空节点、材质、贴图
def spot(point):                                   # 规格里的点（侧面分数 + 可选的 side：往右偏多少米）→ Blender 坐标
    return Vector((point.get('side', 0), FY(point['x']), FZ(point['y'])))
muzzle = spot(SPEC['muzzle'])
if BORE is not None:
    if abs(muzzle.z - BORE) > .004: NOTES.append(f'规格里枪口的高度和量出来的枪膛轴线差 {round((muzzle.z - BORE) * 1000, 1)} 毫米，以轴线为准')
    muzzle.z = BORE
muzzle.x = 0
for name, location in (('muzzle', muzzle), ('eject', spot(SPEC['eject']))):
    empty = bpy.data.objects.new(name, None); empty.location = location; empty.empty_display_size = .01
    scene.collection.objects.link(empty); OBJECTS[name] = empty
OBJECTS['body']['weaponFit'] = {'id': SPEC['id'], 'tool': 'fit_weapon.py', 'lengthMeters': SPEC['lengthMeters'],
                                'travel': {name: part['travel'] for name, part in PARTS if part.get('travel')}}   # 游戏目前不读，留给以后量手位的人

TEXTURES = []
material.name = 'weapon-' + SPEC['id']
material.use_backface_culling = not SPEC.get('doubleSided', False)
# 转好的贴图另存一份：--tex <目录> 指定放哪儿，不指定就放 <输出>-tex/。输出在 public/ 下面时不留这份副本（留着会被打进发布包），用完就删
KEEP_TEXTURES = '--tex' in ARGS or 'public' not in os.path.normpath(OUT).split(os.sep)
folder = os.path.abspath(ARGS[ARGS.index('--tex') + 1]) if '--tex' in ARGS else os.path.splitext(OUT)[0] + '-tex' if KEEP_TEXTURES else tempfile.mkdtemp(prefix='fit-weapon-')
os.makedirs(folder, exist_ok=True)
used = {}
for image, kind in ROLES.items():                  # 图在 3b 里已经缩好、改好了，这里只管存
    w, h = ORIGINAL_SIZE[image]; space = image.colorspace_settings.name; lossy = kind in ('baseColor', 'emissive')
    used[kind] = used.get(kind, 0) + 1                 # 同一类有两张图（比如遮蔽图单独一张）时文件名带上序号，不互相盖掉
    path = os.path.join(folder, f'{SPEC["id"]}-{kind}{used[kind] if used[kind] > 1 else ""}.webp')
    image.file_format = 'WEBP'
    image.save(filepath=path, quality=SPEC.get('colorQuality', 90) if lossy else 100, save_copy=True)   # 质量 100 是无损
    fresh = bpy.data.images.load(path); fresh.colorspace_settings.name = space   # 换成直接读这个文件的图，导出时原样塞进 GLB
    for node in IMAGE_NODES:
        if node.image is image: node.image = fresh
    TEXTURES.append({'kind': kind, 'from': [w, h], 'to': list(fresh.size), 'bytes': os.path.getsize(path), 'lossless': not lossy})
if not any(t['kind'] == 'baseColor' for t in TEXTURES): NOTES.append('材质里没有找到颜色贴图，封口用的是贴图坐标原点的颜色')

# ---------------------------------------------------------------- 7. 导出、汇总
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True, export_image_format='AUTO', export_extras=True)
if not KEEP_TEXTURES: shutil.rmtree(folder, ignore_errors=True)
def bounds(obj):
    co = [obj.matrix_world @ v.co for v in obj.data.vertices]
    a, b = game([min(c[k] for c in co) for k in range(3)]), game([max(c[k] for c in co) for k in range(3)])
    return {'min': [min(a[k], b[k]) for k in range(3)], 'max': [max(a[k], b[k]) for k in range(3)]}
solids = [o for o in OBJECTS.values() if o.type == 'MESH']
total = sum(triangles(o.data) for o in solids)
if budget and total > budget: NOTES.append(f'总面数 {total} 超过预算 {budget}')
for name in ('magazine', 'bolt'):
    if name not in OBJECTS and not (name == 'bolt' and 'pump' in OBJECTS): NOTES.append(f'规格里没有 {name}，游戏会补一个空的，换弹/上膛时看不到它动')
summary = {
    'id': SPEC['id'], 'out': OUT, 'bytes': os.path.getsize(OUT),
    'rawTriangles': RAW_TRIANGLES, 'islands': ISLANDS, 'droppedIslands': len(dropped), 'openEdges': OPEN_EDGES, 'decimatedTo': round(target), 'seamVertices': len(SEAMS), 'triangles': total,
    'capSwatch': SWATCH, 'paintOut': PAINTED,
    'parts': {o.name: {'triangles': triangles(o.data), **bounds(o), 'caps': [{k: v for k, v in c.items() if k != 'box'} for c in CAPS[o.name]], 'solver': SOLVERS.get(o.name)} for o in solids},
    'muzzle': game(OBJECTS['muzzle'].location), 'eject': game(OBJECTS['eject'].location),
    'boreHeight': None if BORE is None else round(BORE, 4), 'scale': round(scale, 6),
    'align': ALIGN, 'aspect': ASPECT, 'textures': TEXTURES, 'matrix': [[round(v, 6) for v in row] for row in M.tolist()],
    'notes': NOTES, 'coords': '游戏坐标 [右, 上, 后]，米；matrix 是 Blender 坐标下「原始 → 成品」',
}
print('FIT_WEAPON_SUMMARY ' + json.dumps(summary, ensure_ascii=False))

# ---------------------------------------------------------------- 8. 预览图
if PREVIEW:
    os.makedirs(PREVIEW, exist_ok=True)
    scene.render.engine = 'CYCLES'; scene.cycles.device = 'CPU'; scene.cycles.samples = 24; scene.cycles.use_denoising = True
    scene.view_settings.view_transform = 'Standard'
    world = bpy.data.worlds.new('studio'); world.use_nodes = True; scene.world = world
    backdrop = world.node_tree.nodes['Background']; backdrop.inputs[0].default_value = (.30, .31, .33, 1)      # 中灰的棚：黑枪不会被照成灰的
    probe = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public', 'assets', 'environment', 'lighting', 'studio-small-09-1k.hdr')
    GAME_LIGHT = os.path.exists(probe)             # 游戏里第一人称用的那张环境图在的话，反光照它来（强度 0.8，和 main.ts 一样），画面背景仍是中灰
    if GAME_LIGHT:
        nodes, links = world.node_tree.nodes, world.node_tree.links
        sky = nodes.new('ShaderNodeTexEnvironment'); sky.image = bpy.data.images.load(probe); lit = nodes.new('ShaderNodeBackground'); lit.inputs[1].default_value = .8
        seen_by_camera = nodes.new('ShaderNodeLightPath'); mix = nodes.new('ShaderNodeMixShader')
        links.new(sky.outputs[0], lit.inputs[0]); links.new(seen_by_camera.outputs['Is Camera Ray'], mix.inputs[0]); links.new(lit.outputs[0], mix.inputs[1]); links.new(backdrop.outputs[0], mix.inputs[2])
        links.new(mix.outputs[0], nodes['World Output'].inputs[0])
    length = SPEC['lengthMeters']; mid = Vector(((lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2))
    def light(location, energy, size):
        data = bpy.data.lights.new('灯', 'AREA'); data.energy, data.size = energy, size
        lamp = bpy.data.objects.new('灯', data); scene.collection.objects.link(lamp)
        lamp.location = mid + Vector(location) * length
        lamp.rotation_euler = (mid - lamp.location).to_track_quat('-Z', 'Y').to_euler()
    dim = .45 if GAME_LIGHT else 1                 # 有环境图时灯调暗，不然整个过曝
    light((1.1, .5, 1.0), 110 * dim * length ** 2, 1.2 * length)        # 主灯：右前上方
    light((-1.0, -.6, .6), 45 * dim * length ** 2, 1.5 * length)        # 补光：左后上方
    light((.3, -.2, -1.0), 25 * dim * length ** 2, 1.5 * length)        # 底光：看得见朝下的封口
    camera = bpy.data.objects.new('机位', bpy.data.cameras.new('机位')); scene.collection.objects.link(camera); scene.camera = camera
    camera.data.clip_start = .01
    def shoot(name, location, target, size=(1600, 800), ortho=0, fov=30, euler=None):
        if VIEWS and name.split('-')[0] not in VIEWS: return False
        camera.location = location
        camera.rotation_euler = euler or (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
        camera.data.type = 'ORTHO' if ortho else 'PERSP'
        if ortho: camera.data.sensor_fit, camera.data.ortho_scale = 'HORIZONTAL', ortho       # 画面宽度是多少米
        else: camera.data.sensor_fit, camera.data.angle = 'VERTICAL', math.radians(fov)          # 上下视角
        scene.render.resolution_x, scene.render.resolution_y = size
        scene.render.filepath = os.path.join(PREVIEW, name + '.png'); bpy.ops.render.render(write_still=True)
        print('FIT_WEAPON 预览', scene.render.filepath); return True
    def side(name, size, left=False):                          # 右侧面（和设定图同一个角度），按所有零件当前的位置取景。返回 (画面中心, 画面宽度是多少米)
        bpy.context.view_layer.update()
        co = [o.matrix_world @ Vector(c) for o in solids for c in o.bound_box]
        a, b = Vector([min(c[k] for c in co) for k in range(3)]), Vector([max(c[k] for c in co) for k in range(3)])
        wide = 1.06 * max(b.y - a.y, (b.z - a.z) * size[0] / size[1])
        done = shoot(name, (a + b) / 2 + Vector((-2 if left else 2, 0, 0)), (a + b) / 2, size=size, ortho=wide); return done, (a + b) / 2, wide
    def mark_spec(source, name, done, centre, wide):
        """在侧面图上把规格画出来，对着它改规格里的数：白框是枪的外框，边上的刻度每 0.05 一格（0.1 的长一些，0.5 的最长）；
        青 = barrel，品红 = magazine，黄 = bolt，橙 = pump，别的零件白色，绿框 = paintOut；十字：绿 = 扳机，红 = 枪口，橙 = 抛壳口。"""
        if not done: return
        image = bpy.data.images.load(os.path.join(PREVIEW, source + '.png')); w, h = image.size
        px = np.empty(w * h * 4, np.float32); image.pixels.foreach_get(px); px = px.reshape(h, w, 4)      # 第 0 行是图的最下面一行
        U = lambda y: round((y - centre.y) / wide * w + w / 2); V = lambda z: round((z - centre.z) / wide * w + h / 2)
        def bar(u0, v0, u1, v1, colour):
            px[max(0, min(v0, v1)):max(0, max(v0, v1) + 1), max(0, min(u0, u1)):max(0, max(u0, u1) + 1), :3] = colour
        def frame(x0, y0, x1, y1, colour, t=1):
            u0, v0, u1, v1 = U(FY(max(x0, 0))), V(FZ(max(y0, 0))), U(FY(min(x1, 1))), V(FZ(min(y1, 1)))
            for a in ((u0, v0, u1, v0 + t), (u0, v1 - t, u1, v1), (u0, v0, u0 + t, v1), (u1 - t, v0, u1, v1)): bar(*a, colour)
        frame(0, 0, 1, 1, (1, 1, 1), 0)
        for k in range(21):
            tick = 22 if k % 10 == 0 else 14 if k % 2 == 0 else 7; u, v = U(FY(k / 20)), V(FZ(k / 20))
            bar(u, V(FZ(0)) - tick, u, V(FZ(0)), (1, 1, 1)); bar(u, V(FZ(1)), u, V(FZ(1)) + tick, (1, 1, 1))
            bar(U(FY(0)) - tick, v, U(FY(0)), v, (1, 1, 1)); bar(U(FY(1)), v, U(FY(1)) + tick, v, (1, 1, 1))
        for rect in SPEC.get('barrel', []): frame(*rect, (0, 1, 1))
        for patch in SPEC.get('paintOut', []): frame(*patch['rect'], (0, 1, 0))
        for part, spec in PARTS:
            for b in spec['boxes']: frame(*b['rect'], {'magazine': (1, 0, 1), 'bolt': (1, 1, 0), 'pump': (1, .5, 0)}.get(part, (1, 1, 1)))
        for point, colour in ((SPEC['trigger'], (0, 1, 0)), (SPEC['muzzle'], (1, 0, 0)), (SPEC['eject'], (1, .5, 0))):
            u, v = U(FY(point['x'])), V(FZ(point['y'])); bar(u - 12, v, u + 12, v + 1, colour); bar(u, v - 12, u + 1, v + 12, colour)
        image.pixels.foreach_set(px.ravel()); image.filepath_raw = os.path.join(PREVIEW, name + '.png'); image.file_format = 'PNG'; image.save()
        print('FIT_WEAPON 预览', image.filepath_raw)
    mark_spec('1-side', '1-side-spec', *side('1-side', (2400, 1200)))
    side('1-left', (2400, 1200), left=True)        # 左侧面：第一人称看到的主要是这一面，设定图上没有，是生成服务自己编的
    shoot('2-top', mid + Vector((0, 0, 2)), mid, size=(1600, 400), ortho=length * 1.06, euler=(0, 0, math.pi / 2))   # 顶面，枪口朝右，画面下方是枪的右侧
    shoot('3-front', mid + Vector((.72, .80, .38)) * length, mid, fov=34)                                         # 右前上方
    shoot('4-first-person', Vector((-.22, -.52, .22)), Vector((-.22, 1, .22)), size=(1600, 900), fov=56)  # 游戏里 M4 的机位：枪在镜头右下方，视角 56°
    movers = [(name, part, blender(part['travel']).normalized()) for name, part in PARTS if part.get('travel')]
    for name, part, way in movers:                 # 把活动件挪到行程的尽头（turn：到头时绕左右轴转多少弧度，就是游戏里的 rotation.x）
        OBJECTS[name].location = blender(part['travel']); OBJECTS[name].rotation_euler = (part.get('turn', 0), 0, 0)
    side('5-open-side', (1600, 960))
    # 近景：每个活动件两张，只框住封口。home 从它挪走的那一侧看枪身上留下的口子，away 从反方向看挪开的零件上的封口
    bpy.context.view_layer.update()
    for index, (name, part, way) in enumerate(movers):
        for label, moved, eye in (('home', Matrix(), way), ('away', OBJECTS[name].matrix_world, -way)):
            co = [moved @ Vector((c['box'][i][0], c['box'][j][1], c['box'][k][2])) for c in CAPS[name] for i in (0, 1) for j in (0, 1) for k in (0, 1)]
            if not co: continue
            a, b = Vector([min(c[k] for c in co) for k in range(3)]), Vector([max(c[k] for c in co) for k in range(3)])
            eye = (eye * .8 + Vector((.8, 0, .3))).normalized()
            shoot(f'{6 + index}-{name}-{label}', (a + b) / 2 + eye * (max((b - a).length / 2, .03) / math.sin(math.radians(15)) * 1.5), (a + b) / 2, size=(1200, 900), fov=30)
