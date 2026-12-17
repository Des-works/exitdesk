// Hover lift and spring squish on the two blue pills.
import { animate } from 'motion';
import { SPRING, isStill, onStillChange } from './motion.ts';

export function pill(button: HTMLElement) {
  const label = button.querySelector('span')!;
  const bouncy = { type: 'spring', stiffness: 420, damping: 17 } as const;
  const go = (keyframes: Record<string, number>) => {
    if (!isStill()) animate(button, keyframes, bouncy);
  };
  button.onpointerenter = () => {
    if (button.getAttribute('aria-disabled') === 'true' || isStill()) return;
    go({ y: -3, scale: 1.02 });
    animate(label, { scale: 1.06 }, SPRING);
  };
  button.onpointerleave = () => {
    go({ y: 0, scale: 1 });
    if (!isStill()) animate(label, { scale: 1 }, SPRING);
  };
  button.onpointerdown = () => go({ scaleX: 1.04, scaleY: 0.9 });
  button.onpointerup = () => go({ scaleX: 1, scaleY: 1 });
  // Settle at once if motion is turned off while lifted or squished.
  return onStillChange(() => {
    if (!isStill()) return;
    animate(button, { y: 0, scale: 1, scaleX: 1, scaleY: 1 }, { duration: 0 });
    animate(label, { scale: 1 }, { duration: 0 });
  });
}
