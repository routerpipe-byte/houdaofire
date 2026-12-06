# 枪的规格文件

每把枪一个 `<代号>.json`，交给 `tools/weapons/fit_weapon.py`：

```
blender.exe -b --python-exit-code 1 -P tools/weapons/fit_weapon.py -- <原始.glb> tools/weapons/specs/rifle.json <输出.glb> --preview <放预览图的目录（写完整路径）> [--views 1,5,6,7] [--tex <放贴图副本的目录>]
node tools/weapons/inspect_glb.mjs <输出.glb> --length 0.88 --max-triangles 40000
python tools/weapons/side_overlay.py <叠图.png> public/assets/runtime/rifle.glb <输出.glb> [--top]
```

- `--python-exit-code 1` 要带上：不带的话脚本中途出错 Blender 也按成功退出。
- `--views`：只渲这几张预览图（按图名开头的编号），调框的时候省时间。不渲预览图一趟约 20 秒，全渲约 3 分钟。
- `--tex`：转好的三张贴图另存一份到哪儿。不写就放 `<输出>-tex/`；输出在 `public/` 下面时不留副本（留着会被打进发布包）。
- `side_overlay.py`：把游戏里现有的那把（蓝）和新的（橙）画成侧面轮廓叠在带米尺的图上，核对握把、扳机、枪膛轴线、弹匣对得齐不齐。用 `tools/py-assets` 里的 Python，不用 Blender。

木托步枪（`rifle.json`）是第一把在真模型上跑通的，可以照着抄。

现在游戏里用的是哪一份（2026-12-01 第 2 轮验收后）：

| 代号 | 规格 | 状态 |
|---|---|---|
| rifle、m4、smg、deagle、knife | 同名的 `.json` | 在用 |
| shotgun | `shotgun-p2.json`（第二版模型，按壳分零件，见它的 `_说明` 和 `tools/weapons/p2_finish.py`） | 在用；`shotgun.json` 是换下来的第一版 |
| sniper、pistol、glock | `sniper-p2.json`、`pistol-p2.json`、`glock-p2.json`（P2 模型，各自的 `_说明` 里写了怎么分零件；成品由 `node tools/weapons/build_p2.mjs <代号> [--fit] [--install]` 出，见下面「P2 三把枪出成品」） | 在用（2026-12-02 修复第 2 轮后）；同名的 `.json` 是换下来的第一版 |

## P2 三把枪出成品（`build_p2.mjs`）

```
node tools/weapons/build_p2.mjs sniper --fit --install      # 四步全跑，成品拷进 public/assets/runtime/own/
node tools/weapons/build_p2.mjs glock                       # 接着用上次摆正好的文件，只重跑后三步（改 tone 时用，十几秒）
```

四步：① `fit_weapon.py` 摆正缩放（带 `--fit` 才跑，要 Blender）→ ② 分零件（sniper 用 `p2_finish.py split`，pistol 用 `pistol_p2_split.py split`，glock 用 `glock_p2_split.py split`）→ ③ `tone_glb.py` → ④ `p2_finish.py merge`。中间文件在 `work/weapons/<代号>-p2/fit/`，成品在 `work/weapons/<代号>-p2/<代号>.glb`。
这三把不能直接拿 `tone_glb.py` 对着 `pretone/` 里的文件跑：规格的 tone 分区要用第 ② 步拆出来的临时节点（`body~stock` 这类），缺了会报「文件里没有这些节点」。
原始模型在 `work/gen3d/`（不进仓库，Tripo 生成的，丢了要重新花钱出）。拷进 `own/` 以后把 `ownWeapons.ts` 里的 `OWN_WEAPON_VERSION` 改一下。

## 两种坐标

- **侧面分数**：把摆正后的模型正侧面（枪口朝右，和设定图同一个角度）的外框当成 1×1。x 从枪托尾 0 到枪口 1，y 从最低点 0 到最高点 1。规格里的点和框都用它，这样不用管模型原来多大、朝哪儿。
- **游戏坐标**：`[右, 上, 后]`，单位米。枪口朝「前」，所以枪口的「后」是负数。`triggerAt`、`travel`、`depth`、`side`、`plug` 用它。

