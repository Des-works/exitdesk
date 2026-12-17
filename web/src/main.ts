// The hero is plain HTML. This adds the flow, the glass and the motion, and
// loads the desk only when it is launched.
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { animate } from 'motion';
import { startFlow } from './glass/flow.ts';
import { refract } from './glass/refract.ts';
import { SPRING, isStill, onStillChange, togglePause } from './motion.ts';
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
onStillChange(() => (isStill() ? breathing?.pause() : breathing?.play()));

if (!isStill()) {
  animate(lens, { scale: [0.92, 1], filter: ['blur(22px)', 'blur(0px)'], opacity: [0, 1] }, { type: 'spring', duration: 0.9, bounce: 0.25 })
    .then(() => {
      lens.style.filter = 'none';
      breathing = animate(lens, { scale: [1, 1.028, 1], y: [0, -10, 0] }, { duration: 7, repeat: Infinity, ease: 'easeInOut' });
    });
  document.querySelectorAll('h1 .wd').forEach((w, i) => animate(w, { y: [34, 0], opacity: [0, 1] }, { ...SPRING, delay: 0.15 + i * 0.04 }));
  document.querySelectorAll('.sub, #launch, .under').forEach((el, i) => animate(el, { y: [18, 0], opacity: [0, 1] }, { ...SPRING, delay: 0.4 + i * 0.07 }));
}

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
    animate($('.copy'), { y: -30, opacity: 0 }, SPRING);
    animate(lens, { scale: 1.12, opacity: 0 }, SPRING);
    await new Promise((ok) => setTimeout(ok, 330));
  }
  breathing?.stop();
  hero.hidden = true;
  scrollTo(0, 0);
  flow.dim(1);
  app.mount($('#app'));
}

// Fetch the desk's code once the hero is up, so launching does not wait for it.
setTimeout(() => load().catch(() => {}), 1500);

launch.onclick = () => open(false);
// A desk launched in this tab is picked up again after a reload.
if (sessionStorage.getItem('exitdesk.sandbox.v1')) open(true);
