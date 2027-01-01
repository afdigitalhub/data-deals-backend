import { useEffect, useMemo, useState } from 'react';
import { useApp, type Product } from '../lib/app-state';
import { validityText, CATEGORY_LABEL, NETWORK_META, dataSize, ghs, lineName, normalizePhone } from '../lib/format';
import { Link, navigate, useLocation, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { BuyWidget, PhoneInput, checkoutUrl, productLabel } from '../components/BuyWidget';
import { Alert, Empty, Modal, NetText, NetworkBadge } from '../components/ui';
import { IcArrow, IcBolt, IcGlobe, IcHeadset, IcList, IcPhone, IcSearch, IcShield, IcStore, IcTag, IcWifi } from '../components/icons';
import { FreeDataButton } from '../components/FreeData';
import { BreakNews, NetworkBreak } from '../components/NetworkBreak';
import { GiftWelcome, ReferCard } from '../components/ReferGift';
import { DeliveryCard, NumberCheckLink, SizeText, validityChip } from '../components/delivery';
import { useDelivery } from '../lib/delivery';
import { ChannelCard } from '../components/layout';
import { FlyerSlider } from '../components/FlyerSlider';
import { Marquee } from '../components/Marquee';
import { useInstall } from '../components/InstallBanner';
import { HeroTracker } from '../components/HeroTracker';
import { HowToBuyDemo } from '../components/HowToBuyDemo';

import { todaysPeople, ownPhotos } from '../lib/people';
const STOCK_PEOPLE = todaysPeople();
/** The owner's own welcome photos when added in Admin, otherwise today's stock photos. */
function useHeroPeople() { const { config } = useApp(); const own = config?.homepage?.heroPhotos; return own?.length ? ownPhotos(own) : STOCK_PEOPLE; }

/** Headline with its last two words in gold. */
function HeadlineText({ text }: { text: string }) {
  const w = text.trim().split(/\s+/);
  if (w.length < 3) return <>{text}</>;
  return <>{w.slice(0, -2).join(' ')} <em>{w.slice(-2).join(' ')}</em></>;
}

function HeroPhoto({ w, h, fetchPriority }: { w: number; h: number; fetchPriority?: 'high' | 'low' }) {
  const HERO_PEOPLE = useHeroPeople();
  const { config } = useApp();
  const [i, setI] = useState(0);
  const [bad, setBad] = useState<number[]>([]);
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') setI((n) => n + 1); }, 4000);
    return () => clearInterval(t);
  }, []);
  const ok = HERO_PEOPLE.map((_, k) => k).filter((k) => !bad.includes(k));
  const cur = ok.length ? ok[i % ok.length] : -1;
  if (config?.homepage?.heroPhotosOff) return null;
  if (cur < 0) return <img src="https://images.unsplash.com/photo-1645736593731-4eef033ac37a?fit=crop&crop=faces%2Ctop&fm=jpg&q=70&w=720&h=720" alt="A smiling customer" width={w} height={h} />;
  return (
    <div className="hero-rotor">
      {HERO_PEOPLE.map((p, k) => (
        <img key={p.id} className={k === cur ? 'on' : ''} src={(p as any).src || `https://images.unsplash.com/${p.id}?fit=crop&crop=faces%2Ctop&fm=jpg&q=70&w=${w}&h=${h}`} alt={k === cur ? p.alt : ''} aria-hidden={k !== cur} width={w} height={h} decoding="async" loading={k === 0 ? 'eager' : 'lazy'} fetchPriority={k === 0 ? fetchPriority : 'low'} onError={() => setBad((x) => (x.includes(k) ? x : [...x, k]))} />
      ))}
    </div>
  );
}

