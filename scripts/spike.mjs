// Testnet asset spike: how a contract-held regulated asset behaves when frozen,
// unable to be received, or clawed back. Re-runnable with fresh keys each time.
// Writes a throwaway crate to contracts/spike, tests and builds it, then removes it.
// Run from anywhere: node scripts/spike.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CRATE = `${ROOT}contracts/spike`;
const RPC = 'https://soroban-testnet.stellar.org';
const MAINNET_RPC = 'https://mainnet.sorobanrpc.com'; // read-only interface lookups
const MAINNET_PASS = 'Public Global Stellar Network ; September 2015';
const REAL = {
  pool: 'CAFHLHGZXOVNCGFJ7DOXL7JDNMBCEZKDI3LS5NRQH3GXC7CSIMQZHUSM',
  oracle: 'CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF',
};

const CARGO_TOML = `[package]
name = "spike"
version = "0.0.0"
edition = "2021"
publish = false

[lib]
crate-type = ["cdylib"]
doctest = false

[dependencies]
soroban-sdk = { workspace = true }

[dev-dependencies]
soroban-sdk = { workspace = true, features = ["testutils"] }
`;

const LIB_RS = `#![no_std]
use soroban_sdk::{contract, contractimpl, token::TokenClient, Address, Env};

#[contract]
pub struct Spike;

#[contractimpl]
impl Spike {
    pub fn pull(env: Env, token: Address, from: Address, amount: i128) {
        from.require_auth();
        TokenClient::new(&env, &token).transfer(&from, &env.current_contract_address(), &amount);
    }

    pub fn pay(env: Env, token: Address, to: Address, amount: i128) {
        TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
    }

    // The USDC leg goes first so that a failing asset leg must undo it.
    pub fn pay_two(env: Env, usdc: Address, asset: Address, to: Address, c: i128, a: i128) {
        let me = env.current_contract_address();
        TokenClient::new(&env, &usdc).transfer(&me, &to, &c);
        TokenClient::new(&env, &asset).transfer(&me, &to, &a);
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, token::StellarAssetClient};

    #[test]
    fn frozen_asset_leg_reverts_usdc_leg() {
        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let user = Address::generate(&env);
        let usdc = env.register_stellar_asset_contract_v2(admin.clone()).address();
        let sac = env.register_stellar_asset_contract_v2(admin.clone());
        sac.issuer().set_flag(soroban_sdk::testutils::IssuerFlags::RevocableFlag);
        let asset = sac.address();
        let id = env.register(Spike, ());
        let c = SpikeClient::new(&env, &id);

        StellarAssetClient::new(&env, &asset).mint(&user, &100);
        StellarAssetClient::new(&env, &usdc).mint(&id, &100);
        c.pull(&asset, &user, &60);
        c.pay(&asset, &user, &10);
        assert_eq!(TokenClient::new(&env, &asset).balance(&id), 50);

        StellarAssetClient::new(&env, &asset).set_authorized(&id, &false);
        assert!(c.try_pay_two(&usdc, &asset, &user, &5, &5).is_err());
        assert_eq!(TokenClient::new(&env, &usdc).balance(&id), 100);
        assert_eq!(TokenClient::new(&env, &asset).balance(&id), 50);
    }
}
`;

let failures = 0;
const log = (...a) => console.log(...a);
const check = (label, pass) => {
  if (!pass) failures++;
  log(`${pass ? 'PASS' : 'FAIL'}  ${label}`);
};

