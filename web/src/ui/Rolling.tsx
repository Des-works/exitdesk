// An amount whose digits roll. Screen readers get one stable value.
import { motion } from 'motion/react';
import { isStill } from '../motion.ts';

const DIGITS = [...'0123456789'];

function Digits({ text }: { text: string }) {
  const still = isStill();
  return [...text].map((c, i) =>
    /\d/.test(c) ? (
      <motion.span
        className="col"
        key={text.length - i}
        initial={{ y: '0%' }}
        animate={{ y: `${-Number(c) * 10}%` }}
        transition={still ? { duration: 0 } : { type: 'spring', stiffness: 120, damping: 18, delay: i * 0.04 }}
      >
        {DIGITS.map((d) => <span key={d}>{d}</span>)}
      </motion.span>
    ) : (
      <span key={text.length - i}>{c}</span>
    ));
}

/** `value` is exact, seven decimals: two are large, the rest small. */
export function Rolling({ value, unit }: { value: string; unit: string }) {
  const cut = value.indexOf('.') + 3;
  return (
    <div className="amount">
      <span className="sr" aria-live="polite">{value} {unit}</span>
      <span className="roll" aria-hidden="true"><Digits text={value.slice(0, cut)} /></span>
      <span className="side" aria-hidden="true">
        {/[1-9]/.test(value.slice(cut)) && <span className="rest">{value.slice(cut)}</span>}
        <span className="unit">{unit}</span>
      </span>
    </div>
  );
}
