# -*- coding: utf-8 -*-
"""把还没翻译的片段分成几份（tools/i18n/todo/<名字>.json），一份交给一个人翻。每个片段只进一份。
    python tools/i18n/chunks.py
"""
import io, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract, build
os.chdir(extract.ROOT)

# 按出处分：前面的先挑
PARTS = [
    ('admin-page', ['server/admin/index.html', 'server/admin/netcheck.html']),
    ('server', sorted(extract.norm(p) for p in __import__('glob').glob('server/*.ts')) + ['src/game/map.ts']),
    ('game-ui', ['index.html', 'vite.config.ts', 'src/ui/ui.ts']),
    ('game-controls', [p for p in extract.SRC if p.startswith('src/ui/') and p != 'src/ui/ui.ts'] + ['src/cs16.ts', 'src/main.ts']),
    ('game-rest', [p for p in extract.SRC if not p.startswith(('src/ui/', 'src/analytics/')) and p not in ('src/cs16.ts', 'src/main.ts', 'src/game/map.ts')]),
]
known = build.load(); taken = set()
os.makedirs('tools/i18n/todo', exist_ok=True)
for name, files in PARTS:
    items = []
    for path in files:
        for frag in extract.fragments(path):
            if frag in taken or frag in known: continue
            taken.add(frag); items.append({'zh': frag, 'from': path})
    json.dump(items, io.open('tools/i18n/todo/%s.json' % name, 'w', encoding='utf-8'), ensure_ascii=False, indent=0)
    print('%-14s %4d fragments, %5d Chinese characters' % (name, len(items), sum(len(extract.CJK.findall(i['zh'])) for i in items)))
