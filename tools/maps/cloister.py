# -*- coding: utf-8 -*-
"""
原创地图「回廊」（fy_cloister）。整张图是这个脚本生成的：不读任何外部模型、贴图。

  blender -b -P tools/maps/cloister.py -- [--draft] [--no-bake] [--out 目录]

  --draft    光照图先粗算一遍（十几秒），调布局、调灯的时候用
  --no-bake  不算光照（全图一样亮），只看形状
输出（三角网格地图的格式，画面见 src/render/meshWorld.ts，碰撞见 src/game/meshCollision.ts）：
  fw-map.glb        画面：按材质合并，两套贴图坐标（第二套是光照图的），贴图嵌在里面
  fw-lightmap.png   Blender（Cycles）烘焙的光照
  fw-collision.bin  碰撞用的三角形（每个 9 个 Float32）
  fw-map.json       出生点、范围、天空颜色
  plan.png          俯视的平面图（检查布局用，游戏不读）
之后再跑 npx tsx tools/maps/build-nav.ts public/assets/maps/cloister --centered 生成机器人寻路。

布局（单位：米；x 朝东，z 朝北，y 朝上）：
  一圈带屋顶的回廊（地面 y=0）围着一个下沉 1.5 米的露天中庭，中庭正中一座碉堡挡住两边出生点之间的视线。
  蓝队出生在西廊，红队出生在东廊；从出生点出发有三条路：北廊、南廊、正门下台阶进中庭。北廊、南廊正中各有一道台阶下中庭。
  **整张图绕中心转 180 度和自己重合**（(x,z) → (-x,-z)），所以两队看到的、走的路、掩体的位置完全一样；
  光也是对称的：太阳在正头顶，灯成对摆。
坐标就是游戏里的坐标（three.js：右手系，y 朝上）；进 Blender 烘焙时转成它的 z 朝上。
"""
import sys, os, json, math, struct, zlib, time
import numpy as np
import bpy

argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
DRAFT, NO_BAKE = '--draft' in argv, '--no-bake' in argv
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = argv[argv.index('--out') + 1] if '--out' in argv else os.path.join(HERE, '..', '..', 'public', 'assets', 'maps', 'cloister')
OUT = os.path.abspath(OUT); os.makedirs(OUT, exist_ok=True)

# ── 尺寸 ──────────────────────────────────────────────────
HX, HZ, CW = 21.0, 14.0, 4.5            # 外墙内侧到中心的距离（东西、南北），回廊的宽
YX, YZ = HX - CW, HZ - CW                # 中庭的半长、半宽
YD = -1.5                                # 中庭地面
CH = 3.4                                 # 回廊天花板
WT, RT, SINK = 0.6, 0.35, 0.05           # 外墙厚、屋顶厚、墙脚往地面里埋多少（免得接缝漏光）
GATE = 1.6                               # 正门、台阶口的半宽
SIDES = 'x- x+ z- z+'
ALL = 'x- x+ y- y+ z- z+'

# ── 灯光（烘焙用）和光照图的编码 ──────────────────────────
SUN, SKY_LIGHT = 4.5, 1.25               # 太阳、天空的强度（Blender 的单位）
SKY_COLOR = (0.62, 0.76, 1.0)
SUN_COLOR = (1.0, 0.95, 0.86)
LAMP_W = 420.0                           # 回廊顶灯的功率（瓦，Blender 的点光源）
WARM, COOL_BLUE, COOL_RED = (1.0, 0.87, 0.70), (0.66, 0.80, 1.0), (1.0, 0.70, 0.58)
EXPOSURE = 0.62                          # 烘出来的亮度整体乘多少
GAIN = 4.0                               # 光照图里存的是「亮度 ÷ GAIN」，游戏里再乘回来（fw-map.json 的 settings.lightmapGain）
LM_SIZE = 1024                           # 光照图边长
LM_SUPER = 1 if DRAFT else 2             # 烘焙时放大几倍再缩回来
LM_SAMPLES = 24 if DRAFT else 192
LM_PAD = 2

# ── 材质 ──────────────────────────────────────────────────
# tile：一张贴图铺多少米；color：整体染色（线性空间的乘数）；unlit：不吃光照图
MATS = {
    'concrete': dict(tex='concrete', tile=(2.0, 2.0)),
    'tile': dict(tex='tile', tile=(2.0, 2.0)),
    'brick': dict(tex='brick', tile=(1.2, 1.2)),
    'plaster': dict(tex='plaster', tile=(3.0, 3.0)),
    'wood': dict(tex='wood', tile=(2.0, 2.0)),
    'crate': dict(tex='crate'),
    'hazard': dict(tex='hazard', tile=(1.0, 1.0)),
    'metal': dict(tex='metal'),
    'paint_blue': dict(tex='paint', tile=(2.0, 2.0), color=(0.17, 0.36, 0.78)),
    'paint_red': dict(tex='paint', tile=(2.0, 2.0), color=(0.80, 0.20, 0.14)),
    'lamp': dict(tex='lamp', unlit=True, color=WARM),
    'lamp_blue': dict(tex='lamp', unlit=True, color=COOL_BLUE),
    'lamp_red': dict(tex='lamp', unlit=True, color=COOL_RED),
    'sky': dict(tex='sky', unlit=True),
}

# ══ 一、摆东西 ════════════════════════════════════════════
SYM = {'none': [(1, 1)], 'rot': [(1, 1), (-1, -1)], 'mx': [(1, 1), (-1, 1)], 'mz': [(1, 1), (1, -1)], 'd2': [(1, 1), (-1, 1), (1, -1), (-1, -1)]}
boxes, extra_tris, lights, seen = [], [], [], set()

def team_mat(mat, x):
    if '@team' not in mat:
        return mat
    assert abs(x) > 1e-6, '带队伍颜色的东西不能正好跨在中线上：' + mat
    return mat.replace('@team', '_blue' if x < 0 else '_red')

