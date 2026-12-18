// The desk as the page sees it. Every value comes from the sandbox's contracts.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createAttacks, type AttackId, type Attacks, type Outcome as Attack } from '../chain/attacks.ts';
import { createDesk, type Desk, type Quote, type Snapshot } from '../chain/desk.ts';
import { Refusal, type Reason } from '../chain/errors.ts';
import { createRoles, type Action, type Roles } from '../chain/roles.ts';
import { SETUP_STEPS, createSandbox, type Sandbox, type StepUpdate } from '../chain/sandbox.ts';
import { openStore } from '../chain/store.ts';
import type { Settled } from '../chain/tx.ts';
import { DESK_CFG, LEND, SELL } from '../config.ts';
import { ALL, checksFor, type Check } from './checks.ts';

export interface Step {
  label: string;
  status: 'todo' | 'running' | 'done' | 'failed';
  hashes: string[];
}

export type Receipt =
  | { kind: 'sell'; hash: string; net: string }
  | { kind: 'deposit'; hash: string }
  | { kind: 'withdraw'; hash: string; dollars: string; shares: string };

export interface Refused {
  reason: Reason;
  hash?: string;
}

export type Kind = 'sell' | 'deposit' | 'withdraw';
export type Busy = Kind | Action | AttackId | 'confirm';

interface Chain {
  sandbox: Sandbox;
  desk: Desk;
  roles: Roles;
  attacks: Attacks;
}

/** How the last action ended, as stored with the sandbox. */
function lastOutcome(sandbox: Sandbox): { receipt?: Receipt; refused?: Refused; expired?: boolean } {
  const o = sandbox.store.data.outcome;
  if (!o) return {};
  if (o.expired) return { expired: true };
  if (o.refused) return { refused: { reason: o.refused, hash: o.hash } };
  const hash = o.hash!;
  if (o.step === 'exit') return { receipt: { kind: 'sell', hash, net: String(o.value) } };
  if (o.step === 'deposit') return { receipt: { kind: 'deposit', hash } };
  const [dollars, shares] = o.value as [string, string];
  return { receipt: { kind: 'withdraw', hash, dollars, shares } };
}

/** What is left over: a sent write with no known end, or a scenario not put back. */
function leftOver(sandbox: Sandbox): 'pending' | 'job' | undefined {
  const { pending, job } = sandbox.store.data;
  return Object.keys(pending).length ? 'pending' : job ? 'job' : undefined;
}

function jobDone(sandbox: Sandbox) {
  delete sandbox.store.data.job;
  sandbox.store.save();
}

/**
 * Runs something that changes the desk in more than one write. It stays recorded
 * until it ends or the contract refuses, so a lost answer or a reload is cleaned up.
 */
async function staged(sandbox: Sandbox, job: string, run: () => Promise<void>) {
  sandbox.store.data.job = job;
  sandbox.store.save();
  try {
    await run();
  } catch (e) {
    if (e instanceof Refusal) jobDone(sandbox);
    throw e;
  }
  jobDone(sandbox);
}

/** Puts back a desk that an interrupted scenario left part way. */
async function cleanUp({ sandbox, roles }: Chain) {
  if (leftOver(sandbox) !== 'job') return;
  await roles.healthy();
  jobDone(sandbox);
}

// Only fields that are safe to print: nothing that could carry a key or an envelope.
const note = (what: string, e: unknown) =>
  console.warn(what, e instanceof Error ? `${e.name}: ${e.message.slice(0, 160)}` : typeof e);

