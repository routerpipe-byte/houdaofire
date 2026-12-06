"""把图生 3D 服务给的小道具（手雷、炸弹）收拾成游戏用的 GLB：摆正、定尺寸、减面、缩贴图。

用法（不开界面）：
  blender.exe -b -P pure/tools/props/fit_prop.py -- <原始.glb> <输出.glb> --up largest|smallest --size <米> [--tris 6000] [--tex 1024] [--preview 图.png]
  --up    哪条边当「上」：手雷是最长的那条（largest），炸弹是最薄的那条（smallest）
  --size  最长那条边缩到多少米
做的事：合成一个网格；按包围盒把「上」转到 +Z、剩下两条里长的转到 +X；上下颠倒的话翻过来（两头里截面小的那头朝上：
手雷的引信、炸弹上的控制盒）；中心放到原点；减面；贴图缩小；导出（导出后 Y 朝上）。
"""
import bpy, sys, os, math, json
from mathutils import Matrix, Vector

argv = sys.argv[sys.argv.index('--') + 1:]
def opt(name, default=None): return argv[argv.index(name) + 1] if name in argv else default
SRC, OUT = os.path.abspath(argv[0]), os.path.abspath(argv[1])
UP, SIZE, TRIS, TEX, PREVIEW = opt('--up', 'largest'), float(opt('--size', .1)), int(opt('--tris', 6000)), int(opt('--tex', 1024)), opt('--preview')

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=SRC)
meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH']
for o in bpy.context.scene.objects: o.select_set(o.type == 'MESH')
bpy.context.view_layer.objects.active = meshes[0]
if len(meshes) > 1: bpy.ops.object.join()
obj = bpy.context.view_layer.objects.active
bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
for o in list(bpy.context.scene.objects):
    if o != obj: bpy.data.objects.remove(o, do_unlink=True)
mesh = obj.data

def bounds():
    xs = [v.co for v in mesh.vertices]
    lo = Vector([min(c[i] for c in xs) for i in range(3)]); hi = Vector([max(c[i] for c in xs) for i in range(3)])
    return lo, hi
lo, hi = bounds(); dims = hi - lo
order = sorted(range(3), key=lambda i: dims[i])          # 小 → 大
up = order[2] if UP == 'largest' else order[0]
rest = [i for i in range(3) if i != up]; length = max(rest, key=lambda i: dims[i]); width = [i for i in rest if i != length][0]
# 新坐标：X=length，Y=width，Z=up；保持右手系
m = Matrix(((0, 0, 0), (0, 0, 0), (0, 0, 0)))
m[0][length] = 1; m[1][width] = 1; m[2][up] = 1
if m.determinant() < 0: m[1][width] = -1
mesh.transform(m.to_4x4())
lo, hi = bounds(); dims = hi - lo
def section(z0, z1):
    pts = [v.co for v in mesh.vertices if z0 <= v.co.z <= z1]
    if not pts: return 0
    return (max(p.x for p in pts) - min(p.x for p in pts)) * (max(p.y for p in pts) - min(p.y for p in pts))
low, high = section(lo.z, lo.z + dims.z * .12), section(hi.z - dims.z * .12, hi.z)
flipped = high > low
if flipped: mesh.transform(Matrix.Rotation(math.pi, 4, 'X'))
lo, hi = bounds(); center = (lo + hi) / 2; scale = SIZE / max(hi - lo)
mesh.transform(Matrix.Diagonal((scale, scale, scale, 1)) @ Matrix.Translation(-center))
before = sum(len(p.vertices) - 2 for p in mesh.polygons)
if before > TRIS:
    mod = obj.modifiers.new('dec', 'DECIMATE'); mod.ratio = TRIS / before
    bpy.ops.object.modifier_apply(modifier=mod.name)
for image in bpy.data.images:
    if image.size[0] > TEX: image.scale(TEX, int(image.size[1] * TEX / image.size[0]))
for material in bpy.data.materials: material.use_backface_culling = True
bpy.ops.object.shade_smooth()
lo, hi = bounds()
if PREVIEW:
    scene = bpy.context.scene; scene.render.engine = 'CYCLES'; scene.cycles.samples = 24; scene.render.resolution_x = 720; scene.render.resolution_y = 540
    world = bpy.data.worlds.new('w'); scene.world = world; world.use_nodes = True; world.node_tree.nodes['Background'].inputs[0].default_value = (.55, .57, .6, 1); world.node_tree.nodes['Background'].inputs[1].default_value = 1.2
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); sun.data.energy = 3; sun.rotation_euler = (.8, .2, .6); scene.collection.objects.link(sun)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); scene.collection.objects.link(cam); scene.camera = cam; cam.data.lens = 60
    d = SIZE * 3.4; cam.location = (d * .55, -d * .75, d * .5); cam.rotation_euler = (Vector((0, 0, 0)) - cam.location).to_track_quat('-Z', 'Y').to_euler()
    scene.render.filepath = os.path.abspath(PREVIEW); bpy.ops.render.render(write_still=True)
obj.name = 'prop'
bpy.ops.object.select_all(action='DESELECT'); obj.select_set(True)
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', use_selection=True, export_yup=True, export_animations=False, export_image_format='JPEG', export_jpeg_quality=88)
print('PROP ' + json.dumps({'out': OUT, 'bytes': os.path.getsize(OUT), 'tris': sum(len(p.vertices) - 2 for p in mesh.polygons), 'size': [round(x, 4) for x in hi - lo], 'flipped': flipped}))
