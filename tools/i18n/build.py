# -*- coding: utf-8 -*-
"""把译文（tools/i18n/tr/*.json）做成页面用的词典文件：每个地方、每种语言一个 js（词典 + runtime.js）。

    python tools/i18n/build.py          # 生成；最后报告每组还差多少没翻译
产物：
    server/admin/i18n/{en,es}.js       管理界面（服务器程序把它和管理页面一起发）
    public/i18n/{en,es}.js             游戏（打包时进 dist；自检页也用它）
译文文件的格式：{ "中文片段": { "en": "...", "es": "..." }, ... }，可以分成很多个文件，同一个片段后读到的盖前面的。
"""
import glob, io, json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import extract

OUT = {'admin': 'server/admin/i18n', 'game': 'public/i18n'}

# 自动起的名字（「机器人 2」「玩家 616」）：词典里「机器人」「玩家」是复数的说法（Bots、Players），名字要单数。
# 后面跟着「个」「人」的是数量（「机器人 4 个」），不是名字，不动。先于词典处理。
NAMES = {
    'en': [['机器人 ?(\\d+)(?![\\d ]*[个人])', 'Bot $1'], ['玩家 ?(\\d+)(?![\\d ]*[个人])', 'Player $1']],
    'es': [['机器人 ?(\\d+)(?![\\d ]*[个人])', 'Bot $1'], ['玩家 ?(\\d+)(?![\\d ]*[个人])', 'Jugador $1']],
}

def load():
    table = {}
    for path in sorted(glob.glob('tools/i18n/tr/*.json')) + sorted(glob.glob('tools/i18n/tr/*/*.json')):
        try: data = json.load(io.open(path, encoding='utf-8'))
        except Exception as error: print('!! cannot read', path, error); continue
        for zh, value in data.items():
            if isinstance(value, dict) and isinstance(value.get('en'), str) and isinstance(value.get('es'), str): table[zh.strip()] = value
    return table

def main():
    table = load(); runtime = io.open('tools/i18n/runtime.js', encoding='utf-8').read()
    report = []
    try: manual = [k.strip() for k in json.load(io.open('tools/i18n/tr/manual.json', encoding='utf-8'))]
    except Exception: manual = []
    for name, files in extract.GROUPS.items():
        keys = []
        for path in files:
            for frag in extract.fragments(path):
                if frag not in keys: keys.append(frag)
        missing = [k for k in keys if k not in table]
        for k in manual:                       # 手写的整句（extract 切不出来的，比如带 <尖括号> 的用法提示）：每组都带上
            if k not in keys: keys.append(k)
        os.makedirs(OUT[name], exist_ok=True)
        for lang in ('en', 'es'):
            d = {k: table[k][lang] for k in keys if k in table and table[k][lang] != k}
            # 源码里写成 '>" 进入了服务器' 的（前面是 '<' + 编号）：页面上那个 > 属于引号里的名字，词典里从引号开始
            for k in keys:
                if k.startswith('>"') and k in table:
                    rest = table[k][lang].lstrip('> ').lstrip('"')
                    d[k[1:]] = '"' + (' ' if rest[:1].isalnum() else '') + rest
            body = 'window.__I18N={lang:%s,names:%s,dict:%s};\n' % (json.dumps(lang), json.dumps(NAMES[lang], ensure_ascii=False), json.dumps(d, ensure_ascii=False, separators=(',', ':'))) + runtime
            io.open('%s/%s.js' % (OUT[name], lang), 'w', encoding='utf-8', newline='\n').write(body)
        size = os.path.getsize('%s/en.js' % OUT[name])
        report.append('%-7s %4d fragments, %4d translated, %4d missing   (%s/en.js %d KB)' % (name, len(keys), len(keys) - len(missing), len(missing), OUT[name], size // 1024))
        if missing and '--list' in sys.argv:
            for k in missing[:60]: print('   missing', json.dumps(k, ensure_ascii=False))
    print('\n'.join(report))

if __name__ == '__main__':
    os.chdir(extract.ROOT); main()
