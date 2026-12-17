// The hero is plain HTML. This adds the flow, the glass and the motion, and
// loads the desk only when it is launched.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { animate } from 'motion';
import { startFlow } from './glass/flow.ts';
import { refract } from './glass/refract.ts';
import { SPRING, isStill, onStillChange, togglePause, whileSeen } from './motion.ts';
import { pill } from './press.ts';

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector(s) as unknown as T;
const flow = startFlow($<HTMLCanvasElement>('#flow'));
const hero = $('#hero');
const lens = $('.lens');
const launch = $<HTMLButtonElement>('#launch');

refract(lens);
pill(launch);

const pause = $<HTMLButtonElement>('#motion');
pause.onclick = () => {
  const paused = togglePause();
  pause.setAttribute('aria-pressed', String(paused));
  pause.setAttribute('aria-label', paused ? 'Play motion' : 'Pause motion');
};

let breathing: ReturnType<typeof animate> | undefined;
let breathe = false;
// The lens breathes only while it is on screen and motion is on.
whileSeen(lens, (moving) => {
  breathe = moving;
  if (moving) breathing?.play();
  else breathing?.pause();
});

if (!isStill()) {
  const sub = $('.sub');
  const intro = [
    animate(lens, { scale: [0.92, 1], filter: ['blur(22px)', 'blur(0px)'], opacity: [0, 1] }, { type: 'spring', duration: 0.9, bounce: 0.25 }),
    ...[...document.querySelectorAll('h1 .wd')].map((w, i) => animate(w, { y: [34, 0], opacity: [0, 1] }, { ...SPRING, delay: 0.15 + i * 0.04 })),
    // The sub line only rises: fading it in would hold back the largest paint.
    ...[...document.querySelectorAll('.sub, #launch, .under')].map((el, i) =>
      animate(el, el === sub ? { y: [18, 0] } : { y: [18, 0], opacity: [0, 1] }, { ...SPRING, delay: 0.4 + i * 0.07 })),
  ];
  // Motion turned off during the entrance: jump to where it ends.
  const off = onStillChange(() => isStill() && intro.forEach((a) => a.complete()));
  intro[0].then(() => {
    off();
    lens.style.filter = 'none';
    breathing = animate(lens, { scale: [1, 1.028, 1], y: [0, -10, 0] }, { duration: 7, repeat: Infinity, ease: 'easeInOut' });
    if (!breathe) breathing.pause();
  });
}

new IntersectionObserver(([entry]) => {
  if (!launched) flow.dim(entry.isIntersecting ? 1 : 0);
}, { rootMargin: '0px 0px -35% 0px' }).observe($('#how'));

// CSS loops stop with their section off screen.
for (const el of document.querySelectorAll('.copy, #how, #app')) {
  whileSeen(el, (moving) => el.classList.toggle('idle', !moving));
}

// Mainnet figures are fetched once, when the reader gets near them.
const near = new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) return;
  near.disconnect();
  import('./reference.ts').then((m) => m.showReference($('#mainnet'))).catch(() => {});
}, { rootMargin: '100px' });
near.observe($('#how'));

const load = () => import('./ui/mount.tsx');
let launched = false;

async function open(resume: boolean) {
  if (launched) return;
  launched = true;
  launch.setAttribute('aria-busy', 'true');
  let app: Awaited<ReturnType<typeof load>>;
  try {
    app = await load();
  } catch {
    launched = false;
    launch.removeAttribute('aria-busy');
    launch.querySelector('span')!.textContent = 'Could not load. Try again';
    return;
  }
  if (!resume && !isStill()) {
    const leaving = [
      animate($('.copy'), { y: -30, opacity: 0 }, SPRING),
      animate(lens, { scale: 1.12, opacity: 0 }, SPRING),
    ];
    // Motion paused during the transition: jump to where it ends.
    const off = onStillChange(() => isStill() && leaving.forEach((a) => a.complete()));
    await new Promise((ok) => setTimeout(ok, 330));
    off();
  }
  breathing?.stop();
  hero.hidden = true;
  scrollTo(0, 0);
  flow.dim(1);
  app.mount($('#app'));
}

// Fetch the desk's code at the first sign of a visitor, so launching does not
// wait for it and the first paint does not either.
const warm = ['pointermove', 'pointerdown', 'keydown', 'scroll'];
const preload = () => {
  warm.forEach((e) => removeEventListener(e, preload));
  load().catch(() => {});
};
warm.forEach((e) => addEventListener(e, preload, { passive: true }));

launch.onclick = () => open(false);
// A desk launched in this tab is picked up again after a reload.
if (sessionStorage.getItem('exitdesk.sandbox.v1')) open(true);
