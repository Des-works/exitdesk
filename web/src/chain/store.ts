// Where a sandbox is kept, so that a reload resumes it. These are throwaway
// testnet keys made in this browser; they are never logged or sent anywhere.

import type { Reason } from './errors.ts';

/** A signed transaction, stored before it is sent. */
export interface Pending {
  step: string;
  hash: string;
  xdr: string;
  maxTime: number;
}

/** How the last user action ended, kept so that a reload shows it. */
export interface Outcome {
  step: string;
  hash?: string;
  /** What the call returned, bigints as strings. */
  value?: unknown;
  refused?: Reason;
  /** True when it can no longer land and did not. */
  expired?: boolean;
}

/** The steps a person starts from the page. */
export const ACTION_STEPS = ['deposit', 'exit', 'withdraw'];

/** Those, and the oracle, issuer and admin writes. Not setup or the price heartbeat. */
export const VISITOR_STEP = /^(deposit|exit|withdraw)$|^(oracle|pool|pause|authorize|claw|rebase|gift-dtf|gift-tusd)-\d+$/;

export interface Saved {
  secrets: Record<string, string>;
  salts: Record<string, string>;
  /** Setup and action steps that landed, with their transaction hash. */
  done: Record<string, string>;
  /** At most one unconfirmed transaction per source account. */
  pending: Record<string, Pending>;
  outcome?: Outcome;
  /** A staged scenario that has not been put back yet. */
  job?: string;
}

export interface Store {
  data: Saved;
  save(): void;
  clear(): void;
}

const KEY = 'exitdesk.sandbox.v1';
const empty = (): Saved => ({ secrets: {}, salts: {}, done: {}, pending: {} });

export function openStore(storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>): Store {
  let data = empty();
  try {
    const raw = storage?.getItem(KEY);
    if (raw) data = { ...empty(), ...JSON.parse(raw) };
  } catch {
    /* blocked or broken storage: start a fresh sandbox */
  }
  return {
    data,
    save() {
      storage?.setItem(KEY, JSON.stringify(this.data));
    },
    clear() {
      this.data = empty();
      storage?.removeItem(KEY);
    },
  };
}
