import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { contractUrl, txUrl } from '../chain/net.ts';
import { LEND, MARKET, SELL } from '../config.ts';
import { exact, price, short } from '../format.ts';
import { SPRING, isStill } from '../motion.ts';
import { pill } from '../press.ts';
import { drops } from './drops.ts';
import { Lens } from './Glass.tsx';
import { GUARDS, Guards } from './Guards.tsx';
import { External } from './Link.tsx';
import { Rolling } from './Rolling.tsx';
import { Tank } from './Tank.tsx';
import { guardOf, type useDesk } from './useDesk.ts';

const ROLES = ['Seller', 'Lender', 'Oracle', 'Issuer'] as const;
const SELLER = 0;
const LENDER = 1;

const enter = (delay: number) => ({
  initial: isStill() ? { opacity: 0 } : { opacity: 0, y: 40, scale: 0.94 },
  animate: { opacity: 1, y: 0, scale: 1 },
  transition: { ...SPRING, delay },
});

export function Console({ desk }: { desk: ReturnType<typeof useDesk> }) {
  const { snapshot, quote, busy, waiting, receipt, refused, check, error, ids, steps } = desk;
  const lent = !!snapshot && snapshot.lpCredit > 0n;
  // A new desk starts by lending; one that has been lent to starts by selling.
  const [role, setRole] = useState(lent ? SELLER : LENDER);
  const button = useRef<HTMLButtonElement>(null);
  const tank = useRef<HTMLDivElement>(null);
  const amount = useRef<HTMLDivElement>(null);
  useEffect(() => pill(button.current!), []);

  if (!snapshot || !ids) return null;

  const pick = (r: number) => {
    setRole(r);
    desk.clearRefusal();
  };

  // The lender's part: their share of the cash and of the shares at the oracle price.
  const part = snapshot.lpSupply > 0n
    ? ((snapshot.cash + (snapshot.held * MARKET.price) / 100_000_000n) * snapshot.lpCredit) / snapshot.lpSupply
    : 0n;

  const selling = role === SELLER;
  // A quote skips the caps, so say when the desk could not pay it.
  const quoted = !quote ? 'No quote yet'
    : quote.net > snapshot.cash ? 'Quoted, but the desk is short'
    : receipt?.kind === 'sell' ? 'Next sale gets' : 'You get';
  const label = selling ? quoted : lent ? 'Your part' : 'You lend';
  const value = selling ? quote?.net : lent ? part : LEND;
  const action = selling ? `Sell ${SELL / 10_000_000n} DTF` : lent ? 'Take it back' : `Lend ${LEND / 10_000_000n} TUSD`;
  const doing = busy === 'sell' ? 'Selling' : busy === 'deposit' ? 'Lending' : 'Taking it back';

  async function press() {
    if (busy) return;
    const kind = selling ? 'sell' : lent ? 'withdraw' : 'deposit';
    if (!(await desk.act(kind))) return;
    if (kind === 'sell') {
      drops('share', button.current!, tank.current!);
      drops('usd', tank.current!, amount.current!);
    } else if (kind === 'deposit') {
      drops('usd', button.current!, tank.current!);
      // Step 2 is next: move to the seller once the dollars have landed.
      setTimeout(() => setRole(SELLER), isStill() ? 0 : 1400);
    }
  }

  const why = refused && guardOf(refused.reason);
  const guardName = why && GUARDS.find(([id]) => id === why[0])?.[1];
  const current = selling ? 2 : 1;

  return (
    <div className="desk">
      <motion.nav className="steps" aria-label="Steps" {...enter(0)}>
        {['Lend', 'Sell', 'Break it'].map((name, i) => (
          <button
            key={name}
            type="button"
            disabled={i === 2}
            aria-current={current === i + 1 ? 'step' : undefined}
            onClick={() => pick(i === 0 ? LENDER : SELLER)}
          >
            <b>{i + 1}</b> {name}
          </button>
        ))}
      </motion.nav>

      <motion.div className="seg" role="group" aria-label="Play as" {...enter(0.05)}>
        <div className="glass" aria-hidden="true" />
        <motion.span className="thumb" initial={false} animate={{ x: `${role * 100}%` }} transition={isStill() ? { duration: 0 } : { type: 'spring', stiffness: 320, damping: 26 }}>
          <Lens className="thumb-lens" shape="18,13,.1" frost={0} tone="saturate(115%)" />
        </motion.span>
        <div className="row">
          {ROLES.map((name, i) => (
            <button key={name} type="button" disabled={i > LENDER} aria-pressed={role === i} onClick={() => pick(i)}>{name}</button>
          ))}
        </div>
      </motion.div>

      <div className="stage">
        <motion.div ref={tank} {...enter(0.1)}>
          <Tank cash={snapshot.cash} held={snapshot.held} />
        </motion.div>

        <motion.div className="sale" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} transition={{ ...SPRING, delay: 0.15 }}>
          <p className="saleTop">{label}</p>
          <div ref={amount}>
            {value === undefined
              ? <div className="amount empty">{lent ? 'No price' : 'Lend first'}</div>
              : <Rolling value={exact(value)} unit="TUSD" />}
          </div>
          <button ref={button} type="button" className="cta act" aria-disabled={!!busy} aria-busy={!!busy} onClick={press}>
            <span>{busy ? (waiting ? 'Waiting for confirmation' : doing) : action}</span>
          </button>

          <div className="note" role="status">
            {error && <p className="refusal">{error}</p>}
            {refused && (
              <p className="refusal">
                Refused{guardName ? ` by ${guardName}` : `: ${refused.reason.name}`}. {refused.hash
                  ? <External href={txUrl(refused.hash)}>View transaction</External>
                  : 'Nothing was sent.'}
              </p>
            )}
            {!refused && !error && receipt && (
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

          <details>
            <summary>Details</summary>
            <dl>
              {quote && <>
                <dt>Oracle price</dt><dd>{price(quote.nav)}</dd>
                <dt>Pool price</dt><dd>{price(quote.spot)}</dd>
                <dt>Fee</dt><dd>{(quote.fee_bps / 100).toFixed(2)}%</dd>
              </>}
              <dt>{selling ? 'Seller' : 'Lender'} TUSD</dt><dd>{exact(selling ? snapshot.sellerDollars : snapshot.lpDollars)}</dd>
              <dt>{selling ? 'Seller' : 'Lender'} DTF</dt><dd>{exact(selling ? snapshot.sellerShares : snapshot.lpShares)}</dd>
            </dl>
            <p className="small">
              {selling
                ? 'The fee rises with fund share exposure. DTF and TUSD are test tokens.'
                : 'Taking it back pays your share of the cash and fund shares, subject to token restrictions.'}
            </p>
            <p className="links">
              <External href={contractUrl(ids.desk)}>Desk contract</External>
              <span>Setup</span>
              {steps.flatMap((s) => s.hashes).map((h, i) => (
                <External key={h} href={txUrl(h)} label={`Setup transaction ${i + 1}`}>{i + 1}</External>
              ))}
            </p>
            <button type="button" className="quiet" onClick={desk.startOver}>Start over</button>
          </details>
        </motion.div>
      </div>

      <motion.div {...enter(0.2)}>
        <Guards check={check} why={why?.[1]} />
      </motion.div>
    </div>
  );
}
