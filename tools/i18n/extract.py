# -*- coding: utf-8 -*-
"""把界面上会出现的中文一段段找出来，交给翻译（英文、西班牙文）。

做法见 tools/i18n/README.md。要点：源码里的中文不动；页面显示的时候由 tools/i18n/runtime.js 按「片段」换成别的语言。
「片段」= 源码里一个字符串字面量（或者 HTML 里的一段文字）去掉标签、${…} 之后剩下的每一小段带中文的字。
页面上的一行字常常是几个片段加上数字拼出来的，运行时按「从左到右、每次取最长的片段」去换，所以这里只要把片段找全。

    python tools/i18n/extract.py            # 写出 tools/i18n/keys/<组>.json（每组一个：要翻译的片段 + 出处）
    python tools/i18n/extract.py --missing  # 只列出还没有翻译的片段
"""
import glob, html, io, json, os, re, sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
os.chdir(ROOT)
CJK = re.compile('[㐀-鿿]')
norm = lambda p: p.replace(os.sep, '/')
SRC = sorted(norm(p) for p in glob.glob('src/**/*.ts', recursive=True))
# 组：谁用这份词典（同一个片段可以出现在几组里）
GROUPS = {
    # 管理界面：页面本身 + 服务器程序发过来显示在页面上的话（日志、指令的回答、设置项的说明、联网自检）
    'admin': ['server/admin/index.html', 'server/admin/netcheck.html'] + sorted(norm(p) for p in glob.glob('server/*.ts')) + ['src/game/map.ts'],
    # 游戏
    'game': ['index.html', 'vite.config.ts', 'server/admin/netcheck.html'] + [p for p in SRC if not p.startswith('src/analytics/')] + ['server/protocol.ts', 'server/room.ts', 'server/host.ts', 'server/cvars.ts'],
}
TAG = re.compile(r'</?[A-Za-z][\w-]*(?:\s[^<>]*)?/?>$|<!')
ATTR = re.compile(r'''(placeholder|title|aria-label|alt|value)=\\?["']([^"'\\]*)''')
STRING = re.compile(r"'(?:[^'\\\n]|\\.)*'|\"(?:[^\"\\\n]|\\.)*\"|`(?:[^`\\]|\\.)*`", re.S)

def strip_comments(text, is_html):
    text = re.sub(r'/\*.*?\*/', lambda m: ' ' * 0 + '\n' * m.group(0).count('\n'), text, flags=re.S)
    text = re.sub(r'(^|[\s;{}(,)\]])//[^\n]*', r'\1', text)
    if is_html: text = re.sub(r'<!--.*?-->', '', text, flags=re.S)
    return text

def unescape_js(body):
    def one(m):
        c = m.group(1)
        if c == 'n': return '\n'
        if c == 't': return '\t'
        if c[0] == 'u': return chr(int(c[1:5], 16)) if len(c) >= 5 else c
        return c
    return re.sub(r'\\(u[0-9a-fA-F]{4}|.)', one, body, flags=re.S)

def pieces(text):
    """一个字面量 / 一段 HTML 文字 → 去掉标签、${…}、换行以后的各小段。"""
    depth = 0; out = []; cur = []
    i = 0
    while i < len(text):                       # 去掉 ${ … }（里面可能还有花括号）
        if text.startswith('${', i): depth += 1; i += 2; cur.append('\x00') if depth == 1 else None; continue
        if depth:
            if text[i] == '{': depth += 1
            elif text[i] == '}': depth -= 1
            i += 1; continue
        cur.append(text[i]); i += 1
    text = ''.join(c for c in cur if c is not None)
    attrs = []
    def tag(m):                                # 真的标签：两边是不同的文字节点，里面 title 这类属性的字另算一段；
        if not TAG.match(m.group(0)): return m.group(0)   # 「<名字>」这种只是尖括号括起来的字，留在原地
        attrs.extend(v for _, v in ATTR.findall(m.group(0)))
        return '\x00'
    text = re.sub(r'<[^<>]*>', tag, text) + '\x00' + '\x00'.join(attrs)
    for part in re.split(r'[\x00\n\r\t]+', text):
        part = html.unescape(part).replace(' ', ' ').strip()
        if part and CJK.search(part): out.append(part)
    return out

