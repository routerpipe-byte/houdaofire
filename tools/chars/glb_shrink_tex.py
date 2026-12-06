"""把 GLB 里嵌着的贴图缩小重存（人质用：Tripo 给的贴图太大）。用法：python glb_shrink_tex.py <输入.glb> <输出.glb> [最长边，默认 1024]"""
import sys, json, struct, io
from PIL import Image
src, dst = sys.argv[1], sys.argv[2]; limit = int(sys.argv[3]) if len(sys.argv) > 3 else 1024
b = open(src, 'rb').read(); n = struct.unpack_from('<I', b, 12)[0]; j = json.loads(b[20:20 + n]); m = struct.unpack_from('<I', b, 20 + n)[0]; binary = b[28 + n:28 + n + m]
views = j['bufferViews']; parts = []; size = 0
image_of = {im['bufferView']: im for im in j.get('images', []) if 'bufferView' in im}
for i, v in enumerate(views):
    data = binary[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']]
    if i in image_of:
        im = Image.open(io.BytesIO(data)); alpha = im.mode in ('RGBA', 'LA') and im.convert('RGBA').getextrema()[3][0] < 255
        im = im.convert('RGBA' if alpha else 'RGB'); im.thumbnail((limit, limit), Image.LANCZOS); out = io.BytesIO()
        if alpha: im.save(out, 'PNG', optimize=True); image_of[i]['mimeType'] = 'image/png'
        else: im.save(out, 'JPEG', quality=88); image_of[i]['mimeType'] = 'image/jpeg'
        data = out.getvalue()
    v['byteOffset'] = size; v['byteLength'] = len(data); pad = (-len(data)) % 4; parts.append(data + b'\0' * pad); size += len(data) + pad
binary = b''.join(parts); j['buffers'] = [{'byteLength': len(binary)}]
text = json.dumps(j, separators=(',', ':')).encode(); text += b' ' * ((-len(text)) % 4)
open(dst, 'wb').write(struct.pack('<III', 0x46546C67, 2, 28 + len(text) + len(binary)) + struct.pack('<II', len(text), 0x4E4F534A) + text + struct.pack('<II', len(binary), 0x004E4942) + binary)
print(dst, 28 + len(text) + len(binary))