def box(x0, y0, z0, x1, y1, z1, mat, faces=ALL, sym='none', collide=True, solid=True, fit=False, mats=None, lm=1.0):
    """一个长方体。faces：要画哪几个面；mats：个别面换材质；solid：算不算实心（用来判断别的面是不是被它挡死了）；lm：光照图的精度倍数"""
    for sx, sz in SYM[sym]:
        ax0, ax1 = (x0, x1) if sx > 0 else (-x1, -x0)
        az0, az1 = (z0, z1) if sz > 0 else (-z1, -z0)
        swap = lambda f: ('x+' if f == 'x-' else 'x-' if f == 'x+' else f) if sx < 0 and f[0] == 'x' else ('z+' if f == 'z-' else 'z-' if f == 'z+' else f) if sz < 0 and f[0] == 'z' else f
        cx = (ax0 + ax1) / 2
        key = (round(ax0, 3), round(y0, 3), round(az0, 3), round(ax1, 3), round(y1, 3), round(az1, 3), mat)
        if key in seen:
            continue
        seen.add(key)
        fm = {swap(f): team_mat(mat, cx) for f in (faces or '').split()}
        for f, m in (mats or {}).items():
            if swap(f) in fm:
                fm[swap(f)] = team_mat(m, cx)
        boxes.append(dict(b=(ax0, y0, az0, ax1, y1, az1), faces=fm, collide=collide, solid=solid, fit=fit, lm=lm))

def crate(cx, cz, s, y0, sym='rot', h=None):
    box(cx - s / 2, y0, cz - s / 2, cx + s / 2, y0 + (h or s), cz + s / 2, 'crate', ALL, sym, fit=True)

def tris(points, sym):
    """只参与碰撞的三角形（台阶上铺的斜坡）"""
    for sx, sz in SYM[sym]:
        key = ('t', sx, sz, tuple(round(v, 3) for p in points for v in p))
        moved = [(p[0] * sx, p[1], p[2] * sz) for p in points]
        k2 = tuple(sorted(tuple(round(v, 3) for v in p) for p in moved))
        if k2 in seen:
            continue
        seen.add(k2); extra_tris.append(moved)

def lamp(x, y, z, kind, watts, sym, fixture):
    """一盏灯：fixture 是灯具那个发亮的小盒子（不参与碰撞），光源放在 (x,y,z)"""
    for sx, sz in SYM[sym]:
        px, pz = x * sx, z * sz
        key = ('l', round(px, 3), round(y, 3), round(pz, 3))
        if key in seen:
            continue
        seen.add(key)
        color = WARM if kind == 'warm' else COOL_BLUE if px < 0 else COOL_RED
        lights.append(dict(p=(px, y, pz), color=color, watts=watts))
    mat = 'lamp' if kind == 'warm' else 'lamp@team'
    box(*fixture, mat, ALL, sym, collide=False, solid=False, fit=True)

