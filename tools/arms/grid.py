"""往 views.py 渲染的图上画坐标格和刻度，方便在图上读出某个点的坐标。
用法：python tools/arms/grid.py <前缀>.views.json [格距，默认 0.05] [点文件.json：{"名字":[x,y,z],…} 会标在图上]"""
import sys, json
from PIL import Image, ImageDraw
meta = json.load(open(sys.argv[1])); step = float(sys.argv[2]) if len(sys.argv) > 2 else .05
raw = json.load(open(sys.argv[3], encoding="utf-8")) if len(sys.argv) > 3 else {}
marks = {}
for k, p in raw.items():  # skeleton.json 那样一根手指几个点的，拆成 t0 t1…
    if isinstance(p, str): continue
    if isinstance(p[0], list): marks.update({k[0] + str(i): q for i, q in enumerate(p)})
    else: marks[k] = p
for name, v in meta.items():
    im = Image.open(v["file"]).convert("RGB"); W = im.width; d = ImageDraw.Draw(im)
    c, s, r, u = v["center"], v["span"], v["right"], v["up"]
    ra = max(range(3), key=lambda i: abs(r[i])); ua = max(range(3), key=lambda i: abs(u[i]))
    px = lambda p: ((sum((p[i] - c[i]) * r[i] for i in range(3)) / s + .5) * W, (.5 - sum((p[i] - c[i]) * u[i] for i in range(3)) / s) * W)
    n = int(s / step) + 2
    for k in range(-n, n + 1):
        for axis, other in ((ra, ua), (ua, ra)):
            val = round((round(c[axis] / step) + k) * step, 6)
            a = list(c); b = list(c); a[axis] = b[axis] = val; a[other] -= s; b[other] += s
            col = (255, 80, 80) if abs(val) < 1e-9 else (255, 255, 0) if round(val / step) % 2 == 0 else (120, 120, 60)
            d.line([px(a), px(b)], fill=col, width=1)
            if round(val / step) % 2 == 0:
                t = list(c); t[axis] = val; x, y = px(t)
                if axis == ra: d.text((x + 2, 2), "xyz"[axis] + ("%.2f" % val), fill=(255, 255, 255))
                else: d.text((2, y + 2), "xyz"[axis] + ("%.2f" % val), fill=(255, 255, 255))
    for label, p in marks.items():
        x, y = px(p); d.ellipse([x - 4, y - 4, x + 4, y + 4], outline=(0, 255, 255), width=2); d.text((x + 6, y - 6), label, fill=(0, 255, 255))
    out = v["file"].replace(".png", ".grid.png"); im.save(out); print(out)
