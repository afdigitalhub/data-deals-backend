// Shaizy's own page: aigdatasolution.com/shaizy. Easy to find, and easy to send to a customer.
import { useApp } from '../lib/app-state';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { AssistantView } from '../components/Assistant';

export function ShaizyPublicPage() {
  usePageTitle('Ask Shaizy');
  const { config, user } = useApp();
  const team = (said: string) => window.dispatchEvent(new CustomEvent('dd-open-chat', { detail: { team: true, said } }));
  if (config && config.shaizyOn === false) return <SiteLayout><div className="container section"><h1>Ask us</h1><p>Our team will help you.</p><button type="button" className="btn btn-dark" onClick={() => team('')}>Chat with our team</button></div></SiteLayout>;
  return (
    <SiteLayout>
      <div className="container szp">
        <div className="szp-head"><h1>Ask Shaizy</h1><p>Check an order, see prices, get help. You get an answer at once.</p>{user && user.role !== 'customer' && <Link to="/admin/shaizy" className="link">Open the owner’s Shaizy</Link>}</div>
        <div className="szp-chat"><AssistantView onTeam={team} onNavigate={() => {}} /></div>
      </div>
    </SiteLayout>
  );
}
export default ShaizyPublicPage;
