// Orders a supplier accepted but has not delivered for too long, with one ready message to copy for each supplier.
import { useState } from 'react';
import { dateTime, ghs } from '../lib/format';
import { Link } from '../lib/router';
import { Alert, CopyButton } from '../components/ui';
import { IcWhatsApp } from '../components/icons';
import { useLoad } from './common';

const HOURS = [6, 12, 24, 48];
export function WaitingOrders({ page = false }: { page?: boolean }) {
  const [hours, setHours] = useState(12); const [open, setOpen] = useState<number | null>(null);
  const { data, error, reload } = useLoad<any>(`/api/admin/supplier-waiting?hours=${hours}`);
  if (error) return page ? <Alert>{error}</Alert> : null;
  if (!data || (!page && !data.suppliers.length)) return null;
  const total = data.suppliers.reduce((n: number, s: any) => n + s.count, 0);
  return (
    <section className="wo" id="waiting">
      <div className="wo-head"><div><h2>Orders waiting too long</h2><p>{total ? `${total} paid order${total === 1 ? ' is' : 's are'} still with the supplier. Copy the message and send it to them.` : `No order has waited more than ${hours} hours.`}</p></div>
        <label><span>Waiting more than</span><select className="select" value={hours} onChange={(e) => { setHours(Number(e.target.value)); setOpen(null); }}>{HOURS.map((h) => <option key={h} value={h}>{h} hours</option>)}</select></label></div>
      {data.suppliers.map((s: any) => (
        <div key={s.id} className="wo-sup">
          <div className="wo-top"><b>{s.name}</b><span className="wo-n">{s.count} order{s.count === 1 ? '' : 's'}</span><span className="wo-sub">Customers paid {ghs(s.paidMinor)}. Oldest: {dateTime(s.oldest)}</span></div>
          <div className="wo-acts"><CopyButton text={s.text} label="Copy message" />
            {s.whatsappUrl && <a className="btn btn-light btn-sm" href={s.whatsappUrl} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={16} height={16} /> WhatsApp</a>}
            {s.emailUrl && <a className="btn btn-light btn-sm" href={s.emailUrl}>Email</a>}
            <CopyButton text={s.codes} label="Copy codes only" />
            <button type="button" className="btn btn-ghost btn-sm" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)}>{open === s.id ? 'Hide orders' : 'See orders'}</button></div>
          {open === s.id && <ul className="wo-list">{[...s.orders].sort((x: any, y: any) => Date.parse(y.at) - Date.parse(x.at)).map((o: any) => <li key={o.supplierReference}><Link to={`/admin/orders/${o.reference}`} className="link">{o.reference}</Link><span className="mono">{o.supplierReference}</span><span>{o.bundle}, {o.phone}</span><time>{dateTime(o.at)}</time></li>)}</ul>}
        </div>
      ))}
      {total > 0 && <p className="wo-note">Do not refund or send these again until the supplier answers. They may still deliver. <button type="button" className="linklike" onClick={() => reload()}>Check again</button></p>}
    </section>
  );
}
