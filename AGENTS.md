**中文** | [English](AGENTS.en.md)

# 给 AI 代理的开发说明

这份说明是写给 Claude Code、Codex、Cursor 这类 AI 编程代理看的（人也可以看）。照着它，你可以在这个项目上做二次开发：换人物、加枪、做地图、改声音、加玩法。

**先读完「必须遵守」和「项目长什么样」，再跳到你要做的那一节。**

## 必须遵守

1. **素材只收干净的。** 自己做的，或者许可明确允许再分发的（CC0、CC BY 等）。不要放进任何游戏厂商的模型、贴图、地图、录音，也不要放 Mixamo 的原始动作文件（它不允许再分发）。新增了别人的素材，在 `CREDITS.md` 里写清来源和许可。
2. **密钥不进仓库。** 生图、生成 3D、配音的脚本都从环境变量读钥匙（见「外部工具」）。不要把钥匙写进代码、文档、提交说明。
3. **画面的改动要看图验收。** 改了模型、手的位置、地图、界面，用 `tools/shot.mjs` 截图自己看一遍，不能只看数值对就算完。
4. **改完跑检查。** `npx tsc --noEmit` 必须过；`npm test` 的失败不能比你动手之前多。
5. **不要自创操作习惯。** 键位、购买菜单、换弹上膛这些照经典第一人称射击游戏的习惯做，已有的不要改。
6. **枪名用代号。** 界面上不出现真实厂商的型号。名字直接写在源码里：`src/game/loadouts.ts` 的 `LOADOUTS[*].name`（全名）和 `src/ui/ui.ts` 的 `WEAPON_LABELS`（全名和简称）。

## 项目长什么样

浏览器里跑的第一人称射击游戏：Three.js 渲染，TypeScript，Vite 打包。能单机打机器人，也能连服务器联机（`server/`）。

```
npm ci            # 装依赖（要 Node 22.12 以上）
npm run dev       # 开发服务器，http://localhost:5190
npm run build     # 类型检查 + 打包到 dist/
npm test          # 全部测试
npm run ds        # 联机服务器
```

| 目录 | 内容 |
| --- | --- |
| `src/game/` | 玩法逻辑，不碰画面：武器数值、移动、机器人、地图碰撞、各种模式。服务器也用这一份 |
| `src/render/` | 画面和声音：人物、武器、手臂、地图、特效、音频 |
| `src/ui/` | 界面、输入、键位 |
| `src/net/`、`server/` | 联机客户端和服务器 |
| `public/assets/` | 游戏运行时加载的素材（模型、贴图、地图、声音） |
| `tools/` | 做素材用的脚本：Blender 脚本、生图、生成 3D、配音、翻译 |
| `tests/` | 测试（Node 自带的测试框架） |

**坐标约定**（所有模型、地图都按这个）：单位米，右手系，x 朝右、y 朝上、-z 朝前。人物身高约 1.81 米。

**调试用的网址参数**（开发服务器上用）：
- `?debug=1&windowed=1`：打开调试钩子，页面里有 `__houdao`（模拟、场景、相机）和 `__THREE_GAME_TEST_HOOKS__`。
- `&capture=active-play&weapon=rifle`：定格在端着某把枪的画面。
- `&capture=reload&reloadProgress=0.3`：定格在换弹的某一刻。`&shotAge=0.03` 看开枪那一刻。

**截图**：`node tools/shot.mjs "<网址>" <步骤文件.json>`，用系统的 Edge 无界面跑游戏、执行脚本、截图。步骤文件的写法见 `tools/shot.mjs` 开头的注释。别的系统用环境变量 `EDGE_PATH` 指向一个 Chromium 内核的浏览器。

## 外部工具

做模型和声音要用到这些，都不在仓库里，自己准备：

