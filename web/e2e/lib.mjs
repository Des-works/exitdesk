// Shared by the browser runs: logging, assertions, screenshots and two layout
// checks (touch targets and text contrast). Nothing is read from the page's
// storage except the names of unconfirmed steps; keys stay in the browser.
import { mkdirSync } from 'node:fs';
import { preview } from 'vite';

// The built page is served from this same process, unless APP_URL names one.
const server = process.env.APP_URL ? undefined : await preview({ preview: { port: 4173, strictPort: true } });
export const APP = process.env.APP_URL ?? 'http://localhost:4173';
export const stop = () => server?.close();
export const SHOTS = process.env.SHOTS ?? 'test-output';
mkdirSync(SHOTS, { recursive: true });

const t0 = Date.now();
export const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s`, ...a);
export const check = (ok, what) => {
  if (!ok) throw new Error(`FAILED: ${what}`);
  log('PASS', what);
};

export const errors = [];
export async function open(browser, options = {}, url = APP) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && errors.push(m.text()));
  await page.goto(url, { waitUntil: 'load' });
  return page;
}

export const shot = (page, name, options) => page.screenshot({ path: `${SHOTS}/${process.env.PREFIX ?? 'b'}-${name}.png`, ...options });
export const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Waits until no control says it is working. */
export async function settled(page, timeout = 240_000) {
  await page.waitForTimeout(400);
  await page.waitForFunction(() => !document.querySelector('.view-console [aria-busy=true]'), null, { timeout });
  await page.waitForTimeout(600);
}

/** Visible controls smaller than 44 by 44. */
export const smallTargets = (page) => page.evaluate(() =>
  [...document.querySelectorAll('a[href], button, summary')].flatMap((el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !el.checkVisibility() || el.closest('[hidden]')) return [];
    return r.width < 43.5 || r.height < 43.5
      ? [`${el.textContent.trim().slice(0, 30) || el.getAttribute('aria-label')} ${Math.round(r.width)}x${Math.round(r.height)}`]
      : [];
  }));

/**
 * Text in the viewport whose colour has too little contrast with what is really
 * painted behind it (WCAG AA). The text is hidden, the page is photographed, and
 * the pixels under each word are compared with the text colour.
 */
export async function lowContrast(page) {
  const texts = await page.evaluate(() => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgba = (colour) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data];
    };
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      const text = node.textContent.trim();
      // Disabled controls are exempt; screen reader text is not painted.
      if (!text || !el.checkVisibility() || el.closest('.sr, .col, :disabled, [aria-disabled=true], noscript, script, style')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const r = range.getBoundingClientRect();
      if (r.width < 2 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      const hit = document.elementFromPoint(r.x + r.width / 2, Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2)));
      if (hit && !el.contains(hit) && !hit.contains(el)) continue;
      const style = getComputedStyle(el);
      let alpha = 1;
      for (let e = el; e; e = e.parentElement) alpha *= Number(getComputedStyle(e).opacity);
      const colour = rgba(el instanceof SVGElement ? style.fill : style.color);
      const size = parseFloat(style.fontSize);
      found.push({
        text: text.slice(0, 32), colour, alpha: (colour[3] / 255) * alpha,
        need: size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 600) ? 3 : 4.5,
        x: r.x, y: r.y, w: r.width, h: r.height,
      });
    }
    return found;
  });
  const hide = await page.addStyleTag({
    content: '*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important;transition:none!important}text{fill:transparent!important}.col,.drop{visibility:hidden!important}',
  });
  await page.waitForTimeout(200);
  const png = (await page.screenshot({ scale: 'css' })).toString('base64');
  await hide.evaluate((el) => el.remove());
  return page.evaluate(async ([data, list]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const lum = (rgb) => {
      const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return list.flatMap((t) => {
      const ratios = [];
      for (let i = 1; i < 10; i++) {
        for (let j = 1; j < 4; j++) {
          const x = Math.round(t.x + (t.w * i) / 10);
          const y = Math.round(t.y + (t.h * j) / 4);
          if (x < 0 || y < 0 || x >= c.width || y >= c.height) continue;
          const bg = [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
          const fg = bg.map((v, k) => t.colour[k] * t.alpha + v * (1 - t.alpha));
          const [a, b] = [lum(fg), lum(bg)].sort((m, n) => n - m);
          ratios.push((a + 0.05) / (b + 0.05));
        }
      }
      ratios.sort((a, b) => a - b);
      // One in ten samples may fall on a border or an icon.
      const low = ratios[Math.floor(ratios.length / 10)];
      return low < t.need ? [`"${t.text}" ${low.toFixed(2)} (needs ${t.need})`] : [];
    });
  }, [png, texts]);
}