def build():
    # 地面：中庭一整块；回廊四块
    box(-YX, YD - .3, -YZ, YX, YD, YZ, 'concrete', 'y+')
    box(-HX, YD - .3, YZ, HX, 0, HZ, 'tile', 'y+', 'mz')
    box(-HX, YD - .3, -YZ, -YX, 0, YZ, 'tile', 'y+', 'mx')
    # 中庭四周的挡土墙（只画，碰撞由回廊地面那几块管），台阶的位置空出来
    box(-YX, YD, YZ, -GATE, -SINK, YZ + .2, 'brick', 'z-', 'd2', collide=False, solid=False)
    box(-YX - .2, YD, -YZ, -YX, -SINK, -GATE, 'brick', 'x+', 'd2', collide=False, solid=False)
    # 外墙：下面 1.1 米刷本方的颜色（西半蓝、东半红，南北墙在正中换色），上面是抹灰
    for y0, y1, mat in ((-SINK, 1.1, 'paint@team'), (1.1, CH, 'plaster')):
        box(-HX, y0, HZ, 0, y1, HZ + WT, mat, 'z-', 'd2')
        box(-HX - WT, y0, -HZ, -HX, y1, HZ, mat, 'x+', 'mx')
    # 屋顶。北廊、南廊各两个天窗（x=±7.5），东西廊正门里面各一个
    roof = dict(lm=.5, mats={'z-': 'concrete', 'x+': 'concrete', 'x-': 'concrete', 'z+': 'concrete'})
    box(-HX - WT, CH, YZ - .3, -8.75, CH + RT, HZ + WT, 'wood', 'y- z- x+', 'd2', **roof)
    box(-8.75, CH, YZ - .3, -6.25, CH + RT, 10.5, 'wood', 'y- z- z+', 'd2', **roof)
    box(-8.75, CH, 13.0, -6.25, CH + RT, HZ + WT, 'wood', 'y- z-', 'd2', **roof)
    box(-6.25, CH, YZ - .3, 0, CH + RT, HZ + WT, 'wood', 'y- z- x-', 'd2', **roof)
    box(-HX - WT, CH, 1.25, -YX + .3, CH + RT, YZ - .3, 'wood', 'y- x+ z-', 'd2', **roof)
    box(-HX - WT, CH, -1.25, -20.0, CH + RT, 1.25, 'wood', 'y- x+', 'mx', **roof)
    box(-17.5, CH, -1.25, -YX + .3, CH + RT, 1.25, 'wood', 'y- x+ x-', 'mx', **roof)
    # 横梁
    for k in range(-6, 7):
        box(3.0 * k - .125, CH - .3, YZ, 3.0 * k + .125, CH, HZ, 'wood', 'x- x+ y- z-', 'mz', collide=False, lm=.5)
    for z in (3.0, 6.0):
        box(-HX, CH - .3, z - .125, -YX - .5, CH, z + .125, 'wood', 'z- z+ y-', 'd2', collide=False, lm=.5)
    # 出生点和中庭之间的墙，正中开一道门（3.2 米宽、2.6 米高）
    box(-YX - .5, -SINK, GATE, -YX, CH, YZ, 'brick', 'x- x+ z-', 'd2')
    box(-YX - .5, 2.6, -GATE, -YX, CH, GATE, 'brick', 'x- x+ y-', 'mx', mats={'x+': 'paint@team', 'y-': 'paint@team'})
    # 出生的那一段和转角之间的隔墙，各开一道门（2.3 米宽）
    box(-HX, -SINK, YZ - .2, -20.15, CH, YZ + .2, 'plaster', 'z- z+ x+', 'd2')
    box(-17.85, -SINK, YZ - .2, -YX, CH, YZ + .2, 'plaster', 'z- z+ x-', 'd2')
    box(-20.15, 2.6, YZ - .2, -17.85, CH, YZ + .2, 'plaster', 'z- z+ y-', 'd2')
    # 北廊、南廊朝中庭的一侧：柱子，柱子之间是 1 米高的矮墙（蹲下能躲，也能翻过去跳进中庭），正中留出台阶口
    px = (1.85, 6.5, 11.5, 16.25)
    for p in px:
        box(-p - .25, -SINK, YZ, -p + .25, CH, YZ + .5, 'concrete', SIDES, 'd2')
        box(-p - .35, CH - .25, YZ - .1, -p + .35, CH, YZ + .6, 'concrete', SIDES + ' y-', 'd2', collide=False, lm=.5)
    for a, b in zip(px[:-1], px[1:]):
        box(-b + .25, -SINK, YZ, -a - .25, 1.0, YZ + .3, 'plaster', 'z- z+ y+', 'd2')
    # 台阶：画面上是 6 级（每级高 0.25、深 0.5），碰撞上铺一块斜坡，走起来不一顿一顿的
    for i in range(5):
        box(-GATE, YD, YZ - .5 * (i + 1), GATE, -.25 * (i + 1), YZ - .5 * i, 'concrete', 'y+ z- x- x+', 'mz', collide=False)
        box(-YX + .5 * i, YD, -GATE, -YX + .5 * (i + 1), -.25 * (i + 1), GATE, 'concrete', 'y+ x+ z- z+', 'mx', collide=False)
    box(-GATE, -.25, YZ, GATE, 0, YZ + .2, 'concrete', 'z-', 'mz', collide=False, solid=False)
    box(-YX - .2, -.25, -GATE, -YX, 0, GATE, 'concrete', 'x+', 'mx', collide=False, solid=False)
    a1, a2, b1, b2, c1, c2 = (-GATE, -.125, YZ), (GATE, -.125, YZ), (-GATE, YD, YZ - 2.75), (GATE, YD, YZ - 2.75), (-GATE, YD, YZ), (GATE, YD, YZ)
    for t in ((a1, a2, b2), (a1, b2, b1), (a1, b1, c1), (a2, c2, b2)):
        tris(t, 'mz')
    a1, a2, b1, b2, c1, c2 = (-YX, -.125, -GATE), (-YX, -.125, GATE), (-YX + 2.75, YD, -GATE), (-YX + 2.75, YD, GATE), (-YX, YD, -GATE), (-YX, YD, GATE)
    for t in ((a1, a2, b2), (a1, b2, b1), (a1, b1, c1), (a2, c2, b2)):
        tris(t, 'mx')
    # 台阶口地上的黄黑警示条
    box(-GATE, 0, YZ, GATE, .015, YZ + .3, 'hazard', 'y+', 'mz', collide=False, solid=False)
    box(-YX - .5, 0, -GATE, -YX, .015, GATE, 'hazard', 'y+', 'mx', collide=False, solid=False)
    # 中庭正中的碉堡：挡住两个正门之间、两个出生点之间的视线
    box(-3.5, YD, -3.0, 3.5, 2.2, 3.0, 'brick', SIDES)
    box(-3.8, 2.2, -3.3, 3.8, 2.5, 3.3, 'concrete', ALL)
    box(-3.55, YD, -.6, -3.5, YD + 2.1, .6, 'metal', 'x-', 'mx', collide=False, solid=False, fit=True)
    box(-3.6, YD, -3.1, 3.6, YD + .35, 3.1, 'concrete', SIDES + ' y+', collide=False, lm=.6)
    # 中庭里的掩体（转 180 度成对）
    crate(-9.5, 5.5, 1.5, YD); crate(-8.15, 5.0, 1.0, YD)            # 北路靠蓝方一侧的箱子堆 ↔ 南路靠红方
    box(-7.75, YD, -6.0, -7.25, YD + 1.1, -3.0, 'concrete', ALL, 'rot', mats={'x-': 'hazard', 'x+': 'hazard'})   # 路障
    crate(3.4, 7.7, 1.2, YD)                                           # 北台阶脚边
    crate(-12.4, 2.75, 1.3, YD)                                        # 正门台阶下来的右手边
    crate(-13.6, -6.9, 1.2, YD); crate(-13.6, -8.1, 1.2, YD, h=.8)     # 中庭角落
    # 回廊里的掩体
    crate(-6.0, 13.35, 1.2, 0); crate(-4.8, 13.45, 1.0, 0)            # 北廊靠外墙 ↔ 南廊
    crate(10.5, 10.4, 1.2, 0)                                          # 北廊靠矮墙 ↔ 南廊
    crate(-20.3, 13.3, 1.2, 0, 'd2')                                   # 四个转角各一个
    # 灯：回廊顶灯（暖色），出生的那一段是本方颜色的冷光，碉堡四面各一盏
    for x in (1.5, 13.5):
        lamp(-x, CH - .35, 11.75, 'warm', LAMP_W, 'd2', (-x - .3, CH - .07, 11.45, -x + .3, CH, 12.05))
    lamp(-18.75, CH - .35, 11.75, 'warm', LAMP_W * .8, 'd2', (-19.05, CH - .07, 11.45, -18.45, CH, 12.05))
    lamp(-19.0, CH - .35, 4.5, 'team', LAMP_W, 'd2', (-19.3, CH - .07, 4.2, -18.7, CH, 4.8))
    lamp(0, 1.45, 3.45, 'warm', LAMP_W * .5, 'mz', (-.3, 1.5, 3.0, .3, 1.65, 3.08))
    lamp(-3.95, 1.7, 0, 'warm', LAMP_W * .5, 'mx', (-3.58, 2.0, -.3, -3.5, 2.15, .3))

build()

# 出生点：每队 12 个，红队的就是蓝队的转 180 度
def spawn(x, z):
    # 靠正门的两排朝东（正门外就是中庭），中间两排斜着朝正门，最外两排朝各自那头转角的门
    dx, dz = (1.0, 0.0) if abs(z) < 2 else (-16.75 - x, -z) if abs(z) < 5 else (0.0, 1.0 if z > 0 else -1.0)
    return dict(x=x, y=0.0, z=z, yaw=round(math.atan2(-dx, -dz), 4))      # 游戏里「前方」是 (-sin yaw, -cos yaw)
SPAWN_BLUE = [spawn(x, z) for z in (1.25, -1.25, 3.75, -3.75, 6.25, -6.25) for x in (-19.0, -20.3)]
SPAWN_RED = [dict(x=-s['x'], y=0.0, z=-s['z'], yaw=round(math.atan2(math.sin(s['yaw'] + math.pi), math.cos(s['yaw'] + math.pi)), 4)) for s in SPAWN_BLUE]

