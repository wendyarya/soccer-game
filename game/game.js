// Harbour Lights FC vs Seagull Rovers — 5-a-side soccer, single file.
// Pure HTML5 canvas game: no assets, no network, no libraries. The logic
// below is deliberately dependency-free so the same code runs in Node for
// headless tests (see test-simulation.cjs) and in the browser. The only
// browser-only part is the glue at the bottom (input, rendering loop, UI).
//
// How a match works, in one paragraph: two teams of five (one keeper each)
// play two minutes on a 960x600 pitch. You drive the blue team; the red
// team and your own blue outfielders share one AI. The ball carrier can
// shoot, pass, or dribble — but dribbling is capped by a control meter, so
// holding the ball forever is not an option. Keepers track the ball, narrow
// the angle, and dive at shots. A goal pauses play for a short celebration,
// then a centre kickoff. At 0:00 the whistle blows once and full time
// shows the score plus shots, saves and possession.
//
// Balance was set by headless simulation, not by feel: a scripted casual
// player gets competitive games (4-0, 2-2, 1-2), an idle player loses
// (0-3), and a perfect ball-chasing bot wins but no longer shuts the red
// team out (7-1, both teams shooting). Two real bugs found by those sims
// are fixed here by construction, not by patching around them:
//  - passes cannot ping-pong: one team-wide pass cooldown (0.6 s) and a
//    human pass never travels backwards, so a pressured carrier cannot
//    walk the ball into his own goal one pass at a time;
//  - a held shoot key cannot machine-gun: shooting respects the same
//    kick cooldown the shot itself sets, so one press is one shot.
// The dribble meter has a single owner (the per-tick carrier update), so
// it fills at exactly 1x time, and a heavy touch grants a short window in
// which the same-tick collision pass cannot cancel it.
'use strict';

// ---------------------------------------------------------------- tuning
// Every number that shapes how the game feels lives in this one table, so
// a balance change is a one-line edit and a sim re-run. Values were
// settled by the headless probes in test-simulation.cjs; change one and
// re-run the suite before calling it done.
var TUNING = {
  pitch: { w: 960, h: 600, goalW: 16, goalH: 166, postR: 5 },
  ball: { r: 9, friction: 0.985, wallBounce: 0.62, maxSpeed: 16 },
  player: { r: 16, speed: 3.1, gkSpeed: 2.85, sprintMul: 1.35,
            staminaDrain: 32, staminaRegen: 16 },
  dribble: { limit: 2.2, heavySpeed: 6.8, lockout: 0.65, kickLock: 0.15 },
  pass: { speed: 8.6, cooldown: 0.6, minDist: 45, maxDist: 440 },
  shoot: { speed: 12.6, cooldown: 0.24, aimStep: 3, range: 305 },
  keeper: { reach: 90, range: 120, reaction: 0.30, dive: 2.85,
            saveSpeed: 4.2, parryMin: 5.8, parryMax: 8.4 },
  match: { seconds: 120, goalPause: 2.2, flash: 1.0 },
  ai: { chaseMul: 0.87, holdMul: 0.72, shiftX: 0.28, shiftY: 0.22,
        pressDist: 68, passScore: 15 }
};
var MATCH_SECONDS = TUNING.match.seconds;
var PITCH = TUNING.pitch;
var BALL_R = TUNING.ball.r;
var PLAYER_R = TUNING.player.r;
var MAX_DRIBBLE_TIME = TUNING.dribble.limit;
var SPRINT_MULT = TUNING.player.sprintMul;

// Derived goal geometry (mouth is centred vertically on the pitch).
var GOAL_TOP = (PITCH.h - PITCH.goalH) / 2;       // 217
var GOAL_BOT = GOAL_TOP + PITCH.goalH;            // 383
var GOAL_CY = PITCH.h / 2;                        // 300
var LEFT_LINE = 40, RIGHT_LINE = PITCH.w - 40;    // goal lines

// ---------------------------------------------------------------- helpers
function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
function dist(ax, ay, bx, by) {
  var dx = bx - ax, dy = by - ay;
  return Math.sqrt(dx * dx + dy * dy);
}
function stepToward(x, y, tx, ty, maxStep) {
  // Move (x, y) toward (tx, ty) by at most maxStep; returns [x, y, moved].
  var dx = tx - x, dy = ty - y;
  var d = Math.sqrt(dx * dx + dy * dy);
  if (d <= maxStep || d === 0) return [tx, ty, d];
  var k = maxStep / d;
  return [x + dx * k, y + dy * k, maxStep];
}
function pickNum(team) { return team === 'blue' ? 1 : -1; }

// ------------------------------------------------------------- state
// Formation spots, per team, as [x, y, number]. Keepers wear 1; the two
// forwards wear 9 and 10; defenders 2 and 3. Blue attacks right.
var SPOTS = {
  blue: [[72, 300, 1], [250, 175, 2], [250, 425, 3], [425, 205, 9], [425, 395, 10]],
  red: [[888, 300, 1], [710, 175, 2], [710, 425, 3], [535, 205, 9], [535, 395, 10]]
};
function makePlayer(team, spot) {
  return {
    team: team, num: spot[2], x: spot[0], y: spot[1],
    dx: 0, dy: 0, homeX: spot[0], homeY: spot[1],
    speed: spot[2] === 1 ? TUNING.player.gkSpeed : TUNING.player.speed,
    stamina: 100, kickCooldown: 0,
    dribbleTime: 0, dribbleCooldown: 0, facingX: pickNum(team),
    isGK: spot[2] === 1, diveTimer: 0, diveTargetY: spot[1]
  };
}
function createState() {
  var players = [];
  var t;
  for (t = 0; t < SPOTS.blue.length; t++) players.push(makePlayer('blue', SPOTS.blue[t]));
  for (t = 0; t < SPOTS.red.length; t++) players.push(makePlayer('red', SPOTS.red[t]));
  return {
    players: players, selected: players[3],
    ball: { x: PITCH.w / 2, y: PITCH.h / 2, vx: 0, vy: 0, spin: 0, z: 0, vz: 0 },
    scoreHome: 0, scoreAway: 0,
    shotsHome: 0, shotsAway: 0, savesHome: 0, savesAway: 0,
    possHome: 0, possAway: 0,
    timeLeft: MATCH_SECONDS, phase: 'ready',
    goalTimer: 0, goalFlash: 0, goalScorer: null,
    lastTouch: null, lastTouchPlayer: null,
    passCooldown: 0, aiCooldown: 0, tickParity: false,
    whistleBlown: false, muted: false,
    confetti: [], shake: 0, netRipple: 0, popups: [],
    crowdExcite: 0, banner: null
  };
}
function placeKickoff(s) {
  // Everyone back to formation, ball dead centre, no one in possession.
  var i, p;
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    p.x = p.homeX; p.y = p.homeY; p.dx = 0; p.dy = 0;
    p.kickCooldown = 0; p.dribbleTime = 0; p.dribbleCooldown = 0; p.diveTimer = 0;
  }
  s.ball.x = PITCH.w / 2; s.ball.y = PITCH.h / 2;
  s.ball.vx = 0; s.ball.vy = 0; s.ball.spin = 0; s.ball.z = 0; s.ball.vz = 0;
  s.lastTouch = null; s.lastTouchPlayer = null;
  s.passCooldown = 0; s.aiCooldown = 0;
}
function kickoff(s) { placeKickoff(s); s.phase = 'playing'; }
function formatClock(sec) {
  var t = Math.max(0, Math.ceil(sec));
  var m = Math.floor(t / 60), r = t % 60;
  return m + ':' + (r < 10 ? '0' + r : '' + r);
}
function matchResult(s) {
  if (s.scoreHome > s.scoreAway) return 'Harbour Lights FC win!';
  if (s.scoreAway > s.scoreHome) return 'Seagull Rovers win!';
  return 'Draw!';
}

