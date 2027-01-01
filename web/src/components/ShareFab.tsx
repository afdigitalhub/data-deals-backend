// A small round share button that comes for a short time and goes away again, so it never sits on the view.
// Shown only to people who already have an invite link: signed in, or a guest who has bought on this phone.
import { useEffect, useState } from 'react';
import { get } from '../lib/api';
import { rememberedOrders, useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { useLocation } from '../lib/router';
import { useStoreBrand } from '../lib/storebrand';
import { IcShare, IcWhatsApp } from './icons';
import { CopyButton, Modal } from './ui';

const PAGES = ['/', '/data-bundles', '/express', '/instant', '/account', '/account/orders', '/track'];
type Invite = { link: string; amountMinor: number; paidByStore: boolean };
const seen = new Map<string, { at: number; p: Promise<Invite | null> }>();

export function ShareFab() {
  const { user, userLoaded } = useApp();
  const { path } = useLocation();
  const brand = useStoreBrand();
  const slug = path.startsWith('/store/') && path.split('/').length === 3 ? decodeURIComponent(path.split('/')[2] || '').toLowerCase() : '';
  const here = slug ? !!brand : PAGES.includes(path);
  const [inv, setInv] = useState<Invite | null>(null);
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    setInv(null);
    if (!here || !userLoaded) return;
    const last = user?.phone ? null : rememberedOrders()[0];
    if (!user?.phone && !last) return;
    const qs = new URLSearchParams(); if (slug) qs.set('store', slug); if (last) { qs.set('ref', last.r); qs.set('t', last.t); }
    const key = `${user?.id ?? 'g'}?${qs}`; const hit = seen.get(key);
    const p = hit && Date.now() - hit.at < 5 * 60_000 ? hit.p : get<{ invite: Invite | null }>(`/api/invite?${qs}`).then((r) => r.invite).catch(() => null);
    if (p !== hit?.p) seen.set(key, { at: Date.now(), p });
    let live = true; p.then((x) => { if (live) setInv(x); });
    return () => { live = false; };
  }, [here, slug, user?.id, user?.phone, userLoaded]);
  // Comes after 19 seconds, stays 12, goes for 25. On the home page this is exactly when the channel button is away.
  useEffect(() => {
    if (!inv) return;
    let t = 0; const turn = (on: boolean, wait: number) => { t = window.setTimeout(() => { setShow(on); turn(!on, on ? 12_000 : 25_000); }, wait); };
    turn(true, 19_000);
    return () => { window.clearTimeout(t); setShow(false); };
  }, [inv, path]);
  if (!inv) return null;
  const off = `${inv.paidByStore ? 'up to ' : ''}${ghs(inv.amountMinor)}`;
  const text = `I buy my data here. Try it with my link: ${inv.link}`;
  return (
    <>
      {show && !open && <button type="button" className="share-fab" aria-label="Share and earn" title="Share and earn" onClick={() => setOpen(true)}><IcShare width={20} height={20} aria-hidden="true" /></button>}
      {open && (
        <Modal title="Share and earn" onClose={() => { setOpen(false); setShow(false); }}>
          <p style={{ marginTop: 0 }}>Send your link to someone who has never bought here. When their first order is delivered, you get <b>{off}</b> off your next order.</p>
          <p className="small muted">You don't need a code. It comes off by itself when you pay.</p>
          <a className="btn btn-whatsapp btn-block btn-lg" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={18} height={18} />Share on WhatsApp</a>
          <div style={{ marginTop: 10, textAlign: 'center' }}><CopyButton text={inv.link} label="Copy my link" /></div>
        </Modal>
      )}
    </>
  );
}
