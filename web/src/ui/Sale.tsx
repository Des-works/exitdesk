// The seller's and the lender's side: one number and one button.
import { useEffect, useRef } from 'react';
import { LEND, SELL } from '../config.ts';
import { exact } from '../format.ts';
import { isStill } from '../motion.ts';
import { pill } from '../press.ts';
import { drops } from './drops.ts';
import { Note } from './Note.tsx';
import { Rolling } from './Rolling.tsx';
import type { DeskState } from './useDesk.ts';

export function Sale({ desk, selling, tank, onLent }: {
  desk: DeskState;
  selling: boolean;
  tank: React.RefObject<HTMLDivElement | null>;
  onLent: () => void;
}) {
  const { snapshot, quote, quoteRefused, busy, waiting, receipt, unresolved } = desk;
  const s = snapshot!;
  const lent = s.lpCredit > 0n;
  const button = useRef<HTMLButtonElement>(null);
  const amount = useRef<HTMLDivElement>(null);
  useEffect(() => pill(button.current!), []);

  // The lender's part: their share of the cash, and of the shares at the oracle price now.
  const part = s.lpSupply > 0n ? ((s.cash + (s.held * s.price) / 100_000_000n) * s.lpCredit) / s.lpSupply : 0n;

  // A quote skips the caps, so say when the desk could not pay it.
  const label = !selling ? (lent ? 'Your part, estimated' : 'You lend')
    : !quote ? 'No estimate'
    : quote.net > s.cash ? 'Estimated, but the desk is short'
    : receipt?.kind === 'sell' ? 'Next estimated payout' : 'Estimated payout';
  const value = selling ? quote?.net : lent ? part : LEND;
  const action = selling ? `Sell ${SELL / 10_000_000n} DTF` : lent ? 'Take it back' : `Lend ${LEND / 10_000_000n} TUSD`;
  const doing = busy === 'sell' ? 'Selling' : busy === 'deposit' ? 'Lending' : busy === 'withdraw' ? 'Taking it back' : action;
  // Nothing is sold without an estimate on screen.
  const blocked = !!busy || !!unresolved || (selling && !quote);

  async function press() {
    if (blocked) return;
    const kind = selling ? 'sell' : lent ? 'withdraw' : 'deposit';
    const from = button.current!;
    if (!(await desk.act(kind))) return;
    if (kind === 'sell') {
      drops('share', from, tank.current!);
      drops('usd', tank.current!, amount.current!);
    } else if (kind === 'deposit') {
      drops('usd', from, tank.current!);
      // Step 2 is next: move to the seller once the dollars have landed.
      setTimeout(onLent, isStill() ? 0 : 1400);
    }
  }

  return (
    <>
      <p className="saleTop">{label}</p>
      <div ref={amount}>
        {value === undefined
          ? <div className="amount empty">{quoteRefused?.name ?? 'Reading'}</div>
          : <Rolling value={exact(value)} unit="TUSD" />}
      </div>
      <button ref={button} type="button" className="cta act" aria-disabled={blocked} aria-busy={!!busy} onClick={press}>
        <span>{busy ? (waiting ? 'Waiting for confirmation' : doing) : action}</span>
      </button>
      <Note desk={desk} receipts={['sell', 'deposit', 'withdraw']} />
    </>
  );
}
