// The desk as the page sees it. Every value comes from the sandbox's contracts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createDesk, type Desk, type Quote, type Snapshot } from '../chain/desk.ts';
import { Refusal, type Reason } from '../chain/errors.ts';
import { SETUP_STEPS, createSandbox, type Sandbox, type StepUpdate } from '../chain/sandbox.ts';
import { openStore } from '../chain/store.ts';
import { LEND, SELL } from '../config.ts';

export interface Step {
  label: string;
  status: 'todo' | 'running' | 'done' | 'failed';
  hashes: string[];
}

export type Receipt =
  | { kind: 'sell'; hash: string; net: string }
  | { kind: 'deposit'; hash: string }
  | { kind: 'withdraw'; hash: string; dollars: string; shares: string };

export type Guard = 'age' | 'order' | 'step' | 'pool' | 'limits';

/** One run through the guards: those that passed, then the one that refused. */
export interface Check {
  id: number;
  passed: Guard[];
  stop?: Guard;
}

export interface Refused {
  reason: Reason;
  hash?: string;
}

// The order in which the contract's exit and deposit reach each guard.
const CHECKS: Guard[] = ['age', 'pool', 'order', 'step', 'limits'];

const GUARD_OF: Record<string, [Guard, string]> = {
  Stale: ['age', 'Price too old'],
  PoolDiverged: ['pool', 'Pool drifted away'],
  PriceFell: ['step', 'Fell too far'],
  PriceJumped: ['step', 'Jumped too far'],
  InsufficientCash: ['limits', 'Not enough dollars'],
  InventoryCap: ['limits', 'Desk is full'],
  EpochCap: ['limits', 'Daily cap reached'],
  AssetCap: ['limits', 'Deposit cap reached'],
  ExitTooLarge: ['limits', 'Sale too large'],
};
export const guardOf = (r: Reason) => (r.origin === 'desk' ? GUARD_OF[r.name] : undefined);

const readReceipt = (s: Sandbox): Receipt | undefined => {
  try {
    return JSON.parse(s.store.data.done.receipt);
  } catch {
    return undefined;
  }
};

