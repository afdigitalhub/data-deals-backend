import { useState, type ReactNode } from 'react';
import { NOT_VERIFIED_NOTE, UNVERIFIED_BLOCK_NOTE, UNVERIFIED_PENDING_NOTE, ghClock, ghStamp, ghTime, minutesText, tookText, type DeliveryInfo, type Eta, type NumberStatus } from '../lib/delivery';
import { Link } from '../lib/router';
import { post, safeStorage } from '../lib/api';
import { useAskAgain } from '../lib/number-check';
import { ListChecks, Zap, ChevronDown, Flame, Gauge, Clock, Hourglass, ShieldCheck } from 'lucide-react';
import { Modal, NetText, NetworkBadge, errMsg } from './ui';
import { TrackLookup } from './TrackLookup';
import { IcArrow, IcBadgeCheck, IcCard, IcClock, IcAlert, IcList } from './icons';

/** "Estimated delivery: about 5 minutes" with a clock. Renders nothing when estimates are off. */
export function EtaLine({ eta, compact = false, live }: { eta: Eta | null | undefined; compact?: boolean; live?: string | null }) {
  if (!eta && !live) return null;
  return (
    <div className={`eta-line ${compact ? 'compact' : ''}`} role="note">
      <IcClock aria-hidden="true" />
      <span>{live || eta?.text}</span>
    </div>
  );
}

export type NumberState = 'verified' | 'checking' | 'unverified' | 'new';
/**
 * One label for one meaning, the same on every page:
 * Verified: the network accepts it. Checking: the network has not answered yet. Unverified: the network said no.
 * New number: nobody could tell us yet, the first delivery can take longer.
 */
export function NumberStatusNote({ status, state, phone, short = false, blocked = false, pending = false, network, children }: { status: NumberStatus | null; state?: NumberState; phone?: string; short?: boolean; blocked?: boolean; pending?: boolean; network?: string | null; children?: ReactNode }) {
  if (!status) return null;
  // Verification only applies to MTN numbers. Other networks are delivered normally.
  if (network && network !== 'MTN' && !blocked) return null;
  const s: NumberState = state ?? (status === 'verified' ? 'verified' : pending ? 'checking' : blocked ? 'unverified' : 'new');
  const V = {
    verified: { cls: 'is-verified', icon: <IcBadgeCheck aria-hidden="true" />, label: 'Verified', text: short ? 'This number can receive data' : `${phone || 'This number'} can receive data. Orders to it are normally quick.` },
    checking: { cls: 'is-checking', icon: <IcClock aria-hidden="true" />, label: 'Checking', text: blocked ? UNVERIFIED_PENDING_NOTE : short ? 'The network has not answered yet. You can pay, but it may take longer.' : 'The network has not answered for this number yet. It is not verified and not refused. You can pay now, but the data may take longer. If it cannot be delivered, you get your money back.' },
    unverified: { cls: 'is-refused', icon: <IcAlert aria-hidden="true" />, label: 'Unverified', text: blocked ? UNVERIFIED_BLOCK_NOTE : 'The network does not accept data for this number right now, mostly because the SIM is new or was registered again. Your order will wait until it is accepted.' },
    new: { cls: 'is-new', icon: <IcAlert aria-hidden="true" />, label: 'New number', text: short ? 'The first delivery can take longer' : NOT_VERIFIED_NOTE },
  }[s];
  return (
    <div className={`num-check ${V.cls}${short && !(blocked && s !== 'verified') ? ' short' : ''}`} role={s === 'unverified' ? 'alert' : 'status'}>
      <span className="num-check-badge">{V.icon}{V.label}</span>
      <span className="num-check-text">{V.text}{children}</span>
    </div>
  );
}

/** "12 Dec, " for an order older than 12 hours, so an old time is never mistaken for today's. */
const dayPrefix = (iso: string, backSecs: number) => {
  const t = new Date(iso).getTime() - backSecs * 1000;
  if (Date.now() - new Date(iso).getTime() < 12 * 3600_000) return '';
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Accra' }) + ', ';
};

const NET_LABEL: Record<string, string> = { MTN: 'MTN', AT: 'AirtelTigo', TELECEL: 'Telecel' };

