# -*- coding: utf-8 -*-
"""
Glock 18 的原创模型：全部用代码搭出来，不读任何外部模型或贴图。

用法（不开界面，能重复运行，每次结果一样）：
  blender -b -P tools/make_glock18.py -- --render

  不带 --render 只导出 GLB，带上再渲染三张预览图到 tools/preview/。

输出：
  public/assets/runtime/glock.glb   游戏用的模型（和其他枪放在一起，游戏按 <枪的代号>.glb 去取）
  tools/preview/glock18-*.png       预览图

坐标：Blender 里 +Y 朝枪口、+Z 朝上、+X 是射手的右手边，单位米。导出后是游戏的
习惯（+Y 朝上、-Z 朝枪口），扳机在原点附近。尺寸按公开资料里的全尺寸 9mm 手枪
（全长 186mm、高 138mm、握把宽 30mm）。

节点名是游戏认的：body 不动的部分，bolt 滑套（开枪和上膛时往后退），
magazine 弹匣（换弹时抽出来），muzzle 枪口，eject 抛壳口。
"""
import bpy, bmesh, math, os, sys
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, 'public', 'assets', 'runtime', 'glock.glb')
PREVIEW = os.path.join(HERE, 'preview')
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# ---------------------------------------------------------------- 材质
MATS = {}
def material(name, color, metallic, roughness):
    m = bpy.data.materials.new('glock-' + name)
    m.use_nodes = True
    b = m.node_tree.nodes.get('Principled BSDF')
    b.inputs['Base Color'].default_value = (*color, 1)
    b.inputs['Metallic'].default_value = metallic
    b.inputs['Roughness'].default_value = roughness
    MATS[name] = m

material('slide',   (.050, .053, .058), .85, .40)   # 滑套：发黑的钢
material('polymer', (.030, .031, .033), .0,  .62)   # 握把和套筒座：黑色聚合物
material('black',   (.018, .018, .020), .0,  .45)   # 扳机、卡榫、照门
material('steel',   (.115, .118, .125), 1.0, .36)   # 枪管、销子、复进簧导杆
material('bore',    (.004, .004, .004), .0,  .9)    # 枪膛里面
material('white',   (.86,  .86,  .82),  .0,  .55)   # 准星和照门上的白点
material('mark',    (.42,  .43,  .44),  .2,  .6)    # 滑套上的刻字
material('brass',   (.78,  .57,  .24),  1.0, .32)   # 弹壳
material('copper',  (.72,  .40,  .26),  1.0, .36)   # 弹头

# ---------------------------------------------------------------- 造型工具
def fillet(points):
    """多边形的角按给定半径倒圆。每个点是 (a, b) 或 (a, b, 半径)。"""
    pts = [(Vector((p[0], p[1])), p[2] if len(p) > 2 else 0) for p in points]
    out, n = [], len(pts)
    for i, (p, r) in enumerate(pts):
        if r <= 0:
            out.append(p); continue
        a, b = pts[i - 1][0] - p, pts[(i + 1) % n][0] - p
        la, lb = a.length, b.length
        da, db = a / la, b / lb
        phi = da.angle(db)
        if phi < 1e-3 or abs(math.pi - phi) < 1e-3:
            out.append(p); continue
        t = min(r / math.tan(phi / 2), .45 * la, .45 * lb)
        r = t * math.tan(phi / 2)
        centre = p + (da + db).normalized() * (r / math.sin(phi / 2))
        s, e = p + da * t - centre, p + db * t - centre
        a0, sweep = math.atan2(s.y, s.x), s.angle_signed(e)
        steps = max(2, int(abs(sweep) / math.radians(14)) + 1)
        for k in range(steps + 1):
            ang = a0 - sweep * k / steps   # angle_signed 的正方向和 atan2 相反
            out.append(centre + Vector((math.cos(ang), math.sin(ang))) * r)
    clean = []
    for p in out:
        if not clean or (p - clean[-1]).length > 1e-6:
            clean.append(p)
    if (clean[0] - clean[-1]).length <= 1e-6:
        clean.pop()
    return clean

def area(poly):
    return sum(poly[i - 1].x * poly[i].y - poly[i].x * poly[i - 1].y for i in range(len(poly))) / 2

