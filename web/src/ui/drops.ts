// Droplets that carry what moved in a sale: shares into the tank, dollars out.
import { animate } from 'motion';
import { isStill, onStillChange } from '../motion.ts';

const falling = new Set<() => void>();
onStillChange(() => {
  if (isStill()) falling.forEach((remove) => remove());
});

export function drops(kind: 'share' | 'usd', from: Element, to: Element, count = 9) {
  if (isStill()) return;
  const centre = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const a = centre(from);
  const b = centre(to);
  for (let i = 0; i < count; i++) {
    const s = 9 + ((i * 5) % 12);
    const el = document.createElement('i');
    el.className = `drop ${kind}`;
    el.style.width = el.style.height = `${s}px`;
    el.style.opacity = '0';
    document.body.append(el);
    const jx = ((i * 37) % 60) - 30;
    const mx = (a.x + b.x) / 2 + jx;
    const my = Math.min(a.y, b.y) - 90 - jx;
    const q = (p: number, c: number, r: number, k: number) => (1 - k) ** 2 * p + 2 * (1 - k) * k * c + k * k * r;
    const run = animate(0, 1, {
      type: 'spring', stiffness: 60, damping: 15, delay: i * 0.055,
      onUpdate: (k) => {
        el.style.transform = `translate(${q(a.x + jx / 2, mx, b.x + jx, k)}px,${q(a.y, my, b.y, k)}px) scale(${0.4 + 0.7 * Math.sin(Math.PI * Math.min(1, k))})`;
        el.style.opacity = String(Math.max(0, Math.min(1, 4 * Math.min(k, 1 - k))));
      },
    });
    const remove = () => {
      run.stop();
      el.remove();
      falling.delete(remove);
    };
    falling.add(remove);
    run.then(remove);
  }
}
