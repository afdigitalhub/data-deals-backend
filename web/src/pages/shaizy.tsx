// Shaizy's own page: aigdatasolution.com/shaizy. Easy to find, and easy to send to a customer.
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../lib/app-state';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { AssistantView } from '../components/Assistant';

export function ShaizyPublicPage() {
  usePageTitle('Ask Shaizy');
  const { config, user } = useApp();
  // The chat fills what is left of the screen, so the box to type in is always in view and nobody has to scroll to find it.
  const chat = useRef<HTMLDivElement>(null); const [h, setH] = useState<number | null>(null);
  useEffect(() => {
    const fit = () => { const el = chat.current; if (!el || document.documentElement.classList.contains('kb-open')) return; const nav = document.querySelector('.bottom-nav') as HTMLElement | null; const low = nav && getComputedStyle(nav).display !== 'none' ? nav.offsetHeight : 0;
      setH(Math.max(320, Math.min(760, window.innerHeight - (el.getBoundingClientRect().top + window.scrollY) - low - 12)) / (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ts')) || 1)); };
    fit(); const t = setTimeout(fit, 400); window.addEventListener('resize', fit); return () => { clearTimeout(t); window.removeEventListener('resize', fit); };
  }, [config?.shaizyOn, user?.id]);
  const team = (said: string) => window.dispatchEvent(new CustomEvent('dd-open-chat', { detail: { team: true, said } }));
  if (config && config.shaizyOn === false) return <SiteLayout><div className="container section"><h1>Ask us</h1><p>Our team will help you.</p><button type="button" className="btn btn-dark" onClick={() => team('')}>Chat with our team</button></div></SiteLayout>;
  return (
    <SiteLayout>
      <div className="container szp">
        <div className="szp-head"><h1>Ask Shaizy</h1><p>Check an order, see prices, get help. You get an answer at once.</p>{user && user.role !== 'customer' && <Link to="/admin/shaizy" className="link">Open the owner’s Shaizy</Link>}</div>
        <div className="szp-chat" ref={chat} style={h ? { height: h, minHeight: 0 } : undefined}><AssistantView onTeam={team} onNavigate={() => {}} /></div>
      </div>
    </SiteLayout>
  );
}
export default ShaizyPublicPage;