def inset(poly, d):
    """把（逆时针的）轮廓往里收 d。"""
    n, out = len(poly), []
    for i in range(n):
        e1 = (poly[i] - poly[i - 1]).normalized()
        e2 = (poly[(i + 1) % n] - poly[i]).normalized()
        n1, n2 = Vector((-e1.y, e1.x)), Vector((-e2.y, e2.x))
        out.append(poly[i] + (n1 + n2) / max(1 + n1.dot(n2), .4) * d)
    return out

PLANES = {
    'side':  lambda a, b, w: (w, a, b),   # 轮廓画在侧面（前后, 上下），厚度沿左右
    'cross': lambda a, b, w: (a, w, b),   # 轮廓画在横截面（左右, 上下），厚度沿前后
    'top':   lambda a, b, w: (a, b, w),   # 轮廓画在俯视面（左右, 前后），厚度沿上下
}

def solid(outline, half, r=.0008, segs=2, plane='side', centre=0.0):
    """把一个轮廓拉成有厚度的实体，两侧的棱倒圆（半径 r）。"""
    pts = fillet(outline)
    if area(pts) < 0:
        pts.reverse()
    steps = [(half, 0.0)] if r <= 0 else [
        (half - r + r * math.sin(t), r * (1 - math.cos(t)))
        for t in (k / segs * math.pi / 2 for k in range(segs + 1))]
    rings_spec = [(-w, d) for w, d in reversed(steps)] + list(steps)
    bm, to3d, rings = bmesh.new(), PLANES[plane], []
    for w, d in rings_spec:
        loop = inset(pts, d) if d > 0 else pts
        rings.append([bm.verts.new(to3d(p.x, p.y, centre + w)) for p in loop])
    n = len(pts)
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(rings[0]); bm.faces.new(rings[-1])
    return done(bm)

def box(f0, f1, u0, u1, x0, x1, r=.0003, segs=1):
    """方块：前后 f0–f1，上下 u0–u1，左右 x0–x1。"""
    return solid([(f0, u0), (f1, u0), (f1, u1), (f0, u1)], (x1 - x0) / 2, r, segs, 'side', (x0 + x1) / 2)

def lathe(profile, x0, z0, n=28):
    """绕前后方向的轴车出来的回转体。profile 是 (半径, 前后位置)，首尾半径要是 0。"""
    bm, rings = bmesh.new(), []
    for r, f in profile:
        rings.append([bm.verts.new((x0, f, z0))] if r <= 1e-9 else
                     [bm.verts.new((x0 + r * math.cos(2 * math.pi * i / n), f, z0 + r * math.sin(2 * math.pi * i / n))) for i in range(n)])
    for a, b in zip(rings, rings[1:]):
        for i in range(n):
            j = (i + 1) % n
            if len(a) == 1 and len(b) == 1: continue
            if len(a) == 1: bm.faces.new((a[0], b[i], b[j]))
            elif len(b) == 1: bm.faces.new((a[i], a[j], b[0]))
            else: bm.faces.new((a[i], a[j], b[j], b[i]))
    return done(bm)

def rod_x(f, u, r, x0, x1, n=20):
    """沿左右方向的小圆柱（销子、按钮）。"""
    bm = bmesh.new()
    a = [bm.verts.new((x0, f + r * math.cos(2 * math.pi * i / n), u + r * math.sin(2 * math.pi * i / n))) for i in range(n)]
    b = [bm.verts.new((x1, v.co.y, v.co.z)) for v in a]
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((a[i], a[j], b[j], b[i]))
    bm.faces.new(a); bm.faces.new(b)
    return done(bm)

def done(bm):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    me = bpy.data.meshes.new('piece'); bm.to_mesh(me); bm.free()
    return me

def merge(meshes):
    bm = bmesh.new()
    for me in meshes: bm.from_mesh(me)
    me = bpy.data.meshes.new('merged'); bm.to_mesh(me); bm.free()
    return me