| 工具 | 用在哪 | 怎么告诉脚本 |
| --- | --- | --- |
| Blender 5.x | 整理模型、烘焙地图光照 | 命令里的 `blender`；部分脚本认环境变量 `BLENDER` |
| Python 3 | 贴图处理、翻译词典 | 命令里的 `python`；部分脚本认 `PYTHON` / `PY_ASSETS`。缺哪个包就装哪个（Pillow、numpy 等，看脚本开头的 import） |
| 图片生成 3D 的服务 | 人物、武器、道具的原始模型 | `tools/gen3d/tripo.mjs` 用 Tripo，钥匙放环境变量 `TRIPO_API_KEY`。换别的服务也行，只要能出带贴图的 GLB |
| 生图的接口 | 设定图 | `tools/art/genimg.mjs`，OpenAI 兼容接口，环境变量 `NEWAPI_BASE`（接口地址）和 `NEWAPI_KEY` |
| 配音的接口 | 电台、播报语音 | `tools/art/genvoice.mjs`，同上两个环境变量 |

这些服务大多按量收费。**花钱之前先告诉用户要花多少，等用户同意。**

## 素材的通用做法

人物、武器、道具走同一条路：

1. **写设定图的提示词**，放 `tools/art/prompts/`（已有的可以照着改）。要求：单个物体、纯色背景、正侧面或三视图、不带文字和标志。
2. **出设定图**：`node tools/art/genimg.mjs <模型名> <输出.png> <提示词.txt>`。
3. **图生 3D**：`node tools/gen3d/tripo.mjs --help` 看用法。人物要顺便绑骨骼。
4. **Blender 脚本整理**成游戏要的朝向、大小、面数、贴图尺寸（各类素材的脚本见下面各节）。
5. **放进 `public/assets/`，在代码的表里登记**，进游戏截图看。

原始模型和中间文件放 `work/`（已在 `.gitignore` 里），只把成品放进 `public/assets/`。

## 做人物

- 成品：`public/assets/characters/own/<名字>.glb`，带骨骼和贴图，不带动作。
- 整理脚本：`tools/chars/fit_character.py`（开头写了全部参数和它做的每一步）。输入是图生 3D 服务给的、已经绑好骨骼的 GLB（骨头是 Mixamo 那套叫法）。
  ```
  blender -b -P tools/chars/fit_character.py -- <绑好骨骼的.glb> public/assets/characters/own/<名字>.glb --preview <预览图目录，绝对路径>
  ```
- 登记：`src/render/soldierRoster.ts` 的 `SOLDIER_MODELS` 加一行（`bytes` 写成品文件的字节数），再把 id 加进 `SOLDIER_TEAM_ROSTER` 的蓝队或红队。
- 动作：所有人物共用 `public/assets/characters/own/locomotion.glb`（站、走、跑），游戏运行时重定向到每个人身上。要换动作用 `tools/chars/make_locomotion.mjs`。
- 端枪、蹲下、中弹、倒地这些姿势是代码算的，在 `src/render/characters.ts` 和 `characterDeath.ts`。
- 人质：`public/assets/hostages/own/hostage-1.glb`、`hostage-2.glb`，加载在 `src/render/hostages.ts`。
- 验收：进游戏让人物站着、走、跑、蹲、端各种枪，各截一张；看脚踩不踩地、手握没握住枪、肩膀和腋下有没有撕裂。`tests/ownCharacters.test.ts` 会查骨骼和比例。

## 做武器