/**
 * Live delivery card for one network: "MTN delivery · Live", "Arriving in under 10 minutes", and the last
 * delivered order. Calm amber when the network is slower than usual. Hidden when the owner switched times off.
 */
/** Speed tier 1 (fast) to 6 (delayed) from the real latest delivery time. Same rule the card uses. */
export function tierFor(info: DeliveryInfo | null, network: string): number {
  const d = info?.enabled ? info.networks[network] : null;
  const pinned = Number(info?.look);
  if (pinned >= 1 && pinned <= 6) return pinned;
  if (!d) return 1;
  const slow = d.state === 'slow';
  const rows = info!.mode === 'fixed' ? [] : (d.recent?.length ? d.recent : d.lastOrder ? [{ tookSeconds: d.lastOrder.tookSeconds }] : []);
  const secs = rows.length ? rows[0].tookSeconds : null;
  const head = secs === null ? null : secs < 60 ? 0 : Math.round(secs / 60);
  const m = slow ? d.minutes : (head ?? d.minutes);
  return m <= 15 ? 1 : m <= 30 ? 2 : m <= 60 ? 3 : m <= 120 ? 4 : m <= 240 ? 5 : 6;
}

export function DeliveryCard({ network, info }: { network: string | null; info: DeliveryInfo | null }) {
  const [why, setWhy] = useState(false);
  const [open, setOpen] = useState(false);
  if (!network || !info?.enabled) return null;
  const d = info.networks[network];
  if (!d) return null;
  const slow = d.state === 'slow';
  const pct = Math.max(12, Math.min(100, 100 - d.minutes * 6));
  const rows = info.mode === 'fixed' ? [] : (d.recent?.length ? d.recent : d.lastOrder ? [{ ref: '', tookSeconds: d.lastOrder.tookSeconds, deliveredAt: d.lastOrder.deliveredAt }] : []);
  // No fresh delivery of our own yet: the supplier's real last delivery is shown, and named as theirs.
  const their = info.mode !== 'fixed' && !rows.length ? d.supplier ?? null : null;
  const lastSecs = rows.length ? rows[0].tookSeconds : their ? their.tookSeconds : null;
  // The headline is the real time of the latest delivery when there is one. Fire shows for anything up to 15 minutes.
  const headMin = lastSecs === null ? null : lastSecs < 60 ? 0 : Math.round(lastSecs / 60);
  // Nothing delivered lately: the time is the owner's estimate, and the card says so instead of praising the speed.
  const guess = !slow && !rows.length && !their && d.source !== 'recent';
  const hot = !slow && !guess && (headMin === null ? d.minutes <= 15 : headMin <= 15);
  const fast = !slow && !guess && d.minutes <= 10 && (headMin === null || headMin <= 15);
  // The card changes colour and wording with the real delivery time. Calm colours only: nothing here should scare a buyer.
  const mins = slow ? d.minutes : (headMin ?? d.minutes);
  const pinned = Number(info.look);
  const real = mins <= 15 ? 1 : mins <= 30 ? 2 : mins <= 60 ? 3 : mins <= 120 ? 4 : mins <= 240 ? 5 : 6;
  // The owner may fix the colour. The words always follow the real time.
  const tier = pinned >= 1 && pinned <= 6 ? pinned : real;
  const TIERS = guess ? { tag: 'Estimate', Icon: Clock, text: <>This is our estimate. Real delivery times show here as orders arrive.</> } : [
    { tag: 'Fast', Icon: Flame, text: <><b>Delivering in minutes.</b> Bundles are landing fast.</> },
    { tag: 'Steady', Icon: Gauge, text: <><b>Steady and on time.</b> Most bundles arrive within {minutesText(d.minutes)}.</> },
    { tag: 'Busy', Icon: Clock, text: <><b>A little busier than usual.</b> Your bundle is on its way.</> },
    { tag: 'Slower', Icon: Clock, text: <><b>The network is a bit slow right now.</b> Your payment is safe and the bundle will arrive.</> },
    { tag: 'In line', Icon: Hourglass, text: <><b>The network is slow right now.</b> Your order keeps its place and is sent as soon as it can be. Payment is safe.</> },
    { tag: 'Delayed', Icon: ShieldCheck, text: <><b>The network is very slow today.</b> Your order keeps its place. If it cannot be delivered you get a full refund.</> },
  ][real - 1];
  const TierIcon = TIERS.Icon;
  return (
    <div className={`dcard t${tier} ${slow ? 'slow' : ''}${fast ? ' fast' : ''}`} role="status" aria-live="polite" data-tier={tier}>
      {fast && <InstantStrip name={NET_LABEL[network] || network} minutes={d.minutes} />}
      <div className="dcard-top">
        <span className="dcard-title" data-net={network}><NetworkBadge code={network} size="sm" />{NET_LABEL[network] || network} delivery</span>
        <span className="dcard-live"><i aria-hidden="true" />Live</span>
      </div>
      <div className="dcard-tag"><TierIcon aria-hidden="true" size={14} strokeWidth={2.4} />{TIERS.tag}</div>
      <div className="dcard-big-row">
        <div>
          <div className="dcard-big">{their ? tookText(their.tookSeconds) : slow ? '~' + minutesText(d.minutes) : headMin === null ? '< ' + minutesText(d.minutes) : headMin === 0 ? 'Instant' : '~' + (headMin < 60 ? headMin + ' min' : minutesText(headMin))}{hot ? <span className="dcard-fire" role="img" aria-label="Fast">🔥</span> : null}</div>
          <div className="dcard-sub">{TIERS.text}</div>
        </div>
        {info.mode !== 'fixed' && rows.length > 0 && <button type="button" className="dcard-details" aria-expanded={open} onClick={() => setOpen(!open)}>Details <i aria-hidden="true">{open ? '▴' : '▾'}</i></button>}
      </div>
      {info.mode !== 'fixed' && rows.length > 0 && (
        <div className="dcard-times" aria-label="Latest delivered order">
          <div><span>Placed</span><b>{ghStamp(new Date(new Date(rows[0].deliveredAt).getTime() - rows[0].tookSeconds * 1000).toISOString())}</b></div>
          <div><span>Delivered</span><b>{ghStamp(rows[0].deliveredAt)}</b></div>
          <div><span>Took</span><b>{tookText(rows[0].tookSeconds)}</b></div>
        </div>
      )}
      {their && (
        <div className="dcard-their" aria-label="Supplier's last delivery">
          <div className="dcard-lane-top"><b>Supplier’s last delivery · {tookText(their.tookSeconds)}</b>{their.ref ? <span className="dcard-ref">#{their.ref}</span> : null}</div>
          <div className="dcard-lane-sub">Placed {ghStamp(their.placedAt)} → Delivered {ghStamp(their.deliveredAt)}</div>
        </div>
      )}
      {info.mode !== 'fixed' && open && (
        <div className="dcard-detail-list">
          {rows.map((o, i) => (
            <div key={i} className={`dcard-lane ${i === 0 ? 'first' : ''}`} aria-label={i === 0 ? 'Latest delivered order' : 'Delivered order'}>
              <div className="dcard-lane-top"><b>{i === 0 ? 'Latest order' : 'Before that'} · {tookText(o.tookSeconds)}</b>{o.ref ? <span className="dcard-ref">#{o.ref}</span> : null}</div>
              <div className="dcard-lane-sub">Placed {ghStamp(new Date(new Date(o.deliveredAt).getTime() - o.tookSeconds * 1000).toISOString())} → Delivered {ghStamp(o.deliveredAt)}</div>
            </div>
          ))}
        </div>
      )}
      {info.mode !== 'fixed' && d.inFlight && <div className="dcard-flight"><span className="dcard-spin" aria-hidden="true" /><b>Checking now</b> · #{d.inFlight.ref}</div>}
      {d.checkedAt && <div className="dcard-checked">Last checked {ghClock(d.checkedAt)}</div>}
      <div className="dcard-bar" aria-hidden="true"><i style={{ width: pct + '%' }} /></div>
      <div className="dcard-foot">
        <span>{d.lastOrder ? null : slow && d.held ? `${d.held} orders are waiting on ${NET_LABEL[network] || network}. Your payment stays safe.` : their ? 'From the supplier’s live tracker' : 'Usual delivery time for this network'}</span>
        <button type="button" className="dcard-why" onClick={() => setWhy(true)}>Why does data sometimes take longer?</button>
      </div>
      <TrackLookup />
      {why && <DelayExplainer onClose={() => setWhy(false)} />}
    </div>
  );
}

const DELAYS: [string, string][] = [
  ['First-time number verification', 'Some numbers need extra network verification before they receive a particular bundle for the first time.'],
  ['Network congestion', 'MTN, Telecel or AirtelTigo may have heavy traffic, which makes delivery slower.'],
  ['Network maintenance', 'Temporary or planned maintenance can interrupt data delivery.'],
  ['Supplier delays', 'Our wholesale suppliers may have server problems, maintenance or slow processing.'],
  ['Connection issues', 'A connection problem between our website, our suppliers and the networks can delay an order or its confirmation.'],
  ['Many orders at once', 'In busy periods, orders wait in a queue.'],
  ['Bundle eligibility', 'Some numbers do not qualify for some bundles because of network rules or verification.'],
  ['Incorrect phone number', 'A wrong or inactive number, or the wrong network, can make delivery fail.'],
  ['Payment confirmation', 'Mobile Money providers, banks or the payment company sometimes take longer to confirm a payment.'],
  ['Website technical issues', 'A short server or system interruption can affect an order.'],
];
export function DelayExplainer({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Why orders get delayed" onClose={onClose}>
      <div className="explain">
        <p style={{ margin: 0 }}>At RICHIE’S DATA CENTER, we aim to deliver your data as quickly as possible. Some orders take longer because of the network, the supplier or a technical issue.</p>
        <ol className="why-list">{DELAYS.map(([t, x]) => <li key={t}><b>{t}</b><p>{x}</p></li>)}</ol>
        <div className="why-do"><b>If your order is delayed</b>
          <ol><li>Check your order history.</li><li>Confirm that your phone number and network are correct.</li><li>Do not order the same bundle again while the first one is pending.</li><li>If it passes the estimated time, contact our support team with your order number.</li></ol>
          <p>If a bundle cannot be delivered, you get your money back.</p>
        </div>
        <p className="small muted" style={{ margin: 0 }}>Thank you for choosing RICHIE’S DATA CENTER.</p>
        <div className="row"><Link to="/track" className="btn btn-dark btn-sm" onClick={onClose}>Track my order</Link><Link to="/support" className="btn btn-light btn-sm" onClick={onClose}>Contact support</Link><button className="btn btn-ghost btn-sm" onClick={onClose}>Close</button></div>
      </div>
    </Modal>
  );
}

const NOTICE_KEY = 'buy-notice-ok'; const NOTICE_DAYS = 14;
/** What to know before buying. Shown once on the buying pages, and again after two weeks. */
export function BuyNotice() {
  const [open, setOpen] = useState(() => Date.now() - Number(safeStorage().get(NOTICE_KEY) || 0) > NOTICE_DAYS * 86_400_000);
  const ok = () => { safeStorage().set(NOTICE_KEY, String(Date.now())); setOpen(false); };
  if (!open) return null;
  return (
    <Modal title="Before you buy" onClose={ok}>
      <div className="bn">
        <div><IcClock aria-hidden="true" /><div><b>Delivery is not always instant</b><p>Delivery times vary. If you need MTN data right now, dial *138#.</p></div></div>
        <div><IcCard aria-hidden="true" /><div><b>No hidden charges</b><p>Pay from your wallet, with Mobile Money or by card. The price you see is the price you pay.</p></div></div>
        <div><IcList aria-hidden="true" /><div><b>Check these first</b><ul><li>Make sure the number is correct. Data delivered to a wrong number cannot be refunded.</li><li>Verify a new MTN number before you pay.</li><li>Turbonet and broadband SIMs cannot receive these bundles.</li><li>Do not order twice while the first order is pending. If both are delivered, there is no refund.</li></ul></div></div>
        <button type="button" className="btn btn-dark btn-block btn-lg" onClick={ok}>I understand</button>
      </div>
    </Modal>
  );
}

/** "Not sure about a number? Check it first": opens right here, no new page. Shows where the number stands. */
export function NumberCheckLink({ network }: { network?: string | null }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<any>(null);
  const label = network === 'TELECEL' ? 'a Telecel' : network === 'AT' ? 'an AirtelTigo' : 'an MTN';
  const run = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null); setRes(null);
    try { setRes(await post('/api/public/number-check', { phone, network: network || null })); } catch (x) { setErr(errMsg(x)); } finally { setBusy(false); }
  };
  useAskAgain(res?.state === 'checking', phone, async () => { const r = await post('/api/public/number-check', { phone, network: network || null }); setRes((cur: any) => (cur ? r : cur)); });
  return (
    <div className={`ncheck ${open ? 'open' : ''}`}>
      <button type="button" className="ncheck-link" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="ncheck-ic"><ListChecks aria-hidden="true" size={18} /></span>
        <span><b>Not sure about {label} number?</b> Check it first</span>
        <ChevronDown className="ncheck-chev" aria-hidden="true" size={18} />
      </button>
      {open && (
        <div className="ncheck-body">
          <form onSubmit={run} className="ncheck-form" noValidate>
            <input inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => { setPhone(e.target.value); setRes(null); setErr(null); }} placeholder="e.g. 0551234567" aria-label="Phone number to check" />
            <button type="submit" disabled={busy || phone.replace(/\D/g, '').length < 9}>{busy ? '…' : 'Check'}</button>
          </form>
          {err && <p className="ncheck-err" role="alert">{err}</p>}
          {res && (!res.detectedNetwork || res.detectedNetwork === 'MTN'
            ? <NumberStatusNote status={res.status} state={res.state} blocked={res.blocked} phone={res.phone} />
            : <div className="num-check is-verified" role="status"><span className="num-check-badge"><IcBadgeCheck aria-hidden="true" />Ready</span><span className="num-check-text">No verification is needed for this network. Orders are delivered normally.</span></div>)}
          <p className="ncheck-note">Verification is for MTN numbers.</p>
          <Link to="/number-check?many=1" className="ncheck-many">Check many numbers at once</Link>
        </div>
      )}
    </div>
  );
}