## 每一项

| 项 | 必填 | 意思 |
|---|---|---|
| `id` | 是 | 游戏里的代号（rifle、m4、smg、shotgun、sniper、pistol、deagle、glock）。材质和贴图文件用它起名。 |
| `profile` | 是 | 正侧面设定图（枪口朝右、纯色底），相对规格文件的路径。脚本拿它的轮廓定模型哪头是枪口、哪边朝上，并微调俯仰。 |
| `profileThreshold` | 否 | 设定图里和底色差多少算枪，0~1，默认 0.11。枪和底色接近时调小。 |
| `lengthMeters` | 是 | 全长（米）。模型按它等比缩放，三个方向一个倍数，不单独拉长或压扁哪一个方向。 |
| `trigger` | 是 | 扳机前表面中心，侧面分数 `{x, y}`。 |
| `triggerAt` | 否 | 上面那个点在游戏里的位置，默认 `[0, 0.025, -0.037]`（量自现有的 Glock：原点在握把顶部、扳机后方）。左右那一项不用，枪膛轴线总是放在 0。 |
| `boreAt` | 否 | 枪膛轴线的高度（游戏坐标的「上」，米）。写了就按它放，`triggerAt` 中间那一项不起作用。要和游戏里现有那把的枪膛一样高时用。要有 `barrel`。 |
| `barrel` | 建议 | 只圈住枪管的框，侧面分数 `[x0, y0, x1, y1]`，可以写几个（枪管被别的东西隔成几段时）。框的上下沿要落在空隙里：把整根枪管包进去，又不碰通条、导气管、准星。脚本用它量出枪膛轴线，把轴线对到正前方、放到左右正中，一轮轮转到不再动为止。不写的话只靠轮廓和对称面摆正，实测手枪替身偏了 0.19 度。 |
| `muzzle` | 是 | 枪口端面中心，侧面分数。写了 `barrel` 时高度以量出来的轴线为准，这里的 y 只核对。 |
| `eject` | 是 | 抛壳口，侧面分数，外加 `side`：往右偏多少米。 |
| `parts` | 否 | 要切下来的活动件。名字就是节点名，游戏认 `magazine`、`bolt`、`pump`（霰弹枪）。没列的归 `body`。 |
| `parts.*.boxes` | 是 | 一个或几个框，框里的都归这个零件。`rect` 是侧面分数 `[x0, y0, x1, y1]`；贴着外框的那一边（≤0 或 ≥1）当成敞开，一直伸到枪外面。`depth` 是左右方向的范围 `[从, 到]`（米，右为正），哪头写 `null` 哪头就敞开，整项不写就是左右切穿。同一个零件的几个框可以边挨着边，不要互相重叠。 |
| `parts.*.travel` | 否 | 这个零件在游戏里最远挪到哪儿（游戏坐标）。只用来渲「拉开」的预览图、定 `plug` 的方向、写进 extras；游戏里的动作是代码写死的，不读它。 |
| `parts.*.turn` | 否 | 挪到头时绕左右轴转多少弧度（游戏里的 rotation.x），只影响「拉开」的预览图。 |
| `parts.*.plug` | 否 | 朝枪身里的那个封口再顶出多少米（要同时写 `travel`）。弹匣用：抽出来以后顶上多一截，不是齐平的一刀。 |
| `parts.*.plugInset` | 否 | 顶出的那一截四周各收进多少米，默认 0。枪身侧面有比零件还窄的凹坑时要写，不然顶出段会从凹坑里戳出来（木托步枪收 4 毫米）。 |
| `maxTriangles` | 否 | 三角面预算。超了就在切之前减面，切完还超会自动调低重来。 |
| `seamGuard` | 否 | 减面时守不守贴图接缝，默认 1（守），0 不守。生成的模型有几百个贴图岛，不守的话平的大面上会出现一块块颜色不对的三角。接缝上的点先整个不动；点太多、不动就减不到预算时自动改成「最后才动它们」，汇总的提醒里会说。 |
| `keepNormals` | 否 | 减面以后法线照搬没减面的原模型，默认 true。写 false 就按 `smoothAngle` 重算。 |
| `smoothAngle` | 否 | 重算法线时，相邻两个面夹角超过多少度算硬边，默认 40。只在 `keepNormals` 是 false、或者原模型不带法线时起作用。 |
| `material` | 否 | 调材质，见下面一节。 |
| `paintOut` | 否 | 涂掉不要的刻字（生成服务爱在牌子上编乱码），见下面一节。 |
| `capColor` | 否 | 封口的颜色 `[r, g, b]`（贴图里存的数，0~1），默认 `[0.035, 0.035, 0.04]` 近乎黑。脚本在贴图上找一块没有面用到的空地涂成这个颜色（粗糙、不是金属），所有封口都指到那儿。写 `false`、或者贴图上找不到空地时，封口沿用切口一圈里偏暗的颜色。 |
| `textureSize` | 否 | 三类贴图的边长上限：`baseColor`、`normal`、`orm`。超了才缩小。 |
| `colorQuality` | 否 | 颜色图的 webp 质量，默认 90。法线图和金属粗糙图固定无损。 |
| `ormLevels` | 否 | 粗糙度、金属度各留多少级，默认 64。生成服务给的图带压缩噪点，256 级原样无损存要多占近一倍地方（木托步枪 762 KB 对 449 KB）。写 256 就不动。 |
| `weld` | 否 | 焊点的距离，占模型最长边的比例，默认 2e-5。 |
| `dropIslandsBelow` | 否 | 外框对角线小于「最长边 × 这个比例」的孤岛当碎屑扔掉，默认 0（不扔）。汇总里的 `islands` 是孤岛数，生成的模型外面飘着碎块时用。 |
| `doubleSided` | 否 | 材质是不是双面，默认单面。模型有破洞、从里面看得到时才开。 |

