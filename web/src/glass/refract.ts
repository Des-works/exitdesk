// Liquid glass: a displacement map per shape, used as an SVG filter inside
// backdrop-filter. Chromium only; everything else keeps the CSS frost.
interface BrandData { brands: { brand: string }[] }

const supported = () =>
  CSS.supports('backdrop-filter', 'url(#a)')
  && !!(navigator as Navigator & { userAgentData?: BrandData }).userAgentData?.brands.some((b) => b.brand === 'Chromium')
  && !matchMedia('(prefers-reduced-transparency: reduce)').matches
  && !new URLSearchParams(location.search).has('frost');

/** rim: depth of the curved edge. bend: how far it pulls the backdrop. zoom: centre magnification. */
function lensMap(w: number, h: number, radius: number, rim: number, bend: number, zoom: number) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext('2d')!;
  const img = context.createImageData(w, h);
  const max = bend + (zoom * Math.max(w, h)) / 2;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const px = i + 0.5 - w / 2;
      const py = j + 0.5 - h / 2;
      const qx = Math.abs(px) - (w / 2 - radius);
      const qy = Math.abs(py) - (h / 2 - radius);
      const inside = radius - Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - Math.min(Math.max(qx, qy), 0);
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0) {
        const l = Math.hypot(qx, qy);
        nx = qx / l;
        ny = qy / l;
      } else if (qx > qy) nx = 1;
      else ny = 1;
      const k = Math.min(1, Math.max(0, 1 - inside / rim)) ** 2.2;
      const o = (j * w + i) * 4;
      img.data[o] = Math.round(127.5 + ((-Math.sign(px) * nx * k * bend - px * zoom) / max) * 127.5);
      img.data[o + 1] = Math.round(127.5 + ((-Math.sign(py) * ny * k * bend - py * zoom) / max) * 127.5);
      img.data[o + 2] = 128;
      img.data[o + 3] = 255;
    }
  }
  context.putImageData(img, 0, 0);
  return { url: canvas.toDataURL(), scale: max * 2 };
}

let count = 0;

/** Refracts `el` according to its data-lens and data-frost. Returns a cleanup. */
export function refract(el: HTMLElement): () => void {
  if (!supported()) return () => {};
  const id = `lens${count++}`;
  let size = '';
  const build = () => {
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!w || !h || `${w}x${h}` === size) return;
    size = `${w}x${h}`;
    const [rim, bend, zoom] = el.dataset.lens!.split(',').map(Number);
    const radius = Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius), w / 2, h / 2);
    const k = el.classList.contains('lens') ? Math.min(1, Math.min(w, h) / 500) : 1; // a smaller drop bends less
    let map: ReturnType<typeof lensMap>;
    try {
      map = lensMap(w, h, radius, Math.min(rim * k, w / 2, h / 2), bend * k, zoom * k);
    } catch {
      return; // no 2d canvas: the CSS frost stays
    }
    document.getElementById(id)?.remove();
    document.getElementById('filters')!.insertAdjacentHTML('beforeend',
      `<filter id="${id}" x="0" y="0" width="${w}" height="${h}" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
        <feImage href="${map.url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>
        <feDisplacementMap in="SourceGraphic" in2="map" scale="${map.scale}" xChannelSelector="R" yChannelSelector="G"/></filter>`);
    el.style.backdropFilter = `url(#${id}) blur(${el.dataset.frost}px) ${el.dataset.tone ?? 'saturate(170%)'}`;
  };
  const observer = new ResizeObserver(build);
  observer.observe(el, { box: 'border-box' });
  return () => {
    observer.disconnect();
    document.getElementById(id)?.remove();
  };
}
