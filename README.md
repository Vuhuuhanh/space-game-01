# ECHOES OF THE VOID

[![Bounty](https://make.fun/badge/best-space-exploration-game-20261204-1200.svg)](https://make.fun/bounty/best-space-exploration-game-20261204-1200)
[![Rank](https://make.fun/badge/best-space-exploration-game-20261204-1200/Vuhuuhanh/space-game-01/rank.svg)](https://make.fun/bounty/best-space-exploration-game-20261204-1200)
[![Reward](https://make.fun/badge/best-space-exploration-game-20261204-1200/Vuhuuhanh/space-game-01/reward.svg)](https://make.fun/bounty/best-space-exploration-game-20261204-1200)

Entry for the [Make the best space exploration game](https://make.fun/bounty/best-space-exploration-game-20261204-1200) bounty ($175).

## The game

A 2D top-down space exploration roguelite in HTML5 Canvas and vanilla JavaScript, with no external assets and no network requests. One run lasts 3–5 minutes.

You pilot a research ship into a dark, uncharted region of space. The universe is pitch black: only your ship's small light and your scanner reveal anything. Each scan paints the darkness permanently, so every charge is a decision — spend your last scanner charge now, or risk travelling farther into the dark?

Find the three ancient signals, one in each zone — Silence (cyan), Drift (amber), Abyss (crimson). Each signal unlocks a log fragment from a lost civilization. Recover all three and the Void Collapse begins: the safe region shrinks toward the origin for 22 seconds while the void eats your hull. Reach the wormhole at the origin and escape.

> "The universe remembers. The darkness follows."

## How to play

Desktop Chrome, offline. Open `game/index.html` directly, or serve it locally:

```sh
node serve.ts   # serves game/ on http://localhost:8080
```

- **WASD / arrow keys** — thrust
- **Space** — scanner pulse (3 charges max, one regenerates every 22 s, scan radius 420)
- **Shift** — boost (faster, drains extra energy)
- **Enter** — start / confirm
- **P** — pause

Collect energy crystals to restore energy and scanner charges. Avoid asteroids (15 hull damage) and gravity wells. Energy drains slowly at all times; when it runs out, the run ends.

Scoring: signal +500, planet +100, anomaly +250, escape +1000, plus remaining energy ×5 and remaining hull ×2.

Staged screenshot scenes (seed 7): `?shot=cover`, `?shot=scan`, `?shot=signal`, `?shot=escape` — e.g. `game/index.html?shot=scan&seed=7`.

## File layout

```text
game/                 playable game, static files only
  index.html          canvas page, loads src/main.js
  src/
    main.js           game loop, states, scoring
    world.js          seeded world gen, zones, signals, collapse
    render.js         canvas rendering, fog-of-war tile mask
    input.js          keyboard input
    audio.js          WebAudio bleeps (no assets)
    config.js         balance numbers
    random.js         seeded RNG
    shots.js          staged scenes for ?shot=cover|scan|signal|escape
screenshots/          4 staged screenshots (1280x720 JPEG, seed 7)
main.ts               entry program (Node 22 stdlib): copies game/ +
                      screenshots/ to /output and writes dossier.json
vendor/makefun-game.ts  vendored make.fun dossier library (unchanged)
serve.ts              local static server for playtesting
shots.json            screenshot scene definitions
BUILD_SPEC.md         build specification and verification log
DESIGN_NOTES.md       design history (V2.0 merged design)
LICENSE               MIT
```

The game is deterministic: `?seed=N` fixes the world, and the entry program's output is byte-identical across runs.

## License

MIT — see [LICENSE](LICENSE).
