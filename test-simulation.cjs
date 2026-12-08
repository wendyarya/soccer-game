// test-simulation.cjs — headless checks for the pure game logic.
// Run: node test-simulation.cjs   (no dependencies, no network)
// Covers the original 12 checks plus the integrated version's features:
// passing (with cooldown + forward-only rule), sprint stamina,
// possession tracking, shot/save counting, the dribble meter with its
// heavy touch, and a full-match balance probe.
const lib = require('./game/game.js');
const { createState, stepGame, formatClock, matchResult, checkGoal, passBall, shoot } = lib;

let failures = 0;
function assert(name, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name} — ${detail}`);
  if (!cond) failures++;
}
function freshPlaying() { const s = createState(); s.phase = 'playing'; return s; }
function idle() { return { up: false, down: false, left: false, right: false, shoot: false, pass: false, sprint: false }; }

// 1. Initial state
const s0 = createState();
assert('initial state', s0.players.length === 10 && s0.scoreHome === 0 && s0.scoreAway === 0 && s0.timeLeft === 120 && s0.phase === 'ready' && s0.shotsHome === 0 && s0.shotsAway === 0 && s0.savesHome === 0 && s0.savesAway === 0,
  `players=${s0.players.length} blue=${s0.players.filter(p => p.team === 'blue').length} red=${s0.players.filter(p => p.team === 'red').length} timeLeft=${s0.timeLeft} shots=${s0.shotsHome}-${s0.shotsAway} saves=${s0.savesHome}-${s0.savesAway}`);
assert('jersey numbers 1,2,3,9,10 + stamina', s0.players.every(p => [1, 2, 3, 9, 10].includes(p.num)) && s0.players.every(p => p.stamina === 100),
  `nums=${s0.players.map(p => p.num).join(',')} stamina all 100`);
assert('formatClock', formatClock(120) === '2:00' && formatClock(65) === '1:05' && formatClock(0) === '0:00',
  `120->${formatClock(120)}, 65->${formatClock(65)}, 0->${formatClock(0)}`);

// 2. Goal detection: ball inside each goal mouth
const g1 = createState(); g1.ball = { x: 30, y: 300, vx: 0, vy: 0, spin: 0 };
assert('goal detection (left/red scores)', checkGoal(g1) === 'away', `checkGoal=${checkGoal(g1)}`);
const g2 = createState(); g2.ball = { x: 930, y: 300, vx: 0, vy: 0, spin: 0 };
assert('goal detection (right/blue scores)', checkGoal(g2) === 'home', `checkGoal=${checkGoal(g2)}`);
const g3 = createState(); g3.ball = { x: 930, y: 100, vx: 0, vy: 0, spin: 0 };
assert('no goal outside mouth', checkGoal(g3) === null, `checkGoal=${checkGoal(g3)}`);

// 3. 2000-tick simulation with scripted input (move right/down, shoot periodically)
const s = freshPlaying();
const input = { up: false, down: false, left: false, right: true, shoot: false, pass: false, sprint: false };
let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
let goals = 0;
for (let i = 0; i < 2000; i++) {
  input.right = i % 120 < 60; input.down = i % 80 < 40;
  input.shoot = i % 200 === 100;
  const before = s.scoreHome + s.scoreAway;
  stepGame(s, input, 1 / 60);
  if (s.scoreHome + s.scoreAway > before) goals++;
  minX = Math.min(minX, s.ball.x); maxX = Math.max(maxX, s.ball.x);
  minY = Math.min(minY, s.ball.y); maxY = Math.max(maxY, s.ball.y);
  if (!Number.isFinite(s.ball.x) || !Number.isFinite(s.ball.y)) { console.log('FAIL  ball went NaN at tick', i); failures++; break; }
  for (const p of s.players) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) { console.log('FAIL  player went NaN at tick', i); failures++; break; }
  }
}
assert('2000 ticks: ball stays finite & in bounds-ish', Number.isFinite(s.ball.x) && minX >= 20 && maxX <= 940 && minY >= 30 && maxY <= 570,
  `ball x range [${minX.toFixed(1)}, ${maxX.toFixed(1)}] y range [${minY.toFixed(1)}, ${maxY.toFixed(1)}] final=(${s.ball.x.toFixed(1)}, ${s.ball.y.toFixed(1)})`);
assert('2000 ticks: clock counts down', s.timeLeft < 120 && s.timeLeft > 0,
  `timeLeft=${s.timeLeft.toFixed(2)}s after ${2000 / 60}s of ticks (goal pauses add time)`);
assert('2000 ticks: players stay in bounds', s.players.every(p => p.x >= 40 && p.x <= 920 && p.y >= 40 && p.y <= 560),
  `all 10 players inside pitch`);
console.log(`INFO  goals scored during simulation: ${goals} (score ${s.scoreHome}-${s.scoreAway}, phase=${s.phase})`);

// 4. Match can end: fast-forward clock to zero
const s2 = freshPlaying(); s2.timeLeft = 0.5;
stepGame(s2, idle(), 1.0);
assert('match ends at 0:00', s2.phase === 'fulltime' && s2.timeLeft === 0, `phase=${s2.phase} timeLeft=${s2.timeLeft}`);
assert('matchResult', matchResult({ scoreHome: 2, scoreAway: 1 }).includes('Harbour') && matchResult({ scoreHome: 1, scoreAway: 1 }) === 'Draw!',
  `2-1 -> ${matchResult({ scoreHome: 2, scoreAway: 1 })}, 1-1 -> ${matchResult({ scoreHome: 1, scoreAway: 1 })}`);

// 5. Goal increments score and triggers kickoff after 2.2s (goalTimer)
const s3 = freshPlaying();
s3.ball = { x: 925, y: 300, vx: 5, vy: 0, spin: 0 };
stepGame(s3, idle(), 1 / 60);
assert('goal increments score + goal phase', s3.scoreHome === 1 && s3.phase === 'goal' && s3.goalFlash === 1.0,
  `score=${s3.scoreHome}-${s3.scoreAway} phase=${s3.phase} goalFlash=${s3.goalFlash}`);
stepGame(s3, idle(), 2.3);
assert('kickoff after goal', s3.phase === 'playing' && Math.abs(s3.ball.x - 480) < 1 && Math.abs(s3.ball.y - 300) < 1,
  `phase=${s3.phase} ball=(${s3.ball.x}, ${s3.ball.y})`);

// 6. Pass: ball leaves toward a teammate and lastTouch is home
const s4 = freshPlaying();
const ctrl4 = s4.selected;
s4.ball = { x: ctrl4.x + 10, y: ctrl4.y, vx: 0, vy: 0, spin: 0 };
passBall(s4, { pass: true });
const ballSpeed4 = Math.sqrt(s4.ball.vx * s4.ball.vx + s4.ball.vy * s4.ball.vy);
assert('pass moves the ball toward a teammate', ballSpeed4 > 7 && ballSpeed4 < 10 && s4.lastTouch === 'home',
  `ball speed=${ballSpeed4.toFixed(2)} lastTouch=${s4.lastTouch}`);
const s4b = freshPlaying();
s4b.ball = { x: 100, y: 100, vx: 0, vy: 0, spin: 0 }; // far from the controlled player
passBall(s4b, { pass: true });
assert('pass does nothing when the ball is far away', s4b.ball.vx === 0 && s4b.ball.vy === 0,
  `ball vx=${s4b.ball.vx} vy=${s4b.ball.vy}`);

// 6b. NEW — pass cooldown: a second pass right after the first does not fire
const vxAfterFirst = s4.ball.vx, vyAfterFirst = s4.ball.vy;
passBall(s4, { pass: true });
assert('pass cooldown blocks an immediate second pass', s4.ball.vx === vxAfterFirst && s4.ball.vy === vyAfterFirst && s4.passCooldown > 0,
  `passCooldown=${s4.passCooldown.toFixed(2)} ball vx unchanged=${s4.ball.vx === vxAfterFirst}`);

// 6c. NEW — a human pass must go forward: with every teammate behind,
// the pass does not fire
const s4c = freshPlaying();
const ctrl4c = s4c.selected;
ctrl4c.x = 700; ctrl4c.y = 300; // deep in the red half, all teammates behind
s4c.ball = { x: 710, y: 300, vx: 0, vy: 0, spin: 0 };
passBall(s4c, { pass: true });
assert('pass does nothing when no teammate is ahead', s4c.ball.vx === 0 && s4c.ball.vy === 0,
  `ball vx=${s4c.ball.vx} vy=${s4c.ball.vy} (all teammates behind the carrier)`);

// 7. Sprint: faster movement, stamina drains (32/s), then refills (16/s) at rest
function walkDistance(sprint) {
  const st = freshPlaying();
  const c = st.selected; c.x = 480; c.y = 300;
  const inp = idle(); inp.right = true; inp.sprint = sprint;
  for (let i = 0; i < 60; i++) stepGame(st, inp, 1 / 60);
  return { dx: c.x - 480, stamina: c.stamina };
}
const walk = walkDistance(false), run = walkDistance(true);
assert('sprint moves faster than walking', run.dx > walk.dx * 1.2,
  `walk dx=${walk.dx.toFixed(1)} sprint dx=${run.dx.toFixed(1)}`);
assert('sprint drains stamina', run.stamina < 100 && run.stamina > 0,
  `stamina after 1s sprint=${run.stamina.toFixed(1)}`);
const st2 = freshPlaying();
st2.selected.stamina = 40;
for (let i = 0; i < 60; i++) stepGame(st2, idle(), 1 / 60);
assert('stamina refills at rest', st2.selected.stamina > 40 && st2.selected.stamina <= 56,
  `stamina 40 -> ${st2.selected.stamina.toFixed(1)} after 1s rest`);

// 8. Possession follows the last touch (short window, before the red
// chaser can arrive at ~tick 25), and shots are counted
const s5 = freshPlaying();
const c5 = s5.selected;
s5.ball = { x: c5.x + 10, y: c5.y, vx: 0, vy: 0, spin: 0 };
for (let i = 0; i < 20; i++) stepGame(s5, idle(), 1 / 60);
assert('possession accrues to the team that touched last', s5.possHome > 0.25 && s5.possAway === 0,
  `possHome=${s5.possHome.toFixed(2)}s possAway=${s5.possAway.toFixed(2)}s after 20 ticks`);
const s6 = freshPlaying();
const c6 = s6.selected;
s6.ball = { x: c6.x + 10, y: c6.y, vx: 0, vy: 0, spin: 0 };
shoot(s6, { shoot: true });
assert('shoot in range counts a home shot', s6.shotsHome === 1 && s6.ball.vx > 0,
  `shotsHome=${s6.shotsHome} ball vx=${s6.ball.vx.toFixed(2)}`);

// 8b. NEW — away shots are counted when the red AI actually shoots
const s7 = freshPlaying();
const redFwd = s7.players[7]; // red FWD 9
redFwd.x = 195; redFwd.y = 300;
s7.ball = { x: 200, y: 300, vx: 0, vy: 0, spin: 0 };
for (let i = 0; i < 5; i++) stepGame(s7, idle(), 1 / 60);
assert('red AI shoots in range and it counts as an away shot', s7.shotsAway >= 1,
  `shotsAway=${s7.shotsAway} after 5 ticks (red FWD at 195,300 with the ball)`);

// 8c. NEW — goalkeeper save: a fast ball at the keeper is parried and counted
const s8 = freshPlaying();
s8.ball = { x: 150, y: 300, vx: -8, vy: 0, spin: 0 };
for (let i = 0; i < 20; i++) stepGame(s8, idle(), 1 / 60);
assert('keeper save counts and the ball is parried away from goal', s8.savesHome >= 1 && s8.scoreAway === 0,
  `savesHome=${s8.savesHome} scoreAway=${s8.scoreAway} ball=(${s8.ball.x.toFixed(0)}, ${s8.ball.y.toFixed(0)})`);

// 9. NEW — dribble meter: fills smoothly (single dt-based owner) and the
// heavy touch fires exactly at the 2.2 s limit
const s9 = freshPlaying();
const c9 = s9.selected;
c9.dribbleTime = 1.0;
s9.lastTouchPlayer = c9; s9.lastTouch = 'home';
s9.ball = { x: c9.x + 10, y: c9.y, vx: 0, vy: 0, spin: 0 };
for (let i = 0; i < 20; i++) stepGame(s9, idle(), 1 / 60);
assert('dribble meter fills at 1x time (no double increment)', c9.dribbleTime > 1.2 && c9.dribbleTime < 1.5 && c9.dribbleCooldown === 0,
  `dribbleTime 1.0 -> ${c9.dribbleTime.toFixed(2)} after 20 ticks, cooldown=${c9.dribbleCooldown}`);
const s9b = freshPlaying();
const c9b = s9b.selected;
c9b.dribbleTime = 2.19;
s9b.lastTouchPlayer = c9b; s9b.lastTouch = 'home';
s9b.ball = { x: c9b.x + 10, y: c9b.y, vx: 0, vy: 0, spin: 0 };
for (let i = 0; i < 3; i++) stepGame(s9b, idle(), 1 / 60);
assert('heavy touch fires at the 2.2 s limit', c9b.dribbleCooldown > 0.3 && c9b.dribbleTime < 0.1,
  `dribbleCooldown=${c9b.dribbleCooldown.toFixed(2)} dribbleTime=${c9b.dribbleTime.toFixed(2)} after 3 ticks`);

// 10. Balance probe: 3 full scripted matches + 1 idle match.
// Deterministic (no Math.random in the logic), so these bounds are stable.
function scriptedMatch(seed) {
  const st = createState();
  st.phase = 'playing';
  const inp = { up: false, down: false, left: false, right: true, shoot: false, pass: false, sprint: false };
  let ticks = 0;
  while (st.phase !== 'fulltime' && ticks < 20000) {
    inp.right = (ticks + seed * 37) % 120 < 60;
    inp.down = (ticks + seed * 53) % 80 < 40;
    inp.shoot = (ticks + seed * 11) % 200 === 100;
    inp.pass = (ticks + seed * 7) % 300 === 150;
    inp.sprint = (ticks + seed * 29) % 240 < 60;
    stepGame(st, inp, 1 / 60);
    ticks++;
  }
  return st;
}
let homeGoals = 0, awayGoals = 0, maxMargin = 0;
const probeLines = [];
for (let m = 0; m < 3; m++) {
  const r = scriptedMatch(m);
  homeGoals += r.scoreHome; awayGoals += r.scoreAway;
  maxMargin = Math.max(maxMargin, Math.abs(r.scoreHome - r.scoreAway));
  probeLines.push(`match ${m}: ${r.scoreHome}-${r.scoreAway} (shots ${r.shotsHome}-${r.shotsAway}, saves ${r.savesHome}-${r.savesAway})`);
}
const idleMatch = freshPlaying();
for (let i = 0; i < 20000 && idleMatch.phase !== 'fulltime'; i++) stepGame(idleMatch, idle(), 1 / 60);
probeLines.push(`idle-human: ${idleMatch.scoreHome}-${idleMatch.scoreAway} (shots ${idleMatch.shotsHome}-${idleMatch.shotsAway})`);
console.log('INFO  balance probe — ' + probeLines.join(' · '));
assert('balance: both teams score across scripted matches', homeGoals >= 1 && awayGoals >= 1,
  `home ${homeGoals} goals, away ${awayGoals} goals in 3 scripted matches`);
assert('balance: no blowout in a scripted match', maxMargin <= 4,
  `largest margin ${maxMargin} goals`);
assert('balance: an idle human loses (red scores more)', idleMatch.scoreAway > idleMatch.scoreHome,
  `idle-human ${idleMatch.scoreHome}-${idleMatch.scoreAway}`);

console.log(failures === 0 ? '\nRESULT: PASS' : `\nRESULT: FAIL (${failures} failures)`);
process.exit(failures === 0 ? 0 : 1);
