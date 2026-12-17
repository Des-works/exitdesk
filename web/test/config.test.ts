import { readFileSync } from 'node:fs';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { expect, it } from 'vitest';
import { DESK_CFG, MARKET, WASM } from '../src/config.ts';
import { configScVal, contractAddress } from '../src/chain/sandbox.ts';

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const plain = (o: object) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));

it('matches config/testnet.json apart from three browser values', () => {
  const repo = JSON.parse(file('../../config/testnet.json'));
  expect(plain(DESK_CFG)).toEqual(plain({ ...repo.cfg, max_age: 90, epoch_cap: 1000000000, max_held: 500000000 }));
  expect(plain(MARKET)).toEqual(plain(repo.market));
});

it('deploys the committed wasm', () => {
  const sums = file('../../wasm/SHA256SUMS');
  expect(sums).toContain(`${WASM.desk}  exit_desk.wasm`);
  expect(sums).toContain(`${WASM.market}  mock_market.wasm`);
});

it('encodes the desk config as a sorted map with declared types', () => {
  const map = configScVal(DESK_CFG);
  if (map.type !== 'scvMap' || !map.map) throw new Error('not a map');
  const names = map.map.map((e) => (e.key.type === 'scvSymbol' ? e.key.sym.toString() : ''));
  expect(names).toEqual([...names].sort());
  const types = Object.fromEntries(map.map.map((e, i) => [names[i], e.val.type]));
  expect(types).toMatchObject({ base_bps: 'scvU32', max_assets: 'scvI128', max_age: 'scvU64', epoch_secs: 'scvU64' });
});

it('derives a contract address from deployer and salt', () => {
  const who = Keypair.fromRawEd25519Seed(new Uint8Array(32)).publicKey();
  const a = contractAddress(who, new Uint8Array(32));
  expect(StrKey.isValidContract(a)).toBe(true);
  expect(contractAddress(who, new Uint8Array(32).fill(1))).not.toBe(a);
});