说明性的文字放在 `_说明` 里（JSON 不能写注释），脚本不读。

## 调材质（`material`）

生成服务给的材质通病：金属太亮（粗糙度 0.4 上下，像镀铬）、木头像湿塑料、法线图上全是疙瘩。数是直接改进贴图里的，游戏那边不用动。

```
"material": {
  "normalStrength": 0.6,
  "metal": { "roughness": { "bias": 0.22, "min": 0.5, "max": 0.9 } },
  "other": { "roughness": { "bias": 0.3, "min": 0.5, "max": 0.9 }, "saturation": 0.9, "colorGain": 0.9 }
}
```

- 「金属」和「其它」按原图的金属度分，中间值按比例混。两类各写各的，不写的就不动。
- `roughness`、`metalness`：`{"scale", "bias", "min", "max"}`，先乘 `scale` 再加 `bias`，最后夹在 `min`~`max` 之间。
- `saturation`、`colorGain`：颜色图的饱和度和明暗倍数（直接按贴图里存的数算）。
- `normalStrength`：法线图的起伏打几折。写在最外面是两类都用，写在 `metal` / `other` 里只管那一类。
- 调的时候在游戏的灯光下看，别只看 Blender 的预览图：预览图里的金属比游戏里亮。`work/weapons/viewer/`（不进仓库）有一个照抄游戏灯光的临时页面，`work/weapons/shots/mk.sh` 给它截图。

## 最后一遍（`tone`，由 `tone_glb.py` 做）

`fit_weapon.py`（和各把枪自己的收尾脚本）出的文件先放在 `work/weapons/pretone/<代号>.glb`，再过这一遍写到 `public/assets/runtime/own/`：

```
python tools/weapons/tone_glb.py work/weapons/pretone/shotgun.glb tools/weapons/specs/shotgun.json public/assets/runtime/own/shotgun.glb
python tools/weapons/tone_glb.py <某个.glb> <规格.json> x --stats      # 只打印三张贴图现在的粗糙度、金属度、亮度分布
```

用 `tools/py-assets` 里的 Python，不用 Blender，一把十来秒。输入总是没过这一遍的那份：颜色图是有损压缩，拿成品再过一遍会多糊一点。只写了 `slim`、`add` 的话贴图一个字节不动。

