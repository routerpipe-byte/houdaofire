# -*- coding: utf-8 -*-
"""远程管理的接口测试：对着一台刚起来的测试服务器（管理端口 5199、空的服务器目录）走一遍。密码是这里现生成的，不打印出来。
  先起测试服务器： node --import tsx server/dedicated.ts --port 5198 --adminport 5199 --host 127.0.0.1 --dir <空目录>
  再跑： python server/admin-smoke.py <这台电脑的局域网地址> <存最后那个密码的文件> <空目录>/admin.json
  「别的电脑」用这台电脑的局域网地址顶替：从那个地址连过来，服务器看到的就不是本机。最后一步会把这个地址锁 5 分钟。
"""
import json, secrets, socket, sys, time, urllib.request, urllib.error
LAN = sys.argv[1]; PORT = 5199
P1 = 'T1-' + secrets.token_urlsafe(9); P2 = 'T2-' + secrets.token_urlsafe(9)
open(sys.argv[2], 'w').write(P2)          # 给后面的界面测试用（最后留下的是这个密码）
results = []
def ok(label, cond, extra=''):
    results.append(bool(cond)); print(('PASS  ' if cond else 'FAIL  ') + label + ('   ' + str(extra) if extra and not cond else ''))
def call(host, path, body=None, cookie=None, header=True, origin=None, hosthdr=None):
    req = urllib.request.Request('http://%s:%d%s' % (host, PORT, path), data=None if body is None else json.dumps(body).encode(), method='GET' if body is None else 'POST')
    if body is not None: req.add_header('Content-Type', 'application/json')
    if body is not None and header: req.add_header('X-Houdao-Admin', '1')
    if cookie: req.add_header('Cookie', cookie)
    if origin: req.add_header('Origin', origin)
    if hosthdr: req.add_header('Host', hosthdr)
    try:
        with urllib.request.urlopen(req, timeout=8) as r:
            text = r.read().decode('utf-8', 'replace'); sc = r.headers.get('Set-Cookie')
            return r.status, (json.loads(text) if text[:1] in '{[' else text), sc
    except urllib.error.HTTPError as e:
        text = e.read().decode('utf-8', 'replace'); return e.code, (json.loads(text) if text[:1] in '{[' else text), None
    except Exception as e:
        return 0, str(e), None
def reachable(host):
    s = socket.socket(); s.settimeout(2)
    try: s.connect((host, PORT)); return True
    except Exception: return False
    finally: s.close()
cookie_of = lambda sc: sc.split(';')[0] if sc else None

# ── 一开始：没有密码，没开远程 ──
st, body, _ = call('127.0.0.1', '/api/state?log=0')
ok('本机不用密码就能看状态；一开始没有密码、没开远程、还没问过', st == 200 and body['admin'] == {'local': True, 'hasPassword': False, 'remote': False, 'asked': False, 'sessions': 0, 'urls': []}, body.get('admin') if st == 200 else body)
ok('没开远程管理时，别的地址连都连不上这个端口', not reachable(LAN))
st, body, _ = call('127.0.0.1', '/api/admin/remote', {'on': True})
ok('没有密码打不开远程管理', st == 200 and body['ok'] is False and '密码' in body['error'], body)
st, body, _ = call('127.0.0.1', '/api/admin/password', {'password': '12345678'})
ok('太好猜的密码不收', st == 200 and body['ok'] is False, body)
st, body, _ = call('127.0.0.1', '/api/admin/password', {'password': P1}, header=False)
ok('不带专用请求头的修改请求被拒绝（挡别的网页替人发请求）', st == 403, st)
st, body, _ = call('127.0.0.1', '/api/admin/password', {'password': P1}, origin='http://evil.example')
ok('别的网站发来的请求被拒绝', st == 403, st)
st, body, _ = call('127.0.0.1', '/api/admin/password', {'password': P1})
ok('本机设密码成功', st == 200 and body['ok'] is True, body)
raw = open(sys.argv[3], encoding='utf-8').read()
ok('硬盘上的 admin.json 里没有密码原文，只有盐和结果', P1 not in raw and '"hash"' in raw and '"salt"' in raw)
ok('设了密码但没开远程：别的地址仍然连不上', not reachable(LAN))
st, body, _ = call('127.0.0.1', '/api/admin/remote', {'on': True})
ok('本机打开远程管理', st == 200 and body['ok'] is True, body)
for _ in range(30):
    if reachable(LAN): break
    time.sleep(.2)
ok('打开以后，别的地址连得上这个端口了', reachable(LAN))
st, body, _ = call('127.0.0.1', '/api/state?log=0')
ok('本机照样不用密码；状态里给出了别的电脑该打开的网址', st == 200 and body['admin']['remote'] is True and any(LAN in u for u in body['admin']['urls']), body.get('admin') if st == 200 else body)

