[中文](CONTRIBUTING.md) | **English**

# Contributing

Characters, weapons, maps, sounds, game modes and fixes are all welcome, and so is doing the work with an AI agent — see [AGENTS.en.md](AGENTS.en.md).

## Before you submit

1. `npx tsc --noEmit` passes.
2. `npm test` has no more failures than before you started.
3. Visual changes come with screenshots; sound changes say that you have listened to them yourself.
4. New assets are recorded in [CREDITS.md](CREDITS.md) with their source and licence.

## Asset rules

- Only assets you made yourself, or whose licence clearly allows redistribution (CC0, CC BY and the like).
- No models, textures, maps or recordings from any game publisher, including ones "exported from another game and modified".
- No original Mixamo animation files (their terms do not allow redistribution).
- For assets made with a generation service, make sure you have the right to redistribute the output.
- No real firearm manufacturers' model names in the UI; use codenames (the existing ones are in `src/game/loadouts.ts`).

## Secrets

Never commit keys, passwords or private addresses. Scripts read them from environment variables.
