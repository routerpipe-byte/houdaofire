"""一张图 → 带 PBR 贴图的 3D 模型（GLB）。用 Hugging Face 上公开的 microsoft/TRELLIS.2 空间（模型 MIT 许可），不用注册。
用法：python tools/gen3d/trellis2.py <图.png> <输出.glb> [分辨率 512|1024|1536] [面数 300000] [贴图 2048] [seed]
匿名调用有每日额度（按 IP 算的 GPU 秒数），用完会报 quota，隔天再来或带 HF_TOKEN。"""
import os, shutil, sys, time
from gradio_client import Client, handle_file

img, out = sys.argv[1], sys.argv[2]
res = sys.argv[3] if len(sys.argv) > 3 else "1024"
faces = int(sys.argv[4]) if len(sys.argv) > 4 else 300000
tex = int(sys.argv[5]) if len(sys.argv) > 5 else 2048
seed = int(sys.argv[6]) if len(sys.argv) > 6 else 0
t0 = time.time()
c = Client("microsoft/TRELLIS.2", token=os.environ.get("HF_TOKEN") or None, verbose=False)
c.predict(api_name="/start_session")
pre = c.predict(handle_file(img), api_name="/preprocess_image")
print("preprocessed", pre if isinstance(pre, str) else pre.get("path"), flush=True)
c.predict(image=handle_file(pre if isinstance(pre, str) else pre["path"]), seed=seed, resolution=res, api_name="/image_to_3d")
print("generated %.0fs" % (time.time() - t0), flush=True)
glb = c.predict(decimation_target=faces, texture_size=tex, api_name="/extract_glb")
src = glb[0] if isinstance(glb, (list, tuple)) else glb
os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
shutil.copyfile(src, out)
print("saved", out, os.path.getsize(out), "bytes, %.0fs" % (time.time() - t0))
