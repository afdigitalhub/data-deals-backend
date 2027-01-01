// Buy at your agent price: an agent or reseller buys bundles at their own cost, pays once in the cart and follows each order.
import { useEffect, useMemo, useState } from 'react';
import { get } from '../lib/api';
import { useApp } from '../lib/app-state';
import { CART_MAX, addToCart, useCart } from '../lib/cart';
import { NETWORK_META, dataSize, ghs, normalizePhone } from '../lib/format';
import { Link, navigate, useLocation } from '../lib/router';
import { NetworkPicker, PhoneInput } from '../components/BuyWidget';
import { NumberCheckLink, SizeText, validityChip } from '../components/delivery';
import { Alert, Empty, Loading, Modal, NetworkBadge, errMsg } from '../components/ui';
import { IcBox, IcCart } from '../components/icons';

interface Price { productId: number; network: string; name: string; dataMb: number | null; validity: string | null; category: string | null; costMinor: number; sellMinor: number; soldOut: boolean }
const netName = (c: string) => (c === 'AT' ? 'AirtelTigo' : NETWORK_META[c]?.name || c);
const sizeOf = (p: Price) => (p.dataMb ? dataSize(p.dataMb) : p.name);

let kept: { at: number; p: Promise<Map<number, number>> } | null = null;
const costs = () => { if (!kept || Date.now() - kept.at > 30_000) { const p = get('/api/agent/products').then((r) => new Map<number, number>(r.products.map((x: Price) => [x.productId, x.costMinor]))); p.catch(() => { kept = null; }); kept = { at: Date.now(), p }; } return kept.p; };

/** What this agent pays for each bundle, or null for everyone else (and while the store is off, when the normal price applies). */
export function useAgentCosts(): Map<number, number> | null {
  const { agent } = useApp(); const on = !!agent && agent.status === 'active' && !agent.closedReason; const [m, setM] = useState<Map<number, number> | null>(null);
  useEffect(() => { if (!on) { setM(null); return; } let live = true; costs().then((r) => { if (live) setM(r); }).catch(() => {}); return () => { live = false; }; }, [on]);
  return m;
}

export function AgentBuy() {
  const { agent } = useApp(); const { search } = useLocation(); const cart = useCart();
  const [rows, setRows] = useState<Price[] | null>(null); const [err, setErr] = useState<string | null>(null); const asked = search.get('network');
  const [net, setNet] = useState(asked || 'MTN'); const [pick, setPick] = useState<Price | null>(null); const [phone, setPhone] = useState(''); const [bad, setBad] = useState<string | null>(null); const [added, setAdded] = useState<string | null>(null);
  useEffect(() => { get('/api/agent/products').then((r) => setRows(r.products)).catch((e) => setErr(errMsg(e))); }, []);
  useEffect(() => { if (asked) setNet(asked); }, [asked]);
  const list = useMemo(() => (rows || []).filter((p) => p.network === net).sort((a, b) => (a.dataMb ?? 0) - (b.dataMb ?? 0) || a.costMinor - b.costMinor), [rows, net]);
  const off = !!agent?.closedReason;
  const add = (then: 'pay' | 'more') => {
    const n = normalizePhone(phone); if (!pick) return; if (!n) return setBad('Enter a Ghana mobile number with 10 digits.');
    if (cart.some((l) => l.phone === n)) return setBad('This number already has a bundle in your cart. One number receives one bundle at a time.');
    if (!addToCart({ productId: pick.productId, network: pick.network, dataMb: pick.dataMb, phone: n })) return setBad(`Your cart is full (${CART_MAX} bundles). Pay for it first.`);
    setAdded(`${netName(pick.network)} ${sizeOf(pick)} for ${n} is in your cart.`); setPick(null); setPhone(''); setBad(null); if (then === 'pay') navigate('/cart');
  };
  return (
    <div className="ab">
      <div className="ab-head"><h2>Buy at your agent price</h2><p className="muted">These are your own prices, not your store prices. Choose a bundle, enter the number and pay.</p></div>
      {off ? <Alert kind="warn">Your store is off, so agent prices are off too. <Link to="/agent/settings" className="link">Turn your store on</Link> to buy at your agent price.</Alert> : err ? <Alert>{err}</Alert> : !rows ? <Loading /> : (
        <>
          <NetworkPicker value={net} onChange={(c) => { setNet(c); setAdded(null); }} />
          {added && <div className="ab-added" role="status">{added}</div>}
          {list.length === 0 ? <Empty icon={<IcBox />} title={`No ${netName(net)} bundles now`}>Choose another network above.</Empty> : (
            <ul className="ab-list">
              {list.map((p) => { const chip = validityChip(p.validity, p.category); const gain = p.sellMinor - p.costMinor; return (
                <li key={p.productId} className={`ab-row${p.soldOut ? ' is-out' : ''}`} data-net={p.network}>
                  <div className="ab-size"><SizeText mb={p.dataMb} name={p.name} />{chip && <span>{chip}</span>}</div>
                  <div className="ab-price"><b>{ghs(p.costMinor)}</b><span>{gain > 0 ? `Store: ${ghs(p.sellMinor)}` : 'Same as store'}</span></div>
                  {p.soldOut ? <span className="ab-out">Out of stock</span> : <button className="btn btn-yellow btn-sm" aria-label={`Buy ${sizeOf(p)} for ${ghs(p.costMinor)}`} onClick={() => { setPick(p); setBad(null); setAdded(null); }}>Buy</button>}
                </li>); })}
            </ul>
          )}
          <p className="small muted ab-foot">Buying many at once? <Link to="/bulk" className="link">Use Bulk orders</Link>. It uses your agent price too.</p>
          <NumberCheckLink network={net} />
          {cart.length > 0 && <Link to="/cart" className="ab-cart"><IcCart width={20} height={20} /><span>{cart.length} bundle{cart.length === 1 ? '' : 's'} in your cart</span><b>Pay now</b></Link>}
        </>
      )}
      {pick && (
        <Modal title={`${netName(pick.network)} ${sizeOf(pick)}`} onClose={() => setPick(null)}>
          <div className="store-modal" data-net={pick.network}>
            <div className="ab-sum"><NetworkBadge code={pick.network} /><span>You pay</span><b>{ghs(pick.costMinor)}</b></div>
            <label className="step-label" htmlFor="ab-phone" style={{ display: 'block' }}>Number to receive the data</label>
            <div style={{ marginBottom: 14 }}><PhoneInput id="ab-phone" value={phone} onChange={(v) => { setPhone(v); setBad(null); }} network={pick.network} /></div>
            {bad && <div style={{ marginBottom: 12 }}><Alert>{bad}</Alert></div>}
            <button className="btn btn-yellow btn-block btn-lg" onClick={() => add('pay')}>Continue to pay</button>
            <button className="btn btn-light btn-block" style={{ marginTop: 8 }} onClick={() => add('more')}>Add to cart and choose another</button>
            <p className="tiny muted" style={{ textAlign: 'center', margin: '10px 0 0' }}>Pay with your wallet, Mobile Money or card on the next page.</p>
          </div>
        </Modal>
      )}
    </div>
  );
}