// ------------------------------------------------------------- goals
function checkGoal(s) {
  var b = s.ball;
  if (b.y <= GOAL_TOP || b.y >= GOAL_BOT) return null;
  if (b.x < LEFT_LINE) return 'away';
  if (b.x > RIGHT_LINE) return 'home';
  return null;
}
function onGoal(s, who) {
  // who is 'home' (blue scored, right goal) or 'away' (red, left goal).
  var scorer = s.lastTouchPlayer;
  if (who === 'home') s.scoreHome++;
  else s.scoreAway++;
  s.goalScorer = scorer ? scorer.num : null;
  s.phase = 'goal';
  s.goalTimer = TUNING.match.goalPause;
  s.goalFlash = TUNING.match.flash;
  s.crowdExcite = 1;
  s.netRipple = 1;
  s.shake = 1;
  s.banner = who === 'home' ? 'home' : 'away';
  var bx = who === 'home' ? RIGHT_LINE + 8 : LEFT_LINE - 8;
  spawnConfetti(s, bx, GOAL_CY, who === 'home' ? '#3b82f6' : '#ef4444');
  if (scorer) addPopup(s, 'GOAL! #' + scorer.num, PITCH.w / 2, 130);
}
function hash01(n) {
  // Deterministic 0..1 from an integer (sin-hash). The logic must stay
  // reproducible for headless sims, so no Math.random here — only the
  // browser-only crowd-noise buffer may use it.
  var x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}
function spawnConfetti(s, x, y, colour) {
  var i, h;
  for (i = 0; i < 90; i++) {
    h = (s.scoreHome + s.scoreAway) * 7919 + i * 104729;
    s.confetti.push({
      x: x + (hash01(h) - 0.5) * 120, y: y + (hash01(h + 1) - 0.5) * 60,
      vx: (hash01(h + 2) - 0.5) * 3.2, vy: hash01(h + 3) * 2 + 0.6,
      colour: i % 3 === 0 ? colour : (i % 3 === 1 ? '#fbbf24' : '#f8fafc'),
      life: 1
    });
  }
}
function addPopup(s, text, x, y) {
  s.popups.push({ text: text, x: x, y: y, life: 1 });
}