/** The "Instant delivery" strip, shown when a network is landing orders fast. */
export function InstantStrip({ name, minutes }: { name: string; minutes: number }) {
  return (
    <div className="instant" role="status">
      <span className="instant-ic"><Zap aria-hidden="true" size={20} strokeWidth={2.4} /></span>
      <span className="instant-tx"><b>Instant delivery</b><span>{name} orders are landing within minutes right now</span></span>
      <span className="instant-bars" aria-hidden="true"><i /><i /><i /></span>
      <span className="instant-live"><i aria-hidden="true" />Live</span>
    </div>
  );
}

/** Big data size with a small unit: 5 GB, 500 MB. */
export function SizeText({ mb, name }: { mb: number | null; name?: string }) {
  if (!mb) return <span className="size-text"><b>{name}</b></span>;
  const gb = mb >= 1024;
  const v = gb ? +(mb / 1024).toFixed(mb % 1024 ? 1 : 0) : mb;
  return <span className="size-text"><b>{v}</b><small>{gb ? 'GB' : 'MB'}</small></span>;
}
/** "No expiry", "30-day validity" from the product data. */
export function validityChip(validity: string | null | undefined, category?: string | null): string | null {
  const v = (validity || '').trim();
  if (/no\s*expiry|non[-\s]?expiry|never/i.test(v) || (!v && category === 'non_expiry')) return 'No expiry';
  const m = /^(\d+)\s*(day|days|d)$/i.exec(v);
  if (m) return `${m[1]}-day validity`;
  const w = /^(\d+)\s*(week|weeks)$/i.exec(v);
  if (w) return `${w[1]}-week validity`;
  if (v) return v;
  return category === 'daily' ? '1-day validity' : category === 'weekly' ? '7-day validity' : category === 'monthly' ? '30-day validity' : null;
}
