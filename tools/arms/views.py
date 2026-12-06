"""把一个 glb 从几个正交方向渲染出来，给人看模型用（Workbench，带贴图）。
用法：blender -b -P tools/arms/views.py -- <模型.glb> <输出前缀> [视图,视图…] [只看哪个节点] [hand：只框住手（y 大于 -0.07 的部分）]
视图名：+x -x +y -y +z -z（镜头在这一侧往原点看）。每张 1024 见方，旁边写一个 <前缀>.views.json 记下每张图的中心、跨度、横竖轴，
tools/arms/grid.py 用它往图上画坐标格。坐标是 Blender 的（z 朝上）。"""
import bpy, sys, json, math
from mathutils import Vector, Matrix
args = sys.argv[sys.argv.index("--") + 1:]
src, prefix = args[0], args[1]
views = (args[2] if len(args) > 2 else "+x,-x,+z,-z,+y,-y").split(",")
only = args[3] if len(args) > 3 else None
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.data.objects if o.type == "MESH"]
if only:
    for o in meshes: o.hide_render = not (o.name == only or (o.parent and o.parent.name == only))
    meshes = [o for o in meshes if not o.hide_render]
pts = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices]
if len(args) > 4 and args[4] == "hand": pts = [p for p in pts if p.y > -.07]
lo = Vector([min(p[i] for p in pts) for i in range(3)]); hi = Vector([max(p[i] for p in pts) for i in range(3)])
center = (lo + hi) / 2; span = max(hi - lo) * 1.08
scene = bpy.context.scene
scene.render.engine = "BLENDER_WORKBENCH"
scene.display.shading.light = "STUDIO"; scene.display.shading.color_type = "TEXTURE"
scene.display.shading.show_cavity = True; scene.display.shading.cavity_type = "BOTH"
scene.render.resolution_x = scene.render.resolution_y = 1024
scene.render.film_transparent = False
scene.world = bpy.data.worlds.new("w"); scene.world.color = (.55, .6, .65)
cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam")); scene.collection.objects.link(cam); scene.camera = cam
cam.data.type = "ORTHO"; cam.data.ortho_scale = span; cam.data.clip_end = 100
# 每个视图：镜头方向、画面的右、画面的上
AX = {"+x": ((1, 0, 0), (0, 1, 0), (0, 0, 1)), "-x": ((-1, 0, 0), (0, -1, 0), (0, 0, 1)),
      "+y": ((0, 1, 0), (-1, 0, 0), (0, 0, 1)), "-y": ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
      "+z": ((0, 0, 1), (1, 0, 0), (0, 1, 0)), "-z": ((0, 0, -1), (1, 0, 0), (0, -1, 0))}
meta = {}
for v in views:
    d, r, u = (Vector(a) for a in AX[v])
    m = Matrix((r, u, d)).transposed().to_4x4(); m.translation = center + d * 10
    cam.matrix_world = m
    scene.render.filepath = f"{prefix}{v}.png"; bpy.ops.render.render(write_still=True)
    meta[v] = {"file": f"{prefix}{v}.png", "center": list(center), "span": span, "right": list(r), "up": list(u)}
json.dump(meta, open(prefix + ".views.json", "w"), indent=1)
print("VIEWS", prefix, "lo", [round(x, 4) for x in lo], "hi", [round(x, 4) for x in hi])
