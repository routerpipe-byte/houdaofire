[中文](AGENTS.md) | **English**

# Development guide for AI agents

This guide is written for AI coding agents such as Claude Code, Codex and Cursor (people can read it too). Following it, you can build on this project: swap characters, add guns, make maps, change sounds, add game modes.

This is a translation of [AGENTS.md](AGENTS.md). If the two ever disagree, the Chinese file is the one kept up to date.

**Read "Rules" and "What the project looks like" first, then jump to the section for your task.**

## Rules

1. **Clean assets only.** Made by you, or under a licence that clearly allows redistribution (CC0, CC BY and the like). Do not add models, textures, maps or recordings from any game publisher, and do not add original Mixamo animation files (redistribution is not allowed). When you add someone else's asset, record its source and licence in `CREDITS.md`.
2. **No secrets in the repository.** The image, 3D and voice generation scripts read keys from environment variables (see "External tools"). Never write a key into code, docs or commit messages.
3. **Visual changes are verified by looking.** After changing a model, a hand position, a map or the UI, take screenshots with `tools/shot.mjs` and look at them yourself. Correct numbers alone are not enough.
4. **Run the checks.** `npx tsc --noEmit` must pass; `npm test` must not have more failures than before you started.
5. **Do not invent control conventions.** Key bindings, the buy menu, reloading and so on follow the habits of classic first-person shooters. Do not change the existing ones.
6. **Guns use codenames.** No real manufacturers' model names in the UI. Names are written directly in source: `LOADOUTS[*].name` in `src/game/loadouts.ts` (full name) and `WEAPON_LABELS` in `src/ui/ui.ts` (full and short names).

## What the project looks like

A first-person shooter that runs in the browser: Three.js rendering, TypeScript, bundled with Vite. It can be played offline against bots or online through a server (`server/`).

```
npm ci            # install dependencies (Node 22.12+)
npm run dev       # development server, http://localhost:5190
npm run build     # type-check + bundle into dist/
npm test          # all tests
npm run ds        # multiplayer server
```