为什么单有这一步：第 1 轮验收看出来的毛病（棱边一圈发白的磨损线、颗粒噪点、整把枪一个颜色分不出钢和塑料、枪托比手粗、狙击枪拉栓时没有栓体）都要按「贴图上这个像素画的是枪的哪儿」来改，`material` 那一项只会按金属度分两类。

```
"tone": {
  "normalStrength": 0.45, "roughness": {"min": 0.62}, "metalness": {"max": 0.6},
  "edgeWear": {"amount": 0.5}, "calm": 0.3, "colorGain": 1.25, "capColor": [0.27, 0.27, 0.28],
  "slim": [{"node": "body", "along": 2, "from": 0.012, "to": 0.05, "factor": 0.7, "center": 0.0015}],
  "add": [{"node": "bolt", "from": [0.002, 0.0635, 0], "to": [0.002, 0.0635, 0.083], "radius": 0.0085, "sides": 16, "colorAt": {"point": [0.094, 0.013, 0.076]}}],
  "regions": [{"name": "护木：聚合物", "node": "pump", "tint": [0.135, 0.13, 0.122], "tintDetail": 0.7, "metalness": {"set": 0}, "roughness": {"min": 0.74, "max": 0.9}}]
}
```

- 写在最外面的管整把枪；`regions` 里每一块只管圈住的那部分，在整把枪的基础上再改一遍（`normalStrength` 是再乘一次）。
- 圈法：`node` 是节点名（可以写几个），`box` 是游戏坐标里的范围 `[[右从, 到], [上从, 到], [后从, 到]]`，哪头写 `null` 哪头敞开，整项不写就是整个节点。`feather` 是边界在贴图上虚化几个像素（按 1024 的图算）。
- 圈法还有一种：`"metal": [从, 到]`，按**调之前**的金属度圈（哪头写 `null` 哪头敞开），可以和 `node`、`box` 一起写。钢和木头、聚合物金属度差得远的枪用它最省事（木托步枪：钢件 `[0.5, null]`）；整把枪金属度都差不多的（卡宾枪、冲锋枪）分不开，只能用 `box`。
- `roughness`、`metalness`：和 `material` 里一样的 `{"scale", "bias", "min", "max"}`，另外可以写 `{"set": 数}` 直接定死。
- `normalStrength`：法线图的起伏再打几折。
- `edgeWear`：压棱边上发白的磨损线。每个像素和周围（`radius`，默认 6 个像素）的平均亮度比，亮出来超过 `above`（默认 0.02）的那一截去掉 `amount` 成。
- `flatten`：压大块的深浅斑（生成的颜色图里烘死的明暗，看着像旧铸铁）。`{"amount": 0.7, "radius": 24}`：每个像素的亮度除以它周围一大圈（`radius`，按 1024 的图算像素）的平均，去掉 `amount` 成；比这一圈细的划痕、刻线不动。只在这一块里面取平均，不会把隔壁贴图岛的颜色带进来。
- `calm`：压颗粒噪点，颜色和粗糙度往模糊后的值靠多少成；`calmRadius` 是模糊半径（默认 3 个像素）。
- `tint`：整块换成一个颜色 `[r, g, b]`（贴图里存的数）。`tintDetail` 是原来的明暗变化留多少（0 是纯色，1 是全留，默认 0.5），`tintMix` 是换多少成。
- `saturation`、`colorGain`、`colorMax`：饱和度、明暗倍数、最亮不超过多少。
- `capColor`：封口那块暗色改成什么颜色。`fit_weapon.py` 默认的近乎纯黑，抽出来的弹匣顶、套筒后退露出来的面在游戏里是一块死黑，改成深灰好一些。封口那块别的规则都不碰。
- `slim`：局部收细。沿 `along` 这个方向（0 右、1 上、2 后）从 `from` 到 `to` 逐渐把 `axis`（默认 0，左右）压到 `factor` 倍，以 `center` 为中线；写了 `until`、`end` 就从 `until` 到 `end` 再逐渐放回原样。这是「只等比缩放」的例外，只用在手握不住的地方：霰弹枪的枪托（5.3 厘米宽收到 3.7）、刀的握柄（收细两成）。
- `add`：往节点里补圆柱。`from`、`to` 是两头的圆心，`radius` 半径，`sides` 边数；颜色取 `colorAt.point` 那个点（在 `colorAt.node` 上，不写就是同一个节点）离得最近的表面在贴图上的那个像素，整根一个颜色。狙击枪的栓体和连到栓柄的横杆是这么补的：平时藏在机匣里，拉栓时露出来。
- `add` 还有两样可选的（狙击枪第二版加的）：写 `"box": [[右从,到],[上从,到],[后从,到]]` 代替 `from`/`to`/`radius`，补的是长方块（弹匣敞开的顶是这么填的）；写 `"paint": {"color": [r,g,b], "metalness": 数, "roughness": 数}` 代替 `colorAt`，在贴图上找一小块没有面用到的空地涂成这个颜色（弹匣顶上那发子弹的黄铜色，枪上别处借不到）。
- `stretch`（狙击枪第二版修复时加的）：局部拉长。`{"node": [..], "along": 2, "from": -0.37, "to": -0.555, "by": -0.212, "empties": ["muzzle"]}`：沿 `along` 这个方向，`from` 到 `to` 之间的那一段均匀拉长（`by` 和 `to - from` 同号）或缩短，`from` 那头不动，`to` 那头和它外面的东西整个挪 `by` 米；`empties` 里列的空节点（枪口）跟着挪。只动 `node` 里列的节点，在 `slim` 之后做，分区的 `box` 按拉完以后的位置写。这也是「只等比缩放」的例外，只该用在直管上：P2 的狙击枪枪管短而粗，露在护木外面的那段拉长了 21 厘米。
- 分区里的 `checker`（手枪第二版修复时加的）：防滑纹。`{"pitch": 0.0032, "width": 0.3, "depth": 0.5, "axes": [1, 2]}`：按表面在枪上的位置（`axes` 那两个方向）画两组斜着交叉的细沟，沟距 `pitch` 米、沟宽占沟距的 `width`、沟里压暗 `depth` 成。只改颜色图，不动法线。
- `stretch` 做完会把 extras 里的 `lengthMeters` 改成实际的全长，摆正时的长度挪到 `fitLengthMeters`。
- `add` 里的 `lens`（狙击枪修复第 2 轮加的，要和 `paint` 一起写，只对圆柱起作用）：`{"rim": 0.8, "rimFrom": 0.45, "glint": [r, g, b], "glintAmount": 0.6}`。贴图空地上不涂纯色，画成一片镜片：`paint.color` 是镜片中间的颜色，从半径的 `rimFrom` 往外逐渐压暗 `rim` 成，左上有一道斜着的高光（颜色 `glint`）；圆片上的点按自己的位置指到这块图上。瞄准镜的目镜、物镜用它。
- `scale`（手枪修复第 2 轮加的）：`{"factor": 0.9074, "pivot": [0, 0, 0]}`，最后整把绕 `pivot` 等比缩放，枪口、抛壳口跟着缩，extras 里的全长跟着改。放在所有别的步骤之后做，所以 `slim`、`add`、`regions` 里的位置都还按缩之前的写。`ownWeapons.ts` 里那把枪的握点要乘同一个倍数。
- 汇总打印在 `TONE_GLB_SUMMARY` 那一行：每一块圈到多少像素（0 就是没圈到，会另外提醒）、收细动了多少个点、补了多少面、封口那块有多少像素。
- 调完在游戏里看（`work/weapons/shots/fix1/snap.mjs <代号> --only idle,fire-0.02` 定格拍图），开枪那一帧也要看。