export function useDesk() {
  const [steps, setSteps] = useState<Step[]>(() => SETUP_STEPS.map((label) => ({ label, status: 'todo', hashes: [] })));
  const [ready, setReady] = useState(false);
  const [view, setView] = useState<{ snapshot: Snapshot; quote?: Quote; quoteRefused?: Reason; readAt: number }>();
  const [busy, setBusy] = useState<Busy>();
  const [progress, setProgress] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const [unresolved, setUnresolved] = useState<'pending' | 'job'>();
  const [expired, setExpired] = useState(false);
  const [receipt, setReceipt] = useState<Receipt>();
  const [refused, setRefused] = useState<Refused>();
  const [attack, setAttack] = useState<Attack>();
  const [tried, setTried] = useState<Partial<Record<AttackId, boolean>>>({});
  const [check, setCheck] = useState<Check>();
  const [error, setError] = useState<string>();
  const [startedAt, setStartedAt] = useState<number>();
  const [builtSeconds, setBuiltSeconds] = useState<string>();
  const [feedOn, setFeedOn] = useState(true);
  const ref = useRef<Chain | undefined>(undefined);
  const running = useRef(false);
  const beating = useRef<Promise<void> | undefined>(undefined);

  const refresh = useCallback(async () => {
    const { desk } = ref.current!;
    const [snapshot, q] = await Promise.all([desk.snapshot(), desk.tryQuote(SELL)]);
    setView({ snapshot, quote: q.quote, quoteRefused: q.refused, readAt: Date.now() });
    setFeedOn(desk.feedOn());
  }, []);

  const say = useCallback((e: unknown) => {
    note('desk request failed', e);
    setError(e instanceof Error && /^(Friendbot|The network)/.test(e.message)
      ? e.message
      : 'The network did not answer. Nothing was sent twice. Try again.');
  }, []);

  /** Shows what is stored about the last action. */
  const restore = useCallback(() => {
    const { sandbox } = ref.current!;
    const last = lastOutcome(sandbox);
    setReceipt(last.receipt);
    setRefused(last.refused);
    setExpired(!!last.expired);
    setUnresolved(leftOver(sandbox));
  }, []);

  const start = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setError(undefined);
    try {
      if (!ref.current) {
        const sandbox = createSandbox(openStore(sessionStorage), setWaiting);
        const desk = createDesk(sandbox);
        const roles = createRoles(sandbox, desk);
        ref.current = { sandbox, desk, roles, attacks: createAttacks(sandbox, desk, roles) };
      }
      const { sandbox, desk } = ref.current;
      // Kept with the sandbox, so the time shown includes any reload.
      sandbox.store.data.done.startedAt ??= String(Date.now());
      sandbox.store.save();
      setStartedAt(Number(sandbox.store.data.done.startedAt));
      // Timed once, by the run that lands the last setup step.
      const unfinished = !sandbox.store.data.done['allow-lp'];
      setBuiltSeconds(sandbox.store.data.done.builtSeconds);
      await sandbox.setup((u: StepUpdate) =>
        setSteps((all) => all.map((s, i) => (i === u.index ? { ...s, status: u.status, hashes: u.hashes } : s))));
      if (unfinished) {
        const { done } = sandbox.store.data;
        done.builtSeconds = String(Math.round((Date.now() - Number(done.startedAt)) / 1000));
        sandbox.store.save();
        setBuiltSeconds(done.builtSeconds);
      }
      // Finish what a reload may have interrupted, then read the desk.
      for (const key of Object.values(sandbox.keys)) {
        // One that cannot be settled now stays stored and is shown as waiting.
        await sandbox.sender.reconcile(key.publicKey()).catch((e) => note('still waiting', e));
      }
      await cleanUp(ref.current).catch((e) => note('still to clean up', e));
      setWaiting(false);
      await desk.freshPrice();
      await refresh();
      restore();
      setReady(true);
    } catch (e) {
      setSteps((all) => all.map((s) => (s.status === 'running' ? { ...s, status: 'failed' } : s)));
      say(e);
    } finally {
      running.current = false;
    }
  }, [refresh, restore, say]);

  useEffect(() => {
    start();
  }, [start]);

  // Keep the stand in oracle publishing while someone is here and nothing else runs.
  useEffect(() => {
    if (!ready) return;
    let seen = Date.now();
    const touch = () => (seen = Date.now());
    const beat = () => {
      if (beating.current || running.current || document.hidden || Date.now() - seen > 15 * 60_000) return;
      const { desk, sandbox } = ref.current!;
      beating.current = (async () => {
        const before = sandbox.store.data.done.priceTs;
        await desk.freshPrice();
        if (before !== sandbox.store.data.done.priceTs) await refresh();
      })()
        .catch((e) => note('price refresh failed', e))
        .finally(() => (beating.current = undefined));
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

  const clear = useCallback(() => {
    setError(undefined);
    setRefused(undefined);
    setCheck(undefined);
    setAttack(undefined);
    setExpired(false);
  }, []);

  /** Holds the desk for one job: no other control and no heartbeat meanwhile. */
  const hold = useCallback(async (what: Busy, job: (chain: Chain) => Promise<void>) => {
    if (running.current) return false;
    running.current = true;
    setBusy(what);
    clear();
    try {
      await beating.current;
      const { sandbox } = ref.current!;
      // Nothing new is built while an earlier write is unsettled.
      if (what !== 'confirm') {
        if (leftOver(sandbox)) return false;
        if (sandbox.store.data.outcome?.expired) delete sandbox.store.data.outcome;
      }
      await job(ref.current!);
      return true;
    } catch (e) {
      if (e instanceof Refusal) {
        setRefused({ reason: e.reason, hash: e.hash });
        // A withdrawal reads no price, so its refusal proves nothing about the guards.
        const proof = what !== 'withdraw' && checksFor(e.reason);
        if (proof) setCheck({ id: Date.now(), ...proof });
      } else {
        say(e);
      }
      return false;
    } finally {
      await refresh().catch(say);
      // The receipt appears with the figures that follow from it, not before.
      setReceipt(lastOutcome(ref.current!.sandbox).receipt);
      setUnresolved(leftOver(ref.current!.sandbox));
      running.current = false;
      setBusy(undefined);
      setProgress(undefined);
      setWaiting(false);
    }
  }, [clear, refresh, say]);

  const act = useCallback((kind: Kind) => hold(kind, async ({ desk }) => {
    if (kind === 'sell') {
      // Only ever at the estimate on screen, as the minimum.
      if (!view?.quote) return;
      await desk.sell(SELL, view.quote.net);
    } else if (kind === 'deposit') {
      await desk.deposit(LEND);
    } else {
      await desk.withdraw();
    }
    // Withdraw reads no price, so no guard runs.
    if (kind !== 'withdraw') setCheck({ id: Date.now(), passed: ALL });
  }), [hold, view]);

  /** An oracle, issuer or admin button. */
  const role = useCallback((action: Action) => hold(action, async ({ sandbox, roles }) => {
    // Restore is two writes. The others are one.
    if (action === 'restore') await staged(sandbox, action, () => roles.run(action));
    else await roles.run(action);
  }), [hold]);

  const breakIt = useCallback((id: AttackId) => hold(id, async ({ sandbox, attacks }) => {
    await staged(sandbox, id, async () => {
      const out = await attacks.run(id, setProgress);
      setAttack(out);
      setTried((all) => ({ ...all, [id]: out.held }));
      const proof = out.reason && checksFor(out.reason, out.oldPrice);
      if (proof) setCheck({ id: Date.now(), ...proof });
    });
  }), [hold]);

  /** Looks up what was already sent, then puts a half staged desk back. */
  const confirm = useCallback(() => hold('confirm', async (chain) => {
    const { sandbox } = chain;
    const ended: Settled[] = [];
    for (const address of Object.keys(sandbox.store.data.pending)) {
      const result = await sandbox.sender.reconcile(address);
      if (result) ended.push(result);
    }
    await cleanUp(chain);
    restore();
    if (ended.some((r) => r.expired && !r.step.startsWith('heartbeat'))) setExpired(true);
  }), [hold, restore]);

  const startOver = useCallback(() => {
    openStore(sessionStorage).clear();
    location.reload();
  }, []);

  /** Seconds before the price is too old, counted on from the last read. */
  const expiresIn = () => (view
    ? Math.max(0, Number(DESK_CFG.max_age) - view.snapshot.priceAge - Math.floor((Date.now() - view.readAt) / 1000))
    : 0);

  return {
    steps, ready, busy, progress, waiting, unresolved, expired, receipt, refused, attack, tried, check, error, startedAt, builtSeconds, feedOn,
    snapshot: view?.snapshot, quote: view?.quote, quoteRefused: view?.quoteRefused,
    ids: ref.current?.sandbox.ids, expiresIn, start, act, role, breakIt, confirm, clear, startOver,
  };
}

export type DeskState = ReturnType<typeof useDesk>;