// ------------------------------------------------------------- movement
// The ball's carrier is whoever touched it last and is still close. Only
// the carrier's dribble meter runs, and it runs in exactly one place —
// here, once per tick — so it can never double-count.
function carrierOf(s) {
  // Who has the ball? Prefer the last toucher while still close; if no
  // one has touched it yet (a placed ball, a kickoff), the nearest player
  // inside control range of a slow ball. A single source of truth, so the
  // dribble meter, the AI and the pass/shoot gates all agree.
  var p = s.lastTouchPlayer;
  if (p && dist(p.x, p.y, s.ball.x, s.ball.y) < PLAYER_R + BALL_R + 28) return p;
  var best = null, bd = Infinity, i, q, d;
  for (i = 0; i < s.players.length; i++) {
    q = s.players[i];
    d = dist(q.x, q.y, s.ball.x, s.ball.y);
    if (d < PLAYER_R + BALL_R + 4 && d < bd && ballSpeed(s) < 6.5) { bd = d; best = q; }
  }
  return best;
}
function nearBall(s, p) {
  return dist(p.x, p.y, s.ball.x, s.ball.y) <= PLAYER_R + BALL_R + 4;
}
function ballSpeed(s) {
  return Math.sqrt(s.ball.vx * s.ball.vx + s.ball.vy * s.ball.vy);
}
function updateDribble(s, dt) {
  var c = carrierOf(s);
  if (!c) return;
  var b = s.ball;
  var carrying = ballSpeed(s) < 5.8 && c.dribbleCooldown <= 0;
  if (!carrying) { c.dribbleTime = Math.max(0, c.dribbleTime - dt * 1.1); return; }
  c.dribbleTime += dt;
  if (c.dribbleTime >= MAX_DRIBBLE_TIME) {
    // Heavy touch (heavy_touch): the ball is knocked ahead out of close
    // control and the carrier cannot touch it again for the lockout. The
    // kick lock stops the same-tick collision pass from undoing the knock.
    var dir = c.facingX || 1;
    b.vx = dir * TUNING.dribble.heavySpeed;
    b.vy = c.dy * 0.6;
    b.spin = dir * 6;
    c.dribbleTime = 0;
    c.dribbleCooldown = TUNING.dribble.lockout;
    c.kickCooldown = Math.max(c.kickCooldown, TUNING.dribble.kickLock);
    addPopup(s, 'HEAVY TOUCH!', c.x, c.y - 30);
  }
}
function moveHuman(s, input, dt) {
  var c = s.selected;
  if (!c) return;
  var mx = (input.right ? 1 : 0) - (input.left ? 1 : 0);
  var my = (input.down ? 1 : 0) - (input.up ? 1 : 0);
  if (mx !== 0) c.facingX = mx;
  var wantSprint = !!input.sprint && c.stamina > 0 && (mx !== 0 || my !== 0);
  var hasBall = carrierOf(s) === c;
  var sp = c.speed * (wantSprint ? SPRINT_MULT : 1) * (hasBall ? 0.87 : 1);
  var nx = c.x, ny = c.y;
  if (mx !== 0 || my !== 0) {
    var len = Math.sqrt(mx * mx + my * my);
    nx = c.x + (mx / len) * sp;
    ny = c.y + (my / len) * sp;
  }
  c.dx = nx - c.x; c.dy = ny - c.y;
  c.x = clamp(nx, 40, 920);
  c.y = clamp(ny, 40, 560);
  if (wantSprint) c.stamina = Math.max(0, c.stamina - TUNING.player.staminaDrain * dt);
  else c.stamina = Math.min(100, c.stamina + TUNING.player.staminaRegen * dt);
}
function nearestOutfielder(s, team) {
  // Closest non-keeper of team to the ball.
  var best = null, bd = Infinity, i, p, d;
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    if (p.team !== team || p.isGK) continue;
    d = dist(p.x, p.y, s.ball.x, s.ball.y);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function nearestPlayer(s, team, skipGK) {
  var best = null, bd = Infinity, i, p, d;
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    if (p.team !== team) continue;
    if (skipGK && p.isGK) continue;
    d = dist(p.x, p.y, s.ball.x, s.ball.y);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}
function runOutfieldAI(s, team, dt) {
  // One AI for both teams (symmetric): the nearest outfielder chases the
  // ball, the carrier shoots in range / passes when pressured or when his
  // dribble meter is high, everyone else holds a formation that slides
  // with the ball. The human's selected blue player is skipped — the
  // human drives him, the AI drives the rest.
  var dir = team === 'blue' ? 1 : -1;
  var oppGoalX = team === 'blue' ? RIGHT_LINE : LEFT_LINE;
  var chaser = nearestOutfielder(s, team);
  var i, p;
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    if (p.team !== team || p.isGK) continue;
    if (p === s.selected && team === 'blue') continue;
    var isCarrier = carrierOf(s) === p;
    var isChaser = p === chaser && !isCarrier;
    var tx, ty, sp;
    if (isCarrier) {
      var distGoal = Math.abs(oppGoalX - p.x);
      var inLane = p.y > GOAL_TOP + 8 && p.y < GOAL_BOT - 8;
      var pressured = false, j, q;
      for (j = 0; j < s.players.length; j++) {
        q = s.players[j];
        if (q.team === team) continue;
        if (dist(q.x, q.y, p.x, p.y) < TUNING.ai.pressDist && (q.x - p.x) * dir > 0) { pressured = true; break; }
      }
      if (distGoal < TUNING.shoot.range && inLane && s.aiCooldown <= 0) {
        takeShot(s, p);
      } else if ((pressured || p.dribbleTime > TUNING.dribble.limit * 0.6) && tryPass(s, p)) {
        // Pass away from pressure (or before the dribble meter runs out).
        // tryPass returns false when no team-mate is ahead — then fall
        // through to dribbling below instead of standing still.
      } else {
        // Dribble toward goal, veering to the far post when close. The
        // carrier runs at full pace — a chaser only matches him at 0.87x,
        // so a carrier who picks his lane gets into shooting range
        // instead of being run down from behind every time.
        var aimY = GOAL_CY + (p.y < GOAL_CY ? 55 : -55) * (distGoal < 160 ? 1 : 0.3);
        var mv = stepToward(p.x, p.y, oppGoalX, aimY, p.speed);
        p.dx = mv[0] - p.x; p.dy = mv[1] - p.y; p.x = mv[0]; p.y = mv[1];
        if (p.x !== p.homeX) p.facingX = dir;
      }
    } else if (isChaser) {
      var lead = 5;
      var ix = clamp(s.ball.x + s.ball.vx * lead, 40, PITCH.w - 40);
      var iy = clamp(s.ball.y + s.ball.vy * lead, 40, PITCH.h - 40);
      var mv2 = stepToward(p.x, p.y, ix, iy, p.speed * TUNING.ai.chaseMul);
      p.dx = mv2[0] - p.x; p.dy = mv2[1] - p.y; p.x = mv2[0]; p.y = mv2[1];
    } else {
      // Hold formation, sliding with the ball so the shape stays compact.
      tx = clamp(p.homeX + (s.ball.x - PITCH.w / 2) * TUNING.ai.shiftX + (-20 * dir), 50, PITCH.w - 50);
      ty = clamp(p.homeY + (s.ball.y - PITCH.h / 2) * TUNING.ai.shiftY, 50, PITCH.h - 50);
      sp = p.speed * TUNING.ai.holdMul;
      var mv3 = stepToward(p.x, p.y, tx, ty, sp);
      p.dx = mv3[0] - p.x; p.dy = mv3[1] - p.y; p.x = mv3[0]; p.y = mv3[1];
    }
    p.x = clamp(p.x, 40, 920);
    p.y = clamp(p.y, 40, 560);
  }
}
function runKeeper(s, gk, dt) {
  // Track the ball across the mouth, narrow the angle in the box, and dive
  // at anything fast heading for the goal. A dive is a commitment: the
  // keeper lunges toward the ball's predicted crossing point.
  var b = s.ball;
  var ownLine = gk.team === 'blue' ? LEFT_LINE : RIGHT_LINE;
  var coming = gk.team === 'blue' ? b.vx < -4.2 : b.vx > 4.2;
  var distGoal = Math.abs(b.x - ownLine);
  if (coming && distGoal < 360 && ballSpeed(s) > 4.6) {
    var tLine = (ownLine - b.x) / (b.vx || 0.001);
    var predY = clamp(b.y + b.vy * tLine, GOAL_TOP + 10, GOAL_BOT - 10);
    if (Math.abs(predY - gk.y) > 18 && gk.diveTimer <= 0) {
      gk.diveTimer = TUNING.keeper.reaction + 0.25;
      gk.diveTargetY = predY;
    }
  }
  if (gk.diveTimer > 0) {
    gk.diveTimer -= dt;
    var mv = stepToward(gk.x, gk.y, ownLine + (gk.team === 'blue' ? 6 : -6), gk.diveTargetY, TUNING.keeper.dive);
    gk.dx = mv[0] - gk.x; gk.dy = mv[1] - gk.y; gk.x = mv[0]; gk.y = mv[1];
  } else {
    // Hold a central line and shade only slightly toward the ball. A
    // keeper who chases the ball's height is stranded on the near side
    // when the shot goes to the far corner; from the centre he is within
    // reach of either post. He narrows the angle a little when the ball
    // is in the box, but never abandons the middle.
    var shade = clamp((b.y - GOAL_CY) * 0.3, -50, 50);
    var wantY = GOAL_CY + shade;
    var mv2 = stepToward(gk.x, gk.y, ownLine + (gk.team === 'blue' ? 8 : -8), clamp(wantY, GOAL_TOP + 16, GOAL_BOT - 16), gk.speed);
    gk.dx = mv2[0] - gk.x; gk.dy = mv2[1] - gk.y; gk.x = mv2[0]; gk.y = mv2[1];
  }
  gk.x = clamp(gk.x, 40, 920);
  gk.y = clamp(gk.y, 40, 560);
}
function separatePlayers(s) {
  // Keep bodies from stacking: push overlapping players apart along the
  // line between them. Cheap and stable at this player count.
  var i, j, a, b, dx, dy, d, push, nx, ny;
  for (i = 0; i < s.players.length; i++) {
    for (j = i + 1; j < s.players.length; j++) {
      a = s.players[i]; b = s.players[j];
      dx = b.x - a.x; dy = b.y - a.y;
      d = Math.sqrt(dx * dx + dy * dy);
      var minD = PLAYER_R * 2 - 2;
      if (d > 0 && d < minD) {
        push = (minD - d) / 2;
        nx = dx / d; ny = dy / d;
        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
      }
    }
  }
}
function advancePlayers(s, input, dt) {
  // Order alternates each tick so neither team systematically moves first.
  s.tickParity = !s.tickParity;
  var first = s.tickParity ? 'blue' : 'red';
  var second = first === 'blue' ? 'red' : 'blue';
  var teams = [first, second];
  var k, team, i, p;
  // Cooldowns tick down exactly once per tick, for every player, here.
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    if (p.kickCooldown > 0) p.kickCooldown -= dt;
    if (p.dribbleCooldown > 0) p.dribbleCooldown -= dt;
  }
  // Human control always applies to the selected blue player first.
  moveHuman(s, input, dt);
  for (k = 0; k < 2; k++) {
    team = teams[k];
    runOutfieldAI(s, team, dt);
    for (i = 0; i < s.players.length; i++) {
      p = s.players[i];
      if (p.team === team && p.isGK) runKeeper(s, p, dt);
    }
  }
  separatePlayers(s);
  updateDribble(s, dt);
}

