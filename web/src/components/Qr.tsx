// A picture code drawn as SVG. Loaded only where it is shown.
import type { ReactNode } from 'react';
import qrcode from 'qrcode-generator';

export default function Qr({ text, label }: { text: string; label: string }) {
  const qr = qrcode(0, 'M'); qr.addData(text); qr.make();
  const n = qr.getModuleCount(); const cells: ReactNode[] = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) cells.push(<rect key={`${r}-${c}`} x={c + 4} y={r + 4} width={1.02} height={1.02} />);
  return <svg className="qr" viewBox={`0 0 ${n + 8} ${n + 8}`} role="img" aria-label={label}><rect width={n + 8} height={n + 8} fill="#fff" /><g fill="#101114">{cells}</g></svg>;
}
