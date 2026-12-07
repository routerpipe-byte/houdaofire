**中文** | [English](README.en.md) | [Español](README.es.md)

# 猴岛行动 Houdao Fire — 开源的浏览器 FPS 射击游戏（Three.js + TypeScript）

[![License: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](LICENSE) [![Assets: CC BY 4.0](https://img.shields.io/badge/assets-CC%20BY%204.0-lightgrey.svg)](LICENSE-ASSETS.md) [![Release](https://img.shields.io/github/v/release/routerpipe-byte/houdaofire)](https://github.com/routerpipe-byte/houdaofire/releases/latest) [![Stars](https://img.shields.io/github/stars/routerpipe-byte/houdaofire?style=social)](https://github.com/routerpipe-byte/houdaofire/stargazers)

**猴岛行动（Houdao Fire）** 是一款免费、开源的第一人称射击游戏（FPS），直接在网页浏览器里运行（WebGL），不用安装、不用插件。用 Three.js 和 TypeScript 写成，可以单机打机器人，也可以自己架服务器和朋友联机对战。

**在线试玩：<https://gogogo.houdao.com>**

![Houdao Fire gameplay: first-person view with a sniper rifle on the Cloister map](docs/screenshots/sniper.jpg)

| ![Main menu](docs/screenshots/menu.jpg) | ![Assault rifle gameplay](docs/screenshots/rifle.jpg) |
| --- | --- |

## 特点

- **打开浏览器就能玩**：Three.js + WebGL，电脑和手机（触屏操作）都支持，可以装成 PWA。
- **单机打机器人**，也能**联机对战**：自带 Node.js 独立服务器、管理界面，家用宽带可以打洞联机。
- **玩法**：死亡竞赛、赏金回合（带购买菜单和经济）、刀战、手枪战、军备竞赛。
- **经典战术射击的手感**：后坐力弹道、购买菜单、电台指令、熟悉的键位。
- **素材全部可以再分发**：人物、武器、手臂、地图、配音都是原创（CC BY 4.0），声音和贴图用 CC0 / CC BY 素材，没有任何从别的游戏里扒的东西。
- **为 AI 编程代理准备好了**：有一份完整的[代理开发说明](AGENTS.md)，照着就能加人物、武器、地图、声音、玩法。
- **三种语言**：中文、英文、西班牙文。560 多项自动测试。

仓库里的人物、手臂、武器、地图、配音都是本项目制作的，不含任何游戏厂商的素材，来源见 [CREDITS.md](CREDITS.md)。

## 跑起来

要 Node 22.12 以上。

```
npm ci
npm run dev
```

浏览器打开 http://localhost:5190 。

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发服务器 |
| `npm run build` | 类型检查并打包到 `dist/` |
| `npm run build:solo` | 打单机版（没有联机入口）到 `dist-solo/` |
| `npm test` | 跑测试 |
| `npm run ds` | 联机服务器 |

## 用 AI 做二次开发

这个项目本身大部分是和 AI 代理一起做出来的，也欢迎你这样接着做。**[AGENTS.md](AGENTS.md) 是写给 AI 代理的开发说明**：怎么做人物、武器、手臂、地图、道具、声音、玩法，每一类用哪个脚本、改哪张表、怎么验收。

用 Claude Code、Codex、Cursor 之类的工具打开这个仓库，它们会自动读到这份说明。然后直接说你想做什么，比如：

- "照 AGENTS.md 给红队加一个新人物，穿雨衣的。"
- "照回廊的做法做一张新地图，两层楼的仓库。"
- "把霰弹枪的枪声换成更闷的。"

做模型和配音要用到 Blender 和几个按量收费的生成服务，准备方法见 AGENTS.md 的「外部工具」。

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。最重要的一条：**只收干净的素材**——自己做的，或许可明确允许再分发的。

## 许可

代码按 [MIT](LICENSE) 许可；素材按 CC BY 4.0，来自别人的素材保持各自原来的许可，见 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)。
