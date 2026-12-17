export function External({ href, children, label }: { href: string; children: React.ReactNode; label?: string }) {
  return (
    <a className="ext" href={href} target="_blank" rel="noreferrer" aria-label={label}>
      {children}
      <svg viewBox="0 0 14 14" aria-hidden="true"><path d="M4 10l6-6M5 4h5v5" /></svg>
    </a>
  );
}