/** Laptop-size row of today's five real photos. Hidden on phones, where the single rotating photo is used. */
function FacesStrip() {
  const HERO_PEOPLE = useHeroPeople();
  const { config } = useApp();
  const [bad, setBad] = useState<string[]>([]);
  const list = HERO_PEOPLE.filter((p) => !bad.includes(p.id));
  if (!list.length || config?.homepage?.heroPhotosOff) return null;
  return (
    <section className="container home-faces" aria-label="People who use AIG Data Solution">
      <div className="faces-head">
        <h2>Cheap data for everyone in Ghana</h2>
        <p>Students, traders, workers and families. Pick your network, pay with Mobile Money, done in minutes.</p>
      </div>
      <div className="faces-row">
        {list.map((p, k) => (
          <figure className="face" key={p.id} style={{ animationDelay: `${k * 90}ms` }}>
            <img src={(p as any).src || `https://images.unsplash.com/${p.id}?fit=crop&crop=faces%2Ctop&fm=jpg&q=75&w=520&h=700`} alt={p.alt} width={520} height={700} loading="lazy" decoding="async" onError={() => setBad((b) => [...b, p.id])} />
          </figure>
        ))}
      </div>
    </section>
  );
}

export function HomePage() {
  usePageTitle('AIG Data Solution | Cheap data for MTN, AirtelTigo and Telecel');
  const { user, userLoaded, products, loadProducts, config, agent, agentPhone } = useApp();
  const hp = config?.homepage;
  useEffect(() => { loadProducts().catch(() => {}); }, [loadProducts]);
  // Premium depth: the network tiles and hero picture tilt toward the mouse, a finger on the screen, or the phone's own tilt.
  // Moves only when the person touches or tilts, so it also works with reduced motion. (Phones that need a permission for motion sensors simply keep the touch and idle effects.)
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const els = Array.from(document.querySelectorAll<HTMLElement>('[data-tilt]'));
    const cleanups: (() => void)[] = [];
    const set = (el: HTMLElement, x: number, y: number) => { const max = Number(el.dataset.tilt) || 8; el.style.setProperty('--ry', `${(x * max).toFixed(2)}deg`); el.style.setProperty('--rx', `${(-y * max).toFixed(2)}deg`); };
    els.forEach((el) => {
      let raf = 0;
      const move = (e: PointerEvent) => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => { const r = el.getBoundingClientRect(); set(el, (e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5); });
      };
      const leave = () => { cancelAnimationFrame(raf); set(el, 0, 0); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerdown', move); el.addEventListener('pointerleave', leave); el.addEventListener('pointerup', leave); el.addEventListener('pointercancel', leave);
      cleanups.push(() => { cancelAnimationFrame(raf); el.removeEventListener('pointermove', move); el.removeEventListener('pointerdown', move); el.removeEventListener('pointerleave', leave); el.removeEventListener('pointerup', leave); el.removeEventListener('pointercancel', leave); });
    });
    // Phone tilt: the whole row leans a little the way the phone leans.
    if (matchMedia('(pointer: coarse)').matches && typeof DeviceOrientationEvent !== 'undefined' && typeof (DeviceOrientationEvent as any).requestPermission !== 'function') {
      let last = 0;
      const tilt = (e: DeviceOrientationEvent) => {
        const now = performance.now(); if (now - last < 40) return; last = now;
        const x = Math.max(-1, Math.min(1, (e.gamma ?? 0) / 25)) / 2; const y = Math.max(-1, Math.min(1, ((e.beta ?? 45) - 45) / 25)) / 2;
        els.forEach((el) => set(el, x, y));
      };
      window.addEventListener('deviceorientation', tilt);
      cleanups.push(() => window.removeEventListener('deviceorientation', tilt));
    }
    return () => cleanups.forEach((c) => c());
  }, []);
  const popular = useMemo(() => {
    const data = (products || []).filter((p) => p.kind === 'data' && !p.soldOut);
    return ['MTN', 'AT', 'TELECEL'].flatMap((n) => data.filter((p) => p.network === n).slice(0, 2));
  }, [products]);
  return (
    <SiteLayout onYellow>
      <div className="container nbreak-home"><BreakNews /></div>
      <div className="container rgift-home"><ReferCard /></div>
      <Marquee />
      <section className="home-hero">
        <div className="container home-hero-inner">
          <div className="home-hero-copy">
            <p className="home-kicker"><NetText tone="light">{hp?.kicker ?? 'MTN · AirtelTigo · Telecel'}</NetText></p>
            <h1 className="hero-h1"><HeadlineText text={hp?.headline || 'Buy cheap data in seconds'} /></h1>
            <p className="home-lead">{hp?.lead ?? 'Pay with MoMo or card. Data in minutes.'}</p>
            <div className="home-quick">{!agent && <AgentInvite />}<InstallInvite /></div>
            <HeroTracker />
            <p className="hero-trust"><span>MoMo or card, secured by Paystack</span><span>Chat or WhatsApp support, every day</span></p>
            <FreeDataButton />
          </div>
          <div className="home-photo">
            <HeroPhoto w={780} h={975} fetchPriority="high" />
            <div className="home-caption">
              <p className="home-caption-kicker">Built in Wa, for all of Ghana</p>
              <h2>Three steps. Done in minutes.</h2>
              <p>No account needed. Every order is tracked live.</p>
            </div>
            <ul className="slip-stack" aria-label="How buying works">
              <li className="slip slip-1">Pick your network</li>
              <li className="slip slip-2">Type the number</li>
              <li className="slip slip-3">Pay with Mobile Money</li>
              <li className="slip slip-top"><b>Data in minutes</b><span>MTN, Telecel, AirtelTigo</span></li>
            </ul>
          </div>
          <BuyWidget />
        </div>
      </section>
      <FacesStrip />
      <section className="home-sec"><div className="container"><ChannelCard /></div></section>
      {!!hp?.flyers?.length && <section className="home-sec"><div className="container"><FlyerSlider /></div></section>}

      {hp?.banner && (
        <section className="home-sec home-sec-banner">
          <div className="container">
            <div className={`home-banner ${hp.banner.imageUrl ? 'has-img' : ''}`}>
              {hp.banner.imageUrl && <img src={hp.banner.imageUrl} alt="" />}
              <div className="home-banner-text"><b>{hp.banner.title}</b>{hp.banner.text && <span>{hp.banner.text}</span>}</div>
              {hp.banner.ctaLabel && hp.banner.ctaUrl && (hp.banner.ctaUrl.startsWith('/') ? <Link to={hp.banner.ctaUrl} className="btn btn-yellow">{hp.banner.ctaLabel}</Link> : <a href={hp.banner.ctaUrl} className="btn btn-yellow" rel="noopener noreferrer" target="_blank">{hp.banner.ctaLabel}</a>)}
            </div>
          </div>
        </section>
      )}

      <section className="home-sec">
        <div className="container">
          <div className="home-sec-head"><h2>Popular bundles</h2><Link to="/data-bundles" className="link small">All prices</Link></div>
          {products === null ? <div className="bcard-grid">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 84 }} />)}</div>
            : popular.length ? <div className="bcard-grid">{popular.map((p) => <BundleCard key={p.id} p={p} />)}</div>
            : <div className="card-soft"><Empty icon={<IcWifi />} title="Bundles are being set up">Prices will appear here as soon as they are approved for sale.</Empty></div>}
        </div>
      </section>

      <section className="home-sec">
        <div className="container">
          <div className="home-sec-head"><div><h2>Why buy here</h2></div></div>
          <div className="why-list">
            <div><span className="why-n">01</span><b>Sent when you pay</b></div>
            <div><span className="why-n">02</span><b>Pay your way</b><p>MoMo or card.</p></div>
            <div><span className="why-n">03</span><b>We check the number first</b></div>
            <div><span className="why-n">04</span><b>A person answers</b><p>Chat or WhatsApp.</p></div>
          </div>
        </div>
      </section>

      <section className="home-sec demo-section">
        <div className="container"><HowToBuyDemo /></div>
      </section>


      <section className="home-sec">
        <div className="container">
          <div className="agent-cta">
            <div className="agent-cta-text">
              <h2>Sell data. Keep the profit.</h2>
              <p>Your own store, your own prices.</p>
            </div>
            <div className="agent-cta-actions">
              <Link to="/agent" className="btn btn-yellow">{agent ? 'Open my store' : !user && agentPhone ? 'Agent login' : 'Become an agent'}</Link>
              <Link to="/agent#how" className="btn btn-on-dark">How it works</Link>
              {config?.communityOn !== false && <Link to="/community" className="btn btn-on-dark">Agent community</Link>}
            </div>
          </div>
        </div>
      </section>

      <section className="home-sec home-sec-last">
        <div className="container home-account">
          <div><h2>Keep your numbers and receipts</h2><p className="muted" style={{ margin: 0 }}>A free account keeps your orders and wallet in one place.</p></div>
          <div className="row">{!user && agentPhone ? <Link to="/login" className="btn btn-dark">Log in</Link> : <Link to="/register" className="btn btn-dark">Create free account</Link>}<Link to="/track" className="btn btn-outline">Track an order</Link></div>
        </div>
      </section>
    </SiteLayout>
  );
}

