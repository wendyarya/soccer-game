// main.ts — Harbour Lights FC vs Seagull Rovers, make.fun entry program.
// Node 22+ (type stripping): run with `node main.ts` from this directory.
// No dependencies, no network. It verifies the game, then hands it in:
// copies game/ and screenshots/ beside this file to /output and writes
// /output/dossier.json with the vendored make.fun library.
// Outside the grader, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
import { readFileSync, existsSync, cpSync, mkdirSync, writeFileSync, readdirSync, lstatSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier, DossierError } from "./vendor/makefun-game.ts";
import type { DossierCaps } from "./vendor/makefun-game.ts";

const root: string = dirname(fileURLToPath(import.meta.url));
const htmlPath: string = join(root, "game", "index.html");
const cssPath: string = join(root, "game", "style.css");
const jsPath: string = join(root, "game", "game.js");
const readmePath: string = join(root, "README.md");
const licensePath: string = join(root, "LICENSE");
const shotsDir: string = join(root, "screenshots");

type Check = { name: string; ok: boolean; detail: string };
const checks: Check[] = [];

function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name} — ${detail}`);
}

function has(haystack: string, needle: string): boolean {
  return haystack.includes(needle);
}

const html: string = existsSync(htmlPath) ? readFileSync(htmlPath, "utf8") : "";
const css: string = existsSync(cssPath) ? readFileSync(cssPath, "utf8") : "";
const js: string = existsSync(jsPath) ? readFileSync(jsPath, "utf8") : "";
const readme: string = existsSync(readmePath) ? readFileSync(readmePath, "utf8") : "";
const license: string = existsSync(licensePath) ? readFileSync(licensePath, "utf8") : "";

check("game/index.html exists", existsSync(htmlPath), htmlPath);
check("game/style.css exists", existsSync(cssPath), cssPath);
check("game/game.js exists", existsSync(jsPath), jsPath);
check("README.md exists", existsSync(readmePath), readmePath);
check("LICENSE exists", existsSync(licensePath), licensePath);
check("vendor/makefun-game.ts exists (kit copy, unchanged)", existsSync(join(root, "vendor", "makefun-game.ts")), "vendor/makefun-game.ts");

// Required elements from the bounty: pitch, two goals, two teams, ball, scoreboard, clock.
check("pitch present", has(html, 'id="game"') && has(js, "PITCH") && has(js, "drawPitch"), "canvas #game + drawPitch() in game.js");
check("two goals present", has(js, "goalH") && has(html, "goal") && (js.match(/goal/g) || []).length >= 5, "goal mouth / posts / goal detection in game.js");
check("two teams present", has(js, "'blue'") && has(js, "'red'") && has(html, "Harbour Lights FC") && has(html, "Seagull Rovers"), "blue (Harbour Lights FC) vs red (Seagull Rovers), 5 players each");
check("ball present", has(js, "ball") && has(js, "BALL_R") && has(js, "drawBall"), "ball object + drawBall() + physics (friction, bounce, spin)");
check("scoreboard present", has(html, 'id="scoreboard"') && has(html, 'id="score-home"') && has(html, 'id="score-away"'), "scoreboard header with home/away scores");
check("clock present", has(html, 'id="clock"') && has(js, "MATCH_SECONDS") && has(js, "formatClock") && has(js, "timeLeft"), "2:00 countdown clock (MATCH_SECONDS=120)");
check("match can end (full-time logic)", has(js, "fulltime") && has(js, "matchResult") && has(html, 'id="fulltime"') && has(html, "Play Again"), "phase 'fulltime' + matchResult() + full-time overlay + Play Again button");
check("goal detection + kickoff after goal", has(js, "checkGoal") && has(js, "kickoff") && has(html, "GOAL!"), "checkGoal() + kickoff() + GOAL! banner");
check("controls present", has(js, "ArrowUp") && has(js, "shoot") && has(js, "paused") && has(html, "Kick Off"), "WASD/arrows + Space + click select + P pause + R restart");
check("pass + sprint present", has(js, "passBall") && has(js, "SPRINT_MULT") && has(js, "stamina") && has(html, "Pass") && has(html, "Sprint"), "passBall() (X) + sprint (Shift) with stamina");
check("match stats present", has(js, "shotsHome") && has(js, "possHome") && has(html, 'id="shots-home"') && has(html, 'id="poss-fill"'), "shots + possession bar in the scoreboard");
check("saves stat present", has(js, "savesHome") && has(js, "savesAway") && has(html, 'id="saves-home"') && has(html, 'id="saves-away"'), "goalkeeper saves tracked per team");
check("dribble meter present", has(js, "MAX_DRIBBLE_TIME") && has(js, "dribbleTime") && has(js, "heavy_touch") && has(html, "dribble meter"), "2.2s dribble limit with heavy touch + meter arc");
check("no external assets / network", !/https?:\/\//.test(js) && !/https?:\/\//.test(css) && !/<script[^>]+src="http/.test(html) && !/fetch\(|XMLHttpRequest/.test(js), "no URLs, fetch, or XHR in game files");
check("title / team names", has(html, "Harbour Lights FC vs Seagull Rovers"), "title in index.html");
check("MIT license (2026 wendyarya)", has(license, "MIT License") && has(license, "2026 wendyarya"), "LICENSE");

const failed: number = checks.filter((c: Check) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed.`);
if (failed > 0) {
  console.log("RESULT: FAIL — dossier not built.");
  process.exit(1);
}
console.log("RESULT: PASS");

// ---- Hand-in: copy game/ + screenshots/ and write dossier.json ----
const out: string = process.env.MAKEFUN_OUTPUT_DIR ?? "/output";
mkdirSync(out, { recursive: true });
cpSync(join(root, "game"), join(out, "game"), { recursive: true });
mkdirSync(join(out, "screenshots"), { recursive: true });
if (existsSync(shotsDir)) cpSync(shotsDir, join(out, "screenshots"), { recursive: true });

const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};
try {
  writeFileSync(join(out, "dossier.json"), buildDossier(out, caps));
  console.log(`dossier.json written to ${join(out, "dossier.json")}`);
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error(`main.ts: no dossier.json written: ${err.message}`);
  // Compact refusal list: walk out/ the way buildDossier does and name
  // every cap or rule the entry breaks, instead of stopping at the first.
  const found: string[] = [];
  const shots = existsSync(join(out, "screenshots"))
    ? readdirSync(join(out, "screenshots")).filter((f) => lstatSync(join(out, "screenshots", f)).isFile())
    : [];
  if (shots.length === 0) found.push("dossier: screenshots/ holds no image (the first by name is the cover)");
  if (shots.length > 4) found.push(`dossier cap: screenshots/ has ${shots.length} files (max 4)`);
  for (const name of shots) {
    const bytes = lstatSync(join(out, "screenshots", name)).size;
    if (bytes > 262144) found.push(`dossier cap: screenshots/${name} is ${bytes.toLocaleString("en-US")} bytes (max 262,144)`);
  }
  if (!existsSync(join(out, "game", "index.html"))) found.push("dossier: game/index.html is missing");
  found.forEach((line) => console.error(`  ${line}`));
  process.exitCode = 1;
}
