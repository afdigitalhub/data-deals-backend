// One order as a card: network, product, status and price, then the phone, order number and times, each with a copy button,
// and "Copy all details". The same card is used by agents, resellers and the admin.
import { useState, type ReactNode } from 'react';
import { dateTime, ghs } from '../lib/format';
import { NetworkBadge, StatusPill } from './ui';

export async function copyToClipboard(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    try { const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch { return false; }
  }
}

function CopyIcon({ done }: { done: boolean }) {
  return done
    ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
    : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" /></svg>;
}

// Shows `value` with the part that matches the search words marked in yellow (ignores spaces and dashes when matching).
export function Hl({ text, term }: { text: string; term?: string }) {
  const t = (term || '').trim();
  if (!t || !text) return <>{text}</>;
  const i = text.toLowerCase().indexOf(t.toLowerCase());
  if (i >= 0) return <>{text.slice(0, i)}<mark className="hl">{text.slice(i, i + t.length)}</mark>{text.slice(i + t.length)}</>;
  const clean = (x: string) => x.replace(/[\s\-+]/g, '').toLowerCase();
  const ct = clean(t);
  if (ct.length >= 3 && clean(text).includes(ct)) return <mark className="hl">{text}</mark>;
  return <>{text}</>;
}

export function CopyRow({ label, value, icon, mono = false, hl }: { label: string; value: string; icon?: ReactNode; mono?: boolean; hl?: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="ocard-row">
      <span className="ocard-label">{icon}{label}</span>
      <span className={`ocard-value ${mono ? 'mono' : ''}`}><Hl text={value} term={hl} /></span>
      <button type="button" className={`ocard-copy ${done ? 'done' : ''}`} aria-label={`Copy ${label}`} onClick={async (e) => { e.stopPropagation(); if (await copyToClipboard(value)) { setDone(true); setTimeout(() => setDone(false), 1600); } }}><CopyIcon done={done} /></button>
    </div>
  );
}

export function CopyAll({ text, label = 'Copy all details' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className={`ocard-all ${done ? 'done' : ''}`} onClick={async (e) => { e.stopPropagation(); if (await copyToClipboard(text)) { setDone(true); setTimeout(() => setDone(false), 1800); } }}>
      <CopyIcon done={done} />{done ? 'Copied' : label}
    </button>
  );
}

export interface OrderCardData {
  reference: string; network: string; product: string; status: string; statusLabel?: string; totalMinor?: number | null;
  phone: string; createdAt: string; deliveredAt?: string | null; supplierReference?: string | null;
  soldBy?: string | null; note?: string | null; payRef?: string | null; paidAt?: string | null; gb?: number | null;
}

export const orderDetailsText = (o: OrderCardData) => [
  `${o.product} (${o.network})`, `Phone: ${o.phone}`, `Order: ${o.reference}`, o.supplierReference ? `Supplier ref: ${o.supplierReference}` : '',
  o.gb ? `Data: ${o.gb}GB` : '', o.payRef ? `Paystack ref: ${o.payRef}` : '', o.paidAt ? `Paid at: ${dateTime(o.paidAt)}` : '', `Status: ${o.statusLabel || o.status}`, o.totalMinor != null ? `Amount: ${ghs(o.totalMinor)}` : '', `Placed: ${dateTime(o.createdAt)}`, o.deliveredAt ? `Delivered: ${dateTime(o.deliveredAt)}` : '', o.soldBy ? `Sold by: ${o.soldBy}` : '',
].filter(Boolean).join('\n');

export function OrderCard({ o, children, check, onOpen, hl }: { o: OrderCardData; hl?: string; children?: ReactNode; check?: { checked: boolean; onChange: (on: boolean) => void }; onOpen?: () => void }) {
  const mins = o.deliveredAt ? Math.max(0, Math.round((new Date(o.deliveredAt).getTime() - new Date(o.createdAt).getTime()) / 60000)) : null;
  return (
    <article className={`ocard ${check?.checked ? 'selected' : ''}`}>
      <header className="ocard-head" onClick={onOpen} style={onOpen ? { cursor: 'pointer' } : undefined}>
        {check && <input type="checkbox" aria-label={`Select ${o.reference}`} checked={check.checked} onClick={(e) => e.stopPropagation()} onChange={(e) => check.onChange(e.target.checked)} />}
        <NetworkBadge code={o.network} size="sm" />
        <div className="ocard-title"><b>{o.product}</b><StatusPill status={o.status} label={o.statusLabel ?? (o.status === 'expired' ? 'Not paid' : undefined)} /></div>
        {o.totalMinor != null && <b className="ocard-price">{ghs(o.totalMinor)}</b>}
      </header>
      <CopyRow label="Phone" value={o.phone} hl={hl} />
      <CopyRow label="Order" value={o.reference} mono hl={hl} />
      {o.payRef && <CopyRow label="Paystack ref" value={o.payRef} mono hl={hl} />}
      {o.supplierReference && <CopyRow label="Supplier ref" value={o.supplierReference} mono hl={hl} />}
      {o.soldBy && <div className="ocard-line"><span className="ocard-label">Sold by</span><span>{o.soldBy}</span></div>}
      {o.deliveredAt && <div className="ocard-done"><b>Delivered</b><span>{dateTime(o.deliveredAt)}{mins !== null ? ` · ${mins} min` : ''}</span></div>}
      <div className="ocard-line"><span className="ocard-label">Placed</span><span>{dateTime(o.createdAt)}</span></div>
      {o.paidAt && <div className="ocard-line"><span className="ocard-label">Paid</span><span>{dateTime(o.paidAt)}</span></div>}
      {o.note && <div className="tiny muted">{o.note}</div>}
      {children}
      <CopyAll text={orderDetailsText(o)} />
    </article>
  );
}
