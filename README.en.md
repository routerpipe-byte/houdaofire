[中文](README.md) | **English** | [Español](README.es.md)

# Houdao Fire（猴岛行动）

A first-person shooter that runs in the browser. Three.js + TypeScript. Play offline against bots, or host your own server and play online.

**Play the live demo: <https://gogogo.houdao.com>**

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
