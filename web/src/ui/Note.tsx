// What the last action did: its receipt, its refusal, or that it is not known yet.
import { txUrl } from '../chain/net.ts';
import { LEND, SELL } from '../config.ts';
import { exact, short } from '../format.ts';
import { External } from './Link.tsx';
import type { DeskState, Receipt } from './useDesk.ts';

/** `receipts`: which receipts this view shows. Refusals and errors always show. */
export function Note({ desk, receipts = [] }: { desk: DeskState; receipts?: Receipt['kind'][] }) {
  const { error, refused, receipt, unresolved, expired, busy } = desk;
  return (
    <div className="note" role="status">
      {error && <p className="refusal">{error}</p>}
      {unresolved && !busy && (
        <p className="waiting">
          {unresolved === 'pending' ? 'Waiting for confirmation.' : 'The last step did not finish.'}
          <button type="button" className="quiet glass" onClick={desk.confirm}>Check again</button>
        </p>
      )}
      {!unresolved && refused && (
        <p className="refusal">
          Refused: {refused.reason.name}. {refused.hash
            ? <External href={txUrl(refused.hash)}>View transaction</External>
            : 'Nothing was sent.'}
        </p>
      )}
      {!unresolved && expired && <p className="refusal">That transaction expired before it landed. It changed nothing.</p>}
      {!unresolved && !expired && !refused && !error && receipt && receipts.includes(receipt.kind) && (
        <p className="receipt">
          <span>
            {receipt.kind === 'sell' && `Sold ${SELL / 10_000_000n} DTF for ${exact(BigInt(receipt.net))} TUSD`}
            {receipt.kind === 'deposit' && `Lent ${LEND / 10_000_000n} TUSD`}
            {receipt.kind === 'withdraw' && `Got ${short(BigInt(receipt.dollars))} TUSD and ${short(BigInt(receipt.shares))} DTF`}
          </span>
          <External href={txUrl(receipt.hash)}>View transaction</External>
        </p>
      )}
    </div>
  );
}
