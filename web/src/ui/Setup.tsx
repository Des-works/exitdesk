// The setup sequence: each step lights up with its transaction.
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { txUrl } from '../chain/net.ts';
import { External } from './Link.tsx';
import { Recorded } from './Recorded.tsx';
import type { useDesk } from './useDesk.ts';

export function Setup({ desk }: { desk: ReturnType<typeof useDesk> }) {
  const { steps, error, waiting, startedAt, builtSeconds } = desk;
  const done = steps.filter((s) => s.status === 'done').length;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (error || done === steps.length) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [error, done, steps.length]);
  // The launch button is gone: keep a keyboard or screen reader user in place.
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current!.focus({ preventScroll: true }), []);
  const seconds = startedAt ? Math.max(0, Math.round((now - startedAt) / 1000)) : 0;

  return (
    <section className="setup" aria-labelledby="setup-title">
      <h2 id="setup-title" ref={title} tabIndex={-1}>{done === steps.length ? 'Your desk is live' : 'Building your desk'}</h2>
      <p className="lede">Real transactions on Stellar testnet.</p>
      <div className="progress" role="progressbar" aria-label="Setup" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={done}>
        <motion.i initial={false} animate={{ scaleX: done / steps.length }} transition={{ type: 'spring', stiffness: 90, damping: 18 }} />
      </div>
      <ol>
        {/* After a failure the steps that never ran only push the answer down. */}
        {steps.map((step, i) => (error && step.status === 'todo') || (
          <motion.li
            key={step.label}
            className={`step glass ${step.status}`}
            aria-current={step.status === 'running' ? 'step' : undefined}
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0, scale: step.status === 'running' ? 1.025 : 1 }}
            transition={{ type: 'spring', stiffness: 260, damping: 28, delay: seconds ? 0 : i * 0.05 }}
          >
            <span className="dot" aria-hidden="true">
              {step.status === 'done' && <svg viewBox="0 0 14 14"><path d="M3 7.5l3 3 5-6" /></svg>}
            </span>
            <span className="name">{step.label}</span>
            <span className="sr">{step.status}</span>
            <span className="txs">
              {step.hashes.map((hash, n) => (
                <External key={hash} href={txUrl(hash)} label={`${step.label}, transaction ${n + 1}`}>
                  {hash.slice(0, 4)}
                </External>
              ))}
            </span>
          </motion.li>
        ))}
      </ol>
      <p className="status" role="status">
        {error ?? (waiting ? 'Waiting for confirmation' : done === steps.length ? builtSeconds && `Built in ${builtSeconds} seconds` : `${seconds} s. Usually one to two minutes.`)}
      </p>
      {error && <>
        <div className="retry">
          <button type="button" className="quiet glass" onClick={desk.start}>Try again</button>
          <button type="button" className="quiet" onClick={desk.startOver}>Start over</button>
        </div>
        <Recorded />
      </>}
    </section>
  );
}
