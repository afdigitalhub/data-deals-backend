import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from '../lib/router';
import { useShop } from '../lib/store';
import { IcWhatsApp } from './ui';
import { Sky } from '../portfolio/sky';
import { QuickAdd, Toast } from './quickadd';

export function waLink(intl: string, text: string) { return `https://wa.me/${intl}?text=${encodeURIComponent(text)}`; }

const NAV: Array<[string, string]> = [['home', 'Home'], ['about', 'About'], ['services', 'Services'], ['projects', 'Projects'], ['contact', 'Contact']];

/** The floating glass menu. The little robot sits on the section you are reading and slides along as you move. */
function Nav({ home }: { home: boolean }) {
  const [at, setAt] = useState('home');
  const bar = useRef<HTMLElement>(null); const [pos, setPos] = useState({ x: 0, w: 0 });
  useEffect(() => {
    if (!home) return;
    let raf = 0;
    const read = () => { raf = 0; const line = innerHeight * 0.4; let now = 'home'; for (const [id] of NAV) { const el = document.getElementById(id); if (el && el.getBoundingClientRect().top <= line) now = id; } if (innerHeight + scrollY > document.documentElement.scrollHeight - 140) now = 'contact'; setAt(now); };
    const on = () => { if (!raf) raf = requestAnimationFrame(read); };
    read(); addEventListener('scroll', on, { passive: true }); return () => { removeEventListener('scroll', on); cancelAnimationFrame(raf); };
  }, [home]);
  useEffect(() => {
    const put = () => { const el = bar.current?.querySelector<HTMLElement>('a.on'); setPos(el ? { x: el.offsetLeft, w: el.offsetWidth } : { x: 0, w: 0 }); };
    put(); document.fonts?.ready.then(put); addEventListener('resize', put); return () => removeEventListener('resize', put);
  }, [at, home]);
  return (
    <nav className={`pill ${home ? '' : 'plain'}`} aria-label="Main menu" ref={bar}>
      {home && pos.w > 0 && <><i className="pill-on" style={{ transform: `translateX(${pos.x}px)`, width: pos.w }} aria-hidden="true" />
        <svg className="pill-bot" style={{ transform: `translateX(${pos.x + pos.w / 2 - 15}px)` }} viewBox="0 0 30 34" width="30" height="34" aria-hidden="true">
          <g className="bob"><path d="M15 2v4" stroke="#8FB2FF" strokeWidth="2" strokeLinecap="round" /><circle cx="15" cy="2.400" r="2" fill="#4F86FF" /><rect x="4" y="6" width="22" height="16" rx="7.500" fill="#F3F7FF" /><rect x="7" y="9.500" width="16" height="9" rx="4.500" fill="#0A1440" /><g className="blink" fill="#63A0FF"><circle cx="12" cy="14" r="1.700" /><circle cx="18" cy="14" r="1.700" /></g><path d="M9.500 24h11l-2.500 7h-6Z" fill="#DCE7FF" /></g>
        </svg></>}
      {NAV.map(([id, label]) => <Link key={id} to={id === 'home' ? '/' : `/#${id}`} className={home && at === id ? 'on' : ''} aria-current={home && at === id ? 'true' : undefined} onClick={(e) => { if (id === 'home' && home) { e.preventDefault(); history.replaceState(null, '', '/'); window.scrollTo({ top: 0, behavior: 'smooth' }); } }}>{label}</Link>)}
    </nav>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  const { config, bagCount } = useShop();
  const { path } = useLocation();
  const s = config?.store; const home = path === '/';
  const intl = s?.whatsappIntl || '233597652414';
  return (
    <div className={`site ${home ? 'is-home' : 'is-inner'}`}>
      <a href="#main" className="skip">Skip to content</a>
      <Sky />
      <Nav home={home} />
      {!home && (
        <div className="subbar">
          <Link to="/shop" className={path.startsWith('/shop') || path.startsWith('/item') ? 'on' : ''}>More services</Link>
          <Link to="/track" className={path === '/track' ? 'on' : ''}>Track order</Link>
          <Link to="/my-space" className={path.startsWith('/my-space') ? 'on' : ''}>My space</Link>
          <Link to="/bag" className={path === '/bag' ? 'on' : ''} aria-label={`My order, ${bagCount} item${bagCount === 1 ? '' : 's'}`}>My order{bagCount > 0 ? <b>{bagCount}</b> : null}</Link>
        </div>
      )}
      <main id="main" key={path}>{children}</main>
      <QuickAdd />
      <Toast />

      <footer className="pf-foot">
        <div className="pf-wrap pf-foot-in">
          <div className="pf-foot-brand"><Link to="/"><img src="/icons/logo.webp" alt="" width={360} height={176} loading="lazy" />3D Interactive</Link><p>Websites and web applications by Adonle Fameye, full-stack web developer in Ghana.</p>
            <a className="pf-btn pf-glass" href={waLink(intl, 'Hello Adonle, I have a question.')} target="_blank" rel="noopener"><IcWhatsApp width={17} height={17} />WhatsApp me</a></div>
          <div><h2>Pages</h2>{NAV.map(([id, l]) => <Link key={id} to={id === 'home' ? '/' : `/#${id}`}>{l}</Link>)}<Link to="/#technologies">Technologies</Link></div>
          <div><h2>Services</h2><Link to="/#services">Websites</Link><Link to="/#services">Web applications</Link><Link to="/#services">Hosting and domains</Link><Link to="/#services">SEO and speed</Link><Link to="/shop">More services</Link></div>
          <div><h2>Help</h2><Link to="/track">Track an order</Link><Link to="/delivery">How ordering works</Link>{(config?.policies || []).map((x) => <Link key={x.slug} to={`/policy/${x.slug}`}>{x.title}</Link>)}</div>
          <div><h2>Contact</h2><a href={`tel:+${intl}`}>0597 652 414</a><a href="mailto:hizroyalliltempo@gmail.com" className="brk"><span>hizroyalliltempo<wbr />@gmail.com</span></a><span>Ghana</span></div>
        </div>
        <div className="pf-wrap pf-foot-base"><span>© {new Date().getFullYear()} 3D Interactive. Adonle Fameye.</span><span>Service photos from <a href="https://unsplash.com" target="_blank" rel="noopener">Unsplash</a></span><Link to="/admin">Staff</Link></div>
      </footer>
      {path !== '/bag' && <a className="wa-fab" href={waLink(intl, 'Hello Adonle, I have a question.')} target="_blank" rel="noopener" aria-label="Chat with me on WhatsApp"><IcWhatsApp width={26} height={26} /></a>}
    </div>
  );
}
