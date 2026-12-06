"""一张图 → 3D 模型（GLB）。Hugging Face 公开空间 trellis-community/TRELLIS（TRELLIS 第一代，MIT），匿名可用但额度很小。
用法：python tools/gen3d/trellis1.py <图.png> <输出.glb> [简化比例 0.9] [贴图 2048] [seed]"""
import os, shutil, sys, time
from gradio_client import Client, handle_file
img, out = sys.argv[1], sys.argv[2]
simp = float(sys.argv[3]) if len(sys.argv) > 3 else 0.9
tex = int(sys.argv[4]) if len(sys.argv) > 4 else 2048
seed = int(sys.argv[5]) if len(sys.argv) > 5 else 0
t0 = time.time()
c = Client(os.environ.get("TRELLIS_SPACE", "trellis-community/TRELLIS"), token=os.environ.get("HF_TOKEN") or None, verbose=False)
c.predict(api_name="/start_session")
pre = c.predict(image=handle_file(img), api_name="/preprocess_image")
pre = pre if isinstance(pre, str) else pre["path"]
r = c.predict(image=handle_file(pre), multiimages=[], seed=seed, ss_guidance_strength=7.5, ss_sampling_steps=12,
              slat_guidance_strength=3.0, slat_sampling_steps=12, multiimage_algo="stochastic",
              mesh_simplify=simp, texture_size=tex, api_name="/generate_and_extract_glb")
print(r)
src = [x for x in r if isinstance(x, str) and x.endswith(".glb")][0]
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
shutil.copyfile(src, out)
print("saved", out, os.path.getsize(out), "bytes, %.0fs" % (time.time() - t0))
