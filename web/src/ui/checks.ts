// Which guards an answer proves. The contract checks age and pool band first,
// then price order, price step and, for most limits, the amounts.
import type { Reason } from '../chain/errors.ts';

export type Guard = 'age' | 'order' | 'step' | 'pool' | 'limits';

/** One run through the guards: those that passed, then the one that refused. */
export interface Check {
  id: number;
  passed: Guard[];
  stop?: Guard;
  why?: string;
}

export const ALL: Guard[] = ['age', 'pool', 'order', 'step', 'limits'];
const PRICE: Guard[] = ['age', 'pool', 'order', 'step'];

const PROOF: Record<string, { passed: Guard[]; stop?: Guard; why?: string }> = {
  PoolDiverged: { passed: ['age'], stop: 'pool', why: 'Pool drifted away' },
  PriceFell: { passed: ['age', 'pool', 'order'], stop: 'step', why: 'Fell too far' },
  PriceJumped: { passed: ['age', 'pool', 'order'], stop: 'step', why: 'Jumped too far' },
  // Refused before the price is read, so nothing else was checked.
  ExitTooLarge: { passed: [], stop: 'limits', why: 'Sale too large' },
  Slippage: { passed: PRICE },
  InsufficientCash: { passed: PRICE, stop: 'limits', why: 'Not enough dollars' },
  InventoryCap: { passed: PRICE, stop: 'limits', why: 'Desk is full' },
  EpochCap: { passed: PRICE, stop: 'limits', why: 'Daily cap reached' },
  AssetCap: { passed: PRICE, stop: 'limits', why: 'Deposit cap reached' },
};

/** What a refusal shows. `Stale` names no guard unless the age was measured. */
export function checksFor(reason: Reason, oldPrice = false): Omit<Check, 'id'> | undefined {
  if (reason.origin !== 'desk') return undefined;
  if (reason.name === 'Stale') return oldPrice ? { passed: [], stop: 'age', why: 'Price too old' } : undefined;
  return PROOF[reason.name];
}
