import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { contractUrl, txUrl } from '../chain/net.ts';
import { exact, price } from '../format.ts';
import { SPRING, isStill } from '../motion.ts';
import { Break } from './Break.tsx';
import { Lens } from './Glass.tsx';
import { Guards } from './Guards.tsx';
import { External } from './Link.tsx';
import { Issuer, Oracle } from './Roles.tsx';
import { Sale } from './Sale.tsx';
import { Tank } from './Tank.tsx';
import type { DeskState } from './useDesk.ts';
import { useStill } from './useStill.ts';

const ROLES = ['Seller', 'Lender', 'Oracle', 'Issuer'] as const;
const SELLER = 0;
const LENDER = 1;
const ORACLE = 2;
const ISSUER = 3;
/** The third step is its own view, not a role. */
const BREAK = 4;

const enter = (delay: number) => ({
  initial: isStill() ? { opacity: 0 } : { opacity: 0, y: 40, scale: 0.94 },
  animate: { opacity: 1, y: 0, scale: 1 },
  transition: { ...SPRING, delay },
});

export function Console({ desk }: { desk: DeskState }) {
  const { snapshot, quote, check, ids, steps, busy, attack } = desk;
  const lent = !!snapshot && snapshot.lpCredit > 0n;
  // A new desk starts by lending; one that has been lent to starts by selling.
  const [view, setView] = useState(lent ? SELLER : LENDER);
  const tank = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const still = useStill();
  // An answer that arrives below the fold on a phone is brought into view.
  useEffect(() => {
    if (!attack) return;
    panel.current?.querySelector('.result')?.scrollIntoView({ block: 'nearest', behavior: isStill() ? 'auto' : 'smooth' });
  }, [attack]);

  // Setup is gone: move focus to the panel, one Tab before its button.
  useEffect(() => panel.current?.focus({ preventScroll: true }), []);

  if (!snapshot || !ids) return null;

  const pick = (v: number) => {
    if (busy) return;
    setView(v);
    desk.clear();
  };

  const role = view === BREAK ? undefined : view;
  const current = view === BREAK ? 3 : view === SELLER ? 2 : view === LENDER ? 1 : 0;

  return (
    <div className={`desk ${view === BREAK ? 'breaking' : ''}`}>
      <motion.nav className="steps" aria-label="Steps" {...enter(0)}>
        {['Lend', 'Sell', 'Break it'].map((name, i) => (
          <button
            key={name}
            type="button"
            disabled={!!busy || (i === 2 && !lent)}
            aria-current={current === i + 1 ? 'step' : undefined}
            onClick={() => pick([LENDER, SELLER, BREAK][i])}
          >
            <b>{i + 1}</b> {name}
          </button>
        ))}
      </motion.nav>

      <motion.div className="seg" role="group" aria-label="Play as" {...enter(0.05)}>
        <div className="glass" aria-hidden="true" />
        <motion.span
          className="thumb"
          initial={false}
          animate={{ x: `${(role ?? 0) * 100}%`, opacity: role === undefined ? 0 : 1 }}
          transition={still ? { duration: 0 } : { type: 'spring', stiffness: 320, damping: 26 }}
        >
          <Lens className="thumb-lens" shape="18,13,.1" frost={0} tone="saturate(115%)" />
        </motion.span>
        <div className="row">
          {ROLES.map((name, i) => (
            <button key={name} type="button" disabled={!!busy} aria-pressed={role === i} onClick={() => pick(i)}>{name}</button>
          ))}
        </div>
      </motion.div>

      <div className="stage">
        <motion.div ref={tank} className="tankBox" {...enter(0.1)}>
          <Tank cash={snapshot.cash} held={snapshot.held} price={snapshot.price} />
        </motion.div>

        <motion.div ref={panel} tabIndex={-1} className="sale" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} transition={{ ...SPRING, delay: 0.15 }}>
          {(view === SELLER || view === LENDER) && (
            <Sale key={view} desk={desk} selling={view === SELLER} tank={tank} onLent={() => setView(SELLER)} />
          )}
          {view === ORACLE && <Oracle desk={desk} />}
          {view === ISSUER && <Issuer desk={desk} />}
          {view === BREAK && <Break desk={desk} />}

          <details>
            <summary>Details</summary>
            <dl>
              {quote && <>
                <dt>Oracle price</dt><dd>{price(quote.nav)}</dd>
                <dt>Pool price</dt><dd>{price(quote.spot)}</dd>
                <dt>Fee</dt><dd>{(quote.fee_bps / 100).toFixed(2)}%</dd>
              </>}
              <dt>Seller TUSD</dt><dd>{exact(snapshot.sellerDollars)}</dd>
              <dt>Seller DTF</dt><dd>{exact(snapshot.sellerShares)}</dd>
              <dt>Lender TUSD</dt><dd>{exact(snapshot.lpDollars)}</dd>
              <dt>Lender DTF</dt><dd>{exact(snapshot.lpShares)}</dd>
            </dl>
            <p className="small">
              The fee rises with fund share exposure. Taking it back pays your share of the cash and fund shares,
              subject to token restrictions. DTF and TUSD are test tokens.
            </p>
            <p className="links">
              <External href={contractUrl(ids.desk)}>Desk contract</External>
              <External href={contractUrl(ids.market)}>Oracle and pool</External>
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
        <Guards check={check} />
      </motion.div>
    </div>
  );
}