# ══ 二、长方体 → 要画的面 ════════════════════════════════
FACE = {  # 面 → (起点, 横边, 竖边)，都用 0/1 表示取长方体的哪一头；横边 × 竖边 = 朝外的方向
    'x+': ((1, 0, 1), (0, 0, -1), (0, 1, 0)), 'x-': ((0, 0, 0), (0, 0, 1), (0, 1, 0)),
    'z+': ((0, 0, 1), (1, 0, 0), (0, 1, 0)), 'z-': ((1, 0, 0), (-1, 0, 0), (0, 1, 0)),
    'y+': ((0, 1, 0), (0, 0, 1), (1, 0, 0)), 'y-': ((0, 0, 0), (1, 0, 0), (0, 0, 1)),
}
NORMAL = {'x+': (1, 0, 0), 'x-': (-1, 0, 0), 'y+': (0, 1, 0), 'y-': (0, -1, 0), 'z+': (0, 0, 1), 'z-': (0, 0, -1)}
solids = [b['b'] for b in boxes if b['solid']]
def inside_solid(p, skip):
    for s in solids:
        if s is skip:
            continue
        if s[0] - 1e-4 < p[0] < s[3] + 1e-4 and s[1] - 1e-4 < p[1] < s[4] + 1e-4 and s[2] - 1e-4 < p[2] < s[5] + 1e-4:
            return True
    return False
faces = []
for bx in boxes:
    b = bx['b']; size = (b[3] - b[0], b[4] - b[1], b[5] - b[2])
    for name, mat in bx['faces'].items():
        o, u, v = FACE[name]; n = NORMAL[name]
        p0 = tuple(b[i] + o[i] * size[i] for i in range(3))
        U = tuple(u[i] * size[i] for i in range(3)); V = tuple(v[i] * size[i] for i in range(3))
        w, h = math.sqrt(sum(c * c for c in U)), math.sqrt(sum(c * c for c in V))
        if w < 1e-6 or h < 1e-6:
            continue
        # 整个面都贴在别的实心东西里（比如箱子的底、叠着的两个面）就不画
        hidden = all(inside_solid(tuple(p0[i] + U[i] * a + V[i] * c + n[i] * .02 for i in range(3)), b) for a in (.01, .5, .99) for c in (.01, .5, .99))
        if hidden:
            continue
        corners = [p0, tuple(p0[i] + U[i] for i in range(3)), tuple(p0[i] + U[i] + V[i] for i in range(3)), tuple(p0[i] + V[i] for i in range(3))]
        info = MATS[mat]
        if bx['fit'] or 'tile' not in info:
            uv0 = [(0, 1), (1, 1), (1, 0), (0, 0)]
        else:
            tu, tv = info['tile']
            uv0 = [((c[2] if name[0] == 'x' else c[0]) / tu, (c[2] / tv if name[0] == 'y' else -c[1] / tv)) for c in corners]
        faces.append(dict(corners=corners, uv0=uv0, mat=mat, w=w, h=h, lm=bx['lm'], n=n))
lit_faces = [f for f in faces if not MATS[f['mat']].get('unlit')]
print('boxes %d, faces %d (lightmapped %d), lights %d' % (len(boxes), len(faces), len(lit_faces), len(lights)))

# ══ 三、贴图（全是算出来的）══════════════════════════════
def vnoise(n, gx, gy, rng):
    a = rng.random((gy, gx)).astype(np.float32)
    def idx(g):
        t = np.arange(n) * g / n; i0 = np.floor(t).astype(np.int64); f = (t - i0).astype(np.float32); f = f * f * (3 - 2 * f)
        return i0 % g, (i0 + 1) % g, f
    y0, y1, fy = idx(gy); x0, x1, fx = idx(gx)
    r = a[y0] * (1 - fy)[:, None] + a[y1] * fy[:, None]
    return r[:, x0] * (1 - fx)[None, :] + r[:, x1] * fx[None, :]
def fbm(n, gx, octaves, rng, gy=None):
    out = np.zeros((n, n), np.float32); amp, total = 1.0, 0.0
    for k in range(octaves):
        out += vnoise(n, min(n, gx * 2 ** k), min(n, (gy or gx) * 2 ** k), rng) * amp; total += amp; amp *= .5
    return out / total
def rgb(v, tint):
    return v[:, :, None] * np.array(tint, np.float32)[None, None, :]

def tex_concrete(rng, n=512):
    v = .57 + (fbm(n, 3, 5, rng) - .5) * .20 + (rng.random((n, n)) - .5) * .035
    v -= np.clip((fbm(n, 2, 3, rng) - .56) * 4, 0, 1) * .07
    img = rgb(v, (1.0, .985, .95))
    img[:3, :] *= .6; img[:, :3] *= .6; img[3:5, :] *= 1.07; img[:, 3:5] *= 1.07       # 2 米一块的缝
    return img
def tex_tile(rng, n=512, k=4):
    # 回廊的地砖：半米一块，砖和砖之间颜色略有差别，砖缝深色
    c = n // k; t = np.arange(n) // c
    tint = rng.random((k, k)).astype(np.float32)[t][:, t]
    v = .47 + (tint - .5) * .07 + (fbm(n, 3, 3, rng) - .5) * .07 + (rng.random((n, n)) - .5) * .02
    img = rgb(v, (1.05, .96, .85))
    m = (np.arange(n) % c) < 4
    grout = np.array([.22, .21, .19], np.float32)
    img[m, :] = grout; img[:, m] = grout
    hi = (np.arange(n) % c) == 4
    img[hi, :] *= 1.12; img[:, hi] *= 1.12
    return img
def tex_brick(rng, n=512, rows=8, cols=4):
    bh, bw = n // rows, n // cols
    y = np.arange(n)[:, None]; x = np.arange(n)[None, :]
    row = y // bh; xo = (x + (row % 2) * (bw // 2)) % n; col = xo // bw
    tint = rng.random((rows, cols)).astype(np.float32)[row, col]
    v = 1 + (tint - .5) * .42 + (fbm(n, 8, 4, rng) - .5) * .28
    img = rgb(v, (.52, .27, .19))
    burnt = tint > .86
    img[burnt] *= np.array([.72, .78, .9], np.float32)
    mortar = ((y % bh) < 4) | ((xo % bw) < 4)
    img[mortar] = rgb(1 + (fbm(n, 16, 3, rng) - .5) * .25, (.63, .60, .54))[mortar]
    edge = (((y % bh) == 4) | ((xo % bw) == 4)) & ~mortar
    img[edge] *= .8
    return img
