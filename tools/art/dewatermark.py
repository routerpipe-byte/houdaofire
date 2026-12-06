"""豆包生图右下角有「AI生成」水印。设定图是纯色底，把那一角用周围的底色补上。
用法：python dewatermark.py 图1 图2 ...（原地改写；物体伸进那一角时会跳过）
补法：角上每个点 = 同一行左邻的底色 + 同一列上邻的底色 − 左上角的底色，底色有渐变（暗角）也接得上。"""
import sys
import numpy as np
from PIL import Image
for p in sys.argv[1:]:
    im = np.asarray(Image.open(p).convert("RGB")).astype(np.float32)
    h, w, _ = im.shape
    x0, y0 = w - 440, h - 230            # 水印是固定像素大小，横图竖图都落在这一角
    left = im[y0:h, x0 - 48:x0 - 8]; top = im[y0 - 48:y0 - 8, x0:w]; corner = im[y0 - 48:y0 - 8, x0 - 48:x0 - 8]
    spread = max(float(left.std(axis=1).mean()), float(top.std(axis=0).mean()))
    if spread > 6: print("skip (corner not plain background)", p, round(spread, 1)); continue
    fill = left.mean(axis=1, keepdims=True) + top.mean(axis=0, keepdims=True) - corner.mean(axis=(0, 1))
    # 这一角里要是有物体（竖版人物图的脚会伸进来），补上去就把它抹掉了——2026-12-06 抹掉过三个人物的左脚，Tripo 照着出了三个坏模型
    busy = float((np.abs(im[y0:h, x0:w] - fill).max(axis=2) > 40).mean())
    if busy > .01: print("skip (object inside the corner)", p, round(busy, 3)); continue
    rng = np.random.default_rng(1)
    im[y0:h, x0:w] = fill + rng.normal(0, max(spread, 0.6), (h - y0, w - x0, 3))
    Image.fromarray(np.clip(im, 0, 255).astype(np.uint8)).save(p)
    print("cleaned", p)
