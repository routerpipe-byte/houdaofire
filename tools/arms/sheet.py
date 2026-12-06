"""把 views.py 出的几张图拼成一张看。用法：python tools/arms/sheet.py <输出.png> <每格边长> <列数> 图1 图2 …"""
import sys
from PIL import Image
out, size, cols = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]); files = sys.argv[4:]
rows = (len(files) + cols - 1) // cols; sheet = Image.new("RGB", (cols * size, rows * size))
for i, f in enumerate(files): sheet.paste(Image.open(f).convert("RGB").resize((size, size), Image.LANCZOS), ((i % cols) * size, (i // cols) * size))
sheet.save(out); print(out)
