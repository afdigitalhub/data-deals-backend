// Flyers on a store link: the customer sees them as a swipeable strip; the agent or reseller adds and removes them.
import { useEffect, useRef, useState } from 'react';
import { del, get, post } from '../lib/api';
import { Alert, Field, Input, Loading, Modal, Spinner, errMsg } from './ui';

interface Flyer { id: number; image: string; link: string | null }

/** Shown on the store page, above the bundles. Loads on its own so the store never waits for pictures. */
export function useStoreFlyers(slug: string): Flyer[] {
  // The last list seen is kept on the phone so the flyer shows straight away on the next visit.
  const key = `dd_flyers_${slug}`;
  const [list, setList] = useState<Flyer[]>(() => { try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; } });
  useEffect(() => { let on = true; get(`/api/store/${encodeURIComponent(slug)}/flyers`).then((r) => { if (!on) return; setList(r.flyers || []); try { localStorage.setItem(key, JSON.stringify(r.flyers || [])); } catch { /* ignore */ } }).catch(() => {}); return () => { on = false; }; }, [slug, key]);
  return list;
}
const openFlyer = (f: Flyer, show: (f: Flyer) => void) => { if (f.link) window.open(f.link, '_blank', 'noopener,noreferrer'); else show(f); };

/** A store without its own logo shows its first flyer as the logo. Tap it to see it big. */
export function FlyerLogo({ flyer, name }: { flyer: Flyer; name: string }) {
  const [open, setOpen] = useState<Flyer | null>(null);
  return (
    <>
      <button type="button" className="flyer-logo" onClick={() => openFlyer(flyer, setOpen)} aria-label={`Open the ${name} flyer`}><img src={flyer.image} alt="" decoding="async" /></button>
      {open && <Modal title={name} onClose={() => setOpen(null)}><img src={open.image} alt={`${name} flyer`} className="flyer-full" /></Modal>}
    </>
  );
}
export function StoreFlyers({ list }: { list: Flyer[] }) {
  const [open, setOpen] = useState<Flyer | null>(null);
  if (!list.length) return null;
  const tap = (f: Flyer) => openFlyer(f, setOpen);
  return (
    <>
      <div className="flyer-strip" aria-label="Offers from this store">
        {list.map((f) => (
          <button key={f.id} type="button" className="flyer-item" onClick={() => tap(f)} aria-label="Open flyer"><img src={f.image} alt="" decoding="async" /></button>
        ))}
      </div>
      {open && <Modal title="" onClose={() => setOpen(null)}><img src={open.image} alt="" className="flyer-full" /></Modal>}
    </>
  );
}

/** Makes any phone picture small enough (about 1000 px wide, under ~400 KB) before it is sent. */
async function shrink(file: File): Promise<string> {
  // A data: URL (not a blob: URL): the site's security rules only allow data: pictures.
  const src = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(new Error('That picture could not be read. Try another one.')); r.readAsDataURL(file); });
  const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('That picture could not be opened. Try a PNG or JPG.')); i.src = src; });
  let w = Math.min(1000, img.naturalWidth); let q = 0.85;
  for (let tries = 0; tries < 8; tries++) {
    const h = Math.round((img.naturalHeight / img.naturalWidth) * w);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); if (!g) break;
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
    const out = c.toDataURL('image/jpeg', q);
    if (out.length <= 400_000) return out;
    q = Math.max(0.5, q - 0.1); w = Math.round(w * 0.85);
  }
  throw new Error('That picture is too large. Choose a smaller one.');
}

/** Dashboard page for agents and resellers. */
export function FlyerManager() {
  const [list, setList] = useState<Flyer[] | null>(null);
  const [max, setMax] = useState(5);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const load = () => get('/api/agent/flyers').then((r) => { setList(r.flyers || []); setMax(r.max || 5); }).catch((e) => setErr(e));
  useEffect(() => { load(); }, []);
  const add = async (f: File | undefined) => {
    if (!f) return;
    setErr(null); setBusy(true);
    try {
      const image = await shrink(f);
      await post('/api/agent/flyers', { image, link: link.trim() || null });
      setLink(''); await load();
    } catch (e) { setErr(e); } finally { setBusy(false); if (file.current) file.current.value = ''; }
  };
  const remove = async (id: number) => { setErr(null); try { await del(`/api/agent/flyers/${id}`); await load(); } catch (e) { setErr(e); } };
  return (
    <div className="stack">
      <p className="muted small" style={{ margin: 0 }}>Put your own flyers on your store link so customers see your brand when they buy data. Up to {max} pictures. They show above your bundles and customers can swipe through them.</p>
      {err ? <Alert>{errMsg(err)}</Alert> : null}
      {!list ? <Loading /> : (
        <>
          <div className="flyer-grid">
            {list.map((f) => (
              <div key={f.id} className="flyer-card">
                <img src={f.image} alt="" />
                {f.link && <div className="tiny muted" style={{ wordBreak: 'break-all' }}>Opens: {f.link}</div>}
                <button type="button" className="btn btn-light btn-sm" onClick={() => remove(f.id)}>Remove</button>
              </div>
            ))}
          </div>
          {list.length === 0 && <div className="card-soft small">No flyers yet. Add your first one below.</div>}
          {list.length < max && (
            <div className="card">
              <Field label="Link when a customer taps the flyer (optional)" hint="For example your WhatsApp group. It must start with https://">
                <Input value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://..." inputMode="url" />
              </Field>
              <label className="btn btn-dark btn-block" style={{ cursor: busy ? 'wait' : 'pointer' }}>
                {busy ? <Spinner /> : 'Choose a flyer picture'}
                <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy} onChange={(e) => add(e.target.files?.[0])} />
              </label>
              <p className="tiny muted" style={{ margin: '8px 0 0' }}>Any picture from your phone works. We make it the right size.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