function run(cmd, args, input) {
  const r = spawnSync(cmd, args, { cwd: ROOT, input, encoding: 'utf8', maxBuffer: 64e6 });
  if (r.error) throw r.error;
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
const bash = (script, args = [], input) =>
  process.platform === 'win32'
    ? run('wsl', ['-e', 'bash', '-lc', script, '_', ...args], input)
    : run('bash', ['-c', script, '_', ...args], input);
const WITH_PATH = 'source "$HOME/.cargo/env"; export PATH="$HOME/.local/bin:$PATH"; exec "$@"';
// Retry only when no connection was made, so nothing can be submitted twice.
const NO_CONNECTION = /client error \(Connect\)|Could not resolve host/;
function tool(args, input) {
  let r = bash(WITH_PATH, args, input);
  for (let i = 0; i < 8 && r.code !== 0 && NO_CONNECTION.test(r.err); i++) {
    log(`      connection failed, retry ${i + 1}: ${args.slice(0, 4).join(' ')}`);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
    r = bash(WITH_PATH, args, input);
  }
  return r;
}
const stellar = (args, input) => tool(['stellar', ...args], input);

function must(r, what) {
  if (r.code !== 0) throw new Error(`${what} failed (exit ${r.code}):\n${r.err}\n${r.out}`);
  return r;
}
const hashOf = (text) => text.match(/(?:transaction:?\s+|\/tx\/)([0-9a-f]{64})/i)?.[1] ?? 'hash not printed';

// A state change that must succeed. Returns stdout, logs the tx hash.
function send(label, args) {
  const r = must(stellar(args), label);
  log(`TX    ${label}: ${hashOf(r.err)}`);
  return r.out;
}
const net = ['--network', 'testnet'];
const invoke = (id, src, fn, ...args) =>
  ['contract', 'invoke', '--id', id, '--source-account', src, ...net, '--', fn, ...args];

function view(id, src, fn, ...args) {
  const a = invoke(id, src, fn, ...args);
  a.splice(a.indexOf('--'), 0, '--send=no');
  return must(stellar(a), fn).out.replace(/"/g, '');
}

// A call expected to be refused. Logs the quoted error.
function refused(label, args) {
  const r = stellar(args);
  const lines = `${r.err}\n${r.out}`.split('\n');
  const error = lines.filter((l) => /error/i.test(l)).slice(0, 4).join('\n      ');
  check(`${label} is refused`, r.code !== 0);
  log(`      ${error.slice(0, 900) || lines.slice(-3).join(' ')}`);
}

// Build, simulate and sign while the call still works, so it can be submitted
// after the state changes and fail on chain with a real hash.
function prepare(src, id, fn, ...args) {
  const a = invoke(id, src, fn, ...args);
  a.splice(a.indexOf('--'), 0, '--build-only');
  const built = must(stellar(a), 'build').out;
  const sim = must(stellar(['tx', 'simulate', '--source-account', src, ...net], built), 'simulate').out;
  return must(stellar(['tx', 'sign', '--sign-with-key', src, ...net], sim), 'sign').out;
}

async function submitExpectingFailure(label, xdr) {
  const hash = must(stellar(['tx', 'hash', ...net], xdr), 'hash').out;
  stellar(['tx', 'send', ...net], xdr);
  let status = 'NOT_FOUND';
  for (let i = 0; i < 30 && status === 'NOT_FOUND'; i++) {
    await new Promise((ok) => setTimeout(ok, 2000));
    const res = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: { hash } }),
    });
    status = (await res.json()).result?.status ?? 'NOT_FOUND';
  }
  log(`TX    ${label}: ${hash} status ${status}`);
  check(`${label} FAILED on chain`, status === 'FAILED');
}

function buildCrate() {
  mkdirSync(`${CRATE}/src`, { recursive: true });
  writeFileSync(`${CRATE}/Cargo.toml`, CARGO_TOML);
  writeFileSync(`${CRATE}/src/lib.rs`, LIB_RS);
  log('== cargo test');
  const t = tool(['cargo', 'test']);
  log(t.out);
  must(t, 'cargo test');
  log('== stellar contract build');
  const b = must(stellar(['contract', 'build']), 'stellar contract build');
  log(b.err);
  const wasm = 'target/wasm32v1-none/release/spike.wasm';
  check(`wasm written: ${wasm}`, existsSync(`${ROOT}${wasm}`));
  return wasm;
}

