"""一张图 → 带贴图的 3D 模型。用 Hugging Face 上公开的 tencent/Hunyuan3D-2.1 空间。
用法：python tools/gen3d/hunyuan21.py <图.png> <输出目录> [steps 30] [octree 384] [seed]"""
import os, shutil, sys, time, json
from gradio_client import Client, handle_file
img, outdir = sys.argv[1], sys.argv[2]
steps = int(sys.argv[3]) if len(sys.argv) > 3 else 30
octree = int(sys.argv[4]) if len(sys.argv) > 4 else 384
seed = int(sys.argv[5]) if len(sys.argv) > 5 else 1234
space = os.environ.get("HY_SPACE", "tencent/Hunyuan3D-2.1")
t0 = time.time()
c = Client(space, token=os.environ.get("HF_TOKEN") or None, verbose=False)
r = c.predict(image=handle_file(img), steps=steps, guidance_scale=5.0, seed=seed, octree_resolution=octree,
              check_box_rembg=True, num_chunks=8000, randomize_seed=False, api_name="/generation_all")
os.makedirs(outdir, exist_ok=True)
for i, f in enumerate(r[:2]):
    p = f if isinstance(f, str) else (f or {}).get("path") or (f or {}).get("value")
    print(i, f)
    if p and os.path.exists(p):
        dst = os.path.join(outdir, ("shape" if i == 0 else "textured") + os.path.splitext(p)[1])
        shutil.copyfile(p, dst); print("saved", dst, os.path.getsize(dst))
print("stats", json.dumps(r[3])[:400], "seed", r[4], "%.0fs" % (time.time() - t0))
