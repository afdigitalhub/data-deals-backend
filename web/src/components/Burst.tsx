/** A restrained burst of small brand-coloured pieces around the success tick. Pure CSS, plays once. */
export function Burst() {
  const bits = Array.from({ length: 14 }, (_, i) => ({ a: (360 / 14) * i + (i % 2 ? 8 : -4), d: 54 + (i % 3) * 12, c: i % 3 === 0 ? 'var(--aig-gold)' : i % 3 === 1 ? 'var(--aig-green)' : 'var(--ink-3)', w: 5 + (i % 2) * 3 }));
  return <span className="burst" aria-hidden="true">{bits.map((b, i) => <i key={i} style={{ ['--a' as any]: `${b.a}deg`, ['--d' as any]: `${b.d}px`, ['--w' as any]: `${b.w}px`, background: b.c, animationDelay: `${(i % 4) * 30}ms` }} />)}</span>;
}

