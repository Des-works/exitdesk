// Motion is off when the system asks for less of it, or the visitor pauses it.
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let paused = false;
const listeners = new Set<() => void>();

export const isStill = () => paused || reduced.matches;

export function onStillChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function changed() {
  document.documentElement.classList.toggle('still', isStill());
  listeners.forEach((l) => l());
}

export function togglePause() {
  paused = !paused;
  changed();
  return paused;
}

reduced.addEventListener('change', changed);
changed();

/**
 * Tells `set` whether `el` should be moving: on screen, in a visible tab, and
 * motion not off. Ambient loops run only while it says so.
 */
export function whileSeen(el: Element, set: (moving: boolean) => void): () => void {
  let seen = false;
  const update = () => set(seen && !document.hidden && !isStill());
  const observer = new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting;
    update();
  });
  observer.observe(el);
  document.addEventListener('visibilitychange', update);
  const off = onStillChange(update);
  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', update);
    off();
  };
}

export const SPRING = { type: 'spring', stiffness: 260, damping: 28 } as const;
export const LIQUID = { type: 'spring', stiffness: 55, damping: 12 } as const;
