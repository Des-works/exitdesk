// One way to send: build, simulate, sign, store, send, confirm. A source
// account has one unconfirmed transaction at a time, and its signed envelope is
// stored before it leaves, so a reload or a lost answer never repeats a write.
import {
  Account, BASE_FEE, Keypair, Transaction, TransactionBuilder, rpc, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { PASSPHRASE, ledgerTime, retry, server, sleep } from './net.ts';
import { Refusal, decodeEvents, type Contracts, type Reason } from './errors.ts';
import { ACTION_STEPS, VISITOR_STEP, type Outcome, type Pending, type Store } from './store.ts';

const FEE = String(Number(BASE_FEE) * 100);
/** The largest fee a transaction can carry: the field is an unsigned 32 bit number of stroops. */
const MAX_FEE = 0xffff_ffff;
const TIMEOUT = 60; // seconds a signed transaction stays valid
const SKEW = 10; // the lower bound is set this far back, for an RPC node a ledger behind

export interface Sent {
  hash: string;
  value: unknown;
}

export interface Request {
  /** Names the intent, so a stored transaction can be recognised later. */
  step: string;
  source: Keypair;
  operations: xdr.Operation[];
  /** Signers besides the source. */
  signers?: Keypair[];
}

/** Bigints cannot be stored as JSON. */
const plain = (v: unknown): unknown =>
  typeof v === 'bigint' ? String(v) : Array.isArray(v) ? v.map(plain) : v;

export type Notice = (waiting: boolean) => void;

/** How a stored transaction ended. */
export type Settled = { step: string; sent?: Sent; expired?: boolean; refused?: Reason };

export function createSender(store: Store, known: () => Contracts, onWaiting: Notice = () => {}) {
  const queues = new Map<string, Promise<unknown>>();

  function queued<T>(address: string, run: () => Promise<T>): Promise<T> {
    const next = (queues.get(address) ?? Promise.resolve()).then(run, run);
    queues.set(address, next.catch(() => {}));
    return next;
  }

  /**
   * True only when the envelope can no longer land and did not. A lookup answers
   * with the ledger it has read up to, so both facts come from one answer.
   */
  async function hasExpired(
    address: string,
    p: Pending,
    envelope: Transaction,
    found: rpc.Api.GetMissingTransactionResponse,
  ): Promise<boolean> {
    if (!(Number(found.latestLedgerCloseTime) > p.maxTime)) return false;
    // The history kept by the RPC reaches back to the envelope's signed lower
    // bound, so it would have the transaction if any ledger had taken it.
    if (Number(found.oldestLedgerCloseTime) <= Number(envelope.timeBounds!.minTime)) return true;
    // It does not: only an unused sequence number proves nothing happened.
    const account = await server.getAccount(address);
    return BigInt(account.sequenceNumber()) < BigInt(envelope.sequence);
  }

  /** Follows a stored transaction to its end. Sending the same envelope again is harmless. */
  async function settle(address: string, p: Pending, fresh: boolean): Promise<Sent | 'expired'> {
    // The outcome and the end of the wait are stored in one write.
    const done = (outcome?: Omit<Outcome, 'step'>) => {
      delete store.data.pending[address];
      // A success is kept for the actions that have a receipt. A failure or an
      // expiry is kept for anything the visitor started.
      const failed = !!outcome && (!!outcome.refused || !!outcome.expired);
      if (outcome && (ACTION_STEPS.includes(p.step) || (failed && VISITOR_STEP.test(p.step)))) {
        store.data.outcome = { step: p.step, ...outcome };
      }
      store.save();
      onWaiting(false);
    };
    const envelope = TransactionBuilder.fromXDR(p.xdr, PASSPHRASE) as Transaction;
    const started = Date.now();
    // A new envelope is sent at once. A stored one is looked up first.
    let submit = fresh;
    let submitted = 0;
    for (;;) {
      try {
        if (submit) {
          submit = false;
          const answer = await server.sendTransaction(envelope);
          if (answer.status === 'TRY_AGAIN_LATER') submit = true;
          else if (answer.status === 'ERROR' && fresh && !submitted) {
            const reason: Reason = { origin: 'network', name: answer.errorResult?.result.type ?? 'rejected' };
            done({ refused: reason });
            throw new Refusal(reason, undefined, p.step);
          }
          submitted = Date.now();
        } else {
          const found = await server.getTransaction(p.hash);
          if (found.status === rpc.Api.GetTransactionStatus.SUCCESS) {
            const value = found.returnValue ? scValToNative(found.returnValue) : undefined;
            done({ hash: p.hash, value: plain(value) });
            return { hash: p.hash, value };
          }
          if (found.status === rpc.Api.GetTransactionStatus.FAILED) {
            const reason = decodeEvents(found.diagnosticEventsXdr ?? [], known())
              ?? { origin: 'network' as const, name: 'transaction failed' };
            done({ hash: p.hash, refused: reason });
            throw new Refusal(reason, p.hash);
          }
          // Not in a ledger yet. After a while send the same envelope again,
          // unless its time bound has passed.
          if (await hasExpired(address, p, envelope, found)) {
            done({ expired: true });
            return 'expired';
          }
          if (Date.now() - submitted > 12_000 && !(Number(found.latestLedgerCloseTime) > p.maxTime)) {
            submit = true;
          }
        }
      } catch (e) {
        if (e instanceof Refusal) throw e;
        // The network did not answer. Keep the envelope and ask again.
      }
      if (Date.now() - started > 8000) onWaiting(true);
      if (Date.now() - started > 150_000) {
        throw new Error('The network did not answer. Nothing was sent twice. Try again.');
      }
      await sleep(1000);
    }
  }

  /** Looks up anything left unconfirmed. Throws if it still cannot be settled. */
  async function reconcile(address: string): Promise<Settled | undefined> {
    const p = store.data.pending[address];
    if (!p) return undefined;
    onWaiting(true);
    try {
      const sent = await settle(address, p, false);
      return sent === 'expired' ? { step: p.step, expired: true } : { step: p.step, sent };
    } catch (e) {
      if (e instanceof Refusal) return { step: p.step, refused: e.reason }; // nothing changed
      throw e;
    }
  }

  function send(request: Request): Promise<Sent> {
    const address = request.source.publicKey();
    return queued(address, async () => {
      const earlier = await reconcile(address);
      if (earlier?.sent && earlier.step === request.step) return earlier.sent;

      const account = await retry(() => server.getAccount(address));
      // Both time bounds come from the ledger clock, not the browser's.
      const now = await ledgerTime();
      const builder = new TransactionBuilder(new Account(address, account.sequenceNumber()), {
        fee: FEE, // per operation: the builder multiplies it
        networkPassphrase: PASSPHRASE,
        timebounds: { minTime: now - SKEW, maxTime: now + TIMEOUT },
      });
      for (const op of request.operations) builder.addOperation(op);
      let tx = builder.build();

      if (request.operations.some((op) => op.body.type === 'invokeHostFunction')) {
        const sim = await retry(() => server.simulateTransaction(tx));
        if (rpc.Api.isSimulationError(sim)) throw simulationRefusal(sim, known());
        // Every call here is authorised by its source account. Anything else is
        // not signed.
        for (const entry of sim.result?.auth ?? []) {
          if (entry.credentials.type !== 'sorobanCredentialsSourceAccount') {
            throw new Error(`unexpected authorization for ${request.step}`);
          }
        }
        // Storage rent rises steeply when testnet is full. Past the fee limit
        // the call cannot be sent at any price, and trying again does not help yet.
        const fee = Number(sim.minResourceFee) + Number(tx.fee);
        if (fee > MAX_FEE) throw new Error(tooCostly(fee));
        tx = rpc.assembleTransaction(tx, sim).build();
      }

      tx.sign(request.source, ...(request.signers ?? []));
      const pending: Pending = {
        step: request.step,
        hash: tx.hash().reduce((s, b) => s + b.toString(16).padStart(2, '0'), ''),
        xdr: tx.toXDR(),
        maxTime: Number(tx.timeBounds!.maxTime),
      };
      store.data.pending[address] = pending;
      store.save();
      const sent = await settle(address, pending, true);
      if (sent === 'expired') throw new Error('The network did not take the transaction in time. Try again.');
      return sent;
    });
  }

  return { send, reconcile: (address: string) => queued(address, () => reconcile(address)) };
}

const xlm = (stroops: number) => Math.floor(stroops / 1e7).toLocaleString('en-US');

const tooCostly = (fee: number) =>
  `The network is overloaded. This step needs ${xlm(fee)} test XLM right now and one transaction can pay ${xlm(MAX_FEE)} at most. It was not sent.`;

export function simulationRefusal(sim: rpc.Api.SimulateTransactionErrorResponse, known: Contracts): Refusal {
  const reason = decodeEvents(sim.events ?? [], known)
    ?? { origin: 'network' as const, name: sim.error.split('\n')[0] };
  return new Refusal(reason);
}
