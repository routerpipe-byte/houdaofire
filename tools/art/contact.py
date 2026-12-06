"""把一批设定图拼成一张总览图。用法：python contact.py <输出.jpg> <列数> <格宽> <格高> 图1[:标题] 图2[:标题] ..."""
import sys
from PIL import Image, ImageDraw, ImageFont
out, cols, cw, ch = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
items = [a.split("|") if "|" in a else [a, ""] for a in sys.argv[5:]]
rows = (len(items) + cols - 1) // cols
pad, lab = 12, 34
sheet = Image.new("RGB", (cols * (cw + pad) + pad, rows * (ch + lab + pad) + pad), (24, 26, 30))
d = ImageDraw.Draw(sheet)
try: font = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 22)
except Exception: font = ImageFont.load_default()
for i, (p, title) in enumerate(items):
    im = Image.open(p).convert("RGB"); im.thumbnail((cw, ch), Image.LANCZOS)
    x = pad + (i % cols) * (cw + pad); y = pad + (i // cols) * (ch + lab + pad)
    cell = Image.new("RGB", (cw, ch), (200, 200, 200)); cell.paste(im, ((cw - im.width) // 2, (ch - im.height) // 2)); sheet.paste(cell, (x, y))
    d.text((x + 6, y + ch + 3), title, fill=(230, 230, 230), font=font)
sheet.save(out, quality=88); print(out, sheet.size)
