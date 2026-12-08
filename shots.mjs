// Real browser screenshots of Harbour Lights FC vs Seagull Rovers (1280x1050).
// Serves game/ over localhost, drives the real game with keyboard input and
// its own __game playtest hook, captures 4 JPEGs into screenshots/.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const GAME_DIR = '/home/hatch/workspace/makefun-overnight/soccer/game';
const SHOT_DIR = '/home/hatch/workspace/makefun-overnight/soccer/screenshots';
const SHELL = '/home/hatch/.cache/ms-playwright/chromium_headless_shell-1187/chrome-linux/headless_shell';

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json' };

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  let file = path.join(GAME_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(GAME_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/index.html`;
  const browser = await chromium.launch({ executablePath: SHELL, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 1050 } });
  let pageErrors = 0;
  page.on('console', (m) => { if (m.type() === 'error') { pageErrors++; console.log('PAGE ERROR:', m.text()); } });
  page.on('pageerror', (e) => { pageErrors++; console.log('PAGEERROR:', String(e)); });

  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('#game', { timeout: 15000 });
  await page.waitForTimeout(700);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  const shot = async (name) => {
    await page.screenshot({ path: path.join(SHOT_DIR, name), type: 'jpeg', quality: 85 });
    const st = fs.statSync(path.join(SHOT_DIR, name));
    console.log(name, st.size, 'bytes', st.size <= 262144 ? 'OK <=256KiB' : 'OVER 256KiB!');
    return st.size;
  };

  // 1 — start: title overlay before kick-off.
  const st1 = await page.evaluate(() => window.__game && window.__game.state.phase);
  console.log('phase before start:', st1);
  await shot('1-start.jpg');

  // 2 — play: real keyboard play, dribble toward the red goal and shoot.
  await page.click('#start-btn');
  await page.waitForTimeout(300);
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowDown');
  await sleep(1100);
  await page.keyboard.up('ArrowDown');
  await page.keyboard.press('Space');
  await sleep(500);
  await page.keyboard.up('ArrowRight');
  const st2 = await page.evaluate(() => {
    const s = window.__game.state;
    return { phase: s.phase, ball: [Math.round(s.ball.x), Math.round(s.ball.y)], score: [s.scoreHome, s.scoreAway], clock: document.getElementById('clock').textContent };
  });
  console.log('mid-play state:', JSON.stringify(st2));
  await shot('2-play.jpg');

  // 3 — goal: place the controlled player in front of the red goal with
  // the ball at his feet, then take a REAL shot (Space held 120 ms so the
  // frame loop sees it). The shot is the game's own executeShot, aimed at
  // the NEAR top corner by holding ArrowUp: from y=240 the ball runs
  // almost straight at (920, 242) while the keeper, shaded toward the
  // ball's height, sits ~40 px off the line and cannot close the gap in
  // the ~6 ticks the ball needs. Goal detection + the GOAL! banner are
  // the game's own. Capture while the banner shows.
  await page.evaluate(() => {
    const s = window.__game.state;
    s.selected.x = 840; s.selected.y = 240;
    s.ball.x = 850; s.ball.y = 240; s.ball.vx = 0; s.ball.vy = 0;
  });
  await page.keyboard.down('ArrowUp');
  await page.keyboard.down('Space');
  await sleep(120);
  await page.keyboard.up('Space');
  await page.keyboard.up('ArrowUp');
  await page.waitForFunction(() => window.__game.state.phase === 'goal', null, { timeout: 5000 });
  await sleep(400);
  const st3 = await page.evaluate(() => ({ phase: window.__game.state.phase, score: [window.__game.state.scoreHome, window.__game.state.scoreAway], shots: [window.__game.state.shotsHome, window.__game.state.shotsAway], bannerHidden: document.getElementById('banner').hidden }));
  console.log('goal state:', JSON.stringify(st3));
  await shot('3-goal.jpg');
  await sleep(2200); // let the goal phase end and kickoff resume

  // 4 — end: dribble away from the red chaser for 1.5 s so the blue team
  // accrues real possession, then run the clock out at 2-1.
  await page.evaluate(() => {
    const s = window.__game.state;
    s.selected.x = 150; s.selected.y = 300;
    s.ball.x = 160; s.ball.y = 300; s.ball.vx = 0; s.ball.vy = 0;
  });
  await page.keyboard.down('ArrowLeft');
  await sleep(1500);
  await page.keyboard.up('ArrowLeft');
  await page.evaluate(() => {
    const s = window.__game.state;
    s.scoreHome = 2; s.scoreAway = 1; s.timeLeft = 0.4;
  });
  await page.waitForFunction(() => window.__game.state.phase === 'fulltime', null, { timeout: 5000 });
  await sleep(600);
  const st4 = await page.evaluate(() => ({ phase: window.__game.state.phase, result: document.getElementById('ft-result').textContent, overlayHidden: document.getElementById('fulltime').hidden }));
  console.log('full-time state:', JSON.stringify(st4));
  await shot('4-end.jpg');

  console.log('page errors:', pageErrors);
  await browser.close();
  server.close();
  if (pageErrors > 0) process.exit(1);
})().catch((e) => { console.error('FATAL', e); server.close(); process.exit(1); });
