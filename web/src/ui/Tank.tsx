// The desk's holdings: blue is dollars, frosted white is shares at the oracle
// price. Repainted while on screen, and only on change when motion is off.
import { animate } from 'motion';
import { useEffect, useRef } from 'react';
import { short, toNumber } from '../format.ts';
import { LIQUID, isStill, whileSeen } from '../motion.ts';
import { Lens } from './Glass.tsx';

/** Dollars of value the tank holds. The desk's deposit cap is 50. */
const CAPACITY = 60;

export function Tank({ cash, held, price }: { cash: bigint; held: bigint; price: bigint }) {
  const svg = useRef<SVGSVGElement>(null);
  const dollars = useRef<HTMLDivElement>(null);
  const frost = useRef<HTMLDivElement>(null);
  const level = useRef({ cash: 0, shares: 0 });
  const paint = useRef(() => {});
  /** Ends a level change that is running, at its target. */
  const finish = useRef(() => {});
  const looping = useRef(false);
  /** False once the tank is known to be off screen, hidden or still. */
  const moves = useRef(true);
  const shareValue = (held * price) / 100_000_000n;

  useEffect(() => {
    const el = svg.current!;
    const [shareLine, fill, cashLine] = el.querySelectorAll('path');
    let width = 0;
    let height = 0;
    let frame = 0;
    let shown = false;
    let label = [0, 0];
    const surface = (y: number, phase: number, amp: number) =>
      Array.from({ length: 25 }, (_, i) => `${((width * i) / 24).toFixed(1)} ${(y + Math.sin((i / 24) * 7 + phase) * amp).toFixed(1)}`);
    paint.current = () => {
      if (!width) return;
      const { cash, shares } = level.current;
      const t = isStill() ? 0.6 : performance.now() / 1100;
      const yc = height - (cash / CAPACITY) * height;
      const c = surface(yc, t, cash > 0.2 ? 4 : 0);
      const s = shares > 0.2 ? surface(yc - (shares / CAPACITY) * height, -t * 1.3, 5) : undefined;
      fill.setAttribute('d', cash > 0.01 ? `M${c.join('L')}V${height}H0Z` : '');
      cashLine.setAttribute('d', cash > 0.01 ? `M${c.join('L')}` : '');
      shareLine.setAttribute('d', s ? `M${s.join('L')}` : '');
      if (!!s !== shown) frost.current!.style.display = (shown = !!s) ? 'block' : 'none';
      // The bright water line behind the dollar label would swallow it.
      dollars.current!.classList.toggle('backed', cash > 0.01 && yc > label[0] + 4 && yc < label[1] - 4);
      if (s) frost.current!.style.clipPath = `path('M${s.join('L')}L${[...c].reverse().join('L')}Z')`;
    };
    const loop = () => {
      paint.current();
      frame = requestAnimationFrame(loop);
    };
    const resize = new ResizeObserver(() => {
      width = el.clientWidth;
      height = el.clientHeight;
      const d = dollars.current!;
      label = [d.offsetTop, d.offsetTop + d.offsetHeight];
      paint.current();
    });
    resize.observe(el);
    // The surface only ripples while the tank is on screen and motion is on.
    const off = whileSeen(el, (moving) => {
      cancelAnimationFrame(frame);
      looping.current = moving;
      moves.current = moving;
      if (moving) frame = requestAnimationFrame(loop);
      else {
        finish.current();
        paint.current();
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      off();
    };
  }, []);

  useEffect(() => {
    const from = { ...level.current };
    const to = { cash: toNumber(cash), shares: toNumber(shareValue) };
    // Nobody to see it move: settle in one paint.
    if (isStill() || !moves.current) {
      level.current = to;
      paint.current();
      return;
    }
    const controls = animate(0, 1, {
      ...LIQUID,
      onUpdate: (k) => {
        level.current = { cash: from.cash + (to.cash - from.cash) * k, shares: from.shares + (to.shares - from.shares) * k };
        if (!looping.current) paint.current(); // the ripple loop paints otherwise
      },
    });
    finish.current = () => {
      controls.stop();
      level.current = to;
    };
    return () => {
      finish.current = () => {};
      controls.stop();
    };
  }, [cash, shareValue]);

  return (
    <div className="tank" role="img" aria-label={`Desk holds ${short(cash)} TUSD and ${short(held)} DTF`}>
      <Lens className="glass pane" shape="64,56,0" frost={1} tone="saturate(150%)" />
      <div className="frost" ref={frost} aria-hidden="true" />
      <svg className="liquid" ref={svg} aria-hidden="true">
        <defs>
          <linearGradient id="usd" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: 'color-mix(in srgb,var(--blue) 92%,var(--navy))' }} />
            <stop offset="1" style={{ stopColor: 'color-mix(in srgb,var(--blue) 55%,var(--navy))' }} />
          </linearGradient>
        </defs>
        <path fill="none" stroke="#fff" strokeWidth="2" />
        <path fill="url(#usd)" />
        <path fill="none" stroke="#fff" strokeOpacity=".85" strokeWidth="1" />
      </svg>
      <div className="rim" aria-hidden="true" />
      <ul className="scale" aria-hidden="true">
        {[0, 10, 20, 30, 40, 50].map((v) => <li key={v} style={{ bottom: `${(v / CAPACITY) * 100}%` }}>{v}</li>)}
      </ul>
      <div className="read shares" aria-hidden="true"><b>{short(held)} DTF</b><span>Shares</span></div>
      <div className="read dollars" ref={dollars} aria-hidden="true"><b>{short(cash)} TUSD</b><span>Dollars</span></div>
    </div>
  );
}
