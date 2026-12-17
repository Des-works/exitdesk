import { useEffect, useRef } from 'react';
import { refract } from '../glass/refract.ts';

/** A pane that bends the backdrop at its edge where the browser can. */
export function Lens({ shape, frost, tone, className }: { shape: string; frost: number; tone?: string; className: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => refract(ref.current!), []);
  return <span ref={ref} className={className} data-lens={shape} data-frost={frost} data-tone={tone} aria-hidden="true" />;
}
