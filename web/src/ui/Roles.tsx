// The oracle and the issuer: each button is one real change on the desk.
import { useEffect, useState } from 'react';
import { CLAWBACK, type Action } from '../chain/roles.ts';
import { Note } from './Note.tsx';
import { Rolling } from './Rolling.tsx';
import type { DeskState } from './useDesk.ts';

function Act({ desk, action, label, off }: { desk: DeskState; action: Action; label: string; off?: boolean }) {
  return (
    <button
      type="button"
      className="tile glass"
      disabled={off || !!desk.unresolved || (!!desk.busy && desk.busy !== action)}
      aria-busy={desk.busy === action}
      onClick={() => !desk.busy && desk.role(action)}
    >
      {label}
    </button>
  );
}

export function Oracle({ desk }: { desk: DeskState }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = desk.snapshot!;
  const left = desk.expiresIn();
  return (
    <>
      <p className="saleTop">Oracle price</p>
      <Rolling value={(Number(s.price) / 1e8).toFixed(7)} unit="USD" />
      <div className="tiles two">
        <Act desk={desk} action="raise" label="Raise price 0.2%" />
        <Act desk={desk} action="lower" label="Lower price 0.1%" />
        <Act desk={desk} action="push" label="Push pool 2% lower" />
        <Act desk={desk} action="restore" label="Restore" />
        <Act desk={desk} action={desk.feedOn ? 'feedOff' : 'feedOn'} label={desk.feedOn ? 'Stop the price feed' : 'Start the price feed'} />
      </div>
      <p className="expiry">{left > 0 ? `Price expires in ${left} s` : 'Price expired'}</p>
      <Note desk={desk} />
    </>
  );
}

export function Issuer({ desk }: { desk: DeskState }) {
  const s = desk.snapshot!;
  return (
    <>
      <p className="saleTop">Desk status</p>
      <div className="amount empty status-word">{!s.authorized ? 'Frozen' : s.paused ? 'Paused' : 'Open'}</div>
      <div className="tiles two">
        <Act desk={desk} action={s.authorized ? 'freeze' : 'unfreeze'} label={s.authorized ? 'Freeze the desk' : 'Unfreeze'} />
        <Act desk={desk} action="claw" label="Claw back 5 DTF" off={s.deskShares < CLAWBACK} />
        <Act desk={desk} action={s.paused ? 'resume' : 'pause'} label={s.paused ? 'Resume' : 'Pause the desk'} />
      </div>
      <Note desk={desk} />
    </>
  );
}
