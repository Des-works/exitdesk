// A private desk for one visitor: burner keys, one friendbot call, our two
// committed wasm deployed by hash, on testnet.
import {
  Address, Asset, AuthClawbackEnabledFlag, AuthRequiredFlag, AuthRevocableFlag,
  Keypair, Operation, StrKey, hash, nativeToScVal, xdr,
} from '@stellar/stellar-sdk';
import { DESK_CFG, MARKET, WASM } from '../config.ts';
import { PASSPHRASE, friendbot, ledgerTime } from './net.ts';
import { Refusal, type Contracts } from './errors.ts';
import { createSender, type Notice } from './tx.ts';
import type { Store } from './store.ts';

export const ROLES = ['admin', 'oracle', 'assetIssuer', 'usdIssuer', 'seller', 'lp'] as const;
export type Role = (typeof ROLES)[number];
export type Keys = Record<Role, Keypair>;

export const SETUP_STEPS = [
  'Fund a test account',
  'Create the fund share and the dollar',
  'Publish both as Stellar contracts',
  'Deploy the oracle and pool stand in',
  'Set the price',
  'Deploy the desk',
  'Allow the seller and the lender',
] as const;

export interface Ids {
  dtf: string;
  tusd: string;
  market: string;
  desk: string;
}

export interface StepUpdate {
  index: number;
  status: 'running' | 'done';
  hashes: string[];
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const bytes = (h: string) => Uint8Array.from(h.match(/../g)!, (b) => parseInt(b, 16));

export const i128 = (v: bigint) => nativeToScVal(v, { type: 'i128' });
export const u128 = (v: bigint) => nativeToScVal(v, { type: 'u128' });
export const u64 = (v: bigint) => nativeToScVal(v, { type: 'u64' });
export const addr = (a: string) => new Address(a).toScVal();
export const bool = (v: boolean) => xdr.ScVal.scvBool(v);

/** The desk's Config struct: a map with its field names, sorted. */
export function configScVal(cfg: typeof DESK_CFG): xdr.ScVal {
  const type = (v: bigint | number, name: string) =>
    typeof v === 'number' ? 'u32' : name === 'epoch_secs' || name === 'max_age' ? 'u64' : 'i128';
  return xdr.ScVal.scvMap(
    Object.entries(cfg)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, v]) => new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol(name),
        val: nativeToScVal(v, { type: type(v, name) }),
      })),
  );
}

/** The address a deploy by `deployer` with `salt` will get. */
export function contractAddress(deployer: string, salt: Uint8Array): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({
    networkId: hash(new TextEncoder().encode(PASSPHRASE)),
    contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
      new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt }),
    ),
  }));
  return StrKey.encodeContract(hash(preimage.toXdr()));
}