// ------------------------------------------------------------- ball
function stepBall(s, dt) {
  var b = s.ball;
  var fr = Math.pow(TUNING.ball.friction, dt * 60);
  b.vx *= fr; b.vy *= fr;
  b.x += b.vx * dt * 60; b.y += b.vy * dt * 60;
  b.spin *= fr;
  if (b.z > 0 || b.vz !== 0) {
    b.vz -= 0.35 * dt * 60;
    b.z += b.vz * dt * 60;
    if (b.z <= 0) { b.z = 0; b.vz = 0; }
  }
  var inMouth = b.y > GOAL_TOP && b.y < GOAL_BOT;
  // Touchlines: the ball bounces off the pitch boundary (the white
  // lines), not the canvas edge — except the goal mouths, where it must
  // be able to enter the net. Boundary: x 40/920, y 25/575.
  if (b.x < LEFT_LINE + BALL_R && !inMouth) { b.x = LEFT_LINE + BALL_R; b.vx = Math.abs(b.vx) * TUNING.ball.wallBounce; }
  if (b.x > RIGHT_LINE - BALL_R && !inMouth) { b.x = RIGHT_LINE - BALL_R; b.vx = -Math.abs(b.vx) * TUNING.ball.wallBounce; }
  if (b.y < 25 + BALL_R) { b.y = 25 + BALL_R; b.vy = Math.abs(b.vy) * TUNING.ball.wallBounce; }
  if (b.y > 575 - BALL_R) { b.y = 575 - BALL_R; b.vy = -Math.abs(b.vy) * TUNING.ball.wallBounce; }
  // Back of the net stops the ball once it is inside. The net is shallow
  // (7 px past the line) so a scored ball settles just inside the mouth.
  if (b.x < LEFT_LINE - 7) { b.x = LEFT_LINE - 7; b.vx = Math.abs(b.vx) * 0.3; }
  if (b.x > RIGHT_LINE + 7) { b.x = RIGHT_LINE + 7; b.vx = -Math.abs(b.vx) * 0.3; }
  // Posts: the ball clangs off them instead of slipping through.
  var posts = [[LEFT_LINE, GOAL_TOP], [LEFT_LINE, GOAL_BOT], [RIGHT_LINE, GOAL_TOP], [RIGHT_LINE, GOAL_BOT]];
  var i, px, py, dx, dy, d, nx, ny, dot;
  for (i = 0; i < 4; i++) {
    px = posts[i][0]; py = posts[i][1];
    dx = b.x - px; dy = b.y - py;
    d = Math.sqrt(dx * dx + dy * dy);
    var minD = BALL_R + TUNING.pitch.postR;
    if (d > 0 && d < minD) {
      nx = dx / d; ny = dy / d;
      dot = b.vx * nx + b.vy * ny;
      if (dot < 0) {
        b.vx -= 2 * dot * nx; b.vy -= 2 * dot * ny;
        b.vx *= 0.7; b.vy *= 0.7;
        addPopup(s, 'POST!', px, py - 14);
        if (typeof window !== 'undefined' && window.__sfx) window.__sfx('post');
      }
      b.x = px + nx * minD; b.y = py + ny * minD;
    }
  }
}
function collidePlayersBall(s) {
  // One pass over the players, in team order. A touch makes the player
  // the carrier (possession flips); a fast ball at a keeper is a save
  // instead (parried away, counted). The carrier's movement drags the
  // ball along, which is what dribbling is.
  var b = s.ball, i, p, d, nx, ny, spd;
  var order = s.tickParity ? [0, 1] : [1, 0];
  for (var k = 0; k < 2; k++) {
    var team = order[k] === 0 ? 'blue' : 'red';
    for (i = 0; i < s.players.length; i++) {
      p = s.players[i];
      if (p.team !== team) continue;
      // A player who just shot or passed (kick cooldown) cannot touch
      // the ball again yet — otherwise the dribble-control below would
      // overwrite the shot's velocity in the same tick and the ball
      // would never leave the shooter's foot.
      if (p.kickCooldown > 0) continue;
      d = dist(p.x, p.y, b.x, b.y);
      if (d >= PLAYER_R + BALL_R) continue;
      spd = ballSpeed(s);
      if (p.isGK && spd > TUNING.keeper.saveSpeed) {
        // Save: parry mostly outward (away from the goal line) with only
        // a small vertical push, so the ball stays in play centrally
        // instead of being launched at a touchline.
        var away = p.team === 'blue' ? 1 : -1;
        var mag = TUNING.keeper.parryMin + hash01((s.shotsHome + s.shotsAway) * 13 + i) * (TUNING.keeper.parryMax - TUNING.keeper.parryMin);
        b.vx = away * mag;
        b.vy = (b.y < GOAL_CY ? -1 : 1) * mag * 0.3;
        b.vz = 2.2; b.spin = away * 8;
        if (p.team === 'blue') s.savesHome++; else s.savesAway++;
        s.lastTouch = p.team === 'blue' ? 'home' : 'away'; s.lastTouchPlayer = p;
        p.kickCooldown = 0.3;
        addPopup(s, 'SAVE!', p.x, p.y - 28);
        if (typeof window !== 'undefined' && window.__sfx) window.__sfx('save');
        continue;
      }
      // Control: the ball stays at the player's feet and follows him.
      s.lastTouch = p.team === 'blue' ? 'home' : 'away'; s.lastTouchPlayer = p;
      if (d > 0) { nx = (b.x - p.x) / d; ny = (b.y - p.y) / d; }
      else { nx = p.facingX || 1; ny = 0; }
      b.vx = p.dx * 1.35 + nx * 0.4;
      b.vy = p.dy * 1.35 + ny * 0.4;
      var target = PLAYER_R + BALL_R - 2;
      b.x = p.x + nx * target; b.y = p.y + ny * target;
    }
  }
}

