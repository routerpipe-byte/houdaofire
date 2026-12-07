**English** | [中文](README.zh-CN.md) | [Español](README.es.md)

# Houdao Fire — open-source browser FPS game (Three.js + TypeScript)

[![License: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](LICENSE) [![Assets: CC BY 4.0](https://img.shields.io/badge/assets-CC%20BY%204.0-lightgrey.svg)](LICENSE-ASSETS.md) [![Release](https://img.shields.io/github/v/release/routerpipe-byte/houdaofire)](https://github.com/routerpipe-byte/houdaofire/releases/latest) [![Stars](https://img.shields.io/github/stars/routerpipe-byte/houdaofire?style=social)](https://github.com/routerpipe-byte/houdaofire/stargazers)

**Houdao Fire（猴岛行动）** is a free, open-source first-person shooter (FPS) that runs in the web browser with WebGL. Built with Three.js and TypeScript, no install and no plugins. Play offline against AI bots, or host your own dedicated multiplayer server and play online with friends.

**Play the live demo: <https://gogogo.houdao.com>**

![Houdao Fire gameplay: first-person view with a sniper rifle on the Cloister map](docs/screenshots/sniper.jpg)

| ![Main menu](docs/screenshots/menu.jpg) | ![Assault rifle gameplay](docs/screenshots/rifle.jpg) |
| --- | --- |

## Features

- **Runs in any modern browser** — WebGL via Three.js, desktop and mobile (touch controls), installable as a PWA.
- **Single-player with bots** and **online multiplayer** with a self-hosted Node.js dedicated server, admin panel, and NAT hole-punching for home connections.
- **Game modes**: deathmatch, bounty rounds with a buy menu and economy, knife-only, pistol-only, arms race.
- **Classic tactical-shooter feel**: recoil patterns, buy menu, radio commands, familiar key bindings.
- **100% redistributable assets**: original characters, weapons, arms, map and voice lines (CC BY 4.0), plus CC0 / CC BY sounds and textures. No ripped game assets.
- **Made to be extended with AI coding agents**: a full [agent guide](AGENTS.en.md) for adding characters, weapons, maps, sounds and modes.
- **Three languages**: Chinese, English, Spanish. 560+ automated tests.

The characters, first-person arms, weapons, map and voice lines in this repository were made for this project. It contains no assets from any game publisher. Sources are listed in [CREDITS.md](CREDITS.md).

## Getting started

Requires Node 22.12 or later.

```
npm ci
npm run dev
```

Open http://localhost:5190 in your browser. The game UI is available in Chinese, English and Spanish (add `?lang=en` or `?lang=es` to the URL).

| Command | What it does |
| --- | --- |
| `npm run dev` | Development server |
| `npm run build` | Type-check and bundle into `dist/` |
| `npm run build:solo` | Offline-only build (no online entry) into `dist-solo/` |
| `npm test` | Run the tests |
| `npm run ds` | Dedicated multiplayer server |

## What is playable today

One map, "Cloister", with deathmatch, bounty, knife-only, pistol-only and arms-race modes. The rules for bomb defusal, defense and hostage rescue are implemented and tested, but there is no map with bomb sites or hostage points yet. Making one is a great first contribution.

Open issues that the tests can measure are listed in [KNOWN_ISSUES.md](KNOWN_ISSUES.md) (Chinese).

## Building on it with AI agents

Most of this project was built together with AI coding agents, and you are welcome to continue the same way. **[AGENTS.en.md](AGENTS.en.md) is the development guide written for AI agents** ([AGENTS.md](AGENTS.md) is the Chinese original, which tools pick up automatically): how to make characters, weapons, arms, maps, props, sounds and game modes, which script to use for each, which table to edit, and how to verify the result.

Open the repository with Claude Code, Codex, Cursor or a similar tool, then just say what you want, for example:

- "Following AGENTS.md, add a new character to the red team, wearing a raincoat."
- "Make a new map the way Cloister is made: a two-storey warehouse."
- "Replace the shotgun sound with a more muffled one."

Making models and voice lines needs Blender and a few pay-per-use generation services. See "External tools" in the agent guide.

## Contributing

See [CONTRIBUTING.en.md](CONTRIBUTING.en.md). The most important rule: **clean assets only** — made by you, or under a licence that clearly allows redistribution.

Source comments and UI strings are written in Chinese; English and Spanish UI text comes from dictionaries (see `tools/i18n/README.md`). Issues and pull requests in English are welcome.

## Licence

Code is under the [MIT](LICENSE) licence. Assets are under CC BY 4.0; third-party assets keep their original licences. See [LICENSE-ASSETS.md](LICENSE-ASSETS.md).