- 成品：`public/assets/runtime/own/<代号>.glb`。代号是固定的九个：`rifle`、`m4`、`smg`、`shotgun`、`sniper`、`pistol`、`deagle`、`glock`、`knife`。
- **完整步骤写在 `src/render/ownWeapons.ts` 开头的注释里**，照它做。概括：
  1. 写规格 `tools/weapons/specs/<代号>.json`（每一项的意思见 `tools/weapons/specs/README.md`，可以照抄 `rifle.json`）。
  2. `tools/weapons/fit_weapon.py` 摆正、缩放、减面、拆出弹匣和栓这些活动零件；`tone_glb.py` 调贴图。
  3. `node tools/weapons/inspect_glb.mjs <成品.glb>` 按游戏的约定查一遍。
  4. `node tools/weapons/contacts.mjs <成品.glb> --kind <代号>` 量出两只手握在哪，把它打印的那一项贴进 `OWN_WEAPON_TABLE`。重做一把已有的枪时可以加 `--ref` 让新枪的握点照着旧的来：参照就是仓库里现有的那把（覆盖之前先拷一份到 `work/`，`--ref work/<代号>-old.glb`）；做全新的枪不给 `--ref`。
  5. 进游戏看着调，调好把数抄回表里，改 `OWN_WEAPON_VERSION`。
- 枪的坐标：原点在握把顶部、扳机后方，枪口朝 -z。
- 商店图：`public/assets/ui/shop/own/<代号>.png`。
- 数值（伤害、射速、弹匣、价格）：`src/game/loadouts.ts`。名字：同一个文件的 `LOADOUTS[*].name` 和 `src/ui/ui.ts` 的 `WEAPON_LABELS`，两处要一致；说明文字里（战术手册在 `ui.ts`，玩法说明在 `src/game/offlineModes.ts`）提到的代号也要跟着改，改了要补译文（见「多语言」）。
- **加第十种武器**不是只加一个文件：`src/game/types.ts` 的 `WeaponKind`、`loadouts.ts`、`ownWeapons.ts`、`ownArms.ts`、界面的武器栏和购买菜单（`src/ui/ui.ts`、`src/cs16.ts`）都要补。先全局搜一个现有代号（比如 `deagle`）看它出现在哪些地方。
- 验收：端枪、开枪、换弹三个时刻各截图；`tests/ownWeapons.test.ts` 会把表里每把枪查一遍。

## 做第一人称手臂

- 成品：`public/assets/runtime/own/arms.glb`，里面是五种固定手形（握、托、拳、包、松），整只手加前臂是刚体，不弯指头。
- 生成脚本：`tools/arms/build_arms.py`（Blender）。
- 每把枪两只手怎么摆：`src/render/ownArms.ts` 的 `OWN_ARM_TABLE`（拿手雷、炸弹是 `OWN_ITEM_TABLE`）。每一项是手形、转角、手上哪个点贴到握点。
- 调的时候：开发服务器上打开定格画面，在浏览器控制台改 `__ownArms.table.<代号>.left`，改了马上生效，调好把数抄回来，改 `OWN_ARMS_VERSION`。

## 做手雷、炸弹这类道具

- 成品：`public/assets/runtime/own/grenade.glb`、`c4.glb`。
- 整理脚本：`tools/props/fit_prop.py`（摆正、定尺寸、减面）。
- 拿在手里的位置和别人眼里的样子：`src/render/heldItems.ts`。

## 做地图

现在只有一张图「回廊」，整张图是一个 Blender 脚本生成的，不读任何外部文件。**做新地图最稳的办法是照它抄。**

- 生成脚本：`tools/maps/cloister.py`。它输出到 `public/assets/maps/<地图名>/`：
  - `fw-map.glb` 画面，`fw-lightmap.png` 烘焙的光照，`fw-collision.bin` 碰撞三角形，`fw-map.json` 出生点和范围，`plan.png` 平面图。
  ```
  blender -b -P tools/maps/cloister.py -- --draft      # 光照粗算，调布局时用
  blender -b -P tools/maps/cloister.py                 # 正式烘焙
  npx tsx tools/maps/build-nav.ts public/assets/maps/cloister --centered   # 生成机器人寻路；出生点卡住、两队走不通会报错
  npx tsx tools/maps/balance.ts                        # 让机器人对打，看两队胜负是否接近
  ```