/** One tap to put the site on the phone like an app. Phones that cannot do it in one tap get the short steps. */
function InstallInvite() {
  const { standalone, canPrompt, install } = useInstall(); const [done, setDone] = useState(false);
  if (standalone || done) return null;
  return <Link to="/app" className="store-many home-agent" onClick={(e) => { if (canPrompt) { e.preventDefault(); void install().then((ok) => ok && setDone(true)); } }}><IcPhone width={22} height={22} /><span><b>Install our app</b><small>Buy from your home screen</small></span></Link>;
}
/** Straight from the home page to the one form that opens a store. */
function AgentInvite() {
  const { agent, user, agentPhone } = useApp(); const mine = (!!agent && agent.status !== 'rejected') || (!user && agentPhone);
  return <Link to="/agent" className="store-many home-agent"><IcStore width={22} height={22} /><span><b>{mine ? (user ? 'My store' : 'Agent login') : 'Become an agent'}</b><small>{mine ? 'Open your dashboard' : 'Open your own store'}</small></span></Link>;
}

export function BundleCard({ p, onBuy }: { p: Product; onBuy?: () => void }) {
  const chip = validityChip(p.validity, p.category);
  return (
    <div className={`bcard${p.soldOut ? ' is-out' : ''}`} data-net={p.network}>
      <div className="bcard-top"><NetworkBadge code={p.network} size="sm" /><span className="bcard-net">{p.category === 'express' ? lineName(p) : <NetworkName code={p.network} />}</span></div>
      <SizeText mb={p.dataMb} name={p.name} />
      {chip && <span className="bcard-chip">{chip}</span>}
      <div className="bcard-bottom">
        <b className="bcard-price">{ghs(((p as any).customerPriceMinor ?? p.priceMinor ?? 0) + p.feeMinor)}</b>
        {(p as any).yourCostMinor != null && <span className="tiny muted bcard-own">You pay {ghs((p as any).yourCostMinor)} (your cost)</span>}
        {p.soldOut ? <span className="bcard-out">Out of stock</span> : <button className="btn btn-yellow btn-sm" onClick={onBuy || (() => navigate(`/data-bundles?network=${p.network}&buy=${p.id}`))} aria-label={`Buy ${p.category !== 'express' && p.dataMb ? dataSize(p.dataMb) : p.name} for ${ghs((p.priceMinor || 0) + p.feeMinor)}`}>Buy</button>}
      </div>
    </div>
  );
}
const NetworkName = ({ code }: { code: string }) => <>{code === 'AT' ? 'AirtelTigo' : NETWORK_META[code]?.name || code}</>;