export function useDesk() {
  const [steps, setSteps] = useState<Step[]>(() => SETUP_STEPS.map((label) => ({ label, status: 'todo', hashes: [] })));
  const [ready, setReady] = useState(false);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [quote, setQuote] = useState<Quote>();
  const [busy, setBusy] = useState<'sell' | 'deposit' | 'withdraw'>();
  const [waiting, setWaiting] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [refused, setRefused] = useState<Refused>();
  const [check, setCheck] = useState<Check>();
  const [error, setError] = useState<string>();
  const [startedAt, setStartedAt] = useState<number>();
  const ref = useRef<{ sandbox: Sandbox; desk: Desk } | undefined>(undefined);
  const running = useRef(false);

  // Stored at once, shown once the desk has been read again.
  const remember = useCallback((r: Receipt) => {
    const { store } = ref.current!.sandbox;
    store.data.done.receipt = JSON.stringify(r);
    store.save();
  }, []);

  const refresh = useCallback(async () => {
    const { desk } = ref.current!;
    const next = await desk.snapshot();
    let q: Quote | undefined;
    try {
      q = await desk.quote(SELL);
    } catch (e) {
      if (!(e instanceof Refusal)) throw e;
    }
    setSnapshot(next);
    setQuote(q);
  }, []);

  const say = useCallback((e: unknown) => {
    console.error(e);
    setError(e instanceof Error && /^(Friendbot|The network)/.test(e.message)
      ? e.message
      : 'The network did not answer. Nothing was sent twice. Try again.');
  }, []);

  const start = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setError(undefined);
    try {
      if (!ref.current) {
        const sandbox = createSandbox(openStore(sessionStorage), setWaiting);
        ref.current = { sandbox, desk: createDesk(sandbox) };
      }
      const { sandbox, desk } = ref.current;
      // Kept with the sandbox, so the time shown includes any reload.
      sandbox.store.data.done.startedAt ??= String(Date.now());
      sandbox.store.save();
      setStartedAt(Number(sandbox.store.data.done.startedAt));
      setReceipt(readReceipt(sandbox));
      await sandbox.setup((u: StepUpdate) =>
        setSteps((all) => all.map((s, i) => (i === u.index ? { ...s, status: u.status, hashes: u.hashes } : s))));
      // Finish what a reload may have interrupted, then read the desk.
      for (const key of Object.values(sandbox.keys)) await sandbox.sender.reconcile(key.publicKey());
      await desk.freshPrice();
      await refresh();
      setReady(true);
    } catch (e) {
      setSteps((all) => all.map((s) => (s.status === 'running' ? { ...s, status: 'failed' } : s)));
      say(e);
    } finally {
      running.current = false;
    }
  }, [refresh, say]);

  useEffect(() => {
    start();
  }, [start]);

  // Keep the stand in oracle publishing while someone is here.
  useEffect(() => {
    if (!ready) return;
    let seen = Date.now();
    const touch = () => (seen = Date.now());
    const beat = async () => {
      if (document.hidden || Date.now() - seen > 15 * 60_000) return;
      const { desk, sandbox } = ref.current!;
      try {
        const before = sandbox.store.data.done.priceTs;
        await desk.freshPrice();
        if (before !== sandbox.store.data.done.priceTs) await refresh();
      } catch (e) {
        console.warn('price refresh failed', e);
      }
    };
    const events = ['pointerdown', 'keydown', 'pointermove'];
    events.forEach((e) => addEventListener(e, touch, { passive: true }));
    document.addEventListener('visibilitychange', beat);
    const timer = setInterval(beat, 8000);
    return () => {
      events.forEach((e) => removeEventListener(e, touch));
      document.removeEventListener('visibilitychange', beat);
      clearInterval(timer);
    };
  }, [ready, refresh]);

  const act = useCallback(async (kind: 'sell' | 'deposit' | 'withdraw') => {
    if (running.current) return false;
    running.current = true;
    setBusy(kind);
    setError(undefined);
    setRefused(undefined);
    setCheck(undefined);
    const { desk } = ref.current!;
    try {
      if (kind === 'sell') {
        await desk.freshPrice();
        // Never sell without a minimum: it is the quote on screen, or a new one.
        const { net } = quote ?? (await desk.quote(SELL));
        const sold = await desk.sell(SELL, net);
        remember({ kind, hash: sold.hash, net: String(sold.net) });
      } else if (kind === 'deposit') {
        const sent = await desk.deposit(LEND);
        remember({ kind, hash: sent.hash });
      } else {
        const out = await desk.withdraw();
        remember({ kind, hash: out.hash, dollars: String(out.dollars), shares: String(out.shares) });
      }
      // Withdraw reads no price, so no guard runs.
      if (kind !== 'withdraw') setCheck({ id: Date.now(), passed: CHECKS });
      await refresh().catch(say);
      setReceipt(readReceipt(ref.current!.sandbox));
      return true;
    } catch (e) {
      if (e instanceof Refusal) {
        const guard = guardOf(e.reason)?.[0];
        setRefused({ reason: e.reason, hash: e.hash });
        if (guard) setCheck({ id: Date.now(), passed: CHECKS.slice(0, CHECKS.indexOf(guard)), stop: guard });
      } else {
        say(e);
      }
      return false;
    } finally {
      running.current = false;
      setBusy(undefined);
      setWaiting(false);
    }
  }, [quote, refresh, remember, say]);

  const clearRefusal = useCallback(() => {
    setRefused(undefined);
    setCheck(undefined);
  }, []);

  const startOver = useCallback(() => {
    openStore(sessionStorage).clear();
    location.reload();
  }, []);

  return {
    steps, ready, snapshot, quote, busy, waiting, receipt, refused, check, error, startedAt,
    ids: ref.current?.sandbox.ids, start, act, clearRefusal, startOver,
  };
}