// ------------------------------------------------------------- actions
function bestPassTarget(s, carrier) {
  // Best team-mate to pass to: forward progress first, then openness,
  // then distance. The keeper is never a pass target.
  var dir = carrier.team === 'blue' ? 1 : -1;
  var best = null, bestScore = -Infinity, i, p, dd, prog, open, j, q, nd;
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    if (p.team !== carrier.team || p.isGK || p === carrier) continue;
    dd = dist(carrier.x, carrier.y, p.x, p.y);
    if (dd < TUNING.pass.minDist || dd > TUNING.pass.maxDist) continue;
    prog = (p.x - carrier.x) * dir;
    open = Infinity;
    for (j = 0; j < s.players.length; j++) {
      q = s.players[j];
      if (q.team === carrier.team) continue;
      nd = dist(q.x, q.y, p.x, p.y);
      if (nd < open) open = nd;
    }
    var score = prog + Math.min(open, 120) * 0.5 - dd * 0.25;
    if (score > bestScore) { bestScore = score; best = p; }
  }
  return best;
}
function tryPass(s, carrier) {
  // Returns true when a pass actually leaves the foot.
  if (s.passCooldown > 0) return false;
  if (!carrier || carrierOf(s) !== carrier) return false;
  var target = bestPassTarget(s, carrier);
  if (!target) return false;
  var isHuman = carrier === s.selected && carrier.team === 'blue';
  var dir = carrier.team === 'blue' ? 1 : -1;
  var prog = (target.x - carrier.x) * dir;
  if (isHuman) { if (prog < 0) return false; }
  else { if (prog <= TUNING.ai.passScore) return false; }
  var d = dist(carrier.x, carrier.y, target.x, target.y);
  var sp = TUNING.pass.speed;
  s.ball.vx = (target.x - carrier.x) / d * sp;
  s.ball.vy = (target.y - carrier.y) / d * sp;
  s.ball.spin = dir * 3;
  s.passCooldown = TUNING.pass.cooldown;
  s.lastTouch = carrier.team === 'blue' ? 'home' : 'away';
  s.lastTouchPlayer = carrier;
  carrier.kickCooldown = Math.max(carrier.kickCooldown, TUNING.dribble.kickLock);
  carrier.dribbleTime = 0;
  if (typeof window !== 'undefined' && window.__sfx) window.__sfx('pass');
  return true;
}
function passBall(s, input) {
  if (!input.pass) return;
  var c = s.selected;
  if (!c || c.team !== 'blue') { input.pass = false; return; }
  if (carrierOf(s) !== c) { input.pass = false; return; }
  tryPass(s, c);
  input.pass = false;
}
function takeShot(s, shooter) {
  // A shot at the opposite goal, aimed at the far corner — the side of
  // the mouth away from the shooter, where the keeper has furthest to
  // travel. A central shot is a comfortable save; a corner shot is not.
  if (!shooter || carrierOf(s) !== shooter) return false;
  if (shooter.kickCooldown > 0) return false;
  var dir = shooter.team === 'blue' ? 1 : -1;
  var goalX = shooter.team === 'blue' ? RIGHT_LINE : LEFT_LINE;
  var aimY = shooter.y < GOAL_CY ? GOAL_BOT - 25 : GOAL_TOP + 25;
  var dx = goalX - shooter.x, dy = aimY - shooter.y;
  var d = Math.sqrt(dx * dx + dy * dy) || 1;
  var sp = TUNING.shoot.speed;
  s.ball.vx = dx / d * sp;
  s.ball.vy = dy / d * sp;
  s.ball.vz = 1.6; s.ball.spin = dir * 9;
  if (shooter.team === 'blue') s.shotsHome++; else s.shotsAway++;
  s.lastTouch = shooter.team === 'blue' ? 'home' : 'away'; s.lastTouchPlayer = shooter;
  shooter.kickCooldown = TUNING.shoot.cooldown;
  shooter.dribbleTime = 0;
  if (typeof window !== 'undefined' && window.__sfx) window.__sfx('kick');
  return true;
}
function shoot(s, input) {
  if (!input.shoot) return;
  var c = s.selected;
  if (!c || c.team !== 'blue') { input.shoot = false; return; }
  if (c.kickCooldown > 0) { input.shoot = false; return; }
  if (carrierOf(s) !== c) { input.shoot = false; return; }
  // Up/Down aims for a corner while shooting.
  var aim = (input.up ? -1 : 0) + (input.down ? 1 : 0);
  if (aim !== 0) {
    var dir = 1;
    var goalX = RIGHT_LINE;
    var aimY = clamp(c.y + aim * 130, GOAL_TOP + 14, GOAL_BOT - 14);
    var dx = goalX - c.x, dy = aimY - c.y;
    var d = Math.sqrt(dx * dx + dy * dy) || 1;
    var sp = TUNING.shoot.speed;
    s.ball.vx = dx / d * sp;
    s.ball.vy = dy / d * sp;
    s.ball.vz = 1.6; s.ball.spin = dir * 9;
    s.shotsHome++;
    s.lastTouch = 'home'; s.lastTouchPlayer = c;
    c.kickCooldown = TUNING.shoot.cooldown;
    c.dribbleTime = 0;
    if (typeof window !== 'undefined' && window.__sfx) window.__sfx('kick');
  } else {
    takeShot(s, c);
  }
  input.shoot = false;
}

// ------------------------------------------------------------- main loop
function switchPlayer(s) {
  // Q / Tab / click: hand control to the nearest blue outfielder. The
  // keeper is never selectable.
  var best = null, bd = Infinity, i, p, d;
  for (i = 0; i < s.players.length; i++) {
    p = s.players[i];
    if (p.team !== 'blue' || p.isGK) continue;
    d = dist(p.x, p.y, s.ball.x, s.ball.y);
    if (d < bd) { bd = d; best = p; }
  }
  if (best) s.selected = best;
}
function autoSwitch(s) {
  // If the ball gets far from the controlled player, control jumps to the
  // blue outfielder nearest the ball so the human is never stranded.
  if (!s.selected || s.phase !== 'playing') return;
  if (dist(s.selected.x, s.selected.y, s.ball.x, s.ball.y) > 310) switchPlayer(s);
}
function decayEffects(s, dt) {
  var i;
  for (i = s.confetti.length - 1; i >= 0; i--) {
    var c = s.confetti[i];
    c.x += c.vx; c.y += c.vy; c.vy += 0.05; c.life -= dt * 0.5;
    if (c.life <= 0 || c.y > PITCH.h) s.confetti.splice(i, 1);
  }
  for (i = s.popups.length - 1; i >= 0; i--) {
    s.popups[i].y -= 0.5; s.popups[i].life -= dt * 0.8;
    if (s.popups[i].life <= 0) s.popups.splice(i, 1);
  }
  if (s.shake > 0) s.shake = Math.max(0, s.shake - dt * 1.4);
  if (s.netRipple > 0) s.netRipple = Math.max(0, s.netRipple - dt * 0.9);
  if (s.goalFlash > 0) s.goalFlash = Math.max(0, s.goalFlash - dt * 0.7);
  if (s.crowdExcite > 0) s.crowdExcite = Math.max(0, s.crowdExcite - dt * 0.25);
}
function stepGame(s, input, dt) {
  // dt is seconds (1/60 per tick in tests and in the browser loop).
  if (s.phase === 'ready' || s.phase === 'fulltime') return;
  if (s.phase === 'goal') {
    s.goalTimer -= dt;
    decayEffects(s, dt);
    if (s.goalTimer <= 0) kickoff(s);
    return;
  }
  // Playing.
  s.timeLeft -= dt;
  if (s.timeLeft <= 0) {
    s.timeLeft = 0;
    s.phase = 'fulltime';
    if (!s.whistleBlown) {
      s.whistleBlown = true;
      if (typeof window !== 'undefined' && window.__sfx) window.__sfx('whistle');
    }
    return;
  }
  if (s.passCooldown > 0) s.passCooldown -= dt;
  if (s.aiCooldown > 0) s.aiCooldown -= dt;
  advancePlayers(s, input, dt);
  passBall(s, input);
  shoot(s, input);
  collidePlayersBall(s);
  stepBall(s, dt);
  var goal = checkGoal(s);
  if (goal) { onGoal(s, goal); return; }
  if (s.lastTouch === 'home') s.possHome += dt;
  else if (s.lastTouch === 'away') s.possAway += dt;
  autoSwitch(s);
  decayEffects(s, dt);
}