def cut(target, cutters):
    """从 target 里挖掉 cutters（布尔运算）。"""
    a = bpy.data.objects.new('cut-target', target); scene.collection.objects.link(a)
    b = bpy.data.objects.new('cut-tool', merge(cutters)); scene.collection.objects.link(b)
    mod = a.modifiers.new('cut', 'BOOLEAN'); mod.operation = 'DIFFERENCE'; mod.object = b
    result = None
    # EXACT 在这个版本里遇到枪管孔会把整块都挖没，所以先用 MANIFOLD，结果是空的就换下一种。
    for solver in ('MANIFOLD', 'EXACT', 'FLOAT'):
        try: mod.solver = solver
        except TypeError: continue
        graph = bpy.context.evaluated_depsgraph_get(); graph.update()
        result = bpy.data.meshes.new_from_object(a.evaluated_get(graph))
        if len(result.polygons): break
    bpy.data.objects.remove(a); bpy.data.objects.remove(b)
    if not result or not len(result.polygons): raise RuntimeError('boolean cut produced nothing')
    return result

def text(body, size, depth, matrix):
    curve = bpy.data.curves.new('text', 'FONT')
    curve.body, curve.size, curve.extrude, curve.resolution_u = body, size, depth, 3
    obj = bpy.data.objects.new('text', curve); scene.collection.objects.link(obj)
    graph = bpy.context.evaluated_depsgraph_get(); graph.update()
    me = bpy.data.meshes.new_from_object(obj.evaluated_get(graph))
    bpy.data.objects.remove(obj)
    me.transform(matrix)
    return me

def edge_f(outline, u, front):
    """轮廓在高度 u 处最靠前（或最靠后）的前后位置。"""
    pts, hits = fillet(outline), []
    for i in range(len(pts)):
        a, b = pts[i - 1], pts[i]
        if (a.y - u) * (b.y - u) <= 0 and abs(a.y - b.y) > 1e-9:
            hits.append(a.x + (b.x - a.x) * (u - a.y) / (b.y - a.y))
    return max(hits) if front else min(hits)

class Part:
    """游戏里一个能单独动的部件，里面可以有几种材质。"""
    def __init__(self, name):
        self.name, self.bm, self.slots = name, bmesh.new(), []
    def add(self, mesh, mat):
        if mat not in self.slots: self.slots.append(mat)
        before = len(self.bm.faces)
        self.bm.from_mesh(mesh)
        for face in list(self.bm.faces)[before:]:
            face.material_index = self.slots.index(mat)
    def finish(self):
        for face in self.bm.faces: face.smooth = True
        for edge in self.bm.edges:   # 夹角大的棱保持硬边，其余平滑
            edge.smooth = len(edge.link_faces) == 2 and edge.calc_face_angle() < math.radians(32)
        me = bpy.data.meshes.new(self.name); self.bm.to_mesh(me)
        for slot in self.slots: me.materials.append(MATS[slot])
        obj = bpy.data.objects.new(self.name, me); scene.collection.objects.link(obj)
        return obj

body, bolt, magazine = Part('body'), Part('bolt'), Part('magazine')

# ---------------------------------------------------------------- 尺寸
SW = .01275                  # 滑套半宽（25.5mm）
SB, ST = .0480, .0720        # 滑套底、顶
SR, SF = -.0450, .1410       # 滑套后端、前端（全长 186mm）
BORE = .0625                 # 枪管中心的高度
ROD = .0518                  # 复进簧导杆的高度
GW = .0150                   # 握把半宽（30mm）

# ---------------------------------------------------------------- 滑套（bolt）
section = [(-SW, SB, .0006), (SW, SB, .0006), (SW, .0672, .0005), (SW - .0034, ST, .0006),
           (-SW + .0034, ST, .0006), (-SW, .0672, .0005)]
blank = solid(section, (SF - SR) / 2, .0007, 1, 'cross', (SF + SR) / 2)
tools = []
for i in range(9):           # 后部的防滑纹
    f = -.0388 + i * .0027
    for side in (-1, 1):
        x0, x1 = sorted((side * (SW - .0006), side * (SW + .001)))
        tools.append(box(f, f + .0013, .0494, .0668, x0, x1, 0))
