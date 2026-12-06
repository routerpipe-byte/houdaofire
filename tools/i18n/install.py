# -*- coding: utf-8 -*-
"""把「按浏览器语言决定加载哪份词典」的那一小段脚本（tools/i18n/loader.js）放进各个页面的 <head>。
页面里的位置用 <!--i18n--> … <!--/i18n--> 标着；没有标记的页面，第一次放在 <title> 的前面。改了 loader.js 以后重跑一次。
    python tools/i18n/install.py
"""
import io, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract
os.chdir(extract.ROOT)

PAGES = ['server/admin/index.html', 'server/admin/netcheck.html', 'index.html']
loader = io.open('tools/i18n/loader.js', encoding='utf-8').read().strip().replace('\n', '')
block = '<!--i18n--><script>' + loader + '</script><!--/i18n-->'
for page in PAGES:
    text = io.open(page, encoding='utf-8', newline='').read()
    if '<!--i18n-->' in text:
        start = text.index('<!--i18n-->'); end = text.index('<!--/i18n-->') + len('<!--/i18n-->')
        fresh = text[:start] + block + text[end:]
    else:
        at = text.index('<title>')
        fresh = text[:at] + block + ('\n' if '\n<title>' in text else '') + text[at:]
    if fresh != text: io.open(page, 'w', encoding='utf-8', newline='').write(fresh)
    print('%-34s %s' % (page, 'updated' if fresh != text else 'unchanged'))
