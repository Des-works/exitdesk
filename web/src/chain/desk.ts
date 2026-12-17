// Reads are simulations. Writes go through the sandbox's sender, which
// simulates the exact call before anything is signed.
import { Account, BASE_FEE, Operation, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { MARKET, REFRESH_AFTER } from '../config.ts';
import { PASSPHRASE, ledgerTime, retry, server } from './net.ts';
import { Refusal, type Reason } from './errors.ts';
import { addr, i128, u64, type Role, type Sandbox } from './sandbox.ts';
import { simulationRefusal } from './tx.ts';

export interface Quote {
  nav: bigint;
  spot: bigint;
  bid: bigint;
  gross: bigint;
  fee_bps: number;
  fee: bigint;
  net: bigint;
}

export interface Snapshot {
  cash: bigint;
  /** The shares the desk counts: booked, and never more than it holds. */
  held: bigint;
  lpSupply: bigint;
  paused: boolean;
  /** False once the issuer has frozen the desk. */
  authorized: boolean;
  lpCredit: bigint;
  sellerShares: bigint;
  sellerDollars: bigint;
  lpDollars: bigint;
  lpShares: bigint;
  /** Raw token balances of the desk contract. */
  deskShares: bigint;
  deskDollars: bigint;
  /** The oracle's reading and the pool price, eight decimals. */
  price: bigint;
  spot: bigint;
  priceAge: number;
}

const S = 100_000_000n;

export function createDesk(sandbox: Sandbox) {
  const { ids, G, call, store } = sandbox;

  async function simulate<T>(source: Role, contract: string, fn: string, ...args: xdr.ScVal[]): Promise<T> {
    const tx = new TransactionBuilder(new Account(G(source), '0'), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(30)
      .build();
    const sim = await retry(() => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw simulationRefusal(sim, sandbox.known());
    return scValToNative(sim.result!.retval) as T;
  }

  const read = <T>(contract: string, fn: string, ...args: xdr.ScVal[]) => simulate<T>('seller', contract, fn, ...args);
  const balance = (token: string, who: string) => read<bigint>(token, 'balance', addr(who));

  async function reading() {
    const feed = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), addr(ids.dtf)]);
    const r = await read<{ price: bigint; timestamp: bigint }>(ids.market, 'lastprice', feed);
    store.data.done.priceTs = String(r.timestamp);
    store.save();
    return { price: r.price, age: (await ledgerTime()) - Number(r.timestamp) };
  }

  /** The pool's reserves, fund share first. */
  async function reserves(): Promise<[bigint, bigint]> {
    const [tokens, r] = await Promise.all([
      read<string[]>(ids.market, 'get_tokens'),
      read<bigint[]>(ids.market, 'get_reserves'),
    ]);
    const i = tokens.indexOf(ids.dtf);
    return [r[i], r[1 - i]];
  }

  async function snapshot(): Promise<Snapshot> {
    const [stats, lpCredit, sellerShares, sellerDollars, lpDollars, lpShares, deskShares, deskDollars, authorized, oracle, pool] =
      await Promise.all([
        read<{ cash: bigint; held: bigint; lp_supply: bigint; paused: boolean }>(ids.desk, 'stats'),
        read<bigint>(ids.desk, 'lp_balance', addr(G('lp'))),
        balance(ids.dtf, G('seller')),
        balance(ids.tusd, G('seller')),
        balance(ids.tusd, G('lp')),
        balance(ids.dtf, G('lp')),
        balance(ids.dtf, ids.desk),
        balance(ids.tusd, ids.desk),
        read<boolean>(ids.dtf, 'authorized', addr(ids.desk)),
        reading(),
        reserves(),
      ]);
    return {
      cash: stats.cash, held: stats.held, lpSupply: stats.lp_supply, paused: stats.paused,
      authorized, lpCredit, sellerShares, sellerDollars, lpDollars, lpShares, deskShares, deskDollars,
      price: oracle.price, priceAge: oracle.age, spot: (pool[1] * S) / pool[0],
    };
  }

  /** Indicative: it skips the pause, the allowlist and the caps. */
  const quote = (shares: bigint) => read<Quote>(ids.desk, 'quote', i128(shares));

  /** The same, with a refusal returned instead of thrown. */
  async function tryQuote(shares: bigint): Promise<{ quote?: Quote; refused?: Reason }> {
    try {
      return { quote: await quote(shares) };
    } catch (e) {
      if (e instanceof Refusal) return { refused: e.reason };
      throw e;
    }
  }

  /** Age in seconds of the reading the oracle holds now, as the chain has it. */
  const priceAge = async () => (await reading()).age;

  /** The price the visitor last set as the oracle. */
  const feedPrice = () => BigInt(store.data.done.oraclePrice ?? MARKET.price);
  const feedOn = () => !store.data.done.feedOff;

  /** Keeps the stand in oracle no older than the desk accepts, unless stopped. */
  let refreshing: Promise<unknown> | undefined;
  async function freshPrice(maxAge = REFRESH_AFTER): Promise<void> {
    if (!feedOn() || (await priceAge()) <= maxAge) return;
    refreshing ??= publish(maxAge).finally(() => (refreshing = undefined));
    await refreshing;
  }

  async function publish(maxAge: number) {
    try {
      await sandbox.setPrice('heartbeat', feedPrice());
    } catch (e) {
      // Another tab of this desk may have published first. If not, try once more:
      // a transaction that expired can safely be built again.
      if ((await priceAge()) <= maxAge) return;
      await sandbox.setPrice('heartbeat', feedPrice());
    }
  }

  async function deposit(usdc: bigint) {
    await freshPrice();
    const s = await snapshot();
    // An empty desk credits one for one. Otherwise allow 0.5% for price moves.
    const assets = s.cash + (s.held * s.price) / S;
    const min = s.lpSupply === 0n ? usdc : (((usdc * s.lpSupply) / assets) * 995n) / 1000n;
    return call('deposit', 'lp', ids.desk, 'deposit', addr(G('lp')), i128(usdc), i128(min));
  }

  /** Sells at no less than the quote shown, with a deadline. */
  async function sell(shares: bigint, minOut: bigint) {
    await freshPrice();
    const validUntil = BigInt((await ledgerTime()) + 300);
    const sent = await call('exit', 'seller', ids.desk, 'exit',
      addr(G('seller')), i128(shares), i128(minOut), u64(validUntil));
    return { hash: sent.hash, net: sent.value as bigint };
  }

  async function withdraw() {
    const s = await snapshot();
    const min = s.lpSupply > 0n ? (s.cash * s.lpCredit) / s.lpSupply : 0n;
    const sent = await call('withdraw', 'lp', ids.desk, 'withdraw', addr(G('lp')), i128(s.lpCredit), i128(min));
    const [dollars, shares] = sent.value as [bigint, bigint];
    return { hash: sent.hash, dollars, shares };
  }

  /** What taking everything out would pay now. Simulated, nothing sent. */
  async function wouldWithdraw(lpCredit: bigint): Promise<[bigint, bigint]> {
    if (lpCredit <= 0n) return [0n, 0n];
    return simulate<[bigint, bigint]>('lp', ids.desk, 'withdraw', addr(G('lp')), i128(lpCredit), i128(0n));
  }

  return {
    simulate, read, snapshot, reserves, quote, tryQuote, priceAge, feedPrice, feedOn, freshPrice,
    deposit, sell, withdraw, wouldWithdraw,
  };
}

export type Desk = ReturnType<typeof createDesk>;
