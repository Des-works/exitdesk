// ExitDesk on testnet, from fresh keys, using the committed build in wasm/.
// Usage: npm run demo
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

function stellar(args) {
  const [cmd, argv] =
    process.platform === 'win32'
      ? ['wsl', ['-e', 'bash', '-lc', 'exec "$HOME/.local/bin/stellar" "$@"', '_', ...args]]
      : ['stellar', args];
  for (let attempt = 1; ; attempt++) {
    const r = spawnSync(cmd, argv, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64e6 });
    if (r.error) throw r.error;
    const hashes = [...new Set([...r.stderr.matchAll(HASH)].map((m) => m[1]))];
    if (r.status === 0) return { out: r.stdout.trim(), hashes };
    if (attempt < 8 && hashes.length === 0 && NO_CONNECTION.test(r.stderr)) {
      log(`      connection failed, retry ${attempt}: ${args.slice(0, 3).join(' ')}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
      continue;
    }
    throw new Error(`stellar ${args.join(' ')} failed (exit ${r.status}):\n${r.stderr}\n${r.stdout}`);
  }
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

async function demo() {
  const run = `demo${Date.now().toString(36)}`;
  log(`== fresh testnet identities ${run}-*`);
  const K = {};
  const G = {};
  for (const role of ['asset-issuer', 'usd-issuer', 'admin', 'seller', 'lp']) {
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
  await call('mint 10 DTF to seller', dtf, assetIssuer, 'mint', '--to', G.seller, '--amount', '100000000');
  await call('mint 30 TUSD to lp', tusd, usdIssuer, 'mint', '--to', G.lp, '--amount', '300000000');

  log('== contracts');
  const deploy = async (label, wasm, args) => {
    // optimize=false uploads the committed bytes unchanged, so the hash is the sha256.
    const hash = await send(`upload ${label} wasm`,
      ['contract', 'upload', '--wasm', wasm.path, '--optimize=false', '--source-account', admin, ...NET],
      { maySkip: true });
    expect(`${label} wasm hash on testnet`, hash, wasm.sha);
    return send(`deploy ${label}`,
      ['contract', 'deploy', '--wasm-hash', hash, '--source-account', admin, ...NET, '--', ...args]);
  };

  const market = await deploy('mock-market', marketWasm,
    ['--admin', G.admin, '--asset', dtf, '--usdc', tusd]);
  const { price, reserve_asset, reserve_usdc } = CONFIG.market;
  const ts = Math.floor(Date.now() / 1000) - 60;
  await call('set price', market, admin, 'set_price', '--price', price, '--ts', String(ts));
  await call('set reserves', market, admin, 'set_reserves', '--r_asset', reserve_asset, '--r_usdc', reserve_usdc);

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

const commands = { demo };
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