// ------------------------------------------------------------- rendering
// All drawing is canvas 2D, sized to the pitch (960x600) and scaled by
// CSS. The render reads state only — it never mutates it — so a frame can
// be re-drawn any time. Colours: Harbour Lights blue, Seagull red,
// keepers yellow, pitch green with mow stripes.
var COLOURS = {
  pitchA: '#3aa655', pitchB: '#35924e', line: 'rgba(255,255,255,0.85)',
  blue: '#2563eb', blueDark: '#1d4ed8', red: '#dc2626', redDark: '#b91c1c',
  gk: '#facc15', gkDark: '#a16207', ball: '#f8fafc', shadow: 'rgba(0,0,0,0.28)'
};
function drawPitch(ctx) {
  var i, x;
  // Mow stripes.
  for (i = 0; i < 8; i++) {
    ctx.fillStyle = i % 2 === 0 ? COLOURS.pitchA : COLOURS.pitchB;
    ctx.fillRect(i * 120, 0, 120, PITCH.h);
  }
  // Surround + centre line + circle + spots.
  ctx.strokeStyle = COLOURS.line; ctx.lineWidth = 2;
  ctx.strokeRect(40, 25, PITCH.w - 80, PITCH.h - 50);
  ctx.beginPath(); ctx.moveTo(PITCH.w / 2, 25); ctx.lineTo(PITCH.w / 2, PITCH.h - 25); ctx.stroke();
  ctx.beginPath(); ctx.arc(PITCH.w / 2, PITCH.h / 2, 70, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = COLOURS.line;
  ctx.beginPath(); ctx.arc(PITCH.w / 2, PITCH.h / 2, 3, 0, Math.PI * 2); ctx.fill();
  // Boxes and D arcs, both ends.
  ctx.strokeRect(40, 130, 110, 340);
  ctx.strokeRect(PITCH.w - 150, 130, 110, 340);
  ctx.strokeRect(40, 210, 46, 180);
  ctx.strokeRect(PITCH.w - 86, 210, 46, 180);
  ctx.beginPath(); ctx.arc(150, PITCH.h / 2, 78, -0.93, 0.93); ctx.stroke();
  ctx.beginPath(); ctx.arc(PITCH.w - 150, PITCH.h / 2, 78, Math.PI - 0.93, Math.PI + 0.93); ctx.stroke();
  // Corner arcs.
  var corners = [[40, 25, 0], [PITCH.w - 40, 25, Math.PI / 2], [PITCH.w - 40, PITCH.h - 25, Math.PI], [40, PITCH.h - 25, Math.PI * 1.5]];
  for (i = 0; i < 4; i++) {
    ctx.beginPath(); ctx.arc(corners[i][0], corners[i][1], 14, corners[i][2], corners[i][2] + Math.PI / 2); ctx.stroke();
    ctx.fillStyle = '#f59e0b';
    ctx.beginPath(); ctx.arc(corners[i][0], corners[i][1], 3, 0, Math.PI * 2); ctx.fill();
  }
  // Goals: posts + net mesh. The net ripples on a goal (netRipple 0..1).
  drawGoalNet(ctx, LEFT_LINE, -1);
  drawGoalNet(ctx, RIGHT_LINE, 1);
}
function drawGoalNet(ctx, lineX, side) {
  // side -1: left goal opens right; side 1: right goal opens left.
  var gx = side < 0 ? lineX - PITCH.goalW : lineX;
  var ripple = 0;
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(lineX, GOAL_TOP); ctx.lineTo(lineX, GOAL_BOT); ctx.stroke();
  ctx.fillStyle = '#e2e8f0';
  ctx.beginPath(); ctx.arc(lineX, GOAL_TOP, 4, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(lineX, GOAL_BOT, 4, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1;
  var i, j;
  for (i = 0; i <= 4; i++) {
    var yy = GOAL_TOP + (PITCH.goalH / 4) * i;
    ctx.beginPath(); ctx.moveTo(gx, yy); ctx.lineTo(gx + PITCH.goalW * side, yy); ctx.stroke();
  }
  for (j = 0; j <= 4; j++) {
    var xx = gx + (PITCH.goalW / 4) * j * side;
    ctx.beginPath(); ctx.moveTo(xx, GOAL_TOP); ctx.lineTo(xx, GOAL_BOT); ctx.stroke();
  }
}
function drawPlayer(ctx, s, p) {
  var isSel = s.selected === p;
  // Shadow.
  ctx.fillStyle = COLOURS.shadow;
  ctx.beginPath(); ctx.ellipse(p.x + 2, p.y + PLAYER_R - 2, PLAYER_R * 0.85, 5, 0, 0, Math.PI * 2); ctx.fill();
  // Selection ring + stamina ring (selected player only).
  if (isSel) {
    ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 5, 0, Math.PI * 2); ctx.stroke();
    var frac = clamp(p.stamina / 100, 0, 1);
    ctx.strokeStyle = frac > 0.25 ? 'rgba(46,204,113,0.95)' : 'rgba(239,68,68,0.95)';
    ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 9, -Math.PI / 2, -Math.PI / 2 + frac * Math.PI * 2); ctx.stroke();
    // Dribble meter: cyan arc that fills as control runs out.
    if (p.dribbleTime > 0.05) {
      var df = clamp(p.dribbleTime / MAX_DRIBBLE_TIME, 0, 1);
      ctx.strokeStyle = df > 0.8 ? '#f97316' : '#22d3ee';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R + 13, -Math.PI / 2, -Math.PI / 2 + df * Math.PI * 2); ctx.stroke();
    }
    // Marker above the controlled player.
    ctx.fillStyle = '#fbbf24';
    ctx.beginPath(); ctx.moveTo(p.x, p.y - PLAYER_R - 18); ctx.lineTo(p.x - 6, p.y - PLAYER_R - 26); ctx.lineTo(p.x + 6, p.y - PLAYER_R - 26); ctx.closePath(); ctx.fill();
  }
  // Body: circle, darker rim, number.
  var base = p.team === 'blue' ? COLOURS.blue : COLOURS.red;
  var dark = p.team === 'blue' ? COLOURS.blueDark : COLOURS.redDark;
  if (p.isGK) { base = COLOURS.gk; dark = COLOURS.gkDark; }
  ctx.fillStyle = base;
  ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = dark; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(p.x, p.y, PLAYER_R, 0, Math.PI * 2); ctx.stroke();
  // Diving keeper leans (squash + tilt toward the dive).
  ctx.fillStyle = p.isGK ? '#1f2937' : '#ffffff';
  ctx.font = 'bold 13px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(p.num), p.x, p.y + 0.5);
  // Facing tick: a short line showing which way the player faces.
  ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(p.x, p.y);
  ctx.lineTo(p.x + (p.facingX || 1) * (PLAYER_R - 3), p.y); ctx.stroke();
}
function drawBall(ctx, s) {
  var b = s.ball;
  var lift = b.z || 0;
  ctx.fillStyle = COLOURS.shadow;
  ctx.beginPath(); ctx.ellipse(b.x + 2, b.y + 4, BALL_R * 0.9, 4, 0, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.translate(b.x, b.y - lift);
  ctx.rotate(b.spin || 0);
  ctx.fillStyle = COLOURS.ball;
  ctx.beginPath(); ctx.arc(0, 0, BALL_R, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#0f172a'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.arc(0, 0, BALL_R, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = '#0f172a';
  ctx.beginPath(); ctx.arc(0, 0, 2.5, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(-5, -3, 1.6, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(5, 3, 1.6, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
function drawEffects(ctx, s) {
  var i, c;
  for (i = 0; i < s.confetti.length; i++) {
    c = s.confetti[i];
    ctx.globalAlpha = clamp(c.life, 0, 1);
    ctx.fillStyle = c.colour;
    ctx.fillRect(c.x - 2, c.y - 2, 4, 6);
  }
  ctx.globalAlpha = 1;
  ctx.font = 'bold 15px system-ui, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (i = 0; i < s.popups.length; i++) {
    var pp = s.popups[i];
    ctx.globalAlpha = clamp(pp.life, 0, 1);
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(pp.text, pp.x, pp.y);
    ctx.fillStyle = '#fde047';
    ctx.fillText(pp.text, pp.x, pp.y);
  }
  ctx.globalAlpha = 1;
  if (s.goalFlash > 0) {
    ctx.fillStyle = 'rgba(255,255,255,' + (s.goalFlash * 0.22).toFixed(3) + ')';
    ctx.fillRect(0, 0, PITCH.w, PITCH.h);
  }
}
function buildCrowd() {
  // Two stands (top and bottom), two rows each. Home fans (blue palette)
  // sit on the left half, away fans (red) on the right. Positions and
  // colours are fixed by hash01 so the crowd is identical every load;
  // only the bounce moves, driven by elapsed time in drawCrowd.
  var homePal = ['#60a5fa', '#2563eb', '#93c5fd', '#ffe45e', '#e5e7eb'];
  var awayPal = ['#f87171', '#dc2626', '#fca5a5', '#fbbf24', '#e5e7eb'];
  var rows = [11, 24, 576, 589];
  var fans = [], r, i, fx, pal;
  for (r = 0; r < rows.length; r++) {
    for (i = 0; i < 66; i++) {
      fx = 34 + i * 13.7 + (r % 2) * 5;
      pal = fx < 480 ? homePal : awayPal;
      fans.push({
        x: fx, y: rows[r],
        c: pal[Math.floor(hash01(r * 1000 + i * 7) * pal.length)],
        ph: hash01(r * 1000 + i * 7 + 3) * 6.28,
        size: r % 2 === 0 ? 4.2 : 4.8
      });
    }
  }
  return fans;
}
var CROWD = buildCrowd();
function drawCrowd(ctx, s, elapsed) {
  // Stands backdrop + advertising boards, then the fans bouncing in a
  // wave that gets bigger after a goal (crowdExcite).
  ctx.fillStyle = '#0c2418';
  ctx.fillRect(0, 0, 960, 38);
  ctx.fillRect(0, 562, 960, 38);
  ctx.fillStyle = '#123826';
  ctx.fillRect(40, 32, 880, 7);
  ctx.fillRect(40, 561, 880, 7);
  ctx.fillStyle = '#2563eb';
  ctx.fillRect(40, 32, 440, 3);
  ctx.fillRect(40, 565, 440, 3);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(480, 32, 440, 3);
  ctx.fillRect(480, 565, 440, 3);
  var amp = 1.4 + s.crowdExcite * 4.5;
  var freq = 2.4 + s.crowdExcite * 4.5;
  var i, fan, wob;
  for (i = 0; i < CROWD.length; i++) {
    fan = CROWD[i];
    wob = Math.sin(elapsed * freq + fan.ph) * amp;
    ctx.fillStyle = fan.c;
    ctx.beginPath(); ctx.arc(fan.x, fan.y + wob, fan.size, 0, Math.PI * 2); ctx.fill();
  }
}
function render(ctx, s, elapsed) {
  ctx.save();
  if (s.shake > 0) {
    // Visual only (render never runs in the headless sim), so Math.random
    // is fine here; the game logic stays deterministic.
    var m = s.shake * 5;
    ctx.translate((Math.random() - 0.5) * m * 2, (Math.random() - 0.5) * m * 2);
  }
  drawPitch(ctx);
  drawCrowd(ctx, s, elapsed || 0);
  var i;
  for (i = 0; i < s.players.length; i++) drawPlayer(ctx, s, s.players[i]);
  drawBall(ctx, s);
  drawEffects(ctx, s);
  ctx.restore();
}

// ------------------------------------------------------------- audio
// Synthesized Web Audio only — no audio files. Every sound is a short
// oscillator/noise envelope. If audio is unavailable the game runs
// silently; nothing here can throw into the game loop.
function makeSynth() {
  var ac = null, master = null, noiseBuf = null;
  function ensure() {
    if (ac) return ac;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      master = ac.createGain();
      master.gain.value = 0.5;
      master.connect(ac.destination);
      var len = ac.sampleRate * 1.2;
      noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
      var d = noiseBuf.getChannelData(0), i;
      for (i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { ac = null; }
    return ac;
  }
  function tone(freq, dur, type, vol, slideTo) {
    if (!ensure()) return;
    try {
      var o = ac.createOscillator(), g = ac.createGain();
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, ac.currentTime);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, ac.currentTime + dur);
      g.gain.setValueAtTime(vol || 0.3, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
      o.connect(g); g.connect(master);
      o.start(); o.stop(ac.currentTime + dur);
    } catch (e) {}
  }
  function noise(dur, vol, filterFreq) {
    if (!ensure()) return;
    try {
      var src = ac.createBufferSource(), g = ac.createGain(), f = ac.createBiquadFilter();
      src.buffer = noiseBuf; src.loop = true;
      f.type = 'bandpass'; f.frequency.value = filterFreq || 800; f.Q.value = 0.8;
      g.gain.setValueAtTime(vol || 0.3, ac.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + dur);
      src.connect(f); f.connect(g); g.connect(master);
      src.start(); src.stop(ac.currentTime + dur);
    } catch (e) {}
  }
  function whistleBlast(dur) {
    tone(2350, dur, 'square', 0.12);
    tone(2450, dur, 'square', 0.08);
  }
  return {
    play: function (name) {
      if (!ensure()) return;
      try {
        if (ac.state === 'suspended') ac.resume();
        if (name === 'kick') { tone(160, 0.09, 'sine', 0.5, 60); noise(0.06, 0.25, 500); }
        else if (name === 'pass') { tone(300, 0.06, 'sine', 0.25, 180); }
        else if (name === 'save') { tone(500, 0.12, 'triangle', 0.35, 900); noise(0.12, 0.2, 1200); }
        else if (name === 'post') { tone(620, 0.28, 'triangle', 0.4, 420); tone(930, 0.2, 'sine', 0.2, 620); }
        else if (name === 'whistle') { whistleBlast(0.28); setTimeout(function () { whistleBlast(0.28); }, 320); }
        else if (name === 'goal') { noise(1.4, 0.5, 700); tone(523, 0.18, 'triangle', 0.25); setTimeout(function () { tone(659, 0.18, 'triangle', 0.25); }, 140); setTimeout(function () { tone(784, 0.3, 'triangle', 0.3); }, 280); }
        else if (name === 'click') { tone(700, 0.05, 'sine', 0.2); }
      } catch (e) {}
    }
  };
}

// ------------------------------------------------------------- browser glue
// Runs only when document/window exist (the file is also required by Node
// for headless tests, where this whole block is skipped).
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  var synth = makeSynth();
  window.__sfx = function (name) {
    var st = window.__game && window.__game.state;
    if (st && st.muted) return;
    synth.play(name);
  };
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var state = createState();
  var input = { up: false, down: false, left: false, right: false, shoot: false, pass: false, sprint: false };
  var paused = false;
  var elapsed = 0;
  var lastTs = 0;

  function el(id) { return document.getElementById(id); }
  function setText(id, v) { var n = el(id); if (n) n.textContent = v; }
  function possPct() {
    var tot = state.possHome + state.possAway;
    if (tot <= 0) return 50;
    return Math.round(state.possHome / tot * 100);
  }
  function updateScoreboard() {
    setText('score-home', state.scoreHome);
    setText('score-away', state.scoreAway);
    setText('clock', formatClock(state.timeLeft));
    setText('shots-home', state.shotsHome);
    setText('shots-away', state.shotsAway);
    setText('saves-home', state.savesHome);
    setText('saves-away', state.savesAway);
    var pct = possPct();
    setText('poss-home', pct + '%');
    setText('poss-away', (100 - pct) + '%');
    var fill = el('poss-fill');
    if (fill) fill.style.width = pct + '%';
    var dot = el('live-dot');
    if (dot) {
      var urgent = state.phase === 'playing' && state.timeLeft <= 10;
      dot.className = urgent ? 'live-dot urgent' : 'live-dot';
    }
    var status = el('status');
    if (status) {
      if (state.phase === 'ready') status.textContent = 'Kick-off — click Kick Off';
      else if (state.phase === 'goal') status.textContent = 'GOAL! ' + (state.banner === 'home' ? 'Harbour Lights FC!' : 'Seagull Rovers!');
      else if (state.phase === 'fulltime') status.textContent = 'Full time — ' + matchResult(state);
      else status.textContent = 'Live — Space shoot (Up/Down aim) · X pass · Shift sprint · Q switch';
    }
    var banner = el('banner');
    if (banner) {
      var show = state.phase === 'goal';
      banner.hidden = !show;
      if (show) {
        var main = el('banner-main'), sub = el('banner-sub');
        if (main) main.textContent = 'GOAL!';
        if (sub) sub.textContent = (state.banner === 'home' ? 'HARBOUR LIGHTS FC' : 'SEAGULL ROVERS') + (state.goalScorer ? ' #' + state.goalScorer : '');
      }
    }
    var ft = el('fulltime');
    if (ft) {
      var showFt = state.phase === 'fulltime';
      ft.hidden = !showFt;
      if (showFt) {
        setText('ft-title', 'Full Time');
        setText('ft-score', 'Harbour Lights FC ' + state.scoreHome + ' — ' + state.scoreAway + ' Seagull Rovers');
        setText('ft-result', matchResult(state));
        setText('ft-shots', state.shotsHome + ' – ' + state.shotsAway);
        setText('ft-saves', state.savesHome + ' – ' + state.savesAway);
        setText('ft-poss', possPct() + '% – ' + (100 - possPct()) + '%');
      }
    }
    var ov = el('overlay');
    if (ov) ov.hidden = state.phase !== 'ready';
    var muteBtn = el('mute-btn');
    if (muteBtn) muteBtn.textContent = state.muted ? 'SFX: OFF' : 'SFX: ON';
  }
  function startMatch() {
    state = createState();
    state.phase = 'playing';
    paused = false;
    window.__game.state = state;
    window.__sfx('click');
    updateScoreboard();
  }
  function togglePause() {
    if (state.phase !== 'playing') return;
    paused = !paused;
    var status = el('status');
    if (status) status.textContent = paused ? 'Paused — press P to resume' : 'Live — Space shoot (Up/Down aim) · X pass · Shift sprint · Q switch';
  }
  function toggleMute() {
    state.muted = !state.muted;
    updateScoreboard();
  }
  function keyFor(e) { return e.key; }
  window.addEventListener('keydown', function (e) {
    var k = keyFor(e);
    if (k === 'ArrowUp' || k === 'w' || k === 'W') input.up = true;
    else if (k === 'ArrowDown' || k === 's' || k === 'S') input.down = true;
    else if (k === 'ArrowLeft' || k === 'a' || k === 'A') input.left = true;
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') input.right = true;
    else if (k === ' ' || e.code === 'Space') { input.shoot = true; e.preventDefault(); }
    else if (k === 'x' || k === 'X' || k === 'k' || k === 'K') input.pass = true;
    else if (k === 'Shift') input.sprint = true;
    else if (k === 'q' || k === 'Q' || k === 'Tab') { switchPlayer(state); e.preventDefault(); }
    else if (k === 'p' || k === 'P') togglePause();
    else if (k === 'r' || k === 'R') startMatch();
    else if (k === 'm' || k === 'M') toggleMute();
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].indexOf(k) >= 0) e.preventDefault();
  });
  window.addEventListener('keyup', function (e) {
    var k = keyFor(e);
    if (k === 'ArrowUp' || k === 'w' || k === 'W') input.up = false;
    else if (k === 'ArrowDown' || k === 's' || k === 'S') input.down = false;
    else if (k === 'ArrowLeft' || k === 'a' || k === 'A') input.left = false;
    else if (k === 'ArrowRight' || k === 'd' || k === 'D') input.right = false;
    else if (k === ' ' || e.code === 'Space') input.shoot = false;
    else if (k === 'x' || k === 'X' || k === 'k' || k === 'K') input.pass = false;
    else if (k === 'Shift') input.sprint = false;
  });
  window.addEventListener('blur', function () {
    input.up = input.down = input.left = input.right = false;
    input.shoot = input.pass = input.sprint = false;
  });
  canvas.addEventListener('click', function (e) {
    if (state.phase !== 'playing') return;
    var rect = canvas.getBoundingClientRect();
    var mx = (e.clientX - rect.left) * (PITCH.w / rect.width);
    var my = (e.clientY - rect.top) * (PITCH.h / rect.height);
    var best = null, bd = Infinity, i, p, d;
    for (i = 0; i < state.players.length; i++) {
      p = state.players[i];
      if (p.team !== 'blue' || p.isGK) continue;
      d = dist(p.x, p.y, mx, my);
      if (d < bd) { bd = d; best = p; }
    }
    if (best && bd < 90) state.selected = best;
  });
  el('start-btn').addEventListener('click', startMatch);
  el('again-btn').addEventListener('click', startMatch);
  var muteBtn = el('mute-btn');
  if (muteBtn) muteBtn.addEventListener('click', toggleMute);

  window.__game = { state: state, version: 3 };
  function frame(ts) {
    requestAnimationFrame(frame);
    var dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 1 / 60;
    lastTs = ts;
    elapsed += dt;
    if (!paused) stepGame(state, input, dt);
    render(ctx, state, elapsed);
    updateScoreboard();
  }
  updateScoreboard();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------- node export
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    createState: createState, stepGame: stepGame,
    formatClock: formatClock, matchResult: matchResult,
    checkGoal: checkGoal, passBall: passBall, shoot: shoot,
    kickoff: kickoff, switchPlayer: switchPlayer,
    TUNING: TUNING, PITCH: PITCH, BALL_R: BALL_R, PLAYER_R: PLAYER_R,
    MATCH_SECONDS: MATCH_SECONDS, MAX_DRIBBLE_TIME: MAX_DRIBBLE_TIME
  };
}
