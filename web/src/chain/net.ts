import { Networks, rpc } from '@stellar/stellar-sdk';
import { EXPLORER, FRIENDBOT_URL, RPC_URL } from '../config.ts';

export const PASSPHRASE = Networks.TESTNET;
export const server = new rpc.Server(RPC_URL);
export const sleep = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
export const txUrl = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const contractUrl = (id: string) => `${EXPLORER}/contract/${id}`;

/** A request that only reads, or that is safe to repeat, tried a few times. */
export async function retry<T>(run: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(1000 * i);
    }
  }
}

/** Close time of the latest ledger, in seconds. The browser clock is not used. */
export async function ledgerTime(): Promise<number> {
  const latest = await retry(() => server.getLatestLedger());
  return Number(latest.closeTime);
}

export async function friendbot(address: string): Promise<string | undefined> {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(`${FRIENDBOT_URL}/?addr=${address}`);
      if (res.ok) return (await res.json()).hash;
      // Funded already, for example by an earlier try whose answer was lost.
      if (res.status === 400 && (await exists(address))) return undefined;
    } catch {
      /* try again below */
    }
    if (i >= 4) throw new Error('Friendbot is busy. Wait a moment and try again.');
    await sleep(3000 * i);
  }
}

async function exists(address: string): Promise<boolean> {
  try {
    await server.getAccount(address);
    return true;
  } catch {
    return false;
  }
}