async function testnet(wasm) {
  const run_ = `spk${Date.now().toString(36)}`;
  const name = (n) => `${run_}-${n}`;
  const [aIss, uIss, holder, caller, bare] = ['asset-issuer', 'usd-issuer', 'holder', 'caller', 'bare'].map(name);
  log(`== testnet, identities ${run_}-*`);
  const G = {};
  for (const k of [aIss, uIss, holder, caller, bare]) {
    must(stellar(['keys', 'generate', k, '--fund', ...net]), `keys ${k}`);
    G[k] = must(stellar(['keys', 'public-key', k]), 'public-key').out;
    log(`      ${k} ${G[k]}`);
  }

  // Issuer flags go on before any trustline or contract balance exists.
  send('asset issuer flags', ['tx', 'new', 'set-options', '--source-account', aIss,
    '--set-required', '--set-revocable', '--set-clawback-enabled', ...net]);
  const DTF = `DTF:${G[aIss]}`;
  const TUSD = `TUSD:${G[uIss]}`;
  const dtf = send('deploy DTF SAC', ['contract', 'asset', 'deploy', '--asset', DTF, '--source-account', aIss, ...net]);
  const tusd = send('deploy TUSD SAC', ['contract', 'asset', 'deploy', '--asset', TUSD, '--source-account', uIss, ...net]);
  log(`      DTF SAC ${dtf}\n      TUSD SAC ${tusd}`);

  const trust = (who, asset, ...extra) =>
    send(`trustline ${who} ${asset.split(':')[0]} ${extra.join(' ')}`,
      ['tx', 'new', 'change-trust', '--source-account', who, '--line', asset, ...extra, ...net]);
  const authorizeTrust = (who) =>
    send(`authorize ${who} DTF trustline`, ['tx', 'new', 'set-trustline-flags', '--source-account', aIss,
      '--trustor', G[who], '--asset', DTF, '--set-authorize', ...net]);
  for (const who of [holder, bare]) {
    trust(who, TUSD);
    trust(who, DTF);
    authorizeTrust(who);
  }

  const id = send('deploy spike contract', ['contract', 'deploy', '--wasm', wasm, '--source-account', caller, ...net]);
  log(`      spike contract ${id}`);
  const bal = (token, who) => view(token, caller, 'balance', '--id', who);
  const balances = (who) => ({
    contractTUSD: bal(tusd, id), contractDTF: bal(dtf, id),
    toTUSD: bal(tusd, G[who]),
  });
  const setAuth = (flag) =>
    send(`set_authorized(contract, ${flag})`, invoke(dtf, aIss, 'set_authorized', '--id', id, '--authorize', String(flag)));

  send('mint 100 DTF to holder', invoke(dtf, aIss, 'mint', '--to', G[holder], '--amount', '1000000000'));
  send('mint 100 TUSD to contract', invoke(tusd, uIss, 'mint', '--to', id, '--amount', '1000000000'));

  log('== contract balance before issuer authorization');
  log(`      authorized(contract) = ${view(dtf, caller, 'authorized', '--id', id)}`);
  refused('pull into unauthorized contract',
    invoke(id, holder, 'pull', '--token', dtf, '--from', G[holder], '--amount', '600000000'));
  setAuth(true);

  log('== 1. contract receives and pays DTF');
  send('contract pulls 60 DTF', invoke(id, holder, 'pull', '--token', dtf, '--from', G[holder], '--amount', '600000000'));
  check('contract DTF = 60', bal(dtf, id) === '600000000');
  send('contract pays 10 DTF', invoke(id, caller, 'pay', '--token', dtf, '--to', G[holder], '--amount', '100000000'));
  check('contract DTF = 50', bal(dtf, id) === '500000000');
  check('holder DTF = 50', bal(dtf, G[holder]) === '500000000');

  const payTwo = (who) => ['pay_two', '--usdc', tusd, '--asset', dtf, '--to', G[who],
    '--c', '50000000', '--a', '50000000'];

  log('== 2. payout from a frozen contract balance');
  const frozenTx = prepare(caller, id, ...payTwo(holder));
  setAuth(false);
  let before = balances(holder);
  log(`      before ${JSON.stringify(before)}`);
  refused('frozen: pay_two (simulation)', invoke(id, caller, ...payTwo(holder)));
  refused('frozen: DTF only pay (simulation)',
    invoke(id, caller, 'pay', '--token', dtf, '--to', G[holder], '--amount', '50000000'));
  await submitExpectingFailure('frozen: pay_two submitted', frozenTx);
  let after = balances(holder);
  log(`      after  ${JSON.stringify(after)}`);
  check('frozen: no balance moved', JSON.stringify(before) === JSON.stringify(after));
  setAuth(true);
  send('same pay_two after unfreeze', invoke(id, caller, ...payTwo(holder)));
  log(`      now    ${JSON.stringify(balances(holder))}`);

  log('== 3. payout to a G account with no DTF trustline');
  const bareTx = prepare(caller, id, ...payTwo(bare));
  trust(bare, DTF, '--limit', '0');
  before = balances(bare);
  log(`      before ${JSON.stringify(before)}`);
  refused('no trustline: DTF balance read', invoke(dtf, caller, 'balance', '--id', G[bare]));
  refused('no trustline: pay_two (simulation)', invoke(id, caller, ...payTwo(bare)));
  await submitExpectingFailure('no trustline: pay_two submitted', bareTx);
  after = balances(bare);
  log(`      after  ${JSON.stringify(after)}`);
  check('no trustline: no balance moved', JSON.stringify(before) === JSON.stringify(after));

  log('== 5. clawback of a contract balance');
  const claw = () => invoke(dtf, aIss, 'clawback', '--from', id, '--amount', '100000000');
  for (const authorized of [true, false]) {
    if (!authorized) setAuth(false);
    check(`authorized(contract) = ${authorized}`, view(dtf, caller, 'authorized', '--id', id) === String(authorized));
    const had = BigInt(bal(dtf, id));
    send(`clawback 10 DTF, contract ${authorized ? 'authorized' : 'frozen'}`, claw());
    const has = BigInt(bal(dtf, id));
    log(`      contract DTF ${had} -> ${has}`);
    check('clawback took exactly 10 DTF', had - has === 100000000n);
  }
}

function interfaces() {
  for (const [what, id] of Object.entries(REAL)) {
    log(`== mainnet interface (read only): ${what} ${id}`);
    const r = stellar(['contract', 'info', 'interface', '--id', id,
      '--rpc-url', MAINNET_RPC, '--network-passphrase', MAINNET_PASS]);
    log(r.code === 0 ? r.out : `UNVERIFIED: ${r.err}`);
  }
}

let wasm;
try {
  wasm = buildCrate();
  await testnet(wasm);
} finally {
  rmSync(CRATE, { recursive: true, force: true });
}
interfaces();
log(failures ? `\n${failures} check(s) FAILED` : '\nall checks passed');
process.exit(failures ? 1 : 0);
