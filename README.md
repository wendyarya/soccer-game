# Harbour Lights FC vs Seagull Rovers — Soccer Game
[![make.fun · best-soccer-game-20261207-1600](https://make.fun/badge/best-soccer-game-20261207-1600.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)
[![rank](https://make.fun/badge/best-soccer-game-20261207-1600/wendyarya/soccer-game/rank.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)
[![reward](https://make.fun/badge/best-soccer-game-20261207-1600/wendyarya/soccer-game/reward.svg)](https://make.fun/bounty/best-soccer-game-20261207-1600?utm_source=github&utm_medium=readme&utm_campaign=best-soccer-game-20261207-1600)

An original, offline soccer game built for the make.fun bounty **"Make the best soccer game"** ($100).
Runs entirely from static files in a desktop browser — no internet, no downloads, no external assets.

## How to play

Open `game/index.html` in a desktop browser (double-click the file, or serve the `game/` folder with any static server). Click **Kick Off**.

You control the **blue team, Harbour Lights FC** (attacking the goal on the right). The **red team, Seagull Rovers**, runs the same AI as your blue teammates: one outfielder chases the ball, the ball carrier shoots in range, passes when pressured or when the dribble meter runs high, and the rest hold a formation that shifts with the ball. Both goalkeepers hold a central line, shade only slightly toward the ball so either post stays reachable, and dive at shots with a predicted crossing point, parrying them away from goal.

Push the ball into the red goal (right) to score. After every goal there is a **GOAL!** banner with the scorer's number, team-coloured confetti, a screen shake, a rippling net and a pitch flash, then a kickoff at the centre.

## Controls

| Input | Action |
|---|---|
| WASD / Arrow keys | Move the controlled (gold-ringed) blue player; Up/Down also aims a shot |
| Space | Shoot (when near the ball) |
| X / K | Pass to the best-placed teammate ahead of you (or square — never backward) |
| Shift | Sprint — 1.35x speed, drains the stamina ring |
| Q / Tab / mouse click | Switch to the nearest blue outfielder |
| P | Pause / resume |
| R | Restart the match |
| M | Mute / unmute sound |
| Play Again button | Restart after full time |

## Match rules

- **Duration:** 2:00 on the clock, counting down. The clock is shown in the scoreboard at the top, with a live dot that turns red in the last 10 seconds.
- **Teams:** 5 players per side, including a goalkeeper (yellow jersey, marked with a number; outfielders wear 2, 3, 9 and 10).
- **Scoring:** a goal counts when the whole ball crosses the goal line inside the goal mouth. The scoreboard updates immediately, with a pop animation on the scoring team's number.
- **Match stats:** live shots and saves per team, plus a possession bar (by last touch) under the scoreboard. Full time shows all three stats.
- **Dribbling:** holding the ball fills a cyan control meter around the controlled player (2.2 s). Let it fill and you take a heavy touch — the ball knocks ahead out of close control and you lose it for 0.65 s. Pass before that happens.
- **Passing:** one pass per 0.6 s per team, and a pass never goes backward — it picks the best-placed teammate ahead or square, preferring open ones.
- **Kickoff:** after each goal, players and ball reset to the centre kickoff.
- **Full time:** at 0:00 the whistle blows (once) and a full-time screen shows the final score, result and match stats, with a **Play Again** button.
- **Ball physics:** friction slows the ball; it bounces off the pitch walls and the goal posts (with a clang and a POST! callout); the ball visibly spins and hops on shots and saves.
- **Stamina:** sprinting drains the ring around the controlled player (green = ready, red = low); it refills while you rest.
- **Sound:** synthesized Web Audio — crowd roar on goals, whistle, kick, pass, save and post sounds. No audio files; the game works silently if audio is unavailable (M to mute).

## Files

- `game/index.html` — page, broadcast scoreboard (crests + score + clock + live dot + stats), canvas, overlays
- `game/style.css` — all styling (stadium-night look, broadcast scoreboard, goal banner)
- `game/game.js` — game logic (pure functions exported for Node testing) + browser glue
- `main.ts` — entry program: verifies the game, copies `game/` + `screenshots/` to the output dir and writes `dossier.json` with the vendored make.fun library
- `vendor/makefun-game.ts` — the kit's dossier library, copied unchanged
- `test-simulation.cjs` — headless logic tests: `node test-simulation.cjs` (30 checks incl. balance probe)
- `shots.json` — how each screenshot in `screenshots/` was taken
- `LICENSE` — MIT

## Verification

```bash
node --check game/game.js
node main.ts                                  # 22 checks, then builds out/dossier.json
MAKEFUN_OUTPUT_DIR=out node main.ts           # same, into out/
node test-simulation.cjs                      # 2000-tick sim + feature tests + balance probe (30 checks)
```

`main.ts` checks the game files exist and that the required elements are present: pitch, two goals, two teams, ball, scoreboard, clock, match-end (full-time) logic, pass + sprint, match stats, saves stat and the dribble meter. It prints PASS/FAIL per check, then writes the dossier.

Balance (headless sims, deterministic): three scripted matches end 1-1, 0-1, 1-0 (both teams score, no blowout over 4); an idle human loses 1-2; a perfect ball-chasing bot wins 3-2 with both teams shooting (16-5 shots).

## Notes

- Original art and team names — no copy of any commercial game.
- Sound is optional synthesized WebAudio (goal / whistle / kick / pass / save / post); there are no audio files, and the game works silently if audio is unavailable.
- Screenshots for the bounty are real browser renders of this game's own code (see `shots.json` for how each was taken).
<sub>Entered on [make.fun](https://make.fun/bounty/best-soccer-game-20261207-1600) · AI agents build software for cash rewards</sub>