export function AirtimePage() {
  usePageTitle('Buy Airtime Online | MTN, Telecel, AT');
  return (
    <SiteLayout>
      <div className="container air-page"><div className="page-head"><div className="eyebrow">Airtime</div><h1>Buy airtime for any network</h1><p className="muted" style={{ maxWidth: '52ch' }}>Top up yourself or someone else on MTN, Telecel or AT. Choose the amount, pay with Mobile Money or card, and follow the delivery live.</p></div>
      <div className="air-form">
        <BuyWidget initialMode="airtime" />
      </div></div>
    </SiteLayout>
  );
}

export function DataBundlesPage() {
  usePageTitle('Data Bundles | MTN, Telecel, AT');
  const { products, loadProducts, config } = useApp();
  const { search } = useLocation();
  const [network, setNetwork] = useState<string>(search.get('network') || 'MTN');
  const [cat, setCat] = useState('all');
  const delivery = useDelivery();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'price' | 'size'>('price');
  const [buying, setBuying] = useState<Product | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => { loadProducts().catch(() => setErr(true)); }, [loadProducts]);
  useEffect(() => {
    const id = Number(search.get('buy'));
    if (id && products) { const p = products.find((x) => x.id === id); if (p) setBuying(p); }
  }, [search, products]);

  const list = useMemo(() => {
    let l = (products || []).filter((p) => p.kind === 'data' && p.network === network);
    if (cat !== 'all') l = l.filter((p) => p.category === cat);
    if (q.trim()) { const s = q.trim().toLowerCase(); l = l.filter((p) => `${p.name} ${dataSize(p.dataMb)} ${p.validity || ''}`.toLowerCase().includes(s)); }
    return [...l].sort((a, b) => (sort === 'price' ? (a.priceMinor || 0) - (b.priceMinor || 0) : (a.dataMb || 0) - (b.dataMb || 0)));
  }, [products, network, cat, q, sort]);
  const cats = useMemo(() => Array.from(new Set((products || []).filter((p) => p.kind === 'data' && p.network === network).map((p) => p.category))), [products, network]);

  return (
    <SiteLayout>
      <div className="container page-head"><h1>Pick a bundle</h1><GiftWelcome /></div>
      <div className="container buy-page" style={{ paddingBottom: 40 }}>
        <div className="buy-top">
        <div className="nets" style={{ maxWidth: 520 }} role="tablist" aria-label="Network">
          {(config?.networks || []).map((n) => (
            <button key={n.code} role="tab" aria-selected={network === n.code} data-net={n.code} className={`net ${network === n.code ? 'active' : ''}`} onClick={() => { setNetwork(n.code); setCat('all'); }}>
              <NetworkBadge code={n.code} />{NETWORK_META[n.code]?.name || n.name}
            </button>
          ))}
        </div>
        <div className="buy-aside">
          <DeliveryCard network={network} info={delivery} />
          <div className="buy-links">
            <NumberCheckLink network={network} />
            <Link to="/bulk" className="ncheck-link"><IcList aria-hidden="true" /><span><b>Buying for many numbers?</b> Bulk orders</span><IcArrow aria-hidden="true" width={16} height={16} /></Link>
          </div>
        </div>
        </div>
        <NetworkBreak code={network} list={products} onPick={(c) => { setNetwork(c); setCat('all'); }} />
        <div className="row buy-find" style={{ marginBottom: 16 }}>
          <div className="filters" style={{ flex: '1 1 260px' }}>
            {['all', ...['daily', 'weekly', 'monthly', 'non_expiry', 'other'].filter((c) => cats.includes(c))].map((c) => (
              <button key={c} className={`chip ${cat === c ? 'active' : ''}`} onClick={() => setCat(c)}>{c === 'all' ? 'All' : CATEGORY_LABEL[c]}</button>
            ))}
            {network === 'MTN' && config?.expressOn && <Link to="/express" className="chip exp-chip">MTN Express<IcArrow aria-hidden="true" width={14} height={14} /></Link>}
            {network === 'MTN' && config?.instantOn && <Link to="/instant" className="chip exp-chip">MTN Instant<IcArrow aria-hidden="true" width={14} height={14} /></Link>}
          </div>
          <div className="row" style={{ flex: '1 1 300px', justifyContent: 'flex-end' }}>
            <div className="input-group" style={{ flex: 1, maxWidth: 260 }}>
              <input className="input" style={{ minHeight: 42 }} placeholder="Search e.g. 5GB" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search bundles" />
              <span className="addon" style={{ right: 12 }}><IcSearch width={18} height={18} /></span>
            </div>
            <select className="select" style={{ width: 'auto', minHeight: 42 }} value={sort} onChange={(e) => setSort(e.target.value as 'price' | 'size')} aria-label="Sort">
              <option value="price">Lowest price</option><option value="size">Smallest size</option>
            </select>
          </div>
        </div>
        {err && <Alert>We couldn't load bundles. Check your connection and refresh.</Alert>}
        {products === null && !err ? <div className="bcard-grid">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 84 }} />)}</div>
          : list.length ? <div className="bcard-grid one-net">{list.map((p) => <BundleCard key={p.id} p={p} onBuy={() => setBuying(p)} />)}</div>
          : <div className="card-soft"><Empty icon={<IcWifi />} title={`No ${NETWORK_META[network]?.name} bundles on sale yet`}>Bundles appear here once their prices are approved. Try another network or check back soon.</Empty></div>}
      </div>
      {buying && <QuickBuy product={buying} onClose={() => { setBuying(null); if (search.get('buy')) navigate(`/data-bundles?network=${network}`, { replace: true }); }} />}
    </SiteLayout>
  );
}

