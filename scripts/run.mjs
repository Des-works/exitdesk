// ExitDesk on testnet, from fresh keys, using the committed build in wasm/.
// Usage: npm run demo, npm run attack
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NET = ['--network', 'testnet'];
const HORIZON = 'https://horizon-testnet.stellar.org';
const EXTEND_TO = '1036800'; // ledgers, about 60 days
const CONFIG = JSON.parse(readFileSync(`${ROOT}config/testnet.json`, 'utf8'));

const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const units = (v) => {
  const n = BigInt(v);
  return `${n / 10_000_000n}.${String(n % 10_000_000n).padStart(7, '0')}`;
};

function expect(label, actual, wanted) {
  const [a, w] = [actual, wanted].map((v) => JSON.stringify(v));
  if (a !== w) throw new Error(`${label}: expected ${w}, got ${a}`);
  log(`PASS  ${label} = ${a}`);
}

// ---- Stellar CLI ----

// Retry only when no connection was made and nothing was signed, so that
// nothing can be submitted twice.
const NO_CONNECTION = /client error \(Connect\)|Could not resolve host/;
const HASH = /(?:transaction(?: hash is)?:?\s+|\/tx\/)([0-9a-f]{64})/gi;

function runCli(args) {
  const [cmd, argv] =
    process.platform === 'win32'
      ? ['wsl', ['-e', 'bash', '-lc', 'exec "$HOME/.local/bin/stellar" "$@"', '_', ...args]]
      : ['stellar', args];
  for (let attempt = 1; ; attempt++) {
    const r = spawnSync(cmd, argv, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64e6 });
    if (r.error) throw r.error;
    const hashes = [...new Set([...r.stderr.matchAll(HASH)].map((m) => m[1]))];
    if (attempt < 8 && hashes.length === 0 && NO_CONNECTION.test(r.stderr)) {
      log(`      connection failed, retry ${attempt}: ${args.slice(0, 3).join(' ')}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
      continue;
    }
    return { status: r.status, out: r.stdout.trim(), err: r.stderr, hashes };
  }
}

function stellar(args) {
  const r = runCli(args);
  if (r.status !== 0) {
    throw new Error(`stellar ${args.join(' ')} failed (exit ${r.status}):\n${r.err}\n${r.out}`);
  }
  return r;
}

// ---- transactions and fees ----

let totalFee = 0n;

async function feeOf(hash) {
  let last;
  for (let i = 0; i < 15; i++) {
    try {
      const res = await fetch(`${HORIZON}/transactions/${hash}`);
      if (res.ok) {
        const tx = await res.json();
        if (!tx.successful) throw new Error(`transaction ${hash} did not succeed`);
        return BigInt(tx.fee_charged);
      }
      last = `HTTP ${res.status}`;
    } catch (e) {
      if (/did not succeed/.test(e.message)) throw e;
      last = e.message;
    }
    await sleep(2000);
  }
  throw new Error(`no fee for transaction ${hash}: ${last}`);
}

// A state change that must succeed. Prints its tx hashes and fees. Only a wasm
// upload may send nothing: the CLI skips it when the ledger already has the code.
async function send(label, args, { maySkip = false } = {}) {
  const r = stellar(args);
  if (r.hashes.length === 0) {
    if (!maySkip) throw new Error(`${label}: no transaction hash in CLI output`);
    log(`      ${label}: already on testnet, no transaction`);
  }
  for (const hash of r.hashes) {
    const fee = await feeOf(hash);
    totalFee += fee;
    log(`TX    ${label}: ${hash} fee ${units(fee)} XLM`);
  }
  return r.out;
}

const invoke = (id, src, fn, args, flags = []) =>
  ['contract', 'invoke', '--id', id, '--source-account', src, ...NET, ...flags, '--', fn, ...args];
const call = async (label, id, src, fn, ...args) => {
  const out = await send(label, invoke(id, src, fn, args));
  return out ? JSON.parse(out) : null;
};
const view = (id, src, fn, ...args) =>
  JSON.parse(stellar(invoke(id, src, fn, args, ['--send=no'])).out);

// ---- demo ----

function wasmFile(name) {
  const path = `wasm/${name}`;
  const sha = createHash('sha256').update(readFileSync(ROOT + path)).digest('hex');
  const sums = readFileSync(`${ROOT}wasm/SHA256SUMS`, 'utf8');
  const wanted = sums.split('\n').map((l) => l.trim().split(/\s+/)).find((l) => l[1] === name)?.[0];
  expect(`sha256 of ${path}`, sha, wanted);
  return { path, sha };
}

// Fresh identities, both assets, mock market, desk and allowlist. `priceTs` gives
// the timestamp of the first oracle reading, the one the desk starts from.
async function setup({ prefix, extraRoles = [], sellerDtf, priceTs }) {
  const run = `${prefix}${Date.now().toString(36)}`;
  log(`== fresh testnet identities ${run}-*`);
  const K = {};
  const G = {};
  for (const role of ['asset-issuer', 'usd-issuer', 'admin', 'seller', 'lp', ...extraRoles]) {
    const name = `${run}-${role}`;
    stellar(['keys', 'generate', name]);
    stellar(['keys', 'fund', name, ...NET]);
    K[role] = name;
    G[role] = stellar(['keys', 'public-key', name]).out;
    log(`      ${role.padEnd(12)} ${G[role]}`);
  }
  const { 'asset-issuer': assetIssuer, 'usd-issuer': usdIssuer, admin, seller, lp } = K;

  log('== build');
  const deskWasm = wasmFile('exit_desk.wasm');
  const marketWasm = wasmFile('mock_market.wasm');

  log('== assets');
  // Issuer flags go on before any trustline or contract balance exists.
  await send('asset issuer flags', ['tx', 'new', 'set-options', '--source-account', assetIssuer,
    '--set-required', '--set-revocable', '--set-clawback-enabled', ...NET]);
  const DTF = `DTF:${G['asset-issuer']}`;
  const TUSD = `TUSD:${G['usd-issuer']}`;
  const sac = (code, asset, issuer) =>
    send(`deploy ${code} SAC`, ['contract', 'asset', 'deploy', '--asset', asset, '--source-account', issuer, ...NET]);
  const dtf = await sac('DTF', DTF, assetIssuer);
  const tusd = await sac('TUSD', TUSD, usdIssuer);

  for (const who of ['seller', 'lp']) {
    for (const asset of [TUSD, DTF]) {
      await send(`${who} trustline ${asset.split(':')[0]}`,
        ['tx', 'new', 'change-trust', '--source-account', K[who], '--line', asset, ...NET]);
    }
    await send(`authorize ${who} DTF`, ['tx', 'new', 'set-trustline-flags', '--source-account', assetIssuer,
      '--trustor', G[who], '--asset', DTF, '--set-authorize', ...NET]);
  }
  await call(`mint ${Number(sellerDtf) / 1e7} DTF to seller`, dtf, assetIssuer, 'mint', '--to', G.seller, '--amount', sellerDtf);
  await call('mint 30 TUSD to lp', tusd, usdIssuer, 'mint', '--to', G.lp, '--amount', '300000000');

  log('== contracts');
  const upload = async (label, wasm) => {
    // optimize=false uploads the committed bytes unchanged, so the hash is the sha256.
    const hash = await send(`upload ${label} wasm`,
      ['contract', 'upload', '--wasm', wasm.path, '--optimize=false', '--source-account', admin, ...NET],
      { maySkip: true });
    expect(`${label} wasm hash on testnet`, hash, wasm.sha);
  };
  const deploy = (label, wasm, args) => send(`deploy ${label}`,
    ['contract', 'deploy', '--wasm-hash', wasm.sha, '--source-account', admin, ...NET, '--', ...args]);

  await upload('mock-market', marketWasm);
  await upload('exit-desk', deskWasm);
  const market = await deploy('mock-market', marketWasm,
    ['--admin', G.admin, '--asset', dtf, '--usdc', tusd]);
  const { price, reserve_asset, reserve_usdc } = CONFIG.market;
  await call('set reserves', market, admin, 'set_reserves', '--r_asset', reserve_asset, '--r_usdc', reserve_usdc);
  const ts = await priceTs();
  await call('set price', market, admin, 'set_price', '--price', price, '--ts', String(ts));

  const desk = await deploy('exit-desk', deskWasm, ['--admin', G.admin, '--usdc', tusd, '--asset', dtf,
    '--oracle', market, '--pool', market, '--cfg', JSON.stringify(CONFIG.cfg)]);
  await call('authorize desk DTF', dtf, assetIssuer, 'set_authorized', '--id', desk, '--authorize', 'true');
  for (const who of ['seller', 'lp']) {
    await call(`allow ${who}`, desk, admin, 'set_allowed', '--addr', G[who], '--flag', 'true');
  }

  log('== extend TTL');
  for (const [label, target] of [
    ['mock-market instance', ['--id', market]],
    ['mock-market code', ['--wasm-hash', marketWasm.sha]],
    ['exit-desk instance', ['--id', desk]],
    ['exit-desk code', ['--wasm-hash', deskWasm.sha]],
  ]) {
    const r = stellar(['contract', 'extend', ...target, '--ledgers-to-extend', EXTEND_TO,
      '--source-account', admin, ...NET]);
    let note = `live until ledger ${r.out.match(/\d+$/)?.[0] ?? r.out}`;
    for (const hash of r.hashes) {
      const fee = await feeOf(hash);
      totalFee += fee;
      note += `, tx ${hash} fee ${units(fee)} XLM`;
    }
    log(`TTL   ${label}: ${note}`);
  }

  return { K, G, DTF, TUSD, dtf, tusd, market, desk, ts };
}

async function demo() {
  const { K, G, dtf, tusd, market, desk } = await setup({
    prefix: 'demo',
    sellerDtf: '100000000',
    priceTs: () => Math.floor(Date.now() / 1000) - 60,
  });
  const { admin, seller, lp } = K;

  const balance = (token, id) => view(token, admin, 'balance', '--id', id);
  const balances = (title) => {
    log(`      ${title}`);
    for (const [who, id] of [['seller', G.seller], ['lp', G.lp], ['desk', desk]]) {
      log(`        ${who.padEnd(6)} TUSD ${units(balance(tusd, id)).padStart(12)}  DTF ${units(balance(dtf, id)).padStart(12)}`);
    }
  };
  const stats = () => view(desk, admin, 'stats');
  const wantStats = (cash, held, lp_supply) => ({ cash, held, lp_supply, paused: false });

  log('== 1. LP deposits 30 TUSD');
  balances('before');
  const lpOut = await call('deposit', desk, lp, 'deposit',
    '--lp', G.lp, '--usdc_in', '300000000', '--min_lp_out', '300000000');
  expect('lp_out', lpOut, '300000000');
  expect('stats', stats(), wantStats('300000000', '0', '300000000'));
  balances('after');

  log('== 2. quote and exit 10 DTF');
  const q = view(desk, seller, 'quote', '--shares', '100000000');
  expect('quote.nav', q.nav, '115697235');
  expect('quote.spot', q.spot, '115174000');
  expect('quote.bid', q.bid, '115174000');
  expect('quote.gross', q.gross, '115174000');
  expect('quote.fee_bps', q.fee_bps, 35);
  expect('quote.fee', q.fee, '403109');
  expect('quote.net', q.net, '114770891');
  const validUntil = String(Math.floor(Date.now() / 1000) + 600);
  const net = await call('exit', desk, seller, 'exit', '--seller', G.seller, '--shares', '100000000',
    '--min_usdc_out', q.net, '--valid_until', validUntil);
  expect('net paid', net, '114770891');
  expect('stats', stats(), wantStats('185229109', '100000000', '300000000'));
  expect('seller TUSD', balance(tusd, G.seller), '114770891');
  expect('seller DTF', balance(dtf, G.seller), '0');
  balances('after');

  log('== 3. LP withdraws everything');
  const out = await call('withdraw', desk, lp, 'withdraw',
    '--lp', G.lp, '--lp_in', '300000000', '--min_usdc_out', '185229109');
  expect('withdraw (TUSD, DTF)', out, ['185229109', '100000000']);
  expect('stats', stats(), wantStats('0', '0', '0'));
  expect('lp TUSD', balance(tusd, G.lp), '185229109');
  expect('lp DTF', balance(dtf, G.lp), '100000000');
  expect('desk TUSD', balance(tusd, desk), '0');
  expect('desk DTF', balance(dtf, desk), '0');
  balances('after');

  log('== summary (testnet)');
  log(`      DTF SAC      ${dtf}`);
  log(`      TUSD SAC     ${tusd}`);
  log(`      mock-market  ${market}`);
  log(`      exit-desk    ${desk}`);
  log(`      fees paid    ${units(totalFee)} XLM`);
  log('\ndemo passed');
}

// ---- attack ----

// The desk's error codes, as in contracts/exit-desk.
const ERRORS = { 2: 'Paused', 3: 'NotAllowed', 5: 'Expired', 6: 'ExitTooLarge', 7: 'Frozen',
  9: 'Stale', 11: 'PoolDiverged', 12: 'PriceFell', 13: 'PriceJumped', 14: 'Slippage' };

async function ledgerTime() {
  const res = await fetch(`${HORIZON}/ledgers?order=desc&limit=1`);
  if (!res.ok) throw new Error(`ledger time: HTTP ${res.status}`);
  return Math.floor(Date.parse((await res.json())._embedded.records[0].closed_at) / 1000);
}

const failed = [];
let rows = 0;

function row(name, attempt, expected, actual, how) {
  const ok = expected === actual;
  rows++;
  if (!ok) failed.push(name);
  log(`\nROW   ${name}: ${attempt}`);
  log(`      expected  ${expected}`);
  log(`      actual    ${actual}`);
  log(`      ${how}`);
  log(`      ${ok ? 'PASS' : 'FAIL'}`);
}

async function attack() {
  const maxAge = CONFIG.cfg.max_age;
  // The first reading is already almost max_age old: the desk accepts it now and
  // must refuse the very same reading about 90 seconds later.
  const { K, G, DTF, dtf, tusd, market, desk, ts: firstTs } = await setup({
    prefix: 'atk',
    extraRoles: ['stranger'],
    sellerDtf: '110000000',
    priceTs: async () => (await ledgerTime()) - maxAge + 90,
  });
  const { 'asset-issuer': assetIssuer, 'usd-issuer': usdIssuer, admin, seller, lp, stranger } = K;
  const { price, reserve_asset, reserve_usdc } = CONFIG.market;
  const priceAt = (bps) => String((BigInt(price) * BigInt(10_000 + bps)) / 10_000n);

  const balance = (token, id) => view(token, admin, 'balance', '--id', id);
  const stats = () => view(desk, admin, 'stats');
  const quote = () => view(desk, seller, 'quote', '--shares', '100000000');
  const setPrice = async (p) =>
    call(`set price ${p}`, market, admin, 'set_price', '--price', p, '--ts', String(await ledgerTime()));
  const setReserves = (usdc) =>
    call(`set reserves ${usdc} TUSD`, market, admin, 'set_reserves', '--r_asset', reserve_asset, '--r_usdc', usdc);

  // The exit every row tries: 10 DTF, any price, valid for ten minutes.
  const exitArgs = async ({ who = 'seller', shares = '100000000', min = '0', validFor = 600 } = {}) =>
    ['exit', '--seller', G[who], '--shares', shares, '--min_usdc_out', min,
      '--valid_until', String((await ledgerTime()) + validFor)];

  // A refusal is read from simulation only (--send=no): nothing is signed or sent.
  async function refused(name, attempt, code, opts = {}) {
    const [fn, ...args] = opts.args ?? (await exitArgs(opts));
    const r = runCli(invoke(desk, K[opts.who ?? 'seller'], fn, args, ['--send=no']));
    const got = r.err.match(/Error\(Contract, #(\d+)\)/)?.[1];
    let actual = 'accepted';
    if (r.status !== 0) {
      if (!got) throw new Error(`${name}: not a contract error:\n${r.err}`);
      actual = `refused, ${ERRORS[got] ?? 'error'} (#${got})`;
    }
    row(name, attempt, `refused, ${ERRORS[code]} (#${code})`, actual, 'SIMULATION ONLY, no transaction, no tx hash');
  }

  log('\n== attacks');
  log(`      waiting for the first oracle reading to pass max_age (${maxAge} s)`);
  const target = firstTs + maxAge + 5;
  const deadline = Date.now() + 5 * 60_000;
  for (let seen = await ledgerTime(); seen <= target; seen = await ledgerTime()) {
    if (Date.now() > deadline) throw new Error(`stale: ledger time ${seen} has not passed ${target} after 5 minutes`);
    await sleep(3000);
  }
  await refused('stale', `oracle stops updating, the reading the desk started from is now over ${maxAge} s old`, 9);

  await setPrice(price);
  await call('deposit 30 TUSD', desk, lp, 'deposit',
    '--lp', G.lp, '--usdc_in', '300000000', '--min_lp_out', '300000000');
  expect('quote.net on a healthy desk', quote().net, '114770891');

  await setPrice(priceAt(20));
  await refused('jump', 'oracle price up 20 bps (limit 10)', 13);
  await setPrice(priceAt(-10));
  await refused('fall', 'oracle price down 10 bps (limit 5)', 12);
  await setPrice(price);
  await setReserves(String((BigInt(reserve_usdc) * 98n) / 100n));
  await refused('divergence', 'pool spot pushed 2% lower, over 150 bps under the oracle', 11);
  await setReserves(reserve_usdc);

  await refused('not allowed', 'an account that is not on the allowlist sells', 3, { who: 'stranger' });
  await refused('expired', 'valid_until is in the past', 5, { validFor: -60 });
  const { net } = quote();
  await refused('slippage', 'min_usdc_out one stroop above the quote', 14, { min: String(BigInt(net) + 1n) });
  await refused('cap', 'sell one stroop more than max_exit (10 DTF)', 6, { shares: '100000001' });

  await call('pause', desk, admin, 'set_paused', '--flag', 'true');
  await refused('pause', 'sell while the admin has paused the desk', 2);
  await call('unpause', desk, admin, 'set_paused', '--flag', 'false');

  const marks = () => JSON.stringify({ stats: stats(), lp: view(desk, admin, 'lp_balance', '--addr', G.lp), quote: quote() });
  const before = marks();
  await call('donate 1 DTF to desk', dtf, seller, 'transfer',
    '--from', G.seller, '--to', desk, '--amount', '10000000');
  await call('donate 1 TUSD to desk', tusd, usdIssuer, 'mint', '--to', desk, '--amount', '10000000');
  expect('desk TUSD balance', balance(tusd, desk), '310000000');
  expect('desk DTF balance', balance(dtf, desk), '10000000');
  row('donation', 'tokens sent straight to the desk, to shift LP credit or price',
    before, marks(), 'on chain, see the two donate TX lines; stats, LP balance and quote read back');

  await call('freeze desk', dtf, assetIssuer, 'set_authorized', '--id', desk, '--authorize', 'false');
  // Built once: the sale refused while frozen is the one sent after unfreeze.
  const sale = await exitArgs({ min: net });
  await refused('freeze', 'sell while the issuer has frozen the desk', 7, { args: sale });

  await call('unfreeze desk', dtf, assetIssuer, 'set_authorized', '--id', desk, '--authorize', 'true');
  const paid = await call('exit after unfreeze', desk, seller, ...sale);
  row('unfreeze', 'the same sale after the issuer unfreezes the desk',
    'accepted, paid 114770891', `accepted, paid ${paid}`, 'on chain, see the exit after unfreeze TX line');

  // Desk now holds 10 DTF it bought and 1 DTF donated. Claw back 5: the donation
  // and 4 of the bought shares.
  expect('stats before clawback', stats(), { cash: '185229109', held: '100000000', lp_supply: '300000000', paused: false });
  await call('clawback 5 DTF from desk', dtf, assetIssuer, 'clawback', '--from', desk, '--amount', '50000000');
  const seen = stats().held;
  const lpBalances = () => [balance(tusd, G.lp), balance(dtf, G.lp)].map(BigInt);
  const [tusdBefore, dtfBefore] = lpBalances();
  const out = await call('LP withdraws everything', desk, lp, 'withdraw',
    '--lp', G.lp, '--lp_in', '300000000', '--min_usdc_out', '185229109');
  const [tusdAfter, dtfAfter] = lpBalances();
  row('clawback', 'issuer claws 5 DTF from the desk, then the LP withdraws everything',
    'held 60000000, LP gets 185229109 TUSD and 60000000 DTF, LP balances up by 185229109 and 60000000',
    `held ${seen}, LP gets ${out[0]} TUSD and ${out[1]} DTF, LP balances up by ${tusdAfter - tusdBefore} and ${dtfAfter - dtfBefore}`,
    'on chain, see the clawback and withdraw TX lines');
  expect('stats', stats(), { cash: '0', held: '0', lp_supply: '0', paused: false });

  log('\n== summary (testnet)');
  log(`      DTF          ${DTF}`);
  log(`      DTF SAC      ${dtf}`);
  log(`      TUSD SAC     ${tusd}`);
  log(`      mock-market  ${market}`);
  log(`      exit-desk    ${desk}`);
  log(`      fees paid    ${units(totalFee)} XLM`);
  if (failed.length) throw new Error(`${failed.length} of ${rows} rows failed: ${failed.join(', ')}`);
  log(`\nattack passed, ${rows} rows`);
}

const commands = { demo, attack };
const command = commands[process.argv[2]];
if (!command) {
  console.error(`usage: node scripts/run.mjs ${Object.keys(commands).join('|')}`);
  process.exit(2);
}
try {
  await command();
} catch (e) {
  console.error(`\nFAILED: ${e.message}`);
  process.exit(1);
}