tools.append(box(.0180, .0600, .0612, .0800, -.0072, .0200, 0))            # 抛壳口
tools.append(lathe([(0, .1320), (.0071, .1320), (.0071, .1430), (0, .1430)], 0, BORE))  # 枪管孔
tools.append(lathe([(0, .1360), (.0027, .1360), (.0027, .1430), (0, .1430)], 0, ROD))   # 导杆孔
bolt.add(cut(blank, tools), 'slide')

# 照门：凹口朝着射手，两边和底下是白色的 U 形
bolt.add(solid([(-.0095, .0715), (.0095, .0715), (.0086, .0766), (.0019, .0766), (.0019, .0737),
                (-.0019, .0737), (-.0019, .0766), (-.0086, .0766)], .0036, .0003, 1, 'cross', -.0368), 'black')
for x0, x1, u0, u1 in ((-.0032, -.0022, .0731, .0764), (.0022, .0032, .0731, .0764), (-.0032, .0032, .0725, .0733)):
    bolt.add(box(-.04055, -.0403, u0, u1, x0, x1, 0), 'white')
# 准星和它的白点
bolt.add(solid([(.1305, .0717), (.1382, .0717), (.1372, .0763), (.1305, .0763)], .0017, .0003, 1), 'black')
bolt.add(lathe([(0, .13025), (.0011, .13025), (.0011, .1306), (0, .1306)], 0, .0742, 16), 'white')
# 滑套后盖板
bolt.add(solid([(-.0086, .0492, .002), (.0086, .0492, .002), (.0086, .0656, .002), (-.0086, .0656, .002)],
               .0004, .0002, 1, 'cross', SR - .0002), 'black')
# 抽壳钩
bolt.add(box(-.0050, .0178, .0618, .0646, SW - .0006, SW + .00025, .0002), 'black')
# 18 型特有的快慢机（左侧后部）
bolt.add(rod_x(-.0255, .0600, .0034, -SW - .0011, -SW + .0003), 'steel')
bolt.add(box(-.0255, -.0170, .0589, .0611, -SW - .0011, -SW + .0003, .0003), 'steel')
# 左侧刻字：自己的字样，不用任何厂商的商标
left = Matrix(((0, 0, -1, -SW - .00005), (-1, 0, 0, .1220), (0, 1, 0, .0548), (0, 0, 0, 1)))
bolt.add(text('HOUDAO  18', .0062, .00015, left), 'mark')
left2 = Matrix(((0, 0, -1, -SW - .00005), (-1, 0, 0, .0640), (0, 1, 0, .0552), (0, 0, 0, 1)))
bolt.add(text('9x19', .0048, .00015, left2), 'mark')

# ---------------------------------------------------------------- 套筒座、握把（body）
frame = [(.1330, .0479, .0006), (.1330, .0362, .0028), (.0760, .0350), (.0200, .0340), (.0120, .0300),
         (.0000, .0120), (-.0400, .0120), (-.0440, .0300, .004), (-.0515, .0452, .0012), (-.0492, .0479, .001)]
body.add(solid(frame, .0132, .0010, 2), 'polymer')

guard = [(.0790, .0370), (.0782, .0050, .0060), (.0080, .0050, .0030), (.0020, .0200), (.0195, .0370),
         (.0195, .0100, .0070), (.0725, .0100, .0050), (.0725, .0370)]
body.add(solid(guard, .0062, .0012, 2), 'polymer')

# 圆角半径都比侧面倒圆的半径（4.5mm）大，否则往里收轮廓时会自己打结
grip = [(.0085, .0080), (-.0207, -.0630, .0065), (-.0660, -.0630, .0065), (-.0690, -.0540, .0080),
        (-.0640, -.0340, .0200), (-.0480, .0060, .0200), (-.0400, .0300, .0100), (-.0420, .0440, .0065),
        (.0150, .0300, .0065)]
body.add(solid(grip, GW, .0045, 4), 'polymer')

# 握把两侧的防滑颗粒
bm = bmesh.new()
for row in range(21):
    u = -.0520 + row * .0026
    front, back = edge_f(grip, u, True) - .0085, edge_f(grip, u, False) + .0080
    count = int((front - back) / .0026)
    for col in range(count):
        f = back + (col + (.5 if row % 2 else 0) + .5) * (front - back) / (count + .5)
        for side in (-1, 1):
            x = side * (GW - .00005)
            base = [bm.verts.new((x, f + df, u + du)) for df, du in ((-.001, -.001), (.001, -.001), (.001, .001), (-.001, .001))]
            tip = bm.verts.new((x + side * .0005, f, u))
            for i in range(4):
                bm.faces.new((base[i], base[(i + 1) % 4], tip))
