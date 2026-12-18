// Smoke runs: WebKit and Chromium at 390 px, reduced motion and no JavaScript.
// WebKit also launches a desk and does a sale, on real testnet.
//   npm run build, then npm run smoke
import { chromium, webkit } from 'playwright';
import { check, errors, log, lowContrast, open, settled, shot, sideways, smallTargets, stop } from './lib.mjs';

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const GPU = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'];
const layout = [];
let browser;
let p;

async function audit(name) {
  const small = await smallTargets(p);
  const faint = await lowContrast(p);
  if (small.length || faint.length) layout.push({ name, small, faint });
  check((await sideways(p)) <= 0, `${name}: no sideways scroll`);
}
const running = () => p.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length);

try {
  // ---------- hero and lower sections, both engines at 390 px ----------
  for (const [name, type] of [['chromium', chromium], ['webkit', webkit]]) {
    browser = await type.launch(name === 'chromium' ? { args: GPU } : {});
    p = await open(browser, PHONE);
    await p.waitForTimeout(3000);
    check(await p.getByRole('button', { name: 'Launch your desk' }).isVisible(), `${name}: hero and button`);
    await shot(p, `${name}-phone-hero`);
    await audit(`${name} hero`);
    check((await running()) > 0, `${name}: motion runs on screen`);
    await p.locator('#how').scrollIntoViewIfNeeded();
    await p.locator('#mainnet').waitFor({ state: 'visible', timeout: 40_000 });
    await p.waitForTimeout(1500);
    await shot(p, `${name}-phone-how`);
    await audit(`${name} how it works`);
    await p.locator('#limits').evaluate((el) => el.scrollIntoView());
    await p.waitForTimeout(600);
    check(await p.locator('.copy').evaluate((el) => el.classList.contains('idle')), `${name}: hero loops pause off screen`);
    await browser.close();
  }

  // ---------- reduced motion, and no JavaScript ----------
  browser = await chromium.launch({ args: GPU });
  p = await open(browser, { reducedMotion: 'reduce' });
  await p.waitForTimeout(2000);
  check((await running()) === 0, 'reduced motion: nothing is animating');
  await shot(p, 'reduced');
  p = await open(browser, { javaScriptEnabled: false });
  check(await p.getByRole('heading', { level: 1 }).isVisible(), 'no JavaScript: headline shows');
  check(await p.locator('#limits').isVisible() && !(await p.locator('#mainnet').isVisible()), 'no JavaScript: limits show, mainnet data stays hidden');
  await browser.close();

  // ---------- both mainnet RPCs down: the section stays hidden ----------
  browser = await chromium.launch({ args: GPU });
  const context = await browser.newContext();
  await context.route(/mainnet\.sorobanrpc\.com|rpc\.lightsail\.network/, (route) => route.abort());
  const q = await context.newPage();
  await q.goto(process.env.APP_URL ?? 'http://localhost:4173');
  await q.locator('#how').scrollIntoViewIfNeeded();
  await q.waitForTimeout(8000);
  check(!(await q.locator('#mainnet').isVisible()), 'both mainnet RPCs down: no mainnet section');
  await browser.close();

  // ---------- a desk in WebKit on a phone ----------
  browser = await webkit.launch();
  p = await open(browser, PHONE);
  await p.getByRole('button', { name: 'Launch your desk' }).tap();
  await p.locator('.view-console .tank').waitFor({ timeout: 300_000 });
  log('webkit: desk is live');
  await p.getByRole('button', { name: 'Lend 30 TUSD' }).tap();
  await p.getByRole('button', { name: 'Sell 10 DTF' }).waitFor({ timeout: 180_000 });
  await settled(p);
  await p.getByRole('button', { name: 'Sell 10 DTF' }).tap();
  await p.locator('.sale .receipt', { hasText: 'Sold 10 DTF for 11.4770891' }).waitFor({ timeout: 180_000 });
  check(true, 'webkit: lend and sell paid 11.4770891');
  await p.evaluate(() => scrollTo(0, 0));
  await p.waitForTimeout(2000);
  await shot(p, 'webkit-phone-sold');
  await audit('webkit seller');

  // Pausing motion stills the console.
  await p.getByRole('button', { name: 'Pause motion' }).tap();
  await p.waitForTimeout(1500);
  check((await running()) === 0, 'pause button: nothing is animating');

  await p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name: 'Break it' }).tap();
  await p.locator('[data-id=late]').tap();
  await p.locator('.result .proof', { hasText: 'Contract error: Expired.' }).waitFor({ timeout: 120_000 });
  check(true, 'webkit: a Break it item is blocked, with the error by name');
  await p.waitForTimeout(1500);
  await shot(p, 'webkit-phone-break');
  await audit('webkit break it');

  log('layout findings:', layout.length ? JSON.stringify(layout, null, 1) : 'none');
  log('page errors and warnings:', errors.length ? errors : 'none');
  check(!errors.length && !layout.length, 'clean smoke run');
  console.log('\nPASSED');
} catch (e) {
  console.error(e.message);
  console.error('layout findings:', JSON.stringify(layout, null, 1));
  console.error('page errors:', errors);
  if (p && !p.isClosed()) await shot(p, 'failure-smoke').catch(() => {});
  process.exitCode = 1;
} finally {
  await browser?.close();
  await stop();
}