def tex_plaster(rng, n=512):
    # 抹灰墙：大块的深浅变化要轻，不然一整面墙看着像长了斑
    v = 1 + (fbm(n, 2, 3, rng) - .5) * .09 + (fbm(n, 24, 2, rng) - .5) * .025 + (vnoise(n, 64, 2, rng) - .5) * .025 + (rng.random((n, n)) - .5) * .012
    v -= np.clip((fbm(n, 2, 4, rng) - .62) * 3, 0, 1) * .07
    return rgb(v, (.83, .80, .72))
def tex_wood(rng, n=512, k=8):
    ph = n // k; row = np.arange(n) // ph
    tint = rng.random(k).astype(np.float32)[row][:, None]
    v = 1 + (tint - .5) * .22 + (fbm(n, 2, 5, rng, gy=40) - .5) * .30
    img = rgb(v * np.ones((n, n), np.float32), (.37, .255, .16))
    img[(np.arange(n) % ph) < 2, :] *= .35
    return img
def tex_crate(rng, n=256, k=6):
    y = np.arange(n)[:, None] * np.ones((1, n)); x = np.arange(n)[None, :] * np.ones((n, 1))
    col = (np.arange(n) * k // n)
    tint = rng.random(k).astype(np.float32)[col][None, :]
    v = 1 + (tint - .5) * .26 + (fbm(n, 40, 4, rng, gy=2) - .5) * .42
    img = rgb(v * np.ones((n, n), np.float32), (.60, .43, .25))
    img[:, (np.arange(n) % (n // k)) < 2] *= .45
    b = n // 9
    brace = (np.abs(x - y) < b * .5)
    img[brace] = rgb(.9 + (fbm(n, 6, 4, rng) - .5) * .4, (.56, .40, .23))[brace]
    img[np.abs(np.abs(x - y) - b * .5) < 1.2] *= .5
    frame = (x < b) | (x >= n - b) | (y < b) | (y >= n - b)
    fv = 1 + (fbm(n, 6, 4, rng) - .5) * .4
    img[frame] = rgb(fv, (.50, .35, .20))[frame]
    inner = ((np.abs(x - b) < 1.5) | (np.abs(x - (n - b)) < 1.5)) & (y > b) & (y < n - b) | ((np.abs(y - b) < 1.5) | (np.abs(y - (n - b)) < 1.5)) & (x > b) & (x < n - b)
    img[inner] *= .45
    for cx in (b // 2, n - b // 2):
        for cy in (b // 2, n - b // 2):
            img[(x - cx) ** 2 + (y - cy) ** 2 < 9] = (.16, .15, .14)
    img[0:2, :] *= .5; img[-2:, :] *= .5; img[:, 0:2] *= .5; img[:, -2:] *= .5
    return img
def tex_hazard(rng, n=256):
    y = np.arange(n)[:, None]; x = np.arange(n)[None, :]
    stripe = ((x + y) % (n // 4)) < (n // 8)
    img = np.where(stripe[:, :, None], np.array([.87, .66, .08], np.float32), np.array([.11, .11, .11], np.float32)) * (1 + (fbm(n, 8, 4, rng) - .5) * .3)[:, :, None]
    worn = np.clip((fbm(n, 6, 4, rng) - .6) * 5, 0, 1)[:, :, None]
    return img * (1 - worn) + np.array([.46, .45, .43], np.float32) * worn
def tex_paint(rng, n=256):
    v = .86 + (fbm(n, 4, 3, rng) - .5) * .07
    v[fbm(n, 10, 3, rng) > .72] *= .82                                        # 少量掉漆
    return rgb(v, (1, 1, 1))
def tex_metal(rng, n=256):
    y = np.arange(n)[:, None] * np.ones((1, n)); x = np.arange(n)[None, :] * np.ones((n, 1))
    v = 1 + (fbm(n, 6, 5, rng) - .5) * .35
    img = rgb(v, (.21, .29, .25))
    rust = np.clip((fbm(n, 5, 4, rng) - .62) * 6, 0, 1)[:, :, None]
    img = img * (1 - rust) + np.array([.36, .2, .12], np.float32) * rust
    b = n // 12
    panel = (np.abs(x - b) < 1.5) | (np.abs(x - (n - b)) < 1.5) | (np.abs(y - b) < 1.5) | (np.abs(y - (n - b)) < 1.5) | (np.abs(y - n * .52) < 1.5)
    img[panel] *= .5
    img[(x - n * .84) ** 2 + (y - n * .5) ** 2 < 30] = (.62, .6, .55)      # 门把手
    img[0:2, :] *= .4; img[-2:, :] *= .4; img[:, 0:2] *= .4; img[:, -2:] *= .4
    return img
def tex_lamp(rng, n=64):
    img = np.ones((n, n, 3), np.float32)
    img[:5, :] = .18; img[-5:, :] = .18; img[:, :5] = .18; img[:, -5:] = .18
    return img
def tex_sky(rng, w=16, h=256):
    # 上四分之三是天顶到地平线的渐变，下四分之一是地平线以下的雾色
    t = np.clip(np.arange(h) / (h * .75), 0, 1)[:, None, None] ** 1.6
    zenith, horizon = np.array([.30, .50, .82], np.float32), np.array([.80, .87, .93], np.float32)
    return np.broadcast_to(zenith * (1 - t) + horizon * t, (h, w, 3)).copy()
TEXTURES = {}
for i, name in enumerate(sorted({m['tex'] for m in MATS.values()})):
    TEXTURES[name] = np.clip(globals()['tex_' + name](np.random.default_rng(1000 + i)), 0, 1).astype(np.float32)

def srgb_to_linear(c):
    c = np.asarray(c, np.float32); return np.where(c <= .04045, c / 12.92, ((c + .055) / 1.055) ** 2.4)
def linear_to_srgb(c):
    c = np.clip(c, 0, 1); return np.where(c <= .0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - .055)
def albedo(mat):
    """这种材质平均反多少光（线性空间），烘焙时算墙和地之间的反光用"""
    info = MATS[mat]; mean = srgb_to_linear(TEXTURES[info['tex']]).reshape(-1, 3).mean(0)
    return [float(mean[i] * info.get('color', (1, 1, 1))[i]) for i in range(3)]

def write_png(path, img8):
    h, w, _ = img8.shape
    up = img8.astype(np.int16); up[1:] -= img8[:-1].astype(np.int16)           # 每一行存和上一行的差（PNG 的 Up 过滤），压得小
    raw = b''.join(b'\x02' + (up[y] & 255).astype(np.uint8).tobytes() for y in range(h))
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    with open(path, 'wb') as f:
        f.write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))
def jpeg_bytes(arr, name):
    """借 Blender 把一张图存成 JPEG，读回字节"""
    h, w, _ = arr.shape; img = bpy.data.images.new('tex_' + name, w, h, alpha=False)
    rgba = np.ones((h, w, 4), np.float32); rgba[..., :3] = arr[::-1]
    img.pixels.foreach_set(rgba.ravel())
    path = os.path.join(OUT, '_tmp_%s.jpg' % name)
    img.filepath_raw = path; img.file_format = 'JPEG'; img.save(filepath=path, quality=90)
    back = bpy.data.images.load(path); px = np.empty(len(back.pixels), np.float32); back.pixels.foreach_get(px)
    drift = float(np.abs(px.reshape(h, w, -1)[..., :3].mean((0, 1)) - arr.mean((0, 1))).max())
    if drift > .01:
        print('warning: %s 存成 JPEG 以后颜色变了 %.3f' % (name, drift))
    data = open(path, 'rb').read(); bpy.data.images.remove(back); bpy.data.images.remove(img); os.remove(path)
    return data

# ══ 四、光照图：排版 ══════════════════════════════════════
def pack(density):
    items = []
    for i, f in enumerate(lit_faces):
        pw, ph = max(2, math.ceil(f['w'] * density * f['lm'])), max(2, math.ceil(f['h'] * density * f['lm']))
        rot = ph > pw
        if rot:
            pw, ph = ph, pw
        items.append((ph, pw, i, rot))
    items.sort(reverse=True)
    x = y = shelf = 0; placed = {}
    for ph, pw, i, rot in items:
        bw, bh = pw + 2 * LM_PAD, ph + 2 * LM_PAD
        if bw > LM_SIZE:
            return None
        if x + bw > LM_SIZE:
            x, y, shelf = 0, y + shelf, 0
        if y + bh > LM_SIZE:
            return None
        placed[i] = (x + LM_PAD, y + LM_PAD, pw, ph, rot); x += bw; shelf = max(shelf, bh)
    return placed
lo, hi = 2.0, 64.0
for _ in range(24):
    mid = (lo + hi) / 2
    if pack(mid):
        lo = mid
    else:
        hi = mid
placed = pack(lo)
print('lightmap %d px, %.1f texels per metre' % (LM_SIZE, lo))
for i, f in enumerate(lit_faces):
    x0, y0, pw, ph, rot = placed[i]
    local = [(0, 0), (1, 0), (1, 1), (0, 1)]                                  # 四个角在面上的位置（横、竖）
    f['uv1'] = [((x0 + (b if rot else a) * pw) / LM_SIZE, (y0 + (a if rot else b) * ph) / LM_SIZE) for a, b in local]
for f in faces:
    f.setdefault('uv1', [(0, 0)] * 4)

# ══ 五、Blender 烘焙光照 ══════════════════════════════════
def to_blender(p):
    return (p[0], -p[2], p[1])
def bake():
    started = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    size = LM_SIZE * LM_SUPER
    image = bpy.data.images.new('lightmap', size, size, alpha=False, float_buffer=True)
    names = sorted({f['mat'] for f in lit_faces}); slots = {}
    mesh = bpy.data.meshes.new('cloister')
    for name in names:
        m = bpy.data.materials.new(name)
        try:
            m.use_nodes = True
        except Exception:
            pass
        nt = m.node_tree; nt.nodes.clear()
        out = nt.nodes.new('ShaderNodeOutputMaterial'); bsdf = nt.nodes.new('ShaderNodeBsdfDiffuse'); tex = nt.nodes.new('ShaderNodeTexImage')
        bsdf.inputs['Color'].default_value = (*albedo(name), 1); nt.links.new(bsdf.outputs['BSDF'], out.inputs['Surface'])
        tex.image = image; nt.nodes.active = tex
        slots[name] = len(mesh.materials); mesh.materials.append(m)
    verts, polys = [], []
    for f in lit_faces:
        polys.append(tuple(range(len(verts), len(verts) + 4))); verts.extend(to_blender(c) for c in f['corners'])
    mesh.from_pydata(verts, [], polys)
    layer = mesh.uv_layers.new(name='lm')
    for fi, f in enumerate(lit_faces):
        mesh.polygons[fi].material_index = slots[f['mat']]
        for k in range(4):
            layer.data[fi * 4 + k].uv = (f['uv1'][k][0], 1 - f['uv1'][k][1])
    mesh.uv_layers.active = layer; mesh.update()
    obj = bpy.data.objects.new('cloister', mesh); scene.collection.objects.link(obj)
    world = bpy.data.worlds.new('sky'); scene.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    wt = world.node_tree; wt.nodes.clear()
    bg = wt.nodes.new('ShaderNodeBackground'); wo = wt.nodes.new('ShaderNodeOutputWorld')
    bg.inputs['Color'].default_value = (*SKY_COLOR, 1); bg.inputs['Strength'].default_value = SKY_LIGHT; wt.links.new(bg.outputs['Background'], wo.inputs['Surface'])
    sun = bpy.data.lights.new('sun', 'SUN'); sun.energy = SUN; sun.color = SUN_COLOR; sun.angle = math.radians(5)
    scene.collection.objects.link(bpy.data.objects.new('sun', sun))          # 不转：正对着往下照
    for i, l in enumerate(lights):
        d = bpy.data.lights.new('lamp%d' % i, 'POINT'); d.energy = l['watts']; d.color = l['color']; d.shadow_soft_size = .12
        o = bpy.data.objects.new('lamp%d' % i, d); o.location = to_blender(l['p']); scene.collection.objects.link(o)
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'; scene.cycles.samples = LM_SAMPLES; scene.cycles.max_bounces = 5; scene.cycles.diffuse_bounces = 4
    scene.cycles.sample_clamp_indirect = 4.0                                # 压掉个别特别亮的噪点
    scene.cycles.caustics_reflective = False; scene.cycles.caustics_refractive = False
    try:
        scene.cycles.use_adaptive_sampling = False
    except Exception:
        pass
    bpy.context.view_layer.objects.active = obj; obj.select_set(True)
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'}, margin=LM_PAD * LM_SUPER, use_clear=True)
    px = np.empty(size * size * 4, np.float32); image.pixels.foreach_get(px)
    lm = px.reshape(size, size, 4)[::-1, :, :3]
    if LM_SUPER > 1:
        lm = lm.reshape(LM_SIZE, LM_SUPER, LM_SIZE, LM_SUPER, 3).mean((1, 3))
    print('bake %dx%d, %d samples: %.0f s' % (size, size, LM_SAMPLES, time.time() - started))
    return lm

def smooth(lm):
    """每个面在自己那一块里轻轻抹一下（不跨到别的面上去），去掉算光时留下的颗粒。影子的边会软掉一个格子（约 7 厘米）"""
    k = np.array([.25, .5, .25], np.float32)
    for i in range(len(lit_faces)):
        x0, y0, pw, ph, rot = placed[i]
        a = lm[y0:y0 + ph, x0:x0 + pw]
        for _ in range(2):
            pad = np.pad(a, ((1, 1), (0, 0), (0, 0)), mode='edge'); a = pad[:-2] * k[0] + pad[1:-1] * k[1] + pad[2:] * k[2]
            pad = np.pad(a, ((0, 0), (1, 1), (0, 0)), mode='edge'); a = pad[:, :-2] * k[0] + pad[:, 1:-1] * k[1] + pad[:, 2:] * k[2]
        # 连同四周留的边一起填上（边上取最近的格子），采样到边上时不会混进别的面
        y1, x1 = max(0, y0 - LM_PAD), max(0, x0 - LM_PAD)
        lm[y1:y0 + ph + LM_PAD, x1:x0 + pw + LM_PAD] = np.pad(a, ((y0 - y1, LM_PAD), (x0 - x1, LM_PAD), (0, 0)), mode='edge')[:min(LM_SIZE, y0 + ph + LM_PAD) - y1, :min(LM_SIZE, x0 + pw + LM_PAD) - x1]
    return lm
if NO_BAKE:
    lightmap = np.full((LM_SIZE, LM_SIZE, 3), 1.0 / EXPOSURE, np.float32)
else:
    lightmap = smooth(np.ascontiguousarray(bake()))
# 报几个地方的亮度（乘完 EXPOSURE 以后；1 = 贴图本来的颜色），调灯用
def mean_light(match):
    vals = []
    for i, f in enumerate(lit_faces):
        if match(f):
            x0, y0, pw, ph, rot = placed[i]; vals.append(lightmap[y0:y0 + ph, x0:x0 + pw].reshape(-1, 3))
    v = np.concatenate(vals) * EXPOSURE if vals else np.zeros((1, 3)); lum = v @ np.array([.2126, .7152, .0722])
    return 'mean %.2f  p5 %.2f  p50 %.2f  p95 %.2f' % (lum.mean(), np.percentile(lum, 5), np.percentile(lum, 50), np.percentile(lum, 95))
print('light  yard floor    ', mean_light(lambda f: f['mat'] == 'concrete' and f['n'][1] > 0 and max(f['w'], f['h']) > 20))
print('light  corridor floor', mean_light(lambda f: f['mat'] == 'tile'))
print('light  outer walls   ', mean_light(lambda f: f['mat'] == 'plaster' and f['h'] > 2))
print('light  ceiling       ', mean_light(lambda f: f['mat'] == 'wood' and f['n'][1] < 0 and f['w'] > 2))
print('light  brick         ', mean_light(lambda f: f['mat'] == 'brick'))
bpy.ops.wm.read_factory_settings(use_empty=True)
write_png(os.path.join(OUT, 'fw-lightmap.png'), (linear_to_srgb(lightmap * EXPOSURE / GAIN) * 255 + .5).astype(np.uint8))

# ══ 六、写文件 ════════════════════════════════════════════
# 天空：一个大圆筒加一个盖子，贴渐变色，不吃光照
SKY_R, SKY_TOP, SKY_BOTTOM, SKY_N = 120.0, 90.0, -30.0, 24
for k in range(SKY_N):
    a0, a1 = 2 * math.pi * k / SKY_N, 2 * math.pi * (k + 1) / SKY_N
    p0, p1 = (SKY_R * math.cos(a0), SKY_R * math.sin(a0)), (SKY_R * math.cos(a1), SKY_R * math.sin(a1))
    faces.append(dict(corners=[(p0[0], SKY_BOTTOM, p0[1]), (p1[0], SKY_BOTTOM, p1[1]), (p1[0], SKY_TOP, p1[1]), (p0[0], SKY_TOP, p0[1])], uv0=[(.5, .99), (.5, .99), (.5, .01), (.5, .01)], uv1=[(0, 0)] * 4, mat='sky'))
    faces.append(dict(corners=[(0, SKY_TOP, 0), (p0[0], SKY_TOP, p0[1]), (p1[0], SKY_TOP, p1[1]), (0, SKY_TOP, 0)], uv0=[(.5, .01)] * 4, uv1=[(0, 0)] * 4, mat='sky'))

binary = bytearray(); views, accessors = [], []
def add_view(data, target=None):
    while len(binary) % 4:
        binary.append(0)
    views.append({'buffer': 0, 'byteOffset': len(binary), 'byteLength': len(data), **({'target': target} if target else {})}); binary.extend(data)
    return len(views) - 1
def add_accessor(view, component, count, kind, mins=None, maxs=None):
    accessors.append({'bufferView': view, 'componentType': component, 'count': count, 'type': kind, **({'min': mins, 'max': maxs} if mins else {})})
    return len(accessors) - 1
gl_images, gl_textures, gl_materials, primitives, material_meta, tex_index = [], [], [], [], [], {}
total_tris = 0
for mat in sorted({f['mat'] for f in faces}):
    info = MATS[mat]; group = [f for f in faces if f['mat'] == mat]
    if info['tex'] not in tex_index:
        gl_images.append({'bufferView': add_view(jpeg_bytes(TEXTURES[info['tex']], info['tex'])), 'mimeType': 'image/jpeg', 'name': info['tex']})
        gl_textures.append({'source': len(gl_images) - 1, 'sampler': 0}); tex_index[info['tex']] = len(gl_textures) - 1
    pos = np.array([c for f in group for c in f['corners']], np.float32)
    uv0 = np.array([c for f in group for c in f['uv0']], np.float32); uv1 = np.array([c for f in group for c in f['uv1']], np.float32)
    idx = np.array([i * 4 + k for i in range(len(group)) for k in (0, 1, 2, 0, 2, 3)], np.uint32)
    a_pos = add_accessor(add_view(pos.tobytes(), 34962), 5126, len(pos), 'VEC3', [float(v) for v in pos.min(0)], [float(v) for v in pos.max(0)])
    a_uv0 = add_accessor(add_view(uv0.tobytes(), 34962), 5126, len(pos), 'VEC2'); a_uv1 = add_accessor(add_view(uv1.tobytes(), 34962), 5126, len(pos), 'VEC2')
    a_idx = add_accessor(add_view(idx.tobytes(), 34963), 5125, len(idx), 'SCALAR')
    lit = not info.get('unlit')
    gl_materials.append({'name': mat, 'pbrMetallicRoughness': {'baseColorFactor': [*[float(v) for v in info.get('color', (1, 1, 1))], 1.0], 'metallicFactor': 0, 'roughnessFactor': 1, 'baseColorTexture': {'index': tex_index[info['tex']]}},
                         'alphaMode': 'OPAQUE', 'doubleSided': False, 'extras': {'lightmapped': lit, 'additive': False, 'shader': 'Unlit' if not lit else 'Diffuse'}})
    primitives.append({'attributes': {'POSITION': a_pos, 'TEXCOORD_0': a_uv0, 'TEXCOORD_1': a_uv1}, 'indices': a_idx, 'material': len(gl_materials) - 1})
    material_meta.append({'name': mat, 'lightmapped': lit, 'triangles': len(idx) // 3}); total_tris += len(idx) // 3
gltf = {'asset': {'version': '2.0', 'generator': 'houdao tools/maps/cloister.py'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0, 'name': 'cloister'}],
        'meshes': [{'primitives': primitives, 'name': 'map'}], 'materials': gl_materials, 'textures': gl_textures, 'images': gl_images,
        'samplers': [{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 10497, 'wrapT': 10497}], 'accessors': accessors, 'bufferViews': views, 'buffers': [{'byteLength': len(binary)}]}
text = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
while len(text) % 4:
    text += b' '
while len(binary) % 4:
    binary.append(0)
with open(os.path.join(OUT, 'fw-map.glb'), 'wb') as f:
    f.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(text) + 8 + len(binary)))
    f.write(struct.pack('<I4s', len(text), b'JSON')); f.write(text)
    f.write(struct.pack('<I4s', len(binary), b'BIN\x00')); f.write(bytes(binary))

# 碰撞：实心的长方体每个 12 个三角形，加台阶上的斜坡
collision = []
for bx in boxes:
    if not bx['collide']:
        continue
    b = bx['b']; p = [(b[0 if dx == 0 else 3], b[1 if dy == 0 else 4], b[2 if dz == 0 else 5]) for dx in (0, 1) for dy in (0, 1) for dz in (0, 1)]
    for a, c, d, e in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        collision.extend([*p[a], *p[c], *p[d], *p[a], *p[d], *p[e]])
for t in extra_tris:
    collision.extend([v for p in t for v in p])
col = np.array(collision, np.float32)
with open(os.path.join(OUT, 'fw-collision.bin'), 'wb') as f:
    f.write(col.tobytes())
pts = col.reshape(-1, 3)
meta = {'format': 'firewill-mesh-v1', 'source': 'tools/maps/cloister.py', 'name': 'fy_cloister', 'scale': 1,
        'bounds': {'min': [float(v) for v in pts.min(0)], 'max': [float(v) for v in pts.max(0)]},
        'collisionTriangles': len(col) // 9, 'renderTriangles': total_tris, 'lightmap': 'fw-lightmap.png', 'lightmapSize': [LM_SIZE, LM_SIZE],
        'spawns': {'blue': SPAWN_BLUE, 'red': SPAWN_RED, 'free': []},
        'settings': {'sky': [.80, .87, .93], 'lightmapGain': GAIN, 'draft': DRAFT or NO_BAKE}, 'materials': material_meta}
json.dump(meta, open(os.path.join(OUT, 'fw-map.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

# 平面图：每米 16 个像素，越高越亮；屋顶、横梁不画；蓝点红点是出生点
S = 16; pw, ph = int((HX + 1) * 2 * S), int((HZ + 1) * 2 * S)
plan = np.zeros((ph, pw, 3), np.float32) + .05; height = np.full((ph, pw), -9.0, np.float32)
for bx in sorted((b for b in boxes if b['collide'] and b['b'][1] < CH - .5), key=lambda b: b['b'][4]):
    b = bx['b']; x0, x1 = int((b[0] + HX + 1) * S), int(math.ceil((b[3] + HX + 1) * S)); z0, z1 = int((HZ + 1 - b[5]) * S), int(math.ceil((HZ + 1 - b[2]) * S))
    top = min(b[4], CH); shade = .22 + .78 * (top - YD) / (CH - YD)
    plan[max(0, z0):z1, max(0, x0):x1] = shade * np.array([.9, .9, .85]); height[max(0, z0):z1, max(0, x0):x1] = top
for team, color in ((SPAWN_BLUE, (.2, .5, 1)), (SPAWN_RED, (1, .3, .2))):
    for s in team:
        x, z = int((s['x'] + HX + 1) * S), int((HZ + 1 - s['z']) * S); plan[z - 2:z + 3, x - 2:x + 3] = color
write_png(os.path.join(OUT, 'plan.png'), (np.clip(plan, 0, 1) * 255).astype(np.uint8))
print('written %s: render %d triangles / %d materials / %d textures; collision %d triangles; glb %.2f MB; lightmap %.2f MB' % (
    OUT, total_tris, len(gl_materials), len(gl_images), len(col) // 9, (len(text) + len(binary)) / 1048576, os.path.getsize(os.path.join(OUT, 'fw-lightmap.png')) / 1048576))
