# 把设定图的一块裁出来放大、画上带原图坐标的格线，圈装备的框时用。
#   python tools/art/cropgrid.py <图> <输出.png> <x0> <y0> <x1> <y1> <放大几倍> <格线间隔>
import sys
from PIL import Image, ImageDraw
src, out, x0, y0, x1, y1, scale, step = sys.argv[1], sys.argv[2], *map(int, sys.argv[3:9])
im = Image.open(src).convert('RGB').crop((x0, y0, x1, y1)).resize(((x1 - x0) * scale, (y1 - y0) * scale), Image.LANCZOS)
im = Image.eval(im, lambda v: min(255, int(v * 1.8 + 20)))
d = ImageDraw.Draw(im)
for x in range((x0 // step + 1) * step, x1, step):
    d.line([((x - x0) * scale, 0), ((x - x0) * scale, im.height)], fill=(255, 255, 0) if x % (step * 5) == 0 else (0, 255, 255), width=1); d.text(((x - x0) * scale + 2, 2), str(x), fill=(255, 255, 0))
for y in range((y0 // step + 1) * step, y1, step):
    d.line([(0, (y - y0) * scale), (im.width, (y - y0) * scale)], fill=(255, 255, 0) if y % (step * 5) == 0 else (0, 255, 255), width=1); d.text((2, (y - y0) * scale + 2), str(y), fill=(255, 255, 0))
im.save(out)