| Directory | Contents |
| --- | --- |
| `src/game/` | Game logic, no rendering: weapon values, movement, bots, map collision, game modes. The server uses the same code |
| `src/render/` | Graphics and sound: characters, weapons, arms, map, effects, audio |
| `src/ui/` | UI, input, key bindings |
| `src/net/`, `server/` | Network client and server |
| `public/assets/` | Assets loaded at runtime (models, textures, maps, sounds) |
| `tools/` | Asset-making scripts: Blender scripts, image generation, 3D generation, voice, translation |
| `tests/` | Tests (Node's built-in test runner) |

Source comments and UI strings are in Chinese.

**Coordinate convention** (all models and maps): metres, right-handed, x right, y up, -z forward. Characters are about 1.81 m tall.

**Debug URL parameters** (on the dev server):
- `?debug=1&windowed=1`: enables debug hooks; the page exposes `__houdao` (simulation, scene, camera) and `__THREE_GAME_TEST_HOOKS__`.
- `&capture=active-play&weapon=rifle`: freezes on a frame holding a given gun.
- `&capture=reload&reloadProgress=0.3`: freezes at a moment of the reload. `&shotAge=0.03` shows the moment of firing.

**Screenshots**: `node tools/shot.mjs "<url>" <steps.json>` runs the game in headless Edge, executes scripts and takes screenshots. The step file format is described in the comment at the top of `tools/shot.mjs`. On other systems, point the `EDGE_PATH` environment variable at any Chromium-based browser.

## External tools

Needed for models and sounds. None are in the repository; set them up yourself:

| Tool | Used for | How scripts find it |
| --- | --- | --- |
| Blender 5.x | Cleaning up models, baking map lighting | `blender` on the command line; some scripts read the `BLENDER` environment variable |
| Python 3 | Texture processing, translation dictionaries | `python` on the command line; some scripts read `PYTHON` / `PY_ASSETS`. Install whatever package is missing (Pillow, numpy, etc.; see the imports at the top of each script) |
| An image-to-3D service | Raw models for characters, weapons, props | `tools/gen3d/tripo.mjs` uses Tripo; key in the `TRIPO_API_KEY` environment variable. Any service that outputs a textured GLB works |
| An image generation API | Concept art | `tools/art/genimg.mjs`, OpenAI-compatible API; environment variables `NEWAPI_BASE` (endpoint) and `NEWAPI_KEY` |
| A voice API | Radio and announcer lines | `tools/art/genvoice.mjs`, same two environment variables |

Most of these services charge per use. **Before spending money, tell the user how much it will cost and wait for their approval.**

## The general asset pipeline

Characters, weapons and props follow the same path:

1. **Write the concept-art prompt** in `tools/art/prompts/` (adapt an existing one). Requirements: a single object, plain background, side view or three-view, no text or logos.
2. **Generate the concept art**: `node tools/art/genimg.mjs <model> <output.png> <prompt.txt>`.
3. **Image to 3D**: see `node tools/gen3d/tripo.mjs --help`. Characters also get rigged at this step.
4. **Clean up with a Blender script** to the orientation, size, polygon count and texture size the game expects (scripts per asset type are listed below).
5. **Put it in `public/assets/`, register it in the table in code**, then take screenshots in the game.

Keep raw models and intermediate files in `work/` (already in `.gitignore`); only finished assets go into `public/assets/`.

## Characters

- Output: `public/assets/characters/own/<name>.glb`, with skeleton and textures, no animations.
- Cleanup script: `tools/chars/fit_character.py` (all parameters and every step are documented at the top). The input is the rigged GLB from the image-to-3D service (bones use Mixamo naming).
  ```
  blender -b -P tools/chars/fit_character.py -- <rigged.glb> public/assets/characters/own/<name>.glb --preview <preview dir, absolute path>
  ```
- Register: add a row to `SOLDIER_MODELS` in `src/render/soldierRoster.ts` (`bytes` is the size of the finished file), then add the id to the blue or red team in `SOLDIER_TEAM_ROSTER`.
- Animations: all characters share `public/assets/characters/own/locomotion.glb` (stand, walk, run), retargeted to each character at runtime. To change animations use `tools/chars/make_locomotion.mjs`.
- Holding a gun, crouching, getting hit and falling are computed in code: `src/render/characters.ts` and `characterDeath.ts`.
- Hostages: `public/assets/hostages/own/hostage-1.glb`, `hostage-2.glb`, loaded in `src/render/hostages.ts`.
- Verification: in the game, screenshot the character standing, walking, running, crouching and holding each gun; check that feet touch the ground, hands grip the gun, and shoulders and armpits do not tear. `tests/ownCharacters.test.ts` checks skeleton and proportions.

## Weapons

- Output: `public/assets/runtime/own/<id>.glb`. There are nine fixed ids: `rifle`, `m4`, `smg`, `shotgun`, `sniper`, `pistol`, `deagle`, `glock`, `knife`.
- **The complete procedure is in the comment at the top of `src/render/ownWeapons.ts`.** Follow it. In short:
  1. Write the spec `tools/weapons/specs/<id>.json` (fields are explained in `tools/weapons/specs/README.md`; you can start from `rifle.json`).
  2. `tools/weapons/fit_weapon.py` orients, scales, decimates and splits out moving parts such as the magazine and bolt; `tone_glb.py` adjusts textures.
  3. `node tools/weapons/inspect_glb.mjs <output.glb>` checks it against the game's conventions.
  4. `node tools/weapons/contacts.mjs <output.glb> --kind <id>` measures where the two hands grip; paste the entry it prints into `OWN_WEAPON_TABLE`. When redoing an existing gun you can add `--ref` so the new grip points follow the old ones: the reference is the gun currently in the repository (copy it to `work/` before overwriting, `--ref work/<id>-old.glb`). For a brand-new gun, omit `--ref`.
  5. Tune it while looking at the game, copy the numbers back into the table, and bump `OWN_WEAPON_VERSION`.
- Gun coordinates: origin at the top of the grip behind the trigger, muzzle towards -z.
- Shop image: `public/assets/ui/shop/own/<id>.png`.
- Values (damage, fire rate, magazine, price): `src/game/loadouts.ts`. Names: `LOADOUTS[*].name` in the same file and `WEAPON_LABELS` in `src/ui/ui.ts`; the two must agree. Codenames mentioned in help text (the tactical manual in `ui.ts`, mode descriptions in `src/game/offlineModes.ts`) must be updated too, and translations added (see "Languages").
- **Adding a tenth weapon** is more than adding one file: `WeaponKind` in `src/game/types.ts`, `loadouts.ts`, `ownWeapons.ts`, `ownArms.ts`, and the weapon bar and buy menu in the UI (`src/ui/ui.ts`, `src/cs16.ts`) all need entries. Search for an existing id (for example `deagle`) to see everywhere it appears.
- Verification: screenshots while holding, firing and reloading; `tests/ownWeapons.test.ts` checks every gun in the table.

## First-person arms

- Output: `public/assets/runtime/own/arms.glb`, containing five fixed hand shapes (grip, support, fist, wrap, relaxed). Each hand plus forearm is rigid; fingers do not bend.
- Generator: `tools/arms/build_arms.py` (Blender).
- How the two hands are placed for each gun: `OWN_ARM_TABLE` in `src/render/ownArms.ts` (`OWN_ITEM_TABLE` for grenade and bomb). Each entry is a hand shape, rotation, and which point on the hand attaches to the grip point.
- Tuning: open a frozen frame on the dev server and edit `__ownArms.table.<id>.left` in the browser console; changes apply immediately. Copy the final numbers back and bump `OWN_ARMS_VERSION`.

## Grenades, bombs and other props

- Output: `public/assets/runtime/own/grenade.glb`, `c4.glb`.
- Cleanup script: `tools/props/fit_prop.py` (orient, size, decimate).
- Position in the hand and third-person appearance: `src/render/heldItems.ts`.

## Maps

There is currently one map, "Cloister". The whole map is generated by one Blender script that reads no external files. **The safest way to make a new map is to copy it.**

- Generator: `tools/maps/cloister.py`. It writes to `public/assets/maps/<map name>/`:
  - `fw-map.glb` visuals, `fw-lightmap.png` baked lighting, `fw-collision.bin` collision triangles, `fw-map.json` spawns and bounds, `plan.png` floor plan.
  ```
  blender -b -P tools/maps/cloister.py -- --draft      # rough lighting, for layout work
  blender -b -P tools/maps/cloister.py                 # final bake
  npx tsx tools/maps/build-nav.ts public/assets/maps/cloister --centered   # bot navigation; errors if a spawn is stuck or the teams cannot reach each other
  npx tsx tools/maps/balance.ts                        # bots fight each other; check that the two teams win about equally
  ```
- Use the textures in `public/assets/environment/` (CC0), or make your own.
- **Adding a map currently means touching several places in code**; it is not yet "drop in a directory":
  - `src/game/map.ts`: the `MapId` type, the `MAPS` table, `SELECTABLE_MAPS`.
  - Write this map's collision loading and bot patrol routes following `src/game/cloister.ts`.
  - `src/main.ts`: search for `cloister`; there is one check where assets load and one where the visuals are created.
  - `server/dedicated.ts`, `server/host.ts`: the server's map table.
  - `public/assets/ui/<map name>-preview.jpg`: the preview image in the menu.
  - Write tests following `tests/cloister.test.ts`.
  Making "adding a map" simpler is itself a very worthwhile change.
- Verification: screenshot the spawns, every passage and every stair; look for clipping, getting stuck and falling out of the map; let bots play a match and watch for places they get stuck.

## Sounds

- Files: `public/assets/audio/*.wav`. The list is `SOUND_LIBRARY` at the top of `src/render/audio.ts`; which shot sound each gun uses is `SHOT_ASSETS` in the same file. Sources are recorded in `public/assets/audio/manifest.json`.
- **Replace a sound**: overwrite the wav of the same name (mono; keeping the original sample rate is easiest).
- **The heavy sounds (sniper shot, grenade, bomb, sniper hit)** are processed from other clean sounds in the repository. The whole recipe is `tools/audio/build-heavy.ts` (`npx tsx tools/audio/build-heavy.ts` regenerates them; the output is deterministic). To tune them, edit that script.
- **Add a sound**: add the file, add its name to `SOUND_LIBRARY`, and write the playback in `audio.ts` following a similar event.
- **Voice** (radio, announcer): `public/assets/audio/own/radio/`, `voice/`. The line list is `tools/art/voice-lines.json`; batch generation is `node tools/art/genvoice.mjs` (use `--dry-run` first to see the requests, then `--limit 2` to make two samples to listen to). The radio effect is in `tools/art/radiofx.mjs`.
- Verification: you cannot hear sound. When you produce a new sound, tell the user explicitly "I have not heard this, please listen to it"; do not report it as verified. `tests/combatAudio.test.ts` can check objective measures such as loudness and clipping.

## Languages

All UI strings in source are Chinese; English and Spanish are substituted on the page from dictionaries. See `tools/i18n/README.md`. After changing UI text:

```
python tools/i18n/build.py --list    # lists fragments missing a translation; add them to the json files in tools/i18n/tr/ (admin.json / game.json) and rerun until 0 missing
```

## Game modes

- Mode definitions: `src/game/offlineModes.ts`; rules, rounds, economy: `src/game/rules.ts`, `economy.ts`, `bountyRounds.ts`; main loop: `src/game/simulation.ts`.
- **Modes playable today**: on Cloister, deathmatch, bounty, knife-only, pistol-only and arms race. The rules and tests for bomb defusal and defense exist (they run on `desert` and `snow`, two code-built test arenas), but Cloister has no bomb sites, so they cannot be selected in the menu. Hostage rescue has rules but no map with hostage points. Make a map with bomb sites or hostage points and these modes become usable.
- Unfixed problems are listed in `KNOWN_ISSUES.md`; each entry gives the symptom, the test that watches it, and where to start.
- Bots: `src/game/botTactics.ts`, `botCombat.ts`, `botMotion.ts`.
- `src/game/` does not depend on the browser and runs directly in Node, so gameplay changes should come with tests (follow a similar file in `tests/`).

## When you are done

1. `npx tsc --noEmit` and `npm test`.
2. Attach screenshots for visual changes; for sound changes, say that you have not heard them.
3. Record new assets in `CREDITS.md`.
4. In the commit message, say what you did, how you verified it, and what is left undone.