def literals(code):
    """代码里的每一个字符串字面量的内容。模板字符串可以一层套一层（`a ${ok ? `b ${c}` : 'd'} e`），所以不能用正则：
    这里一个字一个字地走。模板字符串里的 ${ … } 换成 \x00（两边是分开的片段），里面的字符串另外各算一个。"""
    out = []; n = len(code)
    def quoted(i, q):                           # 从引号后面开始，返回 (内容, 引号后面的位置)
        j = i
        while j < n and code[j] != q and code[j] != '\n':
            j += 2 if code[j] == '\\' else 1
        return code[i:j], j + 1
    def template(i):                            # 从反引号后面开始
        buf = []
        while i < n and code[i] != '`':
            if code[i] == '\\': buf.append(code[i:i + 2]); i += 2
            elif code.startswith('${', i): buf.append('\x00'); i = block(i + 2, True)
            else: buf.append(code[i]); i += 1
        out.append(''.join(buf)); return i + 1
    def block(i, inner):                        # 普通代码；inner：走到配对的 } 为止
        depth = 0; last = ''
        while i < n:
            c = code[i]
            if c == "'" or c == '"': body, i = quoted(i + 1, c); out.append(body); last = 'x'; continue
            if c == '`': i = template(i + 1); last = 'x'; continue
            if c == '/' and (last == '' or last in '(,=:[!&|?{};+-*%~^' or code[max(0, i - 6):i].rstrip().endswith(('return', 'typeof'))) and i + 1 < n and code[i + 1] not in '/*':
                j = i + 1; cls = False     # 正则字面量：里面的引号不算字符串
                while j < n and code[j] != '\n' and (cls or code[j] != '/'):
                    if code[j] == '\\': j += 1
                    elif code[j] == '[': cls = True
                    elif code[j] == ']': cls = False
                    j += 1
                if j < n and code[j] == '/': i = j + 1; last = 'x'; continue
            if inner:
                if c == '{': depth += 1
                elif c == '}':
                    if depth == 0: return i + 1
                    depth -= 1
            if not c.isspace(): last = c
            i += 1
        return i
    block(0, False)
    return out

def expressions(text):
    """模板字符串里每个最外层 ${ … } 的内容。"""
    out = []; i = 0
    while True:
        i = text.find('${', i)
        if i < 0: return out
        depth = 1; j = i + 2
        while j < len(text) and depth:
            if text[j] == '{': depth += 1
            elif text[j] == '}': depth -= 1
            j += 1
        out.append(text[i + 2:j - 1]); i = j

def fragments(path):
    raw = io.open(path, encoding='utf-8').read()
    is_html = path.endswith('.html')
    text = strip_comments(raw, is_html)
    found = []
    # 网页：只有 <script> 里面的才是代码（正文里的引号、斜杠不是）
    code = '\n'.join(re.findall(r'<script\b[^>]*>(.*?)</script>', text, flags=re.S)) if is_html else text
    def scan(code):
        for body in literals(code):
            if not CJK.search(body): continue
            # 字面量里装着一整段 <script>（vite.config.ts 里论坛版的加载页）：里面的是代码，要再走一遍找字符串，
            # 不然整行代码会被当成一个片段，页面上永远对不上
            for inner in re.findall(r'<script\b[^>]*>(.*?)</script>', body, flags=re.S): scan(inner)
            body = re.sub(r'<script\b.*?</script>|<style\b.*?</style>', '\x00', body, flags=re.S)
            # 正则里的、比较用的中文（=== '中文'、/中文/.test）也会被收进来：多翻几条不碍事，漏了才麻烦
            for p in pieces(unescape_js(body)): found.append(p)
    scan(code)
    if is_html:
        body_only = re.sub(r'<script\b.*?</script>|<style\b.*?</style>', '\x00', text, flags=re.S)
        for p in pieces(body_only): found.append(p)
        for m in re.finditer(r'(?:placeholder|title|aria-label|alt|value|content)="([^"]*)"', body_only):
            if CJK.search(m.group(1)): found.extend(pieces(m.group(1)))
    return found

def main():
    os.makedirs('tools/i18n/keys', exist_ok=True)
    done = {}
    for path in sorted(glob.glob('tools/i18n/tr/*.json')):
        try: done[path] = json.load(io.open(path, encoding='utf-8'))
        except Exception: done[path] = {}
    known = {}
    for d in done.values(): known.update(d)
    total = 0
    for name, files in GROUPS.items():
        keys = {}
        for path in files:
            for frag in fragments(path): keys.setdefault(frag, []).append(os.path.basename(path)) if os.path.basename(path) not in keys.get(frag, []) else None
        todo = [k for k in keys if not (k in known and known[k].get('en') and known[k].get('es'))]
        total += len(keys)
        chars = sum(len(CJK.findall(k)) for k in keys)
        print('%-7s %4d fragments (%5d Chinese characters), %4d not translated yet' % (name, len(keys), chars, len(todo)))
        if '--missing' in sys.argv:
            for k in todo[:400]: print('   ', json.dumps(k, ensure_ascii=False), ' <-', ','.join(keys[k][:2]))
        else:
            json.dump([{'zh': k, 'from': v[:3]} for k, v in keys.items()], io.open('tools/i18n/keys/%s.json' % name, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    return total

if __name__ == '__main__':
    main()
