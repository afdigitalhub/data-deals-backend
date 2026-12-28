import { Fragment, useState, type FormEvent } from 'react';
import { post } from '../lib/api';
import { dateTime, ghs } from '../lib/format';
import { OpenOrder } from './OpenOrder';
import { NetworkBadge, StatusPill, errMsg } from './ui';

const took = (from: string, to: string) => {
  const s = Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000));
  return s < 90 ? `${s} seconds` : s < 5400 ? `${Math.round(s / 60)} minutes` : `${Math.round(s / 3600)} hours`;
};

/** The number that gets the data (or the order number) + Track button. Answers right where it sits. */
export function TrackLookup() {
  const [text, setText] = useState('');
  const [byPhone, setByPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [found, setFound] = useState<any[] | null>(null);
  const go = async (e: FormEvent) => {
    e.preventDefault(); setErr(null); setFound(null);
    const raw = text.trim();
    if (!raw) { setErr('Type the number that gets the data, or the order number.'); return; }
    const digits = raw.replace(/\D/g, '');
    const isPhone = digits.length >= 9 && !/[A-Za-z]/.test(raw);
    setBusy(true);
    try {
      const r = await post<{ orders: any[] }>('/api/orders/lookup', isPhone ? { phone: raw } : { reference: raw });
      setByPhone(isPhone ? raw : ''); setFound(r.orders);
    } catch (e2) { setErr(errMsg(e2)); } finally { setBusy(false); }
  };
  return (
    <div className="tl">
      <form className="htrack-form" onSubmit={go}>
        <input value={text} onChange={(e) => { setText(e.target.value); if (!e.target.value.trim()) { setFound(null); setErr(null); } }} placeholder="Number that gets the data" aria-label="Number that gets the data, or order number" autoCapitalize="characters" autoComplete="off" />
        <button type="submit" disabled={busy}>{busy ? '…' : 'Track'}</button>
      </form>
      {!found && !err && <p className="htrack-hint">You can also type the order number.</p>}
      {err && <p className="htrack-err" role="alert">{err}</p>}
      {found && (
        <ul className="htrack-res" aria-live="polite">
          {found.map((o, i) => (
            <Fragment key={o.reference}>
            {byPhone && i === 0 && <li className="htrack-group">Data for {byPhone}</li>}
            <li>
              <div className="htrack-res-top">{o.network && <NetworkBadge code={o.network} size="sm" />}<b>{o.product}</b><StatusPill status={o.status} label={o.statusLabel} /></div>
              <div className="htrack-res-line">Order <span className="mono">{o.reference}</span>{o.recipient ? <> · to {o.recipient}</> : null}</div>
              {o.paidMinor ? <div className="htrack-res-line">Price paid <b>{ghs(o.paidMinor)}</b></div> : null}
              <div className="htrack-res-line">Placed {dateTime(o.placedAt)}</div>
              {o.deliveredAt ? <div className="htrack-res-line ok">Delivered {dateTime(o.deliveredAt)} · took {took(o.paidAt || o.placedAt, o.deliveredAt)}</div> : o.status === 'delivered' ? <div className="htrack-res-line ok">Delivered</div> : <div className="htrack-res-line">{o.refundNote === 'Closed' ? 'Not delivered. This was free data, so no money was paid.' : o.refundNote === 'Refunded' ? `Not delivered. The money was refunded.${o.refundSlow ? ' It can take some working days to reach the Mobile Money or card.' : ''}` : o.refundNote ? 'Not delivered. The money is going back to the person who paid.' : o.refundState === 'number' ? 'Not delivered. You get your money back. Tap below and send us your details.' : o.refundState === 'wallet' ? `Not delivered. It was paid from the wallet, so ${ghs(o.refundMinor)} goes back to that wallet. No Mobile Money number is needed.` : o.refundState ? 'Not delivered. We have the details and will send the money.' : 'Not delivered yet. We are working on it.'}</div>}
              {o.refundReason && <div className="htrack-res-line"><b>Reason:</b> {o.refundReason}</div>}
              {!o.service && <OpenOrder reference={o.reference} phone={byPhone} refund={o.refundState === 'number'} linkClass={o.refundState === 'number' ? 'btn btn-yellow btn-sm oo-btn' : 'htrack-res-more'} />}
            </li>
            </Fragment>
          ))}
        </ul>
      )}
    </div>
  );
}
