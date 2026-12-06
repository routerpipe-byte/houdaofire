"""把几张同样大小的截图按两列拼成一张。用法：python tools/arms/sheet2.py <输出.png> 图1 图2 …"""
import sys
from PIL import Image
out, files = sys.argv[1], sys.argv[2:]
ims = [Image.open(f).convert("RGB") for f in files]; w, h = ims[0].size; cols = 2; rows = (len(ims) + 1) // 2
sheet = Image.new("RGB", (cols * w, rows * h))
for i, im in enumerate(ims): sheet.paste(im.resize((w, h)), ((i % cols) * w, (i // cols) * h))
sheet.save(out); print(out)