## 按壳分零件（`shells`，由 `p2_finish.py` 做）

P2 出的模型是一块块互不相连、不封闭的壳，不写 `parts`，改写 `shells`，照 `shotgun-p2.json`、`sniper-p2.json` 的 `_说明`。每一项 `"名字": {"within": [[右从,到],[上从,到],[后从,到]]}`：外框整个落在 `within` 里的壳归这一项。可选：`"atLeast": [宽, 高, 长]`（外框至少这么大才算）、`"drop": true`（整块扔掉，多长出来的拉机柄）、`"shift": [右, 上, 后]`（整块挪）、`travel`（只记进 extras）。名字写成「零件~分组」（`bolt~handle`、`body~stock`）的先拆成单独的节点给 `tone` 分区用，最后并回「零件」。

## 涂掉刻字（`paintOut`）

```
"paintOut": [{ "rect": [0.632, 0.742, 0.703, 0.79], "depth": [0.02, null] }]
```

- `rect`（侧面分数）和 `depth`（左右范围，米）圈出一块表面。只想动右侧面就让 `depth` 从正数起。
- 框里每个像素和它周围的中位数比，亮度或者颜色配比差得明显的（就是笔画）换成中位数，木纹这类明暗变化留着。颜色图、法线图、金属粗糙图一起换。
- `radius`：中位数取多大一圈，米，默认 0.005，要比笔画粗几倍。`contrast`：差多少算笔画，默认 0.07，笔画淡就调小。`"all": true`：整块都换成中位数（会糊成一片，没有别的办法时才用）。
- 汇总里 `paintOut[].changed` 是换掉的比例；1-side-spec 预览图上绿框是它的位置。

