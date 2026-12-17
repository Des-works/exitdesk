// Who refused, and why. Desk and token error numbers overlap, so a code is only
// read together with the contract that raised it, taken from the diagnostics.
import { StrKey, scValToNative, type xdr } from '@stellar/stellar-sdk';

/** contracts/exit-desk, enum Error. */
export const DESK_ERRORS: Record<number, string> = {
  1: 'BadConfig', 2: 'Paused', 3: 'NotAllowed', 4: 'BadAmount', 5: 'Expired',
  6: 'ExitTooLarge', 7: 'Frozen', 8: 'BadPrice', 9: 'Stale', 10: 'BadPool',
  11: 'PoolDiverged', 12: 'PriceFell', 13: 'PriceJumped', 14: 'Slippage',
  15: 'InsufficientCash', 16: 'InventoryCap', 17: 'EpochCap', 18: 'AssetCap',
  19: 'PoolWipedOut',
};

/** Stellar Asset Contract, soroban-env-host 30, builtin_contracts/contract_error.rs. */
export const TOKEN_ERRORS: Record<number, string> = {
  6: 'AccountMissing', 8: 'NegativeAmount', 9: 'Allowance', 10: 'Balance',
  11: 'BalanceDeauthorized', 12: 'Overflow', 13: 'TrustlineMissing',
};

export type Origin = 'desk' | 'token' | 'network';

export interface Reason {
  origin: Origin;
  name: string;
  code?: number;
}

export interface Contracts {
  desk?: string;
  tokens: string[];
}

export function nameError(contractId: string | undefined, type: string, code: number | undefined, known: Contracts): Reason {
  if (type === 'sceContract' && code !== undefined) {
    if (contractId && contractId === known.desk) {
      return { origin: 'desk', name: DESK_ERRORS[code] ?? `Error ${code}`, code };
    }
    if (contractId && known.tokens.includes(contractId)) {
      return { origin: 'token', name: TOKEN_ERRORS[code] ?? `Error ${code}`, code };
    }
  }
  return { origin: 'network', name: `${type.replace(/^sce/, '')} error`, code };
}

/** The first error event is where it started; later ones pass it along. */
export function decodeEvents(events: xdr.DiagnosticEvent[], known: Contracts): Reason | undefined {
  for (const { event } of events) {
    const [first, second] = event.body.v0.topics;
    if (!first || !second || second.type !== 'scvError' || scValToNative(first) !== 'error') continue;
    const error = second.error;
    const id = event.contractId ? StrKey.encodeContract(event.contractId.toBytes()) : undefined;
    const code = error.type === 'sceContract' ? error.contractCode : undefined;
    return nameError(id, error.type, code, known);
  }
  return undefined;
}

/** A refusal by simulation (nothing was sent) or by a failed transaction. */
export class Refusal extends Error {
  reason: Reason;
  hash?: string;
  constructor(reason: Reason, hash?: string, detail?: string) {
    super(`Refused: ${reason.name}${detail ? ` (${detail})` : ''}`);
    this.name = 'Refusal';
    this.reason = reason;
    this.hash = hash;
  }
}
