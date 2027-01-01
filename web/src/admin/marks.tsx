// Small marks used on several admin pages: "this number already got this bundle", and which supplier can serve a number.
import { dateTime, timeAgo } from '../lib/format';
import { Link, navigate } from '../lib/router';
import { IcAlert } from '../components/icons';

/** Shown on an order that is still open when the same number got, or was refunded, the same bundle around that time. */
export function RepeatMark({ r }: { r: any }) {
  if (!r) return null; const back = r.status === 'refunded' || r.status === 'refund_pending';
  return <div className={`rp-mark${r.hand ? ' is-hand' : ''}`} onClick={(e) => e.stopPropagation()}><IcAlert width={18} height={18} aria-hidden="true" /><span>{r.hand ? <><b>You sent {r.product} to this number by hand</b> on {dateTime(r.at)}. If it was for this order, mark it Delivered. Do not send or refund it again.</> : <><b>Same number: {r.product} {back ? 'was refunded' : 'was delivered'}</b> on {dateTime(r.at)}. Check before you send or refund this one.</>} <Link to={`/admin/orders/${r.reference}`} className="link mono">{r.reference}</Link></span></div>;
}
const WORD: Record<string, [string, string]> = { ready: ['ok', 'Ready'], worked: ['ok', 'Delivered before'], checking: ['wait', 'Checking'], refused: ['no', 'Refused'], try: ['', 'No check, can try'] };
export function SupplierChips({ list }: { list?: any[] }) {
  return list?.length ? <p className="sp-chips" aria-label="Suppliers">{list.map((s) => <span key={s.id} className={(WORD[s.state] ?? WORD.try)[0]} title={s.at ? timeAgo(s.at) : undefined}>{s.name}: <b>{(WORD[s.state] ?? WORD.try)[1]}</b></span>)}</p> : null;
}
/** Takes the numbers to "Send from a supplier", with the supplier that is ready for the first one. */
export function orderFor(phones: string[], list?: any[]) {
  const s = list?.find((x) => x.state === 'ready') ?? list?.find((x) => x.state === 'worked');
  try { sessionStorage.setItem('aig_send', JSON.stringify({ phones: phones.slice(0, 30), supplier: s?.id ?? null })); } catch { /* the page just opens empty */ } navigate('/admin/send');
}
