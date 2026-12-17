// Read only reference data from mainnet: what the oracle and the pool that the
// desk would read there hold now. Simulations only; nothing is signed or sent.
// It is not a bid: no desk is deployed on mainnet.
import {
  Account, BASE_FEE, Keypair, Networks, Operation, TransactionBuilder, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { MAINNET } from '../config.ts';
import { addr } from './sandbox.ts';

export interface Reference {
  /** USD, eight decimals. */
  price: bigint;
  /** When the oracle last wrote it, in seconds. */
  timestamp: number;
  /** Pool reserves, seven decimals. */
  usdy: bigint;
  usdc: bigint;
}

async function readFrom(url: string): Promise<Reference> {
  const server = new rpc.Server(url, { timeout: 8000 });
  // A throwaway address: a simulation needs a source, not an account.
  const source = Keypair.random().publicKey();
  async function read<T>(contract: string, fn: string, ...args: xdr.ScVal[]): Promise<T> {
    const tx = new TransactionBuilder(new Account(source, '0'), { fee: BASE_FEE, networkPassphrase: Networks.PUBLIC })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(30)
      .build();
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationSuccess(sim)) throw new Error(`${fn} did not answer`);
    return scValToNative(sim.result!.retval) as T;
  }
  const asset = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Stellar'), addr(MAINNET.usdy)]);
  const [reading, tokens, reserves] = await Promise.all([
    read<{ price: bigint; timestamp: bigint }>(MAINNET.oracle, 'lastprice', asset),
    read<string[]>(MAINNET.pool, 'get_tokens'),
    read<bigint[]>(MAINNET.pool, 'get_reserves'),
  ]);
  const i = tokens.indexOf(MAINNET.usdy);
  if (i < 0 || tokens[1 - i] !== MAINNET.usdc) throw new Error('unexpected pool tokens');
  return { price: reading.price, timestamp: Number(reading.timestamp), usdy: reserves[i], usdc: reserves[1 - i] };
}

/** The first RPC that answers, or nothing. */
export async function mainnetReference(urls: readonly string[] = MAINNET.rpcs): Promise<Reference | undefined> {
  for (const url of urls) {
    try {
      return await readFrom(url);
    } catch {
      /* try the next one */
    }
  }
  return undefined;
}
