// Customer side: the FREE DATA button and the claim sheet (type the code, enter the number, tap Claim now).
import { useEffect, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';
import { normalizePhone } from '../lib/format';
import { navigate } from '../lib/router';
import { Alert, Field, Input, Modal, Spinner, errMsg, fieldErr } from './ui';
import { IcGift } from './icons';

export function FreeDataButton({ storeSlug, floating = false }: { storeSlug?: string; floating?: boolean }) {
  const [on, setOn] = useState(false);
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { get(`/api/free/available${storeSlug ? `?store=${encodeURIComponent(storeSlug)}` : ''}`).then((r) => setOn(!!r.available?.enabled)).catch(() => {}); }, [storeSlug]);
  if (!on) return null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    const n = normalizePhone(phone);
    if (!n) { setErr(new Error('Enter a valid Ghana mobile number, e.g. 0241234567')); return; }
    setBusy(true);
    try { const r = await post('/api/free/claim', { code, phone: n, store_slug: storeSlug }); navigate(`/order/${r.claim.reference}?t=${r.claim.accessToken}&paid=1`); } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className="free-data-btn" onClick={() => setOpen(true)}><IcGift width={20} height={20} /><span>FREE DATA</span><i className="free-live" aria-hidden="true">LIVE</i></button>
      {floating && <button type="button" className="free-fab" aria-label="Claim free data" onClick={() => setOpen(true)}><IcGift width={22} height={22} /><span>FREE</span></button>}
      {open && (
        <Modal title="Claim free data" onClose={() => setOpen(false)}>
          <form noValidate onSubmit={submit}>
            <Field label="Your code" error={fieldErr(err, 'code')} hint="Type the code. Pasting is turned off."><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} onPaste={(e) => e.preventDefault()} autoCapitalize="characters" autoComplete="off" maxLength={20} placeholder="e.g. K7M2QX9A" /></Field>
            <Field label="Number to receive the data"><Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0241234567" /></Field>
            {err ? <div style={{ marginBottom: 12 }}><Alert>{errMsg(err)}</Alert></div> : null}
            <button className="btn btn-dark btn-block" disabled={busy || code.length < 4 || !phone}>{busy ? <Spinner /> : 'Claim now'}</button>
          </form>
        </Modal>
      )}
    </>
  );
}
