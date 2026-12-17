// Reads are simulations. Writes go through the sandbox's sender, which
// simulates the exact call before anything is signed.
import { Account, BASE_FEE, Operation, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { MARKET, REFRESH_AFTER } from '../config.ts';
import { PASSPHRASE, ledgerTime, retry, server } from './net.ts';
import { addr, i128, u64, type Sandbox } from './sandbox.ts';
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
  held: bigint;
  lpSupply: bigint;
  paused: boolean;
  lpCredit: bigint;
  sellerShares: bigint;
  sellerDollars: bigint;
  lpDollars: bigint;
  lpShares: bigint;
}

export function createDesk(sandbox: Sandbox) {
  const { ids, G, call } = sandbox;

  async function read<T>(contract: string, fn: string, ...args: xdr.ScVal[]): Promise<T> {
    const tx = new TransactionBuilder(new Account(G('seller'), '0'), { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(30)
      .build();
    const sim = await retry(() => server.simulateTransaction(tx));
    if (rpc.Api.isSimulationError(sim)) throw simulationRefusal(sim, sandbox.known());
    return scValToNative(sim.result!.retval) as T;
  }

  const balance = (token: string, who: string) => read<bigint>(token, 'balance', addr(who));

  async function snapshot(): Promise<Snapshot> {
    const [stats, lpCredit, sellerShares, sellerDollars, lpDollars, lpShares] = await Promise.all([
      read<{ cash: bigint; held: bigint; lp_supply: bigint; paused: boolean }>(ids.desk, 'stats'),
      read<bigint>(ids.desk, 'lp_balance', addr(G('lp'))),
      balance(ids.dtf, G('seller')),
      balance(ids.tusd, G('seller')),
      balance(ids.tusd, G('lp')),
      balance(ids.dtf, G('lp')),
    ]);
    return {
      cash: stats.cash, held: stats.held, lpSupply: stats.lp_supply, paused: stats.paused,
      lpCredit, sellerShares, sellerDollars, lpDollars, lpShares,
    };
  }

  /** Indicative: it skips the pause, the allowlist and the caps. */
  const quote = (shares: bigint) => read<Quote>(ids.desk, 'quote', i128(shares));

  /** Age in seconds of the reading the oracle holds now, as the chain has it. */
  async function priceAge(): Promise<number> {
    const feed = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), addr(ids.dtf)]);
    const reading = await read<{ price: bigint; timestamp: bigint }>(ids.market, 'lastprice', feed);
    sandbox.store.data.done.priceTs = String(reading.timestamp);
    sandbox.store.save();
    return (await ledgerTime()) - Number(reading.timestamp);
  }

  /** Keeps the stand in oracle no older than the desk accepts. */
  let refreshing: Promise<unknown> | undefined;
  async function freshPrice(maxAge = REFRESH_AFTER): Promise<void> {
    if ((await priceAge()) <= maxAge) return;
    refreshing ??= publish(maxAge).finally(() => (refreshing = undefined));
    await refreshing;
  }

  async function publish(maxAge: number) {
    try {
      await sandbox.setPrice('heartbeat', MARKET.price);
    } catch (e) {
      // Another tab of this desk may have published first. If not, try once more:
      // a transaction that expired can safely be built again.
      if ((await priceAge()) <= maxAge) return;
      await sandbox.setPrice('heartbeat', MARKET.price);
    }
  }

  async function deposit(usdc: bigint) {
    await freshPrice();
    const s = await snapshot();
    // An empty desk credits one for one. Otherwise allow 0.5% for price moves.
    const assets = s.cash + (s.held * MARKET.price) / 100_000_000n;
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

  return { read, snapshot, quote, freshPrice, deposit, sell, withdraw };
}

export type Desk = ReturnType<typeof createDesk>;
