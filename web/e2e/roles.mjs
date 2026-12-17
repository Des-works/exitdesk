// The oracle, issuer and admin buttons on real testnet, on a desk of its own.
//   npm run build, then npm run e2e:roles
import { chromium } from 'playwright';
import { check, errors, log, lowContrast, open, settled, shot, smallTargets, stop } from './lib.mjs';

const browser = await chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const layout = [];
let p;

const text = (selector) => p.locator(selector).first().innerText().then((t) => t.replace(/\s+/g, ' ').trim());
const role = (name) => p.getByRole('group', { name: 'Play as' }).getByRole('button', { name }).click();
const tankSays = () => p.locator('.tank').getAttribute('aria-label');
async function press(name) {
  await p.getByRole('button', { name, exact: true }).click();
  await settled(p);
}
async function audit(name) {
  const small = await smallTargets(p);
  const faint = await lowContrast(p);
  if (small.length || faint.length) layout.push({ name, small, faint });
}

try {
  p = await open(browser);
  await p.getByRole('button', { name: 'Launch your desk' }).click();
  await p.locator('.view-console .tank').waitFor({ timeout: 300_000 });
  await press('Lend 30 TUSD');
  await p.getByRole('button', { name: 'Sell 10 DTF' }).waitFor();
  await p.waitForTimeout(1500);
  await press('Sell 10 DTF');
  await p.locator('.sale .receipt', { hasText: 'Sold 10 DTF' }).waitFor({ timeout: 180_000 });
  log(await text('.sale .receipt'));

  // ---------- the oracle's buttons ----------
  for (const [button, expected, name] of [
    ['Raise price 0.2%', 'PriceJumped', 'oracle-raised'],
    ['Lower price 0.1%', 'PriceFell', 'oracle-lowered'],
    ['Push pool 2% lower', 'PoolDiverged', 'oracle-pushed'],
  ]) {
    await role('Oracle');
    await press(button);
    if (name === 'oracle-raised') await shot(p, 'oracle');
    await role('Seller');
    check((await text('.sale .amount')) === expected, `${button}: the seller sees ${expected}, no estimate`);
    check((await p.locator('.act').getAttribute('aria-disabled')) === 'true', `${button}: Sell is off without an estimate`);
    await role('Oracle');
    await press('Restore');
  }
  await press('Stop the price feed');
  const first = Number((await text('.expiry')).match(/in (\d+) s/)[1]);
  await p.waitForTimeout(3000);
  const later = Number((await text('.expiry')).match(/in (\d+) s/)[1]);
  check(later < first, `feed stopped: price expires in ${first} s, then ${later} s`);
  await shot(p, 'feed-stopped');
  await press('Start the price feed');
  check(Number((await text('.expiry')).match(/in (\d+) s/)[1]) > 60, `feed started: ${await text('.expiry')}`);

  // ---------- the issuer's and the admin's buttons ----------
  await role('Issuer');
  await press('Freeze the desk');
  check((await text('.status-word')) === 'Frozen', 'freeze: status Frozen');
  await shot(p, 'issuer-frozen');
  await press('Unfreeze');
  await press('Pause the desk');
  check((await text('.status-word')) === 'Paused', 'pause: status Paused');
  await role('Seller');
  await p.getByRole('button', { name: 'Sell 10 DTF' }).click();
  await settled(p);
  check((await text('.sale .note')) === 'Refused: Paused. Nothing was sent.', 'selling on a paused desk is refused by name');
  await role('Issuer');
  await press('Resume');
  check((await text('.status-word')) === 'Open', 'resume: status Open');

  await press('Claw back 5 DTF');
  check(/and 5\.00 DTF/.test(await tankSays()), `issuer clawback: ${await tankSays()}`);
  await audit('issuer');
  await shot(p, 'issuer-clawed');

  log('layout findings:', layout.length ? JSON.stringify(layout, null, 1) : 'none');
  log('page errors and warnings:', errors.length ? errors : 'none');
  check(!errors.length && !layout.length, 'clean run');
  console.log('\nPASSED');
} catch (e) {
  console.error(e.message);
  console.error('layout findings:', JSON.stringify(layout, null, 1));
  console.error('page errors:', errors);
  if (p) await shot(p, 'failure-roles');
  process.exitCode = 1;
} finally {
  await browser.close();
  await stop();
}