body.add(done(bm), 'polymer')

# 握把前后的横纹
for i in range(16):
    u = -.0560 + i * .0036
    f = edge_f(grip, u, True)
    body.add(box(f - .0012, f + .0005, u, u + .0015, -.0086, .0086, .0003), 'polymer')
for i in range(15):
    u = -.0520 + i * .0036
    f = edge_f(grip, u, False)
    body.add(box(f - .0005, f + .0012, u, u + .0015, -.0086, .0086, .0003), 'polymer')

# 扳机和扳机上的保险片
trigger = [(.0395, .0365), (.0378, .0300, .004), (.0372, .0240, .004), (.0380, .0185, .004), (.0402, .0140, .0008),
           (.0372, .0128, .0008), (.0348, .0180, .004), (.0340, .0240, .004), (.0346, .0300, .004), (.0360, .0365)]
body.add(solid(trigger, .0032, .0008, 2), 'black')
body.add(solid([(.0397, .0340), (.0384, .0290), (.0378, .0240), (.0385, .0190), (.0398, .0160),
                (.0390, .0240), (.0393, .0290)], .0009, .0002, 1), 'black')

# 空仓挂机柄（左侧）、分解卡榫（两侧）、弹匣卡榫（左侧）
body.add(solid([(.0130, .0443), (-.0100, .0443), (-.0135, .0458), (-.0135, .0476), (-.0040, .0476),
                (-.0020, .0462), (.0130, .0460)], .0007, .0002, 1, 'side', -.0139), 'black')
for side in (-1, 1):
    x0, x1 = sorted((side * .0128, side * .0142))
    body.add(box(.0440, .0520, .0392, .0424, x0, x1, .0003), 'black')
body.add(box(-.0030, .0055, .0105, .0165, -.0159, -.0146, .0004), 'black')
# 销子
body.add(rod_x(.0340, .0415, .0017, -.01335, .01335), 'steel')
body.add(rod_x(-.0300, .0200, .0016, -.01515, .01515), 'steel')

# 枪管：膛室那一块露在抛壳口里，枪口露在滑套前面
body.add(box(.0183, .0597, .0500, .0717, -.0070, .0124, .0004), 'steel')
body.add(lathe([(0, .0600), (.0068, .0600), (.0068, .1414), (.0060, .1422), (.0047, .1422),
                (.0047, .1398), (0, .1398)], 0, BORE), 'steel')
body.add(lathe([(0, .1390), (.0046, .1390), (.0046, .1404), (0, .1404)], 0, BORE), 'bore')
body.add(lathe([(0, .0300), (.0023, .0300), (.0023, .1402), (0, .1402)], 0, ROD, 16), 'steel')

# ---------------------------------------------------------------- 弹匣（magazine）
magazine.add(solid([(.0140, .0340), (-.0190, .0340), (-.0580, -.0625), (-.0250, -.0625)], .0108, .0015, 2), 'black')
magazine.add(solid([(-.0215, -.0628), (-.0655, -.0628, .002), (-.0662, -.0690, .002), (-.0188, -.0690, .002),
                    (-.0183, -.0655)], .0148, .0010, 2), 'polymer')
# 最上面的一发子弹，换弹时弹匣抽出来能看到
magazine.add(lathe([(0, -.0160), (.0046, -.0160), (.0046, .0040), (0, .0040)], 0, .0335, 18), 'brass')
magazine.add(lathe([(0, .0038), (.0044, .0038), (.0040, .0075), (.0028, .0105), (.0012, .0120), (0, .0123)], 0, .0335, 18), 'copper')

objects = [part.finish() for part in (body, bolt, magazine)]
for name, at in (('muzzle', (0, .1425, BORE)), ('eject', (.0140, .0390, .0660))):
    empty = bpy.data.objects.new(name, None); empty.location = at; empty.empty_display_size = .01
    scene.collection.objects.link(empty); objects.append(empty)