# ── 从别的地址来（没登录）──
st, body, _ = call(LAN, '/')
ok('别的地址能拿到管理页面（里面是登录页）', st == 200 and 'login-form' in str(body))
st, body, _ = call(LAN, '/api/state?log=0')
ok('没登录看不了状态（401）', st == 401, (st, body))
st, body, _ = call(LAN, '/api/command', {'line': 'status'})
ok('没登录发不了指令（401）', st == 401, (st, body))
st, body, _ = call(LAN, '/api/file?name=server.cfg')
ok('没登录读不了文件（401）', st == 401, (st, body))
st, body, _ = call(LAN, '/api/admin/password', {'password': P2})
ok('没登录改不了密码（401）', st == 401, (st, body))
st, body, _ = call(LAN, '/api/login', {'password': 'wrong-password-1'})
ok('密码不对登录不了，并且说还能试几次', st == 200 and body['ok'] is False and body['wait'] == 0 and '4' in body['error'], body)
st, body, sc = call(LAN, '/api/login', {'password': P1})
cookie = cookie_of(sc)
ok('密码对了登录成功，发了只给浏览器用的会话（HttpOnly、SameSite=Strict）', st == 200 and body['ok'] is True and sc and 'HttpOnly' in sc and 'SameSite=Strict' in sc, (st, body, sc and sc[:20]))

# ── 登录以后 ──
st, body, _ = call(LAN, '/api/state?log=0', cookie=cookie)
ok('登录以后能看状态，并且知道自己不是本机', st == 200 and body['admin']['local'] is False and body['admin']['sessions'] == 1, body.get('admin') if st == 200 else (st, body))
st, body, _ = call(LAN, '/api/command', {'line': 'status'}, cookie=cookie)
ok('登录以后能发指令', st == 200 and isinstance(body.get('out'), list), (st, body))
st, body, _ = call(LAN, '/api/command', {'line': 'status'}, cookie=cookie, origin='http://evil.example')
ok('登录着，但请求是别的网站发的：拒绝', st == 403, st)
st, body, _ = call(LAN, '/api/state?log=0', cookie='houdao_admin=' + '0' * 64)
ok('瞎编的会话号不认', st == 401, st)
st, body, _ = call(LAN, '/api/admin/remote', {'on': True}, cookie=cookie)
ok('从别的电脑不能「打开」远程管理（只能在本机开）', st == 200 and body['ok'] is False, body)
st, body, _ = call(LAN, '/api/admin/password', {'password': P2, 'current': 'not-the-password'}, cookie=cookie)
ok('从别的电脑改密码，旧密码不对不让改', st == 200 and body['ok'] is False, body)
st, body, sc = call(LAN, '/api/admin/password', {'password': P2, 'current': P1}, cookie=cookie)
cookie2 = cookie_of(sc)
ok('旧密码对了才改成；改的人拿到新的会话', st == 200 and body['ok'] is True and cookie2 and cookie2 != cookie, (st, body))
st, _, _ = call(LAN, '/api/state?log=0', cookie=cookie)
ok('改了密码以后，旧的会话作废', st == 401, st)
st, _, _ = call(LAN, '/api/state?log=0', cookie=cookie2)
ok('新的会话有效', st == 200, st)
st, body, _ = call(LAN, '/api/logout', {}, cookie=cookie2)
st2, _, _ = call(LAN, '/api/state?log=0', cookie=cookie2)
ok('退出登录以后会话作废', st == 200 and st2 == 401, (st, st2))
st, body, _ = call(LAN, '/api/login', {'password': P1})
ok('旧密码登录不了', st == 200 and body['ok'] is False, body)

# ── 输错限次（放在最后：会把这个地址锁住）──
waits = []
for i in range(4):
    st, body, _ = call(LAN, '/api/login', {'password': 'guess-%d-xxxx' % i}); waits.append(body.get('wait'))
ok("连着输错（前面已经错过一次）：第五次被挡住 5 分钟", waits[:3] == [0, 0, 0] and waits[3] == 300, waits)
st, body, _ = call(LAN, '/api/login', {'password': P2})
ok('被挡住的时候，密码对了也进不来', st == 200 and body['ok'] is False and body['wait'] > 0, body)
st, body, _ = call('127.0.0.1', '/api/state?log=0')
ok('本机不受影响', st == 200 and body['admin']['local'] is True, st)
print('ALL PASS (%d)' % len(results) if all(results) else 'FAILED %d of %d' % (results.count(False), len(results)))
