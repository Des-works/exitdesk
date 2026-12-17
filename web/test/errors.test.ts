import { xdr } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { decodeEvents, nameError } from '../src/chain/errors.ts';
import captured from './fixtures/refusals.json' with { type: 'json' };

const { ids } = captured;
const known = { desk: ids.desk, tokens: [ids.dtf, ids.tusd] };
const events = (list: string[]) => list.map((e) => xdr.DiagnosticEvent.fromXdr(e, 'base64'));

describe('refusals from captured testnet simulations', () => {
  it('names a desk error', () => {
    expect(decodeEvents(events(captured.notAllowed), known))
      .toEqual({ origin: 'desk', name: 'NotAllowed', code: 3 });
  });

  it('names a token error by the contract that raised it', () => {
    expect(decodeEvents(events(captured.noTrustline), known))
      .toEqual({ origin: 'token', name: 'TrustlineMissing', code: 13 });
  });

  it('does not borrow a desk name for an unknown contract', () => {
    expect(decodeEvents(events(captured.notAllowed), { tokens: [] })?.origin).toBe('network');
  });
});

it('keeps desk and token numbers apart', () => {
  expect(nameError(ids.desk, 'sceContract', 13, known).name).toBe('PriceJumped');
  expect(nameError(ids.dtf, 'sceContract', 13, known).name).toBe('TrustlineMissing');
  expect(nameError(undefined, 'sceContext', undefined, known).name).toBe('Context error');
});