- 贴图用 `public/assets/environment/` 里的（CC0），或者自己做。
- **加一张新地图现在要改好几处代码**，还没有做成"丢一个目录进去就行"：
  - `src/game/map.ts`：`MapId` 类型、`MAPS` 表、`SELECTABLE_MAPS`。
  - 照 `src/game/cloister.ts` 写这张图的碰撞加载和机器人巡逻路线。
  - `src/main.ts`：搜 `cloister`，加载和创建画面的地方各有一处判断。
  - `server/dedicated.ts`、`server/host.ts`：联机服务器的地图表。
  - `public/assets/ui/<地图名>-preview.jpg`：菜单里的预览图。
  - 照 `tests/cloister.test.ts` 写测试。
  如果你要做的是"把加地图变简单"，这本身是一个很值得做的改动。
- 验收：出生点、每条通道、每处台阶都走一遍截图；看有没有穿模、卡住、掉出地图；让机器人打一局看会不会卡在某处。

## 做声音

- 文件：`public/assets/audio/*.wav`。清单在 `src/render/audio.ts` 开头的 `SOUND_LIBRARY`，每把枪用哪个枪声在同一个文件的 `SHOT_ASSETS`。来源记在 `public/assets/audio/manifest.json`。
- **换一个声音**：用同名 wav 覆盖（单声道，采样率和原文件一致最省事）。
- **狙击枪、手雷、炸弹、狙击命中这几个重的声音**是用别的干净声音加工出来的，做法全在 `tools/audio/build-heavy.ts`（`npx tsx tools/audio/build-heavy.ts` 重新生成，结果是确定的）。想调它们就改这个脚本。
- **加一个声音**：文件放进去，名字加进 `SOUND_LIBRARY`，在 `audio.ts` 里找一个相近的事件照着写播放。
- **语音**（电台、播报）：`public/assets/audio/own/radio/`、`voice/`。台词表是 `tools/art/voice-lines.json`，成批配音用 `node tools/art/genvoice.mjs`（先 `--dry-run` 看要发什么请求，再 `--limit 2` 出两句样品听）。对讲机音色的算法在 `tools/art/radiofx.mjs`。
- 验收：你听不到声音。出了新的声音要明确告诉用户"我没听过，请你听一下"，不要写成已验证。`tests/combatAudio.test.ts` 能查响度、削波这类客观指标。

## 多语言

源码里的界面文字全是中文，英文和西班牙文靠词典在页面上替换，做法见 `tools/i18n/README.md`。改了界面文字以后：

```
python tools/i18n/build.py --list    # 列出缺译文的片段，补进 tools/i18n/tr/ 里的 json（admin.json / game.json），再跑到 0 missing
```

## 加玩法

- 模式的定义：`src/game/offlineModes.ts`；规则、回合、经济：`src/game/rules.ts`、`economy.ts`、`bountyRounds.ts`；主循环：`src/game/simulation.ts`。
- **现在能玩的模式**：回廊这张图上是死亡竞赛、赏金、刀战、手枪战、军备竞赛。爆破和防守的规则、测试都在（用 `desert`、`snow` 两张代码搭的测试场地跑），但回廊没有包点，所以菜单里选不到；人质救援有规则、没有带人质点的地图。给这些模式做一张带包点 / 人质点的地图，它们就能用了。
- 还没修的问题列在 `KNOWN_ISSUES.md`，每条写了现象、盯着它的测试和下手的方向。
- 机器人：`src/game/botTactics.ts`、`botCombat.ts`、`botMotion.ts`。
- `src/game/` 不依赖浏览器，可以直接在 Node 里跑，所以玩法的改动都应该配测试（照 `tests/` 里相近的文件写）。

## 做完以后

1. `npx tsc --noEmit` 和 `npm test`。
2. 画面改动附截图；声音改动说明没听过。
3. 新素材在 `CREDITS.md` 里登记来源。
4. 提交说明写清楚做了什么、怎么验证的、还有什么没做。
