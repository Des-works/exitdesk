// One visitor, end to end on real testnet: set up (with a reload), lend (with a
// reload while the deposit is in flight), sell, every Break it item with its
// expected outcome, withdraw, and resume. The role buttons are in roles.mjs.
//   npm run build, then npm run e2e
import { chromium } from 'playwright';
import { APP, check, errors, log, lowContrast, open, settled, shot, sideways, smallTargets, stop } from './lib.mjs';

const browser = await chromium.launch({ channel: 'chromium', args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const layout = [];
let p;

const text = (selector) => p.locator(selector).first().innerText().then((t) => t.replace(/\s+/g, ' ').trim());
const amount = () => p.locator('.sale .amount .sr').textContent();
const role = (name) => p.getByRole('group', { name: 'Play as' }).getByRole('button', { name }).click();
const step = (name) => p.getByRole('navigation', { name: 'Steps' }).getByRole('button', { name }).click();
const tankSays = () => p.locator('.tank').getAttribute('aria-label');
async function press(name) {
  await p.getByRole('button', { name, exact: true }).click();
  await settled(p);
}
async function horizon(hash) {
  for (let i = 0; i < 10; i++) {
    const res = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
    if (res.ok) return res.json();
    await new Promise((ok) => setTimeout(ok, 2000));
  }
  throw new Error(`Horizon does not have ${hash}`);
}
const receiptHash = async (selector = '.sale .receipt a') => (await p.locator(selector).getAttribute('href')).split('/').pop();
async function audit(name) {
  const small = await smallTargets(p);
  const faint = await lowContrast(p);
  if (small.length || faint.length) layout.push({ name, small, faint });
  log('layout', name, `small targets ${small.length}, low contrast ${faint.length}`);
}
/** Details holds the balances. */
async function balance(label) {
  await p.locator('.view-console details summary').click();
  const value = await p.locator('.view-console dt', { hasText: label }).locator('+ dd').textContent();
  await p.locator('.view-console details summary').click();
  return value;
}

try {
  p = await open(browser);
  await p.waitForTimeout(3000);
  await shot(p, 'hero');
  await audit('hero');
  await p.locator('#how').scrollIntoViewIfNeeded();
  await p.locator('#mainnet').waitFor({ state: 'visible', timeout: 40_000 });
  log('mainnet:', await text('#mainnet'));
  await shot(p, 'how');
  await p.locator('#mainnet').scrollIntoViewIfNeeded();
  await shot(p, 'mainnet');
  await audit('below the fold');
  await p.locator('#limits summary').click();
  await p.locator('#limits').scrollIntoViewIfNeeded();
  await shot(p, 'limits');
  await p.evaluate(() => scrollTo(0, 0));

  // ---------- setup, with a reload ----------
  await p.getByRole('button', { name: 'Launch your desk' }).click();
  const launched = Date.now();
  await p.locator('.step.done').nth(2).waitFor({ timeout: 180_000 });
  await shot(p, 'setup');
  await p.reload();
  await p.locator('.step.done').nth(3).waitFor({ timeout: 180_000 });
  check(true, 'setup resumed after a reload');
  await p.locator('.view-console .tank').waitFor({ timeout: 300_000 });
  log(`setup done ${((Date.now() - launched) / 1000).toFixed(1)} s after launch`);
  await p.waitForTimeout(2000);
  await shot(p, 'console-start');
  await audit('console, lender');

  // ---------- lend, reloading while the deposit is in flight ----------
  await p.getByRole('button', { name: 'Lend 30 TUSD' }).click();
  await p.waitForFunction(() => Object.values(JSON.parse(sessionStorage.getItem('exitdesk.sandbox.v1')).pending)
    .some((x) => x.step === 'deposit'), null, { timeout: 120_000, polling: 100 });
  await p.reload();
  log('reloaded with the deposit unconfirmed');
  await p.locator('.view-console .tank').waitFor({ timeout: 300_000 });
  await p.locator('.sale .receipt', { hasText: 'Lent 30 TUSD' }).waitFor({ timeout: 180_000 });
  check(/Desk holds 30\.00 TUSD and 0\.00 DTF/.test(await tankSays()), 'reload mid deposit: one deposit, and its receipt is back');

  // ---------- sell ----------
  check((await amount()) === '11.4770891 TUSD', `estimate shows ${await amount()}`);
  check((await text('.saleTop')) === 'Estimated payout', 'the amount is labelled as an estimate');
  await shot(p, 'quote');
  await audit('console, seller');
  let at = Date.now();
  await press('Sell 10 DTF');
  await p.locator('.sale .receipt', { hasText: 'Sold 10 DTF for 11.4770891' }).waitFor({ timeout: 180_000 });
  log(`sale confirmed in ${((Date.now() - at) / 1000).toFixed(1)} s, ${((Date.now() - launched) / 1000).toFixed(1)} s after launch`);
  check(/and 10\.00 DTF/.test(await tankSays()), 'the tank and the receipt change together');
  const sale = await receiptHash();
  const tx = await horizon(sale);
  check(tx.successful === true, `Horizon: sale ${sale} successful, ledger ${tx.ledger}`);
  await p.waitForTimeout(2000);
  await shot(p, 'after-sale');

  await p.reload();
  await p.locator('.view-console .tank').waitFor({ timeout: 300_000 });
  await p.locator('.sale .receipt', { hasText: 'Sold 10 DTF' }).waitFor({ timeout: 60_000 });
  check((await receiptHash()) === sale, 'reload resumes: same desk, same receipt');

  // ---------- Break it ----------
  await step('Break it');
  await p.waitForTimeout(800);
  await shot(p, 'break');
  await audit('break it');
  const lit = () => p.locator('.guard.stop').allInnerTexts().then((all) => all.map((t) => t.replace(/\s+/g, ' ')));
  const proof = (name) => `Contract error: ${name}. Simulated only, nothing was sent.`;
  const passed = () => p.locator('.result .passed').isVisible();
  for (const [id, expected, guard, sentence] of [
    ['stale', 'Stale', 'Price age', 'to pay on a price older than 90 seconds'],
    ['jump', 'PriceJumped', 'Price step', 'a price 0.2% above the last one it accepted'],
    ['drop', 'PriceFell', 'Price step', 'a price 0.1% below the last one it accepted'],
    ['pool', 'PoolDiverged', 'Pool band', 'to pay while the pool was over 1.5% under the oracle'],
    ['stranger', 'NotAllowed', null, 'a seller that is not on its allowlist'],
    ['late', 'Expired', null, 'an order that had run out a minute earlier'],
    ['min', 'Slippage', null, 'to sell for less than the minimum the seller set'],
    ['big', 'ExitTooLarge', 'Limits', 'a single sale of more than 10 DTF'],
    ['paused', 'Paused', null, 'a sale while its admin had it paused'],
  ]) {
    at = Date.now();
    await p.locator(`[data-id=${id}]`).click();
    if (id === 'stale') {
      await p.locator('.progressLine', { hasText: 'Price expires in' }).waitFor({ timeout: 120_000 });
      await shot(p, 'countdown');
    }
    await settled(p);
    const head = await text('.result .verdict');
    check(head === `Blocked. The desk refused ${sentence}.` && await passed(),
      `${id}: ${head} (${((Date.now() - at) / 1000).toFixed(1)} s)`);
    check((await text('.result .proof')) === proof(expected), `${id}: ${await text('.result .proof')}`);
    await p.waitForTimeout(900);
    const stopped = await lit();
    check(guard ? stopped.length === 1 && stopped[0].startsWith(guard) : stopped.length === 0,
      `${id}: guard ${stopped[0] ?? 'none'}`);
    if (['stale', 'pool', 'big'].includes(id)) await shot(p, `refused-${id}`);
  }

  const table = () => p.locator('.result tbody tr').evaluateAll((rows) =>
    Object.fromEntries(rows.map((r) => [r.cells[0].textContent, [r.cells[1].textContent, r.cells[2].textContent]])));

  await p.locator('[data-id=gift]').click();
  await settled(p);
  const gift = await table();
  log('gift:', JSON.stringify(gift));
  check(gift['DTF at the desk'].join() === '10.0000000,11.0000000', 'gift: raw DTF balance 10 to 11');
  check(Number(gift['TUSD at the desk'][1]) - Number(gift['TUSD at the desk'][0]) > 0.999, 'gift: raw TUSD balance up by 1');
  for (const row of ['DTF the desk counts', 'TUSD the desk counts', 'Lender credit', 'Estimated payout for 10 DTF']) {
    check(gift[row][0] === gift[row][1], `gift: ${row} unchanged at ${gift[row][0]}`);
  }
  check(await passed(), 'gift: tagged as a pass');
  await shot(p, 'gift');

  await p.locator('[data-id=claw]').click();
  await settled(p);
  const claw = await table();
  log('clawback:', JSON.stringify(claw));
  check(claw['DTF at the desk'].join() === '11.0000000,6.0000000', 'clawback: raw DTF balance 11 to 6');
  check(claw['DTF the desk counts'].join() === '10.0000000,6.0000000', 'clawback: recognized inventory 10 to 6');
  check(claw['Lender would get'][0].endsWith('+ 10.0000000 DTF') && claw['Lender would get'][1].endsWith('+ 6.0000000 DTF'),
    'clawback: the lender would get 6 DTF instead of 10');
  check(await passed(), 'clawback: tagged as a pass');
  await shot(p, 'clawback');

  await p.locator('[data-id=freeze]').click();
  await settled(p);
  check((await text('.result .verdict')) === 'Blocked. The desk refused a sale while the issuer had it frozen.' && await passed(),
    `freeze: ${await text('.result .verdict')}`);
  check((await text('.result .proof')) === proof('Frozen'), `freeze: ${await text('.result .proof')}`);
  check((await p.locator('.result .refusal').count()) === 0, 'freeze: no red line in Break it');
  const resold = await receiptHash('.result .receipt a');
  const second = await horizon(resold);
  check(second.successful === true, `freeze: ${await text('.result .receipt')} ${resold}, ledger ${second.ledger}`);
  await shot(p, 'freeze');
  await audit('break it, after');
  check((await p.locator('.tile.held').count()) === 12, 'all twelve items held');

  // ---------- phone layout, same page ----------
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(1500);
  check((await sideways(p)) <= 0, 'phone: Break it has no sideways scroll');
  await shot(p, 'phone-break', { fullPage: true });
  await audit('phone, break it');
  await role('Seller');
  await p.waitForTimeout(1500);
  check((await sideways(p)) <= 0, 'phone: seller has no sideways scroll');
  await shot(p, 'phone-seller');
  await audit('phone, seller');
  await role('Oracle');
  await p.waitForTimeout(800);
  await shot(p, 'phone-oracle');
  await audit('phone, oracle');
  await p.setViewportSize({ width: 1440, height: 900 });

  // ---------- withdraw, resume ----------
  await role('Lender');
  const dtfBefore = await balance('Lender DTF');
  await press('Take it back');
  await p.locator('.sale .receipt', { hasText: 'Got' }).waitFor({ timeout: 180_000 });
  const got = await text('.sale .receipt');
  const out = await receiptHash();
  check((await horizon(out)).successful === true, `withdraw: ${got} ${out}`);
  check(got.includes('and 16.00 DTF'), 'withdraw: the lender receives the 16 DTF left after the clawback and the second sale');
  check(dtfBefore === '0.0000000' && (await balance('Lender DTF')) === '16.0000000', 'withdraw: 16 DTF arrived in the lender account');
  await p.waitForTimeout(2000);
  await shot(p, 'withdrawn');

  await p.reload();
  await p.locator('.view-console .tank').waitFor({ timeout: 300_000 });
  await p.locator('.sale .receipt', { hasText: 'Got' }).waitFor({ timeout: 60_000 });
  check((await receiptHash()) === out, 'reload resumes after the withdrawal');

  log('layout findings:', layout.length ? JSON.stringify(layout, null, 1) : 'none');
  log('page errors and warnings:', errors.length ? errors : 'none');
  check(!errors.length && !layout.length, `clean run against ${APP}`);
  console.log('\nPASSED');
} catch (e) {
  console.error(e.message);
  console.error('layout findings:', JSON.stringify(layout, null, 1));
  console.error('page errors:', errors);
  if (p) await shot(p, 'failure');
  process.exitCode = 1;
} finally {
  await browser.close();
  await stop();
}
