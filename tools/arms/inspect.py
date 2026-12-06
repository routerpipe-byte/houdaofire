"""看一眼原始手臂模型：尺寸、面数、材质贴图、沿长轴的截面粗细。
用法：blender -b -P tools/arms/inspect.py -- <模型.glb>"""
import bpy, sys
import numpy as np
src = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
for o in bpy.data.objects:
    print("OBJ", o.name, o.type, tuple(round(v, 4) for v in o.location), tuple(round(v, 4) for v in o.scale), tuple(round(v, 3) for v in o.rotation_euler))
    if o.type != "MESH": continue
    me = o.data
    me.calc_loop_triangles()
    co = np.array([o.matrix_world @ v.co for v in me.vertices])
    print(" verts", len(me.vertices), "tris", len(me.loop_triangles), "min", co.min(0).round(4), "max", co.max(0).round(4))
    for m in me.materials:
        print(" MAT", m.name)
        if m.node_tree:
            for n in m.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image: print("  IMG", n.image.name, tuple(n.image.size), [l.to_node.name + "." + l.to_socket.name for l in n.outputs[0].links])
    # 沿最长轴切 24 段，打印每段的中心和另外两轴的范围
    ext = co.max(0) - co.min(0); ax = int(ext.argmax()); lo = co[:, ax].min()
    for i in range(24):
        a = lo + ext[ax] * i / 24; b = lo + ext[ax] * (i + 1) / 24
        s = co[(co[:, ax] >= a) & (co[:, ax] < b)]
        if len(s): print("  seg%02d %.3f..%.3f n=%5d min %s max %s" % (i, a, b, len(s), s.min(0).round(3), s.max(0).round(3)))