export function createSandbox(store: Store, onWaiting: Notice = () => {}) {
  const { data } = store;
  for (const role of ROLES) data.secrets[role] ??= Keypair.random().secret();
  for (const name of ['market', 'desk']) {
    data.salts[name] ??= hex(crypto.getRandomValues(new Uint8Array(32)));
  }
  store.save();

  const keys = Object.fromEntries(ROLES.map((r) => [r, Keypair.fromSecret(data.secrets[r])])) as Keys;
  const G = (role: Role) => keys[role].publicKey();
  const DTF = new Asset('DTF', G('assetIssuer'));
  const TUSD = new Asset('TUSD', G('usdIssuer'));
  const ids: Ids = {
    dtf: DTF.contractId(PASSPHRASE),
    tusd: TUSD.contractId(PASSPHRASE),
    market: contractAddress(G('admin'), bytes(data.salts.market)),
    desk: contractAddress(G('admin'), bytes(data.salts.desk)),
  };
  const known = (): Contracts => ({ desk: ids.desk, tokens: [ids.dtf, ids.tusd] });
  const sender = createSender(store, known, onWaiting);

  const call = (step: string, role: Role, contract: string, fn: string, ...args: xdr.ScVal[]) =>
    sender.send({
      step,
      source: keys[role],
      operations: [Operation.invokeContractFunction({ contract, function: fn, args })],
    });

  /** Publishes a price with the latest ledger time. */
  async function setPrice(step: string, price: bigint = MARKET.price) {
    const ts = await ledgerTime();
    // A later price is a new intent: only the setup step 'price' is resumed by name.
    const name = step === 'price' ? step : `${step}-${ts}`;
    const sent = await call(name, 'oracle', ids.market, 'set_price', i128(price), u64(BigInt(ts)));
    data.done.priceTs = String(ts);
    store.save();
    return sent;
  }

  /** Runs `send` once; a step that has landed before is not sent again. */
  async function once(name: string, send: (name: string) => Promise<{ hash: string }>): Promise<string> {
    if (!data.done[name]) {
      data.done[name] = (await send(name)).hash;
      store.save();
    }
    return data.done[name];
  }

  const deploy = (name: 'market' | 'desk', wasm: string, constructorArgs: xdr.ScVal[]) =>
    (step: string) => sender.send({
      step,
      source: keys.admin,
      operations: [Operation.createCustomContract({
        address: new Address(G('admin')),
        wasmHash: bytes(wasm),
        salt: bytes(data.salts[name]),
        constructorArgs,
      })],
    });

  const sac = (asset: Asset, role: Role) => (step: string) => sender.send({
    step,
    source: keys[role],
    operations: [Operation.createStellarAssetContract({ asset })],
  });

  /** The one classic transaction: accounts, issuer flags, trustlines, balances. */
  const assets = (step: string) => sender.send({
    step,
    source: keys.admin,
    signers: [keys.assetIssuer, keys.usdIssuer, keys.seller, keys.lp],
    operations: [
      ...([['oracle', '500'], ['assetIssuer', '100'], ['usdIssuer', '100'], ['seller', '100'], ['lp', '100']] as const)
        .map(([role, startingBalance]) => Operation.createAccount({ source: G('admin'), destination: G(role), startingBalance })),
      // Flags go on before any trustline exists.
      Operation.setOptions({
        source: G('assetIssuer'),
        setFlags: (AuthRequiredFlag | AuthRevocableFlag | AuthClawbackEnabledFlag) as 1,
      }),
      ...(['seller', 'lp'] as const).flatMap((who) =>
        [DTF, TUSD].map((asset) => Operation.changeTrust({ source: G(who), asset }))),
      ...(['seller', 'lp'] as const).map((who) => Operation.setTrustLineFlags({
        source: G('assetIssuer'), trustor: G(who), asset: DTF, flags: { authorized: true },
      })),
      Operation.payment({ source: G('assetIssuer'), destination: G('seller'), asset: DTF, amount: '100' }),
      Operation.payment({ source: G('usdIssuer'), destination: G('lp'), asset: TUSD, amount: '100' }),
    ],
  });

  const deployDesk = async (step: string) => {
    const send = () => deploy('desk', WASM.desk, [
      addr(G('admin')), addr(ids.tusd), addr(ids.dtf), addr(ids.market), addr(ids.market), configScVal(DESK_CFG),
    ])(step);
    try {
      // The constructor reads the price, which may have aged since it was set.
      if ((await ledgerTime()) - Number(data.done.priceTs ?? 0) > 30) await setPrice('price-again');
      return await send();
    } catch (e) {
      // A refusal inside a constructor does not carry the desk's error name.
      if (!(e instanceof Refusal) || e.reason.origin === 'token') throw e;
      await setPrice('price-retry');
      return send();
    }
  };

  async function setup(onStep: (u: StepUpdate) => void = () => {}): Promise<void> {
    const steps: (() => Promise<string[]>)[] = [
      async () => [await once('friendbot', async () => ({ hash: (await friendbot(G('admin'))) ?? 'funded' }))],
      async () => [await once('assets', assets)],
      async () => Promise.all([once('sac-dtf', sac(DTF, 'assetIssuer')), once('sac-tusd', sac(TUSD, 'usdIssuer'))]),
      async () => [await once('market', deploy('market', WASM.market, [addr(G('oracle')), addr(ids.dtf), addr(ids.tusd)]))],
      async () => [
        await once('reserves', (s) =>
          call(s, 'oracle', ids.market, 'set_reserves', u128(MARKET.reserve_asset), u128(MARKET.reserve_usdc))),
        await once('price', (s) => setPrice(s)),
      ],
      async () => [await once('desk', deployDesk)],
      async () => [
        ...(await Promise.all([
          once('authorize-desk', (s) => call(s, 'assetIssuer', ids.dtf, 'set_authorized', addr(ids.desk), bool(true))),
          once('allow-seller', (s) => call(s, 'admin', ids.desk, 'set_allowed', addr(G('seller')), bool(true))),
        ])),
        await once('allow-lp', (s) => call(s, 'admin', ids.desk, 'set_allowed', addr(G('lp')), bool(true))),
      ],
    ];
    for (const [index, run] of steps.entries()) {
      onStep({ index, status: 'running', hashes: [] });
      const hashes = await run();
      onStep({ index, status: 'done', hashes: hashes.filter((h) => h.length === 64) });
    }
  }

  return { keys, G, ids, known, sender, call, setPrice, setup, store };
}

export type Sandbox = ReturnType<typeof createSandbox>;