# ---------------------------------------------------------------- 导出
os.makedirs(os.path.dirname(OUT), exist_ok=True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True)
tris = 0
for o in objects:
    if o.type == 'MESH':
        o.data.calc_loop_triangles(); tris += len(o.data.loop_triangles)
lo = Vector((min(v.co[i] for o in objects if o.type == 'MESH' for v in o.data.vertices) for i in range(3)))
hi = Vector((max(v.co[i] for o in objects if o.type == 'MESH' for v in o.data.vertices) for i in range(3)))
print(f'GLOCK18 exported {OUT}: {os.path.getsize(OUT)} bytes, {tris} triangles')
print(f'GLOCK18 size (m): width {hi.x - lo.x:.4f}, length {hi.y - lo.y:.4f}, height {hi.z - lo.z:.4f}')

# ---------------------------------------------------------------- 预览图
if '--render' in ARGS:
    os.makedirs(PREVIEW, exist_ok=True)
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 64
    scene.cycles.use_denoising = True
    scene.render.film_transparent = False
    world = bpy.data.worlds.new('studio'); world.use_nodes = True; scene.world = world
    bg = world.node_tree.nodes['Background']
    bg.inputs['Color'].default_value = (.62, .64, .66, 1); bg.inputs['Strength'].default_value = .10
    scene.view_settings.view_transform = 'Standard'

    floor_mat = bpy.data.materials.new('floor'); floor_mat.use_nodes = True
    fb = floor_mat.node_tree.nodes['Principled BSDF']
    fb.inputs['Base Color'].default_value = (.36, .37, .38, 1); fb.inputs['Roughness'].default_value = .7
    def plane(name, size, location, rotation):
        me = bpy.data.meshes.new(name); pm = bmesh.new()
        bmesh.ops.create_grid(pm, x_segments=1, y_segments=1, size=size); pm.to_mesh(me); pm.free()
        ob = bpy.data.objects.new(name, me); ob.location = location; ob.rotation_euler = rotation
        me.materials.append(floor_mat); scene.collection.objects.link(ob); return ob

    def light(name, location, energy, size, color=(1, 1, 1)):
        data = bpy.data.lights.new(name, 'AREA'); data.energy, data.size, data.color = energy, size, color
        ob = bpy.data.objects.new(name, data); ob.location = location
        ob.rotation_euler = (Vector((0, .04, 0)) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
        scene.collection.objects.link(ob); return ob

    camera_data = bpy.data.cameras.new('camera'); camera_data.clip_start = .01
    camera = bpy.data.objects.new('camera', camera_data); scene.collection.objects.link(camera); scene.camera = camera
    def shoot(name, location, target, lens, size):
        camera.location = location; camera_data.lens = lens
        camera.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
        scene.render.resolution_x, scene.render.resolution_y = size
        scene.render.filepath = os.path.join(PREVIEW, name)
        bpy.ops.render.render(write_still=True)
        print('GLOCK18 rendered', scene.render.filepath)

    light('key', (-.35, .25, .55), 13, .5)
    light('fill', (.5, -.2, .25), 4.5, .7, (.85, .92, 1))
    light('rim', (.1, .5, -.1), 6, .3, (1, .95, .88))
    light('back', (.25, -.45, .35), 5, .4)
    wall = None
    for name, location, target, lens, size, backdrop in (
        ('glock18-left.png',  (-.62, .036, .004), (0, .036, .004), 85, (1200, 780), (.25, 0, 0)),
        ('glock18-right.png', (.62, .036, .004),  (0, .036, .004), 85, (1200, 780), (-.25, 0, 0)),
        ('glock18-hand.png',  (-.24, -.40, .26),  (0, .036, .000), 50, (1200, 860), None),
    ):
        if wall: bpy.data.objects.remove(wall); wall = None
        if backdrop:   # 侧面图：背后立一块板
            wall = plane('wall', 2, backdrop, (0, math.pi / 2, 0))
        else:          # 斜上方：枪下面铺一块板
            wall = plane('floor', 2, (0, 0, -.074), (0, 0, 0))
        shoot(name, location, target, lens, size)