## 怎么量

1. 先只写 `profile`、`lengthMeters`、`trigger`、`muzzle`、`eject` 和 `barrel`，跑一遍看 `1-side-spec.png`（2400 像素宽，边上有 0.05 一格的刻度）。看汇总里 `align.barrel`：`touching` 两个数都是 0、`lastStep` 接近 0 才算枪管框对了。
2. **枪管框定下来以后再量别的框。** 枪管校正会把整把枪转零点几度，所有的分数跟着变；木托步枪第一次就是先量了零件、后改了枪管框，零件框全偏了。
3. 设定图上量的数只能当初稿：生成的模型和设定图的比例不一样（木托步枪高长比差 5%）。
4. 零件的框边要落在两样东西之间的缝里。厚薄拿不准时别猜，量一下：零件的表面离中线多少毫米、它要挪去的地方枪身有多宽（挪过去以后比枪身窄才藏得住）。
5. 临时量具在 `work/weapons/rifle/`（不进仓库）：`diag.py` 渲不受光的局部放大图，`gridfrac.py` 给它画分数网格，`depthmap.py` 打印表面离中线多少毫米的小表，`boreaxis2.py` 独立核对成品的枪管轴线。

## 汇总里要看的

脚本最后打印一行 `FIT_WEAPON_SUMMARY {…}`：

- `align.coarse`：`overlap` 是选中的摆法和设定图的重合度，`rival` 是换一种摆法的最好成绩，两者差不到 0.03 脚本会停下。
- `align.overlap`：摆正后的重合度。低于 0.8 说明模型和设定图对不上，按分数写的框要看图核对。
- `align.barrel`：枪管校正一共转了多少度、转了几轮（`rounds`）、最后一轮还转了多少（`lastStep`）、框的上下沿贴着多少表面点（`touching`，应该都是 0）。
- `aspect`：模型和设定图的高长比。差 3% 以上框会偏。
- `openEdges`：不是恰好连着两个面的边有多少条。不是 0 说明模型有破洞或重叠的壳，切口可能封不严。
- `seamVertices`：贴图接缝上的点数。`capSwatch`：封口的暗色放在贴图的哪儿（`null` 是没放成）。
- `parts.*.caps`：每处封口的面积、朝向、有没有顶出。面积比零件的截面大出一截，多半是框切进了枪身。
- `notes`：所有要人留意的事。

## 预览图

`1-side`（右侧面）、`1-side-spec`（画上了规格）、`1-left`（左侧面，第一人称看到的主要是这一面）、`2-top`、`3-front`、`4-first-person`、`5-open-side`（活动件挪到行程尽头）、`6-…-home` / `6-…-away`（每个活动件：枪身上留下的口子、零件上的封口）。灯光用游戏第一人称那张环境图（找得到的话）。
