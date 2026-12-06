# -*- coding: utf-8 -*-
"""照着一张三视图设定图做一个带骨骼、带动作的人物。

  blender -b -P tools/chars/sheet2char.py -- --sheet tools/art/out/ct-sheet2.png --name operator-ct [--no-render]

设定图的要求：同一个人的正面、左侧面（脸朝左）、背面，从左到右排开，同一比例；纯色浅灰背景，没有影子；
两臂斜着张开（和身体之间要有空隙），两腿略分开。图是自己用生图接口出的（见 tools/art/prompts/）。

做法：
  1. 把人从背景里抠出来，一行一行量轮廓：正面图给出每个高度的宽度，侧面图给出厚度；手臂沿着它自己的轴线量。
  2. 身体各段都是「一圈圈椭圆截面连起来」，每一圈的宽和厚就用量出来的数，所以模型的轮廓和图是对得上的。
  3. 贴图：模型表面上每个点，朝前的去正面图里取颜色，朝后的去背面图，朝两侧的去侧面图，交界处混合。
  4. 骨架的关节位置也从轮廓里来（腋下、裆、脖子最细处、手腕最细处）；站 / 走 / 跑三段动作是算式生成的。
  5. 手（分开的手指）和靴子用固定尺寸做，不从图里量；颜色还是从图里取。
  6. 凹凸贴图、粗糙度贴图从颜色贴图推出来（--flat 不要这两张，--bump 3.0 调凹凸的强弱）。
  7. 设定图旁边有 <图名>.gear.json 的话，按里面圈的框把装备（弹匣包、腰包、护膝……）顶成真的几何体（--no-gear 不做）。
     圈框时用 tools/art/cropgrid.py 把图放大了量。
没有读任何外部模型、动作文件。输出 public/assets/characters/own/<name>.glb，预览图在 tools/preview/<name>/。
坐标：Blender 里 Z 朝上，人面朝 -Y，人的左手边是 +X。绑定姿势就是图里的姿势。
"""
import bpy, bmesh, sys, os, math, time, json
import numpy as np
from mathutils import Vector, Quaternion

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
def arg(name, default=None): return argv[argv.index(name) + 1] if name in argv else default
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.normpath(os.path.join(HERE, '..', '..'))
SHEET = os.path.join(ROOT, arg('--sheet', 'tools/art/out/ct-sheet2.png')); NAME = arg('--name', 'operator-ct')
NO_RENDER = '--no-render' in argv
HEIGHT = float(arg('--height', '1.82'))                 # 从鞋底到头盔顶
OUT = os.path.join(ROOT, 'public', 'assets', 'characters', 'own'); PREVIEW = os.path.join(ROOT, 'tools', 'preview', NAME)
os.makedirs(OUT, exist_ok=True); os.makedirs(PREVIEW, exist_ok=True)
ATLAS, PAD, K = 2048, 6, .92                            # K：取色时往轮廓里面收一点，免得取到背景
FRONT, SIDE, UP = Vector((0, -1, 0)), Vector((1, 0, 0)), Vector((0, 0, 1))
DEG = math.pi / 180; started = time.time()

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene; scene.render.fps = 30

def load_rgb(path):
    img = bpy.data.images.load(path); w, h = img.size; a = np.empty(w * h * 4, np.float32); img.pixels.foreach_get(a)
    bpy.data.images.remove(img); return a.reshape(h, w, 4)[::-1, :, :3].copy()
def save_rgb(arr, path):
    h, w, _ = arr.shape; img = bpy.data.images.new('save', w, h, alpha=False)
    img.pixels.foreach_set(np.concatenate([np.clip(arr[::-1], 0, 1), np.ones((h, w, 1), np.float32)], 2).astype(np.float32).ravel())
    img.filepath_raw = path; img.file_format = 'PNG'; img.save(); return img

# ───────────────────────── 1. 抠图、量轮廓 ─────────────────────────
sheet = load_rgb(SHEET); H, W, _ = sheet.shape
# 背景不是完全均匀的（四周略暗）：每一行、每一列各取边上的颜色当背景，再比差别
row_bg = np.median(np.concatenate([sheet[:, :30], sheet[:, -30:]], 1), 1)[:, None, :]
col_bg = np.median(np.concatenate([sheet[:30], sheet[-30:]], 0), 0)[None, :, :]
border = np.concatenate([sheet[:24].reshape(-1, 3), sheet[-24:].reshape(-1, 3)])
mask = np.abs(sheet - (row_bg + col_bg - np.median(border, 0))).max(2) > .10
def shift_and(m, grow):
    out = m.copy()
    for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        k = np.roll(m, (dy, dx), (0, 1)); out = (out | k) if grow else (out & k)
    return out
for _ in range(3): mask = shift_and(mask, False)                # 先缩三圈再胀三圈：细丝、地上的淡影子、零星噪点都去掉
for _ in range(3): mask = shift_and(mask, True)
dbg = sheet.copy()
def dot(x, y, color, r=7): dbg[max(0, int(y) - r):int(y) + r, max(0, int(x) - r):int(x) + r] = color

def runs_of(line):
    d = np.diff(np.concatenate([[0], line.astype(np.int8), [0]]))
    return list(zip(np.flatnonzero(d == 1).tolist(), np.flatnonzero(d == -1).tolist()))