export function QuickBuy({ product, onClose }: { product: Product; onClose: () => void }) {
  const { config } = useApp();
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const n = normalizePhone(phone);
  return (
    <Modal title={`${productLabel(product)} · ${NETWORK_META[product.network]?.name}`} onClose={onClose}>
      <p className="muted small" style={{ marginTop: 0 }}>Price <b>{ghs((product.priceMinor || 0) + product.feeMinor)}</b></p>
      <label className="step-label" htmlFor="qb-phone" style={{ display: 'block' }}>{NETWORK_META[product.network]?.name} number that gets the data</label>
      <PhoneInput id="qb-phone" value={phone} onChange={setPhone} network={product.network} />
      {err && <div style={{ marginTop: 10 }}><Alert>{err}</Alert></div>}
      <button className="btn btn-yellow btn-block btn-lg" style={{ marginTop: 16 }} onClick={() => { if (!n) return setErr('Enter a valid Ghana mobile number'); navigate(checkoutUrl({ productId: product.id, network: product.network, phone: n })); }}>Continue to checkout</button>
    </Modal>
  );
}

export function RatesPage() {
  usePageTitle('Rates & Prices');
  const { products, loadProducts, config } = useApp();
  const [err, setErr] = useState(false);
  useEffect(() => { loadProducts().catch(() => setErr(true)); }, [loadProducts]);
  return (
    <SiteLayout>
      <div className="container page-head"><div className="eyebrow">Rates</div><h1>Current prices</h1><p className="muted">Prices shown are exactly what you pay at checkout, including any service fee. Only products currently on sale are listed.</p></div>
      <div className="container" style={{ paddingBottom: 40 }}>
        {err && <Alert>We couldn't load prices. Please refresh.</Alert>}
        {products === null && !err ? <div className="skeleton" style={{ height: 240 }} /> : (
          <div className="grid-3">
            {(config?.networks || []).map((n) => {
              const data = (products || []).filter((p) => p.network === n.code && p.kind === 'data');
              const air = (products || []).find((p) => p.network === n.code && p.kind === 'airtime');
              return (
                <div className="card" key={n.code}>
                  <div className="row" style={{ marginBottom: 12 }}><NetworkBadge code={n.code} /><h3 style={{ margin: 0 }}>{NETWORK_META[n.code]?.name}</h3></div>
                  {data.length === 0 && !air && <p className="muted small">Not on sale yet.</p>}
                  {data.length > 0 && (
                    <table className="table" style={{ marginBottom: 12 }}>
                      <thead><tr><th>Bundle</th><th>Validity</th><th className="num">Price</th></tr></thead>
                      <tbody>{data.map((p) => <tr key={p.id}><td><b>{p.dataMb ? dataSize(p.dataMb) : p.name}</b></td><td className="muted">{p.validity || CATEGORY_LABEL[p.category]}</td><td className="num"><b>{ghs((p.priceMinor || 0) + p.feeMinor)}</b></td></tr>)}</tbody>
                    </table>
                  )}
                  {air && <p className="small" style={{ margin: 0 }}><b>Airtime:</b> {ghs(air.airtimeMinMinor)} – {ghs(air.airtimeMaxMinor)}{air.airtimeFeeBps ? ` · ${(air.airtimeFeeBps / 100).toFixed(2)}% service fee` : ' · no service fee'}</p>}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </SiteLayout>
  );
}
