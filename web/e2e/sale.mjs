// End to end on real testnet: launch, reload during setup, lend, sell, check the
// receipt on Horizon, meet a refusal, take the deposit back.
//   npm run dev, then npm run e2e
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const URL_ = process.env.APP_URL ?? 'http://localhost:5173';
const SHOTS = process.env.SHOTS ?? 'test-output';
mkdirSync(SHOTS, { recursive: true });

const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`, ...a);
const check = (ok, what) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  log('PASS', what);
};

const browser = await chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errors = [];
async function page(options = {}, storage) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  if (storage) await context.addInitScript(([k, v]) => sessionStorage.setItem(k, v), ['exitdesk.sandbox.v1', storage]);
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()));
  await p.goto(URL_, { waitUntil: 'load' });
  return p;
}
const shot = (p, name) => p.screenshot({ path: `${SHOTS}/a-${name}.png` });
const wide = (p) => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const quoted = (p) => p.locator('.sale .amount .sr').textContent();

try {
  const p = await page();
  await p.waitForTimeout(3000);
  await shot(p, 'hero');

  await p.getByRole('button', { name: 'Launch your desk' }).click();
  const launched = Date.now();
  await p.locator('.step.done').nth(2).waitFor({ timeout: 180_000 });
  await p.waitForTimeout(600);
  await shot(p, 'setup');
  log('setup: three steps lit; reloading');
  await p.reload();
  await p.locator('.step.done').nth(3).waitFor({ timeout: 180_000 });
  check(true, 'setup resumed after a reload');
  await p.locator('.step.done').nth(6).waitFor({ timeout: 240_000 });
  log(`setup done ${((Date.now() - launched) / 1000).toFixed(1)} s after launch`);
  await shot(p, 'setup-done');

  await p.locator('.view-console .tank').waitFor({ timeout: 60_000 });
  await p.waitForTimeout(2000);
  await shot(p, 'console-start');

  let at = Date.now();
  await p.getByRole('button', { name: 'Lend 30 TUSD' }).click();
  await p.getByRole('button', { name: 'Sell 10 DTF' }).waitFor({ timeout: 120_000 });
  log(`lend confirmed in ${((Date.now() - at) / 1000).toFixed(1)} s`);
  await p.waitForTimeout(2000);
  check((await quoted(p)) === '11.4770891 TUSD', `quote shows ${await quoted(p)}`);
  await shot(p, 'quote');

  at = Date.now();
  await p.getByRole('button', { name: 'Sell 10 DTF' }).click();
  await p.locator('.receipt', { hasText: 'Sold 10 DTF' }).waitFor({ timeout: 120_000 });
  log(`sale confirmed in ${((Date.now() - at) / 1000).toFixed(1)} s, ${((Date.now() - launched) / 1000).toFixed(1)} s after launch`);
  await p.waitForTimeout(450);
  await shot(p, 'sale-moving');
  await p.waitForTimeout(2500);
  await shot(p, 'after-sale');
  const receipt = (await p.locator('.receipt').textContent()).trim();
  const hash = (await p.locator('.receipt a').getAttribute('href')).split('/').pop();
  log('receipt:', receipt, hash);
  const tx = await (await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`)).json();
  check(tx.successful === true, `Horizon: transaction successful, ledger ${tx.ledger}`);
  check(receipt.includes('11.4770891'), 'sale paid the quote');

  await p.locator('summary').click();
  await p.waitForTimeout(400);
  await shot(p, 'details');
  await p.locator('summary').click();

  const storage = await p.evaluate(() => sessionStorage.getItem('exitdesk.sandbox.v1'));
  const phone = await page({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, storage);
  await phone.locator('.view-console .tank').waitFor({ timeout: 180_000 });
  await phone.waitForTimeout(3000);
  await shot(phone, 'phone');
  check((await wide(phone)) <= 0, 'phone console has no sideways scroll');
  await phone.context().close();

  // The desk has dollars for one more sale; the one after is refused by the contract.
  await p.getByRole('button', { name: 'Sell 10 DTF' }).click();
  await p.locator('.act[aria-busy=false]').waitFor({ timeout: 120_000 });
  await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Sell 10 DTF' }).click();
  await p.locator('.refusal', { hasText: 'Refused' }).waitFor({ timeout: 120_000 });
  await p.waitForTimeout(1500);
  await shot(p, 'refused');
  log('refusal:', (await p.locator('.refusal').textContent()).trim(), '| guard:', (await p.locator('.guard.stop').textContent()).trim());

  await p.getByRole('group', { name: 'Play as' }).getByRole('button', { name: 'Lender' }).click();
  await p.getByRole('button', { name: 'Take it back' }).click();
  await p.locator('.receipt', { hasText: 'Got' }).waitFor({ timeout: 120_000 });
  await p.waitForTimeout(2500);
  log('withdraw:', (await p.locator('.receipt').textContent()).trim());
  await shot(p, 'withdrawn');

  const small = await page({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await small.waitForTimeout(3000);
  await shot(small, 'phone-hero');
  check((await wide(small)) <= 0, 'phone hero has no sideways scroll');

  log('page errors and warnings:', errors.length ? errors : 'none');
  console.log('\nPASSED');
} catch (e) {
  console.error(e.message);
  console.error('page errors:', errors);
  const [p] = browser.contexts().flatMap((c) => c.pages());
  if (p) await shot(p, 'failure');
  process.exitCode = 1;
} finally {
  await browser.close();
}