def smooth1(a, lo, hi, win):
    win = max(3, int(win) | 1); seg = a[lo:hi]; pad = np.pad(seg, win // 2, mode='edge')
    med = np.median(np.lib.stride_tricks.sliding_window_view(pad, win), axis=1)          # 先中值（去掉个别行的尖刺），再平均
    a[lo:hi] = np.convolve(np.pad(med, win // 2, mode='edge'), np.ones(win) / win, mode='valid')

cols = [r for r in runs_of(mask.sum(0) > H * .012)]
merged = []
for a, b in cols:
    if merged and a - merged[-1][1] < W * .006: merged[-1] = (merged[-1][0], b)
    else: merged.append((a, b))
merged = sorted(sorted(merged, key=lambda r: r[0] - r[1])[:3])
assert len(merged) == 3, 'need three views side by side, found %d' % len(merged)
# 鞋底下有一圈淡淡的影子，比背景暗，会被当成人的一部分（鞋底变成一摊、带一道白边）。
# 每个人最下面 9% 的高度里，只认明显比背景黑的（鞋是黑的，影子是灰的）。
lum, bg_lum = sheet.mean(2), (row_bg + col_bg - np.median(border, 0)).mean(2)
for xa, xb in merged:
    rows = np.flatnonzero(mask[:, xa:xb].sum(1) > W * .008); band = slice(int(rows.max() - .09 * (rows.max() - rows.min())), H)
    mask[band, xa:xb] &= (bg_lum - lum)[band, xa:xb] > .30
def view(xa, xb):
    rows = np.flatnonzero(mask[:, xa:xb].sum(1) > W * .008); top, bot = int(rows.min()), int(rows.max()) + 1
    return dict(xa=xa, xb=xb, top=top, bot=bot, S=(bot - top) / HEIGHT)
VF, VS, VB = (view(a, b) for a, b in merged)

def measure(A, d, n, L, R):
    """沿着一条轴线每隔 2 像素量一次：垂直于轴线方向上，这一段肢体的中心偏了多少、半宽多少。"""
    tt = np.arange(0, L, 2.0); off = np.zeros(len(tt)); half = np.zeros(len(tt)); state = np.zeros(len(tt), int)
    ks = np.arange(-int(R), int(R) + 1); mid = len(ks) // 2
    for i, t in enumerate(tt):
        q = (A + d * t)[None] + n[None] * ks[:, None]
        line = mask[np.clip(np.round(q[:, 1]).astype(int), 0, H - 1), np.clip(np.round(q[:, 0]).astype(int), 0, W - 1)]
        rs = runs_of(line)
        if not rs: continue
        r = min(rs, key=lambda q: 0 if q[0] <= mid < q[1] else min(abs(q[0] - mid), abs(q[1] - 1 - mid)))
        if not (r[0] <= mid < r[1]) and min(abs(r[0] - mid), abs(r[1] - 1 - mid)) > R * .4: continue
        lo, hi = ks[r[0]], ks[r[1] - 1]
        off[i], half[i] = (lo + hi) / 2, (hi - lo) / 2 + .5
        state[i] = 1 + (r[1] < len(ks)) + 2 * (r[0] > 0)        # 1 两头都没量到边；2 只量到朝上外的边；4 两头都量到
    return tt, off, half, state

def frontal(v, side, tag):
    """正面或背面图。side=+1 量图上右边那条手臂和腿，-1 量左边的。"""
    xa, xb, top, bot, S = v['xa'], v['xb'], v['top'], v['bot'], v['S']; h = bot - top
    rr = lambda y: [(a + xa, b + xa) for a, b in runs_of(mask[y, xa:xb]) if b - a >= 4]
    cx = float(np.median([(lambda r: (r[0] + r[1]) / 2)(max(rr(y), key=lambda q: q[1] - q[0])) for y in range(int(top + .30 * h), int(top + .45 * h), 3)]))
    def central(y):
        r = rr(y); inside = [q for q in r if q[0] <= cx < q[1]]
        return inside[0] if inside else min(r, key=lambda q: abs((q[0] + q[1]) / 2 - cx))
    yc = int(top + .40 * h)
    while yc < bot and mask[yc:yc + 3, int(cx)].any(): yc += 1
    ya = armpit = None
    for y in range(int(top + .2 * h), yc):
        c = central(y)
        if [q for q in rr(y) if (q[0] >= c[1] if side > 0 else q[1] <= c[0]) and q[1] - q[0] > .03 * S]:
            ya, armpit = y, np.array([c[1] if side > 0 else c[0], y], float); break
    assert ya, 'no gap between arm and torso in ' + tag
    yn = min(range(int(top + .12 * h), int(top + .27 * h)), key=lambda y: central(y)[1] - central(y)[0])
    # 躯干和头：每一行的中心和半宽
    C, HW = np.full(H, cx), np.zeros(H); limit = abs(armpit[0] - cx) + .03 * S
    for y in range(top, yc + 1):
        c = central(y)
        if y <= yn:                                              # 头：按左右对称算，取这一行最外面的边。头盔上的高光和背景一个颜色，
            r = rr(y); HW[y] = max(r[-1][1] - cx, cx - r[0][0])      # 会把轮廓咬掉一块或者挖个洞，只量中间那一段会量歪
        else: HW[y] = min((c[1] - cx) if side > 0 else (cx - c[0]), limit if y < ya else 1e9)
    smooth1(HW, top, yn, .014 * S); smooth1(C, top, yn, .014 * S); smooth1(HW, yn, yc + 1, .02 * S)
    # 腿
    CL, HL = np.zeros(H), np.zeros(H)
    for y in range(yc, bot):
        cand = [q for q in rr(y) if ((q[0] + q[1]) / 2 - cx) * side > 0]
        if not cand: CL[y], HL[y] = CL[y - 1], HL[y - 1]; continue
        q = min(cand, key=lambda q: abs((q[0] + q[1]) / 2 - cx))
        a, b = (max(q[0], cx), q[1]) if side > 0 else (q[0], min(q[1], cx))
        CL[y], HL[y] = (a + b) / 2, (b - a) / 2
    smooth1(CL, yc, bot, .012 * S); smooth1(HL, yc, bot, .012 * S)
    CL[:yc], HL[:yc] = CL[yc + 3], HL[yc + 3]
    # 手臂：先找拳头，再定轴线
    colsum = np.flatnonzero(mask[top:bot, xa:xb].sum(0) > 2) + xa; xt = int(colsum.max() if side > 0 else colsum.min())
    lo, hi = sorted((xt, xt - side * int(.09 * S))); ys, xs = np.nonzero(mask[top:bot, lo:hi + 1])
    fist = np.array([xs.mean() + lo, ys.mean() + top])
    A = armpit + np.array([side * .02 * S, -.07 * S]); d = fist - A; L = float(np.linalg.norm(d)); d /= L
    for _ in range(3):
        n = np.array([d[1], -d[0]]); n = -n if n[1] > 0 else n
        tt, off, half, state = measure(A, d, n, L + .12 * S, .13 * S)
        sel = (state == 4) & (tt > .25 * L) & (tt < .85 * L); pts = A[None] + d[None] * tt[sel, None] + n[None] * off[sel, None]
        mean = pts.mean(0); nd = np.linalg.svd(pts - mean)[2][0]; nd = -nd if nd @ d < 0 else nd
        A = mean + nd * ((A - mean) @ nd); d = nd; L = float((fist - A) @ d)
    # 袖子贴着背心，腋下的空隙开始得很低，不能拿它当肩膀。沿轴线往回走到肩头的轮廓边，肩关节在边里面 6 厘米多
    t_top = 0.0
    while t_top > -.4 * S and mask[int(round((A + d * (t_top - 1))[1])), int(round((A + d * (t_top - 1))[0]))]: t_top -= 1
    A = A + d * t_top; L = float((fist - A) @ d)
    n = np.array([d[1], -d[0]]); n = -n if n[1] > 0 else n
    tt, off, half, state = measure(A, d, n, L + .14 * S, .13 * S)
    full = np.flatnonzero(state == 4); first, last = full[0], full[-1]
    for i in range(len(tt)):                                   # 靠近身体的一段量不到里侧的边：半宽沿用第一处量全的
        if i < first:
            half_i = half[first]; off[i] = (off[i] + half[i] - half_i) if state[i] == 2 else off[first]; half[i] = half_i
        elif i > last: off[i], half[i] = off[last], half[last] * .5
    win = max(3, int(.012 * S / 2) | 1); off[:] = np.convolve(np.pad(off, win // 2, mode='edge'), np.ones(win) / win, mode='valid')
    half[:] = np.convolve(np.pad(half, win // 2, mode='edge'), np.ones(win) / win, mode='valid')
    t_end = float(tt[last]) + 1; t_sh = .065 * S; t_start = .02 * S
    span = t_end - t_sh; band = (tt > t_sh + .66 * span) & (tt < t_sh + .9 * span); t_wr = float(tt[band][np.argmin(half[band])])
    for p, color in ((armpit, (1, 0, 0)), (fist, (0, 1, 0)), (A + d * t_sh, (1, 1, 0)), (A + d * t_wr, (0, 1, 1)), (A + d * t_end, (1, 0, 1)), ((cx, yc), (1, .5, 0)), ((cx, yn), (0, .5, 1))):
        dot(p[0], p[1], color)
    for i in range(0, len(tt), 6):
        for sgn in (-1, 1): dot(*(A + d * tt[i] + n * (off[i] + sgn * half[i])), (1, 1, 1), 2)
    for y in range(top, bot, 8):
        for sgn in (-1, 1):
            dot(C[y] + sgn * HW[y], y, (1, .3, .3), 2) if y <= yc else dot(CL[y] + sgn * HL[y], y, (.3, 1, .3), 2)
    return dict(v, cx=cx, yc=yc, yn=yn, ya=ya, C=C, HW=HW, CL=CL, HL=HL, A=A, d=d, n=n, tt=tt, off=off, half=half,
                t_start=t_start, t_sh=t_sh, t_wr=t_wr, t_end=t_end)

def profile(v):
    """侧面图：每一行最前和最后的边。"""
    xa, xb, top, bot, S = v['xa'], v['xb'], v['top'], v['bot'], v['S']
    C, HD = np.zeros(H), np.zeros(H)
    for y in range(top, bot):
        xs = np.flatnonzero(mask[y, xa:xb])
        if len(xs) < 3: C[y], HD[y] = C[y - 1], HD[y - 1]; continue
        C[y], HD[y] = (xs.min() + xs.max()) / 2 + xa, (xs.max() - xs.min()) / 2 + .5
    smooth1(C, top, bot, .02 * S); smooth1(HD, top, bot, .02 * S)
    row = lambda z: int(np.clip(round(bot - max(z, .02) * S), top, bot - 1))
    cs = float(np.median(C[row(.70):row(.25)]))                      # 前后的零点取小腿到大腿这一段的中线
    feet = slice(row(.05), bot); shin = C[row(.2)]; facing = 1 if (shin - (C[feet] - HD[feet]).min()) > ((C[feet] + HD[feet]).max() - shin) else -1
    for y in range(top, bot, 8):
        for sgn in (-1, 1): dot(C[y] + sgn * HD[y], y, (.3, .6, 1), 2)
    return dict(v, C=C, HD=HD, cs=cs, facing=facing, row=row)

F = frontal(VF, 1, 'front'); B = frontal(VB, -1, 'back'); P = profile(VS)
save_rgb(dbg[::2, ::2], os.path.join(PREVIEW, 'measure.png'))
SF = F['S']
z_of = lambda y: (F['bot'] - y) / SF
rowF = lambda z: int(np.clip(round(F['bot'] - max(z, .02) * SF), F['top'], F['bot'] - 1))
Z_TOP, Z_NECK, Z_CROTCH = z_of(F['top']), z_of(F['yn']), z_of(F['yc'])
side_y = lambda z: P['facing'] * (P['C'][P['row'](z)] - P['cs']) / P['S']          # 这个高度上身体前后的中心（米，前面是负）
side_d = lambda z: P['HD'][P['row'](z)] / P['S']
# 腿的前后厚度单独算：侧面图里两条腿是错开叠在一起的，直接量会偏厚、鞋会偏长，脚尖前面还夹着背景。
# 腿大致是圆的，所以厚度不超过正面量到的宽度的 1.1 倍；鞋长不超过 30 厘米；都以后沿（脚跟那边）为准往前算。
LC, LD = P['C'].copy(), P['HD'].copy()
for y in range(P['top'], P['bot']):
    z = (P['bot'] - y) / P['S']
    if z >= Z_CROTCH: continue
    limit = 1.1 * F['HL'][max(rowF(max(z, .11)), F['yc'] + 3)] * P['S'] / SF
    half = min(P['HD'][y], limit); LC[y] = P['C'][y] + P['facing'] * (P['HD'][y] - half); LD[y] = half
leg_y = lambda z: P['facing'] * (LC[P['row'](min(z, Z_CROTCH - .01))] - P['cs']) / P['S']
leg_d = lambda z: LD[P['row'](min(z, Z_CROTCH - .01))] / P['S']
arm_xy = lambda t: F['A'] + F['d'] * t                                              # 手臂轴线上的点（图上的像素）
arm_w = lambda p: Vector(((p[0] - F['cx']) / SF, 0, (F['bot'] - p[1]) / SF))
ARM_B = Vector((F['n'][0], 0, -F['n'][1])).normalized(); ARM_D = Vector((F['d'][0], 0, -F['d'][1])).normalized()
ARM_ALPHA = math.atan2(-ARM_D.z, ARM_D.x)                                           # 图里手臂比水平低多少
arm_i = lambda V, t: int(np.clip(round(t / 2), 0, len(V['tt']) - 1))
T_START, T_SH, T_WR, T_END = F['t_start'], F['t_sh'], F['t_wr'], F['t_end']
T_EL = T_SH + .46 * (T_WR - T_SH); T_KN = T_WR + .45 * (T_END - T_WR)
arm_m = lambda t: (t - T_SH) / SF                                                   # 离肩关节多少米
print('SHEET %dx%d, scale %.0f px/m; neck %.2f crotch %.2f; arm %.0f deg below horizontal, length %.2f m, side view facing %s' % (
    W, H, SF, Z_NECK, Z_CROTCH, ARM_ALPHA / DEG, arm_m(T_END), 'left' if P['facing'] > 0 else 'right'))

# ───────────────────────── 2. 骨架 ─────────────────────────
Z_HIP, Z_ANKLE = Z_CROTCH + .085, .095; Z_KNEE = Z_ANKLE + .49 * (Z_HIP - Z_ANKLE)
leg_x = lambda z: (F['CL'][max(rowF(z), F['yc'] + 3)] - F['cx']) / SF
Y_LEG = float(np.median([leg_y(z) for z in np.linspace(.25, .7, 20)]))
Y_HEEL = float(max(P['facing'] * (P['C'][y] + P['facing'] * P['HD'][y] - P['cs']) / P['S'] for y in range(P['row'](.06), P['bot'])))
# 鞋接在小腿下面：水平的截面一圈圈往下，越往下越往前伸，最下面是鞋底。尺寸是固定的（高度、从脚跟往前多长、半宽、脚跟往里收多少），
# 不从图里量：图里两只鞋前后错开叠着、正面图的鞋尖又是往下画的，量出来的脚是歪的。
# 这样鞋面正好对着正面图（鞋带、鞋头照原样投上去），脚跟对着背面图。
BOOT = [(.095, .135, .049, .004), (.082, .170, .051, .002), (.070, .215, .053, 0), (.060, .255, .054, 0), (.048, .283, .054, 0), (.034, .295, .054, 0), (.021, .297, .054, .001), (.019, .302, .057, -.003), (.004, .300, .056, -.002)]
Y_TOE = Y_HEEL - .297
Y_TB = Y_LEG + .6 * (Y_TOE - Y_LEG)
SHOULDER = arm_w(arm_xy(T_SH) + F['n'] * F['off'][arm_i(F, T_SH)])
arm_p = lambda t: arm_w(arm_xy(t) + F['n'] * F['off'][arm_i(F, t)])
Z_SPINE = Z_HIP + .10; Z_SP1 = Z_SPINE + .40 * (SHOULDER.z - Z_SPINE); Z_SP2 = Z_SPINE + .78 * (SHOULDER.z - Z_SPINE)
Z_NB, Z_HEAD = Z_NECK - .05, Z_NECK + .015
# 手不从图里量（图里是拳头，量不出手指）：手掌、四根手指、拇指用固定尺寸，摆成半握的样子（正好是端枪的手形）。
# 手背朝外上（ARM_B），食指、拇指在前面，和骨头的摆法一致。
PALM = .096
HAND_RINGS = [(-.014, .027, .022), (.010, .035, .019), (.038, .042, .017), (.068, .043, .016), (.088, .041, .014), (PALM, .036, .011)]   # 离手腕多远、半宽（前后方向）、半厚
FINGERS = [('LeftHandIndex1', .030, .072, .0108, 0), ('LeftHandMiddle1', .010, .080, .0112, 5), ('LeftHandMiddle1', -.010, .074, .0106, 10), ('LeftHandPinky1', -.029, .058, .0096, 16)]   # 骨头、离手掌中线多远、长、粗、多弯几度
def limb(side):
    x = lambda v: (v[0] * side, v[1], v[2]); n = 'Left' if side > 0 else 'Right'
    wrist = arm_p(T_WR); knuckle = wrist + ARM_D * PALM; tip = knuckle + ARM_D * .07
    off = lambda p, dy: (p.x, p.y + dy, p.z)
    return [
        (n + 'Shoulder', 'Spine2', x((.035, 0, SHOULDER.z + .02)), x(SHOULDER)),
        (n + 'Arm', n + 'Shoulder', x(SHOULDER), x(arm_p(T_EL))),
        (n + 'ForeArm', n + 'Arm', x(arm_p(T_EL)), x(wrist)),
        (n + 'Hand', n + 'ForeArm', x(wrist), x(knuckle)),
        (n + 'HandMiddle1', n + 'Hand', x(knuckle), x(tip)),
        (n + 'HandIndex1', n + 'Hand', x(off(knuckle, -.028)), x(off(tip, -.028))),
        (n + 'HandPinky1', n + 'Hand', x(off(knuckle, .028)), x(off(tip, .028))),
        (n + 'HandThumb1', n + 'Hand', x(off(wrist + (knuckle - wrist) * .4, -.035)), x(off(knuckle, -.05))),
        (n + 'UpLeg', 'Hips', x((leg_x(Z_CROTCH - .04), Y_LEG, Z_HIP)), x((leg_x(Z_KNEE), Y_LEG, Z_KNEE))),
        (n + 'Leg', n + 'UpLeg', x((leg_x(Z_KNEE), Y_LEG, Z_KNEE)), x((leg_x(Z_ANKLE), Y_LEG, Z_ANKLE))),
        (n + 'Foot', n + 'Leg', x((leg_x(Z_ANKLE), Y_LEG, Z_ANKLE)), x((leg_x(Z_ANKLE), Y_TB, .03))),
        (n + 'ToeBase', n + 'Foot', x((leg_x(Z_ANKLE), Y_TB, .03)), x((leg_x(Z_ANKLE), Y_TOE, .03))),
    ]
BONES = [('Hips', None, (0, 0, Z_HIP + .02), (0, 0, Z_SPINE)), ('Spine', 'Hips', (0, 0, Z_SPINE), (0, 0, Z_SP1)),
         ('Spine1', 'Spine', (0, 0, Z_SP1), (0, 0, Z_SP2)), ('Spine2', 'Spine1', (0, 0, Z_SP2), (0, 0, Z_NB)),
         ('Neck', 'Spine2', (0, 0, Z_NB), (0, 0, Z_HEAD)), ('Head', 'Neck', (0, 0, Z_HEAD), (0, 0, Z_TOP))] + limb(1) + limb(-1)
L1 = (Vector((leg_x(Z_CROTCH - .04), 0, Z_HIP)) - Vector((leg_x(Z_KNEE), 0, Z_KNEE))).length
L2 = (Vector((leg_x(Z_KNEE), 0, Z_KNEE)) - Vector((leg_x(Z_ANKLE), 0, Z_ANKLE))).length

arm_data = bpy.data.armatures.new('rig'); arm = bpy.data.objects.new('Armature', arm_data); scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm; bpy.ops.object.mode_set(mode='EDIT')
for name, parent, head, tail in BONES:
    eb = arm_data.edit_bones.new(name); eb.head, eb.tail, eb.roll = head, tail, 0
    if parent: eb.parent = arm_data.edit_bones[parent]; eb.use_connect = False
bpy.ops.object.mode_set(mode='OBJECT')
REST = {b.name: b.matrix_local.to_quaternion() for b in arm_data.bones}
for pb in arm.pose.bones: pb.rotation_mode = 'QUATERNION'

def chain(names, joints, c, width=.08):
    """一串骨头按位置分权重：每过一个关节，从上一根平滑地换到下一根。"""
    f = [min(1, max(0, (c - j) / width + .5)) for j in joints]; w = {}
    for i, name in enumerate(names):
        v = (f[i - 1] if i else 1) * ((1 - f[i]) if i < len(joints) else 1)
        if v > 1e-4: w[name] = v
    return w
w_body = lambda z: chain(['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head'], [Z_SPINE, Z_SP1, Z_SP2, Z_NB + .01, Z_HEAD + .01], z)
def w_leg(p):
    w = chain(['Hips', 'LeftUpLeg', 'LeftLeg', 'LeftFoot'], [-Z_HIP - .02, -Z_KNEE, -Z_ANKLE - .02], -p.z, .07)
    toe = min(1, max(0, (Y_TB - p.y) / .04)) * w.get('LeftFoot', 0)
    if toe > 1e-4: w['LeftFoot'] -= toe * .85; w['LeftToeBase'] = toe * .85
    return w
w_arm = lambda t: chain(['Spine2', 'LeftArm', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle1'], [-.01, arm_m(T_EL), arm_m(T_WR), arm_m(T_KN)], arm_m(t), .07)

# ───────────────────────── 3. 网格 ─────────────────────────
VERTS, FACES, REG, RANGE, RINGS, PATCH = [], [], {}, {}, {}, []
class Packer:
    def __init__(self): self.x = self.y = PAD; self.row = 0
    def take(self, w, h):
        if self.x + w + PAD > ATLAS: self.x = PAD; self.y += self.row + PAD; self.row = 0
        r = (self.x, self.y, w, h); self.x += w + PAD; self.row = max(self.row, h); assert self.y + h <= ATLAS, 'atlas full'; return r
packer = Packer()
for name, w, h in [('torso', 920, 620), ('leg', 480, 900), ('arm', 320, 720), ('head', 760, 440), ('hand', 220, 220), ('finger', 96, 200)]: REG[name] = packer.take(w, h)

def add_vert(p, w, side):
    w = w(p) if callable(w) else w; total = sum(w.values())
    VERTS.append((Vector((p.x * side, p.y, p.z)), {(k.replace('Left', 'Right') if side < 0 else k): v / total for k, v in w.items()})); return len(VERTS) - 1
def ring(c, ra, rb, w, s, n=2.0, a=FRONT, b=SIDE): return dict(c=Vector(c), a=Vector(a), b=Vector(b), ra=max(ra, .004), rb=max(rb, .004), w=w, s=s, n=n)
def loft(name, rings, seg, side=1, caps=(True, True)):
    x0, y0, rw, rh = REG[name]; s0, s1 = rings[0]['s'], rings[-1]['s']; RANGE[name] = (s0, s1); RINGS[name] = rings
    uv = lambda uu, s: ((x0 + uu * rw) / ATLAS, 1 - (y0 + (s - s0) / (s1 - s0) * rh) / ATLAS)
    rows = []
    for r in rings:
        row, e = [], 2.0 / r['n']
        for k in range(seg):
            t = 2 * math.pi * k / seg; ct, st = -math.cos(t), math.sin(t)
            row.append(add_vert(r['c'] + r['a'] * (math.copysign(abs(ct) ** e, ct) * r['ra']) + r['b'] * (math.copysign(abs(st) ** e, st) * r['rb']), r['w'], side))
        rows.append(row)
    for i in range(len(rings) - 1):
        sa, sb = rings[i]['s'], rings[i + 1]['s']
        for k in range(seg):
            k2 = (k + 1) % seg
            FACES.append(([rows[i][k], rows[i][k2], rows[i + 1][k2], rows[i + 1][k]], [uv(k / seg, sa), uv((k + 1) / seg, sa), uv((k + 1) / seg, sb), uv(k / seg, sb)]))
    for end, on in ((0, caps[0]), (-1, caps[1])):
        if not on: continue
        r = rings[end]; c = add_vert(r['c'], r['w'], side)
        for k in range(seg):
            FACES.append(([rows[end][k], rows[end][(k + 1) % seg], c], [uv(k / seg, r['s']), uv((k + 1) / seg, r['s']), uv((k + .5) / seg, r['s'])]))

N_TORSO, N_HEAD, N_LEG, N_ARM = 2.6, 2.0, 2.3, 2.0
# 装备清单：设定图旁边的 <图名>.gear.json，一件装备一条——在哪张视图上、框在哪（图上的像素）、多厚、什么形状。
# 这些是看着图圈出来的。侧面图量到的「最前、最后的边」在弹匣包那几行是整圈一起鼓出去的（像一圈台子），
# 所以先把身体本体在这几行削回去（debump），再按框的位置单独把每件装备顶出来。
GEAR_FILE = os.path.splitext(SHEET)[0] + '.gear.json'
GEAR = json.load(open(GEAR_FILE, encoding='utf-8')) if os.path.exists(GEAR_FILE) and '--no-gear' not in argv else []
z_front = lambda y: (F['bot'] - y) / SF
z_back = lambda y: float(np.interp(y, [B['top'], B['yn'], B['yc'], B['bot']], [Z_TOP, Z_NECK, Z_CROTCH, 0]))
ZS = np.linspace(Z_CROTCH, Z_NECK, 400)
T_FRONT = np.array([side_y(z) - side_d(z) for z in ZS]); T_BACK = np.array([side_y(z) + side_d(z) for z in ZS]); T_HW = np.array([F['HW'][rowF(z)] / SF for z in ZS])
for g in GEAR:
    if g['loft'] != 'torso' or not g.get('debump'): continue
    zf = z_front if g['view'] == 'front' else z_back; za, zb = sorted((zf(g['rect'][1]), zf(g['rect'][3]))); lo, hi = za - .016, zb + .016
    arr, pick = (T_HW, np.minimum) if g['debump'] == 'width' else (T_FRONT, np.maximum) if g['view'] == 'front' else (T_BACK, np.minimum)
    sel = (ZS > lo) & (ZS < hi); before = arr[sel].copy()
    arr[sel] = pick(arr[sel], np.interp(ZS[sel], [lo, hi], [np.interp(lo, ZS, arr), np.interp(hi, ZS, arr)]))
    print('GEAR %s: z %.2f-%.2f, body trimmed by up to %.0f mm' % (g['name'], za, zb, 1000 * np.abs(arr[sel] - before).max()))
def torso_ring(z):
    f, b = float(np.interp(z, ZS, T_FRONT)), float(np.interp(z, ZS, T_BACK))
    return ring((0, (f + b) / 2, z), (b - f) / 2, float(np.interp(z, ZS, T_HW)), w_body(z), z, N_TORSO)
loft('torso', [torso_ring(z) for z in np.linspace(Z_CROTCH, Z_NECK, 30)], 28)
loft('head', [ring(((F['C'][rowF(z)] - F['cx']) / SF, side_y(z), z), side_d(z), F['HW'][rowF(z)] / SF, w_body(z), z, N_HEAD)
              for z in np.linspace(Z_NECK, Z_TOP - .004, 22)], 28)
LEG_Z = [Z_CROTCH + .09, Z_CROTCH + .045] + list(np.linspace(Z_CROTCH, .2, 16)) + [.165, .135, .11]
ARM_T = list(np.linspace(T_START, T_WR + .012 * SF, 20))
WRIST = arm_p(T_WR)
def tube(name, points, radius, bone, side, taper=.74):
    """沿着一串点做一根手指：每个关节一圈、每节中间一圈，指尖收小。"""
    dirs = [(points[i + 1] - points[i]).normalized() for i in range(len(points) - 1)]
    total = sum((points[i + 1] - points[i]).length for i in range(len(points) - 1)); done = 0; stops = []
    for i, d in enumerate(dirs):
        length = (points[i + 1] - points[i]).length; prev = dirs[i - 1] if i else d
        stops.append((points[i], (prev + d).normalized(), done / total)); stops.append((points[i] + d * length * .5, d, (done + length * .5) / total)); done += length
    stops.append((points[-1] - dirs[-1] * radius * .5, dirs[-1], 1 - radius * .5 / total)); stops.append((points[-1], dirs[-1], 1))
    rings = []
    for k, (c, t, s) in enumerate(stops):
        a = (ARM_B - t * ARM_B.dot(t)).normalized(); b = t.cross(a).normalized()
        r = radius * (1 + (taper - 1) * s) * (1.08 if k == 0 else .45 if k == len(stops) - 1 else 1)
        rings.append(ring(c, r * .92, r, {'LeftHand': .5, bone: .5} if k == 0 else {bone: 1}, s, 2.0, a, b))
    loft(name, rings, 8, side, (False, True))
for side in (1, -1):
    rings = []
    for z in LEG_Z:
        up = min(1, max(0, (z - Z_CROTCH) / .09))                       # 裆以上的几圈藏在胯里，收小一点
        rb = F['HL'][max(rowF(z), F['yc'] + 3)] / SF * (1 - .12 * up)
        rings.append(ring((leg_x(z), leg_y(z), z), leg_d(z) * (1 - .2 * up), min(max(rb, .9 * F['HL'][rowF(.11)] / SF), .064) if z < .1 else rb, w_leg, z, 3.0 if z < .1 else N_LEG))   # 正面图里鞋尖画得往下收，鞋的宽度按脚背那一圈算
    for z, length, hw, inset in BOOT:
        rings.append(ring((leg_x(.11), Y_HEEL - inset - (length - inset) / 2, z), (length - inset) / 2, hw, w_leg, z, 3.0))
    loft('leg', rings, 16, side)
    rings = []
    for i, t in enumerate(ARM_T):
        j = arm_i(F, t); rb = F['half'][j] / SF
        rings.append(ring(arm_p(t), rb * .93, rb, w_arm(t), arm_m(t), N_ARM, FRONT, ARM_B))
    loft('arm', rings, 14, side)
    loft('hand', [ring(WRIST + ARM_D * u, ht, hw, {'LeftForeArm': .5, 'LeftHand': .5} if u < 0 else {'LeftHand': 1}, u, 2.8, ARM_B, FRONT) for u, hw, ht in HAND_RINGS], 12, side)
    for bone, v, length, radius, extra in FINGERS:
        p = WRIST + ARM_D * (PALM - .008) + FRONT * v - ARM_B * .001; points = [p]
        for part, bend in ((.45, 20 + extra), (.30, 62 + extra * 1.5), (.25, 96 + extra * 2)):
            p = p + (ARM_D * math.cos(bend * DEG) - ARM_B * math.sin(bend * DEG)) * (length * part); points.append(p)
        tube('finger', points, radius, bone, side)
    p = WRIST + ARM_D * .040 + FRONT * .034 - ARM_B * .006; points = [p]
    for d, length in (((.70, .62, -.25), .030), ((.88, .20, -.45), .030), ((.85, -.10, -.60), .024)):
        p = p + (ARM_D * d[0] + FRONT * d[1] + ARM_B * d[2]).normalized() * length; points.append(p)
    tube('finger', points, .0108, 'LeftHandThumb1', side, .85)

def surf(name, s, t):
    """某一段身体表面上的一点和朝外的方向。s 是沿着这一段的位置（躯干、腿是高度），t 是绕一圈的角度。"""
    rings = RINGS[name]
    def at(s, t):
        i = next((k for k in range(len(rings) - 1) if min(rings[k]['s'], rings[k + 1]['s']) <= s <= max(rings[k]['s'], rings[k + 1]['s'])), 0 if abs(s - rings[0]['s']) < abs(s - rings[-1]['s']) else len(rings) - 2)
        r0, r1 = rings[i], rings[i + 1]; f = min(1, max(0, (s - r0['s']) / (r1['s'] - r0['s']))); mix = lambda k: r0[k] + (r1[k] - r0[k]) * f
        e = 2.0 / mix('n'); ct, st = -math.cos(t), math.sin(t); c = r0['c'].lerp(r1['c'], f)
        return c + r0['a'] * (math.copysign(abs(ct) ** e, ct) * mix('ra')) + r0['b'] * (math.copysign(abs(st) ** e, st) * mix('rb')), c
    p, c = at(s, t); n = (at(s, t + .02)[0] - at(s, t - .02)[0]).cross(at(s + .004, t)[0] - at(s - .004, t)[0]).normalized()
    return p, (n if n.dot(p - c) > 0 else -n)
def relief(g, side=1):
    """把一件装备顶出来：在框里铺一张网，每个点落到身体表面上再沿朝外的方向推出去；边上一圈压进身体里，形成侧壁。
    贴图坐标和它底下那块身体一样，所以图案、凹凸贴图都是现成的。"""
    name, front = g['loft'], g['view'] == 'front'; x0, y0, x1, y1 = g['rect']; T = g['thick']; V = F if front else B; leg = name == 'leg'
    Cc, Hh = (V['CL'], V['HL']) if leg else (V['C'], V['HW']); n_exp = N_LEG if leg else N_HEAD if name == 'head' else N_TORSO
    rx, ry, rw, rh = REG[name]; s0, s1 = RANGE[name]
    def node(px, py, h):
        row = int(np.clip(round(py), 0, H - 1)); z = z_front(py) if front else z_back(py)
        sbs = float(np.clip((px - Cc[row]) / (Hh[row] * K), -.985, .985)) * (1 if front else -1)
        sb = math.copysign(abs(sbs) ** (n_exp / 2), sbs); t = math.pi - math.asin(sb) if front else math.asin(sb)
        p, n = surf(name, z, t); return add_vert(p + n * h, w_leg if leg else w_body(z), side), t, z, Vector((n.x * side, n.y, n.z))
    def face(ns):
        wrap = 1 if sum(n[1] for n in ns) < 0 else 0               # 背后正中是贴图的接缝：缝左边的面，贴图坐标要接到另一头去
        FACES.append(([n[0] for n in ns], [((rx + (n[1] / (2 * math.pi) + wrap) * rw) / ATLAS, 1 - (ry + (n[2] - s0) / (s1 - s0) * rh) / ATLAS) for n in ns]))
        PATCH.append((len(FACES) - 1, sum((n[3] for n in ns), Vector()).normalized()))
    if g.get('shape') == 'dome':                                    # 圆鼓的（护膝）：从中心一圈圈往外
        cx_, cy_, ax, ay = (x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2; seg = 16
        center = node(cx_, cy_, T); prev = None
        for r, h in ((.3, .96), (.58, .86), (.8, .68), (.93, .42), (.99, .2), (1.0, -.25)):
            cur = [node(cx_ + ax * r * math.cos(2 * math.pi * k / seg), cy_ + ay * r * math.sin(2 * math.pi * k / seg), T * h) for k in range(seg)]
            for k in range(seg): face([center, cur[k], cur[(k + 1) % seg]] if prev is None else [prev[k], cur[k], cur[(k + 1) % seg], prev[(k + 1) % seg]])
            prev = cur
        return
    bev = 7.0
    def axis(a, b, extra=None):
        inner = list(np.linspace(a + bev, b - bev, max(2, int(round((b - a - 2 * bev) / 16)) + 1)))
        if extra is not None and a + bev + 3 < extra < b - bev - 3: inner = sorted(inner + [extra])
        return [a, a + 1.5] + inner + [b - 1.5, b]
    xs, ys = axis(x0, x1, None if front or leg else float(V['cx'])), axis(y0, y1); grid = []
    for j, py in enumerate(ys):
        row = []
        for i, px in enumerate(xs):
            k = min(i, len(xs) - 1 - i, j, len(ys) - 1 - j); u, v = (px - x0) / (x1 - x0), (py - y0) / (y1 - y0)
            row.append(node(px, py, -.007 if k == 0 else T * (.8 if k == 1 else .94 + .06 * math.sin(math.pi * u) * math.sin(math.pi * v))))
        grid.append(row)
    for j in range(len(ys) - 1):
        for i in range(len(xs) - 1): face([grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]])
for g in GEAR:
    for side in ((1, -1) if g['loft'] == 'leg' else (1,)): relief(g, side)

mesh = bpy.data.meshes.new(NAME); body = bpy.data.objects.new('Body', mesh); scene.collection.objects.link(body)
groups = {name: body.vertex_groups.new(name=name).index for name, *_ in BONES}
bm = bmesh.new(); uv_layer = bm.loops.layers.uv.new('UVMap'); deform = bm.verts.layers.deform.verify(); bverts = []
for p, w in VERTS:
    v = bm.verts.new(p); bverts.append(v)
    for bone, weight in w.items(): v[deform][groups[bone]] = weight
bfaces = []
for idx, uvs in FACES:
    f = bm.faces.new([bverts[i] for i in idx]); f.smooth = True; bfaces.append(f)
    for loop, uv in zip(f.loops, uvs): loop[uv_layer].uv = uv
bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:]); bm.normal_update()
for index, outward in PATCH:                                    # 装备是没有底的壳，自动判断朝向会判错，按算好的朝外方向纠正
    if bfaces[index].normal.dot(outward) < 0: bfaces[index].normal_flip()
bm.to_mesh(mesh); bm.free()
tris = sum(len(p.vertices) - 2 for p in mesh.polygons)
print('MESH %d verts, %d tris' % (len(mesh.vertices), tris))

# ───────────────────────── 4. 贴图：从三张视图里取色 ─────────────────────────
ext, known = sheet.copy(), mask.copy()                          # 先把人的边缘颜色往背景里抹开一圈，取色稍微出界也不会取到灰底
for _ in range(14):
    acc = np.zeros_like(ext); cnt = np.zeros(known.shape, np.float32)
    for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        k = np.roll(known, (dy, dx), (0, 1)); acc += np.roll(ext, (dy, dx), (0, 1)) * k[..., None]; cnt += k
    grow = (~known) & (cnt > 0); ext[grow] = acc[grow] / cnt[grow][:, None]; known |= grow
def sample(px, py):
    px = np.clip(px, 0, W - 1.001); py = np.clip(py, 0, H - 1.001); x0 = px.astype(int); y0 = py.astype(int); fx = (px - x0)[..., None]; fy = (py - y0)[..., None]
    return ext[y0, x0] * (1 - fx) * (1 - fy) + ext[y0, x0 + 1] * fx * (1 - fy) + ext[y0 + 1, x0] * (1 - fx) * fy + ext[y0 + 1, x0 + 1] * fx * fy
atlas = np.full((ATLAS, ATLAS, 3), .12, np.float32)
rows_back = lambda z: np.interp(np.maximum(z, .02), [0, Z_CROTCH, Z_NECK, Z_TOP], [B['bot'], B['yc'], B['yn'], B['top']])
rows_side = lambda z: np.clip(P['bot'] - np.maximum(z, .02) * P['S'], P['top'], P['bot'] - 1)
idx = lambda r: np.clip(np.round(r).astype(int), 0, H - 1)
step = lambda x: np.clip(x, 0, 1) ** 2 * (3 - 2 * np.clip(x, 0, 1))

def bake(name, n_exp, fn):
    x0, y0, w, h = REG[name]; e = 4; s0, s1 = RANGE[name]
    uu = np.clip((np.arange(-e, w + e) + .5) / w, 0, 1)[None, :].repeat(h + 2 * e, 0)
    s = s0 + np.clip((np.arange(-e, h + e) + .5) / h, 0, 1)[:, None].repeat(w + 2 * e, 1) * (s1 - s0)
    t = 2 * np.pi * uu; ca, sb = -np.cos(t), np.sin(t); p = 2.0 / n_exp
    atlas[y0 - e:y0 + h + e, x0 - e:x0 + w + e] = fn(ca, sb, np.sign(ca) * np.abs(ca) ** p, np.sign(sb) * np.abs(sb) ** p, s)

def tex_body(use_side):
    def fn(ca, sb, cas, sbs, z):
        rf = np.clip(F['bot'] - z * SF, F['top'], F['bot'] - 1); rb = rows_back(z); rs = rows_side(z)
        front = sample(F['C'][idx(rf)] + sbs * F['HW'][idx(rf)] * K, rf); back = sample(B['C'][idx(rb)] - sbs * B['HW'][idx(rb)] * K, rb)
        if not use_side: w = step((ca + .3) / .6)[..., None]; return front * w + back * (1 - w)
        side = sample(P['C'][idx(rs)] - P['facing'] * cas * P['HD'][idx(rs)] * K, rs)
        ws = step((np.abs(sb) - .74) / .2)[..., None]; w = step((ca + .2) / .4)[..., None]
        return side * ws + (front * w + back * (1 - w)) * (1 - ws)
    return fn
def tex_leg(ca, sb, cas, sbs, z):
    rf = np.clip(F['bot'] - np.maximum(z, .02) * SF, F['yc'] + 3, F['bot'] - 1); rb = np.clip(rows_back(z), B['yc'] + 3, B['bot'] - 1); rs = rows_side(np.minimum(z, Z_CROTCH - .01))
    front = sample(F['CL'][idx(rf)] + sbs * F['HL'][idx(rf)] * K, rf); back = sample(B['CL'][idx(rb)] - sbs * B['HL'][idx(rb)] * K, rb)
    side = sample(LC[idx(rs)] - P['facing'] * cas * LD[idx(rs)] * K, rs)
    ws = (step((sb - .74) / .2) * step((z - .10) / .06))[..., None]; w = step((ca + .2) / .4)[..., None]   # 侧面图只贴在腿的外侧，鞋不用
    boot = (1 - .3 * step((.21 - z) / .04))[..., None]                 # 图里的靴子带着棚拍的高光，进了游戏偏灰，压暗一点
    return (side * ws + (front * w + back * (1 - w)) * (1 - ws)) * boot
def tex_arm(ca, sb, cas, sbs, m):
    f = (m - arm_m(T_START)) / (arm_m(T_END) - arm_m(T_START)); out = []
    for V in (F, B):
        t = V['t_start'] + f * (V['t_end'] - V['t_start']); i = np.clip(np.round(t / 2).astype(int), 0, len(V['tt']) - 1)
        lateral = V['off'][i] + sbs * V['half'][i] * K
        out.append(sample(V['A'][0] + V['d'][0] * t + V['n'][0] * lateral, V['A'][1] + V['d'][1] * t + V['n'][1] * lateral))
    w = step((ca + .35) / .7)[..., None]; return out[0] * w + out[1] * (1 - w)
def tex_hand(ca, sb, cas, sbs, u):
    """手背取正面图里拳头的上半截（手套背面），手心取背面图里的。图里的拳头是横着量的，这里按手的宽度方向去取。"""
    frac = .12 + np.clip(u / PALM, 0, 1) * .38; out = []
    for V in (F, B):
        t = V['t_wr'] + frac * (V['t_end'] - V['t_wr']); i = np.clip(np.round(t / 2).astype(int), 0, len(V['tt']) - 1)
        lateral = V['off'][i] - sbs * V['half'][i] * K * .9
        out.append(sample(V['A'][0] + V['d'][0] * t + V['n'][0] * lateral, V['A'][1] + V['d'][1] * t + V['n'][1] * lateral))
    w = step((ca + .35) / .7)[..., None]; return out[0] * w + out[1] * (1 - w)
# 手套和皮肤的颜色：从图里拳头那一块取
def fist_pixels(V):
    tt_ = np.arange(V['t_wr'], V['t_end'], 1.5)[:, None]; mid = arm_i(V, .5 * (V['t_wr'] + V['t_end']))
    lateral = V['off'][mid] + np.linspace(-.8, .8, 31)[None, :] * V['half'][mid]
    return sample(V['A'][0] + V['d'][0] * tt_ + V['n'][0] * lateral, V['A'][1] + V['d'][1] * tt_ + V['n'][1] * lateral).reshape(-1, 3)
fist = np.concatenate([fist_pixels(F), fist_pixels(B)])
is_skin = (fist[:, 0] - fist[:, 2] > .10) & (fist.mean(1) > .30)
SKIN = np.median(fist[is_skin], 0) if is_skin.sum() > 40 else np.array([.72, .52, .42], np.float32)
GLOVE = np.median(fist[fist.mean(1) < .22], 0) if (fist.mean(1) < .22).sum() > 40 else np.array([.07, .07, .08], np.float32)
print('COLORS glove %s skin %s (%d skin samples)' % (np.round(GLOVE, 2), np.round(SKIN, 2), is_skin.sum()))
def tex_finger(ca, sb, cas, sbs, s):
    """半指手套：指根一节是手套，往外是皮肤；关节处有一道暗纹，指背最前面是指甲。"""
    shade = (.9 + .1 * ca)[..., None]
    crease = 1 - .22 * (np.exp(-((s - .47) / .018) ** 2) + np.exp(-((s - .76) / .018) ** 2)) * (ca > -.2)
    nail = step((s - .86) / .02) * step((ca - .55) / .2) * (1 - step((s - .97) / .02))
    skin = SKIN[None, None, :] * shade * crease[..., None] * (1 + .16 * nail[..., None])
    glove = GLOVE[None, None, :] * (.85 + .3 * (np.sin(s * 150) * .5 + .5) * .3)[..., None] * shade
    edge = step((s - .40) / .012)[..., None]; seam = (np.exp(-((s - .395) / .012) ** 2))[..., None]
    return (glove * (1 - edge) + skin * edge) * (1 - .35 * seam)
bake('hand', 2.8, tex_hand); bake('finger', 2.0, tex_finger)
bake('torso', N_TORSO, tex_body(False)); bake('head', N_HEAD, tex_body(True)); bake('leg', N_LEG, tex_leg); bake('arm', N_ARM, tex_arm)
image = save_rgb(atlas, os.path.join(PREVIEW, 'atlas.png'))

# 凹凸贴图（法线贴图）和粗糙度贴图：从颜色贴图里推出来。
#   · 黑色的装备（背心、弹匣包、腰带、护膝、绑带、头盔）比蓝色的布高出一层，边上有一道坡；
#   · 再叠上明暗的细节：暗的缝、织带之间的沟是凹的。
# 这是「照片转法线」的通常做法，不是真的量出来的高度，但灯一照，装备的边、缝、布纹就有了立体感。
def blur(a, sigma):
    r = max(1, int(round((math.sqrt(4 * sigma * sigma + 1) - 1) / 2)))
    for _ in range(3):
        for axis in (0, 1):
            c = np.cumsum(np.concatenate([np.zeros_like(np.take(a, [0], axis)), a], axis), axis, dtype=np.float64)
            n = a.shape[axis]; lo = np.clip(np.arange(n) - r, 0, n); hi = np.clip(np.arange(n) + r + 1, 0, n)
            a = ((np.take(c, hi, axis) - np.take(c, lo, axis)) / np.expand_dims(hi - lo, 1 - axis)).astype(np.float32)
    return a
normal = np.zeros((ATLAS, ATLAS, 3), np.float32); normal[..., :] = (.5, .5, 1); orm = np.zeros((ATLAS, ATLAS, 3), np.float32); orm[..., 0] = 1; orm[..., 1] = .9
NORMAL_GAIN = float(arg('--bump', '3.0'))
for name, (x0, y0, w, h) in REG.items():
    R, e = 24, 4
    tile = np.pad(np.pad(atlas[y0:y0 + h, x0:x0 + w], ((R, R), (0, 0), (0, 0)), mode='edge'), ((0, 0), (R, R), (0, 0)), mode='wrap')   # 左右是绕一圈接上的
    lum_ = tile.mean(2); tint = blur(tile[..., 2] - tile[..., 0], 3) / (blur(lum_, 3) + .02)      # 偏蓝多少（相对亮度）：蓝布约 0.3，黑装备约 0，皮肤是负的
    skin = np.clip((-.12 - tint) / .1, 0, 1); gear = np.clip((.17 - tint) / .1, 0, 1) * (1 - skin)   # 先抹匀再判断：原图压缩留下的小方块不会被当成装备
    soft = blur(lum_, 6)
    height = (0 if name == 'finger' else 1.0) * blur(gear, 1.5) + .9 * np.clip((blur(lum_, 1.0) - soft) / (soft + .2), -.5, .5)
    gx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * .5 * NORMAL_GAIN; gy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * .5 * NORMAL_GAIN
    length = np.sqrt(gx * gx + gy * gy + 1)
    n_tile = np.stack([.5 - .5 * gx / length, .5 + .5 * gy / length, .5 + .5 / length], 2)      # 贴图的 V 朝上，图的行朝下，所以 Y 分量反一下
    rough = .93 - .11 * gear - .25 * skin
    if name == 'leg': rough -= .04 * gear * step((.2 - (RANGE['leg'][0] + np.arange(-R, h + R)[:, None] / h * (RANGE['leg'][1] - RANGE['leg'][0]))) / .04)   # 皮鞋比织物亮
    if name == 'head': rough -= .14 * gear * step((np.arange(-R, h + R)[:, None] / h - .42) / .1)   # 头盔比织物亮
    cut = lambda a: a[R - e:R + h + e, R - e:R + w + e]
    normal[y0 - e:y0 + h + e, x0 - e:x0 + w + e] = cut(n_tile); orm[y0 - e:y0 + h + e, x0 - e:x0 + w + e, 1] = cut(np.clip(rough, .25, 1))
normal_image = save_rgb(normal, os.path.join(PREVIEW, 'atlas-normal.png')); normal_image.colorspace_settings.name = 'Non-Color'
orm_image = save_rgb(orm.reshape(ATLAS // 2, 2, ATLAS // 2, 2, 3).mean((1, 3)), os.path.join(PREVIEW, 'atlas-rough.png')); orm_image.colorspace_settings.name = 'Non-Color'

material = bpy.data.materials.new(NAME); material.use_nodes = True
nodes, links = material.node_tree.nodes, material.node_tree.links
bsdf = next(n for n in nodes if n.type == 'BSDF_PRINCIPLED'); bsdf.inputs['Roughness'].default_value = .86; bsdf.inputs['Metallic'].default_value = 0
tex = nodes.new('ShaderNodeTexImage'); tex.image = image; links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
if '--flat' not in argv:
    tn = nodes.new('ShaderNodeTexImage'); tn.image = normal_image; nm = nodes.new('ShaderNodeNormalMap')
    links.new(tn.outputs['Color'], nm.inputs['Color']); links.new(nm.outputs['Normal'], bsdf.inputs['Normal'])
    tr = nodes.new('ShaderNodeTexImage'); tr.image = orm_image; sep = nodes.new('ShaderNodeSeparateColor')
    links.new(tr.outputs['Color'], sep.inputs['Color']); links.new(sep.outputs['Green'], bsdf.inputs['Roughness']); links.new(sep.outputs['Blue'], bsdf.inputs['Metallic'])
mesh.materials.append(material)
modifier = body.modifiers.new('Armature', 'ARMATURE'); modifier.object = arm; body.parent = arm

# ───────────────────────── 5. 动作 ─────────────────────────
RX = lambda a: Quaternion((1, 0, 0), a); RY = lambda a: Quaternion((0, 1, 0), a); RZ = lambda a: Quaternion((0, 0, 1), a)
smooth = lambda x: x * x * (3 - 2 * x)
SCALE = (L1 + L2) / .84
WALK = dict(stance=.62, yF=.25, yB=-.27, H=.07, c=.030, b=.020, lean=3 * DEG, yaw=5 * DEG, arm=18 * DEG, elbow=14 * DEG, elbowSwing=10 * DEG, heel=22 * DEG, strike=10 * DEG)
RUN = dict(stance=.38, yF=.24, yB=-.42, H=.26, c=.050, b=.028, lean=12 * DEG, yaw=9 * DEG, arm=42 * DEG, elbow=80 * DEG, elbowSwing=10 * DEG, heel=40 * DEG, strike=0)
ARM_DOWN = 78 * DEG
R0 = {'Left': RY(ARM_ALPHA), 'Right': RY(-ARM_ALPHA)}             # 平举（动作是按平举写的）到图里这个姿势差多少

def leg_pose(p, hip_z, P_):
    s = P_['stance']
    if p < s:
        u = p / s; y = P_['yF'] + (P_['yB'] - P_['yF']) * u; lift = 0
        pitch = P_['strike'] * max(0, 1 - u / .15) - P_['heel'] * (smooth((u - .65) / .35) if u > .65 else 0)
    else:
        q = (p - s) / (1 - s); y = P_['yB'] + (P_['yF'] - P_['yB']) * smooth(q); pitch = -P_['heel'] + (P_['heel'] + P_['strike']) * smooth(q)
        lift = P_['H'] * math.sin(math.pi * q) - .11 * math.sin(max(0, -pitch)) + .11 * math.sin(P_['heel']) * (1 - q) ** 2
    y *= SCALE; dz = Z_ANKLE + (lift + .11 * math.sin(max(0, -pitch))) * SCALE - hip_z
    d = min(math.hypot(y, dz), (L1 + L2) * .998)
    knee = math.acos(max(-1, min(1, (L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2))))
    thigh = math.atan2(y, -dz) + math.acos(max(-1, min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)))); flex = math.pi - knee
    return RX(-thigh), RX(flex), RX(-pitch + thigh - flex)
def gait(phase, P_):
    hip_z = Z_HIP - (P_['c'] + P_['b'] * math.cos(4 * math.pi * phase)) * SCALE; swing = math.cos(2 * math.pi * phase)
    pose = {'Hips': RZ(-P_['yaw'] * swing), 'Spine': RX(P_['lean']), 'Spine1': RZ(1.7 * P_['yaw'] * swing), 'Head': RX(-P_['lean'] * .6)}
    for n, sign, offset in (('Left', 1, 0), ('Right', -1, .5)):
        pose[n + 'UpLeg'], pose[n + 'Leg'], pose[n + 'Foot'] = leg_pose((phase + offset) % 1, hip_z, P_); a = sign * swing
        pose[n + 'Arm'] = RX(P_['arm'] * a - .25 * P_['lean']) @ RY(sign * ARM_DOWN)
        pose[n + 'ForeArm'] = RZ(-sign * (P_['elbow'] + P_['elbowSwing'] * (1 - a) * .5))
    return pose, Vector((0, 0, hip_z - Z_HIP))
def idle(phase, _=None):
    breath = math.sin(2 * math.pi * phase)
    pose = {'Spine1': RX(.012 * breath), 'Spine2': RX(.008 * breath), 'Head': RZ(.012 * math.sin(2 * math.pi * phase + 1))}
    for n, sign in (('Left', 1), ('Right', -1)):
        pose[n + 'Arm'] = RX(-4 * DEG) @ RY(sign * (ARM_DOWN + (-1 + .4 * breath) * DEG)); pose[n + 'ForeArm'] = RZ(-sign * 14 * DEG)
    return pose, Vector((0, 0, .0015 * breath))
def apply_pose(pose, hips):
    """pose 里每根骨头给的是「相对父骨头、按两臂平举站直时的方向说的转动」，这里换算成 Blender 要的骨头自身坐标。"""
    for pb in arm.pose.bones:
        L = pose.get(pb.name, Quaternion()); side = 'Left' if pb.name.startswith('Left') else 'Right'
        if pb.name in pose and pb.name.endswith('Arm') and 'Fore' not in pb.name: L = L @ R0[side].inverted()
        elif 'ForeArm' in pb.name or 'Hand' in pb.name: L = R0[side] @ L @ R0[side].inverted()
        r = REST[pb.name]; pb.rotation_quaternion = r.inverted() @ L @ r
    arm.pose.bones['Hips'].location = REST['Hips'].inverted() @ hips

# ───────────────────────── 6. 预览图 ─────────────────────────
def setup_render():
    world = bpy.data.worlds.new('preview'); world.use_nodes = True; scene.world = world
    background = world.node_tree.nodes['Background']; background.inputs[0].default_value = (.78, .8, .83, 1); background.inputs[1].default_value = 1.15
    sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN')); sun.data.energy = 2.2; sun.data.angle = .2
    sun.rotation_euler = (50 * DEG, 0, 35 * DEG); scene.collection.objects.link(sun)
    fill = bpy.data.objects.new('fill', bpy.data.lights.new('fill', 'SUN')); fill.data.energy = 1.0; fill.rotation_euler = (60 * DEG, 0, -140 * DEG); scene.collection.objects.link(fill)
    gm_ = bpy.data.meshes.new('ground'); gm_.from_pydata([(-9, -9, 0), (9, -9, 0), (9, 9, 0), (-9, 9, 0)], [], [(0, 1, 2, 3)])
    ground = bpy.data.objects.new('ground', gm_); scene.collection.objects.link(ground)
    gm = bpy.data.materials.new('ground'); gm.use_nodes = True
    next(n for n in gm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value = (.5, .5, .5, 1); gm_.materials.append(gm)
    cd = bpy.data.cameras.new('camera'); cam = bpy.data.objects.new('camera', cd); scene.collection.objects.link(cam); scene.camera = cam
    scene.render.engine = 'CYCLES'; scene.cycles.device = 'CPU'; scene.cycles.samples = 48; scene.cycles.use_denoising = True
    scene.render.image_settings.file_format = 'PNG'; scene.view_settings.view_transform = 'Standard'
    return cam, cd
def shot(cam, cd, name, location, target, size, lens=60):
    cam.location = location; cd.lens = lens; cam.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    scene.render.resolution_x, scene.render.resolution_y = size; scene.render.resolution_percentage = 100
    scene.render.filepath = os.path.join(PREVIEW, name); bpy.ops.render.render(write_still=True); return scene.render.filepath + '.png'
def strip(paths, out):
    tiles = [load_rgb(p) for p in paths]; save_rgb(np.concatenate(tiles, 1), os.path.join(PREVIEW, out))
    for p in paths: os.remove(p)
if not NO_RENDER:
    t = time.time(); cam, cd = setup_render()
    apply_pose({}, Vector((0, 0, 0))); bpy.context.view_layer.update()
    strip([shot(cam, cd, 'tmp-' + n, loc, (0, 0, .93), (520, 860)) for n, loc in (('f', (0, -5.2, 1.0)), ('s', (-5.2, 0, 1.0)), ('b', (0, 5.2, 1.0)))], 'bind.png')
    hand_at = WRIST + ARM_D * .08
    strip([shot(cam, cd, 'tmp-hand', hand_at + Vector((.20, -.40, .14)), hand_at, (560, 560), 75), shot(cam, cd, 'tmp-palm', hand_at - ARM_B * .42 + Vector((0, -.16, 0)), hand_at, (560, 560), 75),
           shot(cam, cd, 'tmp-boot', (.80, -.80, .34), (leg_x(.1), -.06, .09), (560, 560), 70), shot(cam, cd, 'tmp-boot2', (1.2, .15, .16), (leg_x(.1), -.06, .09), (560, 560), 70)], 'hands-boots.png')
    strip([shot(cam, cd, 'tmp-g1', (-1.9, -.25, 1.25), (0, -.05, 1.15), (560, 560), 60), shot(cam, cd, 'tmp-g2', (-1.1, -1.25, 1.35), (0, 0, 1.15), (560, 560), 60),
           shot(cam, cd, 'tmp-g3', (.9, 1.5, 1.3), (0, 0, 1.1), (560, 560), 60), shot(cam, cd, 'tmp-g4', (-1.5, -.5, .55), (0, -.03, .5), (560, 560), 60)], 'gear.png')
    apply_pose(*idle(.25)); bpy.context.view_layer.update()
    strip([shot(cam, cd, 'tmp-' + n, loc, (0, 0, .93), (460, 800)) for n, loc in (('f', (1.4, -4.6, 1.3)), ('s', (4.7, -.9, 1.25)), ('b', (-1.7, 4.4, 1.35)))], 'idle.png')
    strip([shot(cam, cd, 'tmp-face', (.3, -1.0, 1.72), (0, 0, 1.66), (560, 560), 70), shot(cam, cd, 'tmp-chest', (.55, -1.5, 1.4), (0, 0, 1.22), (560, 560), 60),
           shot(cam, cd, 'tmp-legs', (.6, -1.9, .7), (0, 0, .45), (560, 560), 60)], 'closeup.png')
    for label, P_ in (('walk', WALK), ('run', RUN)):
        paths = []
        for i in range(6):
            apply_pose(*gait(i / 6, P_)); bpy.context.view_layer.update()
            paths.append(shot(cam, cd, 'tmp-%s-%d' % (label, i), (5.2, -1.2, 1.05), (0, 0, .9), (320, 560)))
        strip(paths, label + '.png')
    print('RENDER %.0f s' % (time.time() - t))

# ───────────────────────── 7. 动作片段 + 导出 ─────────────────────────
arm.animation_data_create()
def clip(name, frames, fn, P_=None):
    action = bpy.data.actions.new(name); arm.animation_data.action = action
    for frame in range(frames + 1):
        apply_pose(*(fn(frame / frames, P_) if fn else ({}, Vector((0, 0, 0)))))
        for pb in arm.pose.bones: pb.keyframe_insert('rotation_quaternion', frame=frame)
        arm.pose.bones['Hips'].keyframe_insert('location', frame=frame)
    track = arm.animation_data.nla_tracks.new(); track.name = name; arm.animation_data.action = None
    s = track.strips.new(name, 0, action)
    if hasattr(s, 'action_slot') and s.action_slot is None and len(action.slots): s.action_slot = action.slots[0]
clip('TPose', 1, None); clip('Idle', 90, idle); clip('Walk', 32, gait, WALK); clip('Run', 22, gait, RUN)
apply_pose({}, Vector((0, 0, 0)))
for o in scene.objects: o.select_set(o in (arm, body))
bpy.context.view_layer.objects.active = arm
path = os.path.join(OUT, NAME + '.glb')
options = dict(filepath=path, export_format='GLB', use_selection=True, export_yup=True, export_skins=True, export_animations=True,
               export_animation_mode='NLA_TRACKS', export_force_sampling=True, export_optimize_animation_size=False,
               export_optimize_animation_keep_anim_armature=True, export_image_format='JPEG', export_def_bones=False)
try: bpy.ops.export_scene.gltf(**options, export_jpeg_quality=90)
except TypeError: bpy.ops.export_scene.gltf(**options)
print('DONE %s, %d bytes, %d tris, %.0f s' % (path, os.path.getsize(path), tris, time.time() - started))
if '--debug-head' in argv:
    for z in np.linspace(Z_NECK, Z_TOP - .004, 18):
        print('HEAD z %.3f  x %+.3f  halfwidth %.3f  y %+.3f  halfdepth %.3f' % (z, (F['C'][rowF(z)] - F['cx']) / SF, F['HW'][rowF(z)] / SF, side_y(z), side_d(z)))
