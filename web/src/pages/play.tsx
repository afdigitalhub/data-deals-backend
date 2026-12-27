import { useApp } from '../lib/app-state';
import { ghs } from '../lib/format';
import { Link, usePageTitle } from '../lib/router';
import { SiteLayout } from '../components/layout';
import { DataRun } from '../game/DataRun';

/** The game, free for everyone. Prizes only come with an order: see OrderSpinCard. */
export function PlayPage() {
  usePageTitle('Data Run');
  const { config } = useApp(); const prizes = config?.spinOn !== false && config?.offers?.spin !== false; const min = config?.spinMinOrderMinor;
  return (
    <SiteLayout>
      <div className="container drun-page">
        <div className="drun-side"><h1>Data Run</h1><p>Run from the bull, dodge what is on the road and collect the coins. Finish a level to reach the next town.</p>
          {prizes && <div className="drun-prize"><b>Play for a prize</b><p>After you buy data{min ? ` of ${ghs(min)} or more` : ''}, you can play on your order page. Finish level 1 and your prize opens. One prize for each order, and not every order wins.</p><Link to="/data-bundles" className="btn btn-dark">Buy data</Link></div>}
          <p className="drun-free">This page is free practice, so it gives no prize.</p></div>
        <DataRun />
      </div>
    </SiteLayout>
  );
}
