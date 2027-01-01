// Refer friends, get free data: the card on the home page and in a customer's account, and the page behind it. Never shown to agents.
import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { Link } from '../lib/router';
import { IcArrow, IcCheck, IcGift, IcUser, IcWhatsApp } from './icons';
import { PrizeClaim } from './PrizeClaim';
import { CopyButton } from './ui';

const NAME: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AirtelTigo' };
const size = (mb: number) => (mb >= 1024 ? `${mb / 1024}GB` : `${mb}MB`);

export function ReferCard() {
  const { config, agent, agentKnown, user, userLoaded } = useApp(); const g = config?.referGift;
  // Agents and resellers never see it. The owner and the team do, even with a store of their own, so they can check it.
  const staff = !!user && user.role !== 'customer'; if (!g || !userLoaded || (user && !staff && (!agentKnown || agent))) return null;
  return (
    <section className="rgift" aria-label="Refer friends">
      <span className="rgift-ic" aria-hidden="true"><IcGift width={26} height={26} /></span>
      <div className="rgift-t"><em>{size(g.dataMb)} reward</em><b>Refer {g.friends} friends, get {size(g.dataMb)} free</b><p>When {g.friends} new friends join with your link and buy{g.minOrderMinor > 0 ? ` ${ghs(g.minOrderMinor)} or more` : ''}, you win {size(g.dataMb)} {NAME[g.network] ?? g.network} data.</p></div>
      <Link to="/rewards/refer" className="rgift-btn">Get my link<IcArrow width={18} height={18} aria-hidden="true" /></Link>
    </section>
  );
}

export function GiftPanel({ g, code, link }: { g: any; code: string; link: string }) {
  const prize = `${size(g.dataMb)} ${NAME[g.network] ?? g.network}`; const left = g.friends - g.have;
  const text = `I buy my data on AIG Data. Sign up with my link and buy yours: ${link}`;
  const min = g.minOrderMinor > 0 ? ` of ${ghs(g.minOrderMinor)} or more` : '';
  return (
    <>
      {g.gifts.map((x: any) => (
        <div key={x.id} className="card rgift-won">
          <b className="rgift-won-h"><IcGift width={20} height={20} aria-hidden="true" />You won {x.label} free</b>
          {x.resting && x.claim.state === 'ready' ? <p className="small muted">{x.label.split(' ').slice(1).join(' ')} data is taking a short break. Your gift is safe. Come back and claim it when the network is back.</p>
            : <PrizeClaim prize={x.claim} url={`/api/rewards/gifts/${x.id}/claim`} label={x.label} />}
        </div>
      ))}
      <section className="rgp" aria-label={`Refer ${g.friends} friends, get ${prize} free`}>
        <div className="rgp-top">
          <div className="rgp-head">
            <h2>Refer {g.friends} friends, get {prize} free</h2>
            <span className="rgp-ticket" aria-hidden="true"><b>{size(g.dataMb)}</b><i>{NAME[g.network] ?? g.network}</i></span>
          </div>
          {g.friends <= 6 ? (
            <div className="rgp-track" role="progressbar" aria-valuemin={0} aria-valuemax={g.friends} aria-valuenow={g.have} aria-label="Friends who bought">
              {Array.from({ length: g.friends }, (_, i) => <span key={i} className={i < g.have ? 'on' : i === g.have ? 'next' : ''}><i>{i < g.have ? <IcCheck width={20} height={20} /> : <IcUser width={20} height={20} />}</i><small>Friend {i + 1}</small></span>)}
              <span className="end"><i><IcGift width={22} height={22} /></i><small>{size(g.dataMb)} free</small></span>
            </div>
          ) : <div className="rgp-bar" role="progressbar" aria-valuemin={0} aria-valuemax={g.friends} aria-valuenow={g.have} aria-label="Friends who bought"><i style={{ width: `${Math.round((g.have / g.friends) * 100)}%` }} /></div>}
          <p className="rgp-count"><b>{g.have} of {g.friends} friends bought.</b> {left} more to win.</p>
        </div>
        <div className="rgp-body">
          <a className="btn btn-whatsapp btn-block btn-lg" href={`https://wa.me/?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer"><IcWhatsApp width={20} height={20} aria-hidden="true" />Share on WhatsApp</a>
          <dl className="rgp-share">
            <div><dt>Your link</dt><dd className="is-link">{link.replace(/^https?:\/\//, '')}</dd><CopyButton text={link} label="Copy link" /></div>
            <div><dt>Your code</dt><dd className="is-code">{code}</dd><CopyButton text={code} label="Copy code" /></div>
          </dl>
        </div>
      </section>
      <h2 className="rw-h2">How it works</h2>
      <ol className="rgift-how">
        <li><b>Share your link</b><span>Send it to friends who have never bought here.</span></li>
        <li><b>They sign up and buy</b><span>A friend counts when their bundle{min} is delivered.</span></li>
        <li><b>You claim your data</b><span>After {g.friends} friends, choose the number to get your {prize}. Then you can start again.</span></li>
      </ol>
    </>
  );
}
