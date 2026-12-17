// Five guards. They only move when the contract has answered: the ones it is
// known to have got past flash green in turn, and the one that refused stays red.
import { useEffect, useState } from 'react';
import { isStill } from '../motion.ts';
import type { Check, Guard } from './checks.ts';

const GUARDS: [Guard, string, React.ReactNode][] = [
  ['age', 'Price age', <><circle cx="10" cy="10" r="7.5" /><path d="M10 6v4l3 2" /></>],
  ['order', 'Price order', <path d="M6 16V4M3 7l3-3 3 3M14 4v12M11 13l3 3 3-3" />],
  ['step', 'Price step', <path d="M3 16h4v-4h4V8h4V4h2" />],
  ['pool', 'Pool band', <path d="M3 5h14M3 15h14M4 11c3-4 6 3 12-2" />],
  ['limits', 'Limits', <path d="M3.5 14a7 7 0 1 1 13 0M10 12l3-4" />],
];

export function Guards({ check }: { check?: Check }) {
  const [lit, setLit] = useState<Guard[]>([]);
  const [stopped, setStopped] = useState<Guard>();

  useEffect(() => {
    setLit([]);
    setStopped(undefined);
    if (!check) return;
    const gap = isStill() ? 0 : 130;
    const timers = check.passed.map((g, i) => setTimeout(() => setLit((l) => [...l, g]), i * gap));
    const end = check.passed.length * gap;
    timers.push(setTimeout(() => setStopped(check.stop), end));
    timers.push(setTimeout(() => setLit([]), end + 900));
    return () => timers.forEach(clearTimeout);
  }, [check]);

  return (
    <ul className="guards" aria-label="Guards">
      {GUARDS.map(([id, label, icon]) => (
        <li key={id} className={`guard glass ${stopped === id ? 'stop' : lit.includes(id) ? 'pass' : ''}`}>
          <svg viewBox="0 0 20 20" aria-hidden="true">{icon}</svg>
          {label}
          {stopped === id && check?.why && <span className="why">{check.why}</span>}
          <span className="sr">{stopped === id ? 'refused' : lit.includes(id) ? 'passed' : ''}</span>
        </li>
      ))}
    </ul>
  );
}
