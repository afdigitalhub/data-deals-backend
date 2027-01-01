// TEMPO checks one of Adonle's websites the way a customer meets it, and says in plain words what is right and what is wrong.
// Only open pages are read. No password, no customer details and nothing is changed there.
import { q } from '../db/pool.js';
import { SITE_KEYS, type SiteKey } from '../../shared/tempo.js';

const BASE: Record<SiteKey, { name: string; url: string; data: boolean }> = { aig: { name: "Mohammed's site, AIG Data", url: 'https://aigdatasolution.com', data: true }, rdc: { name: "Richard's site, Richie's Data Center", url: 'https://richiesdata.com', data: true }, academy: { name: 'AF Digital Hub Academy', url: 'https://afdigitalhubacademy.com', data: false }, mine: { name: 'your 3D Interactive site', url: 'https://threed-interactive-shop.onrender.com', data: false } };
const NET: Record<string, string> = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AirtelTigo' };
const root = (k: SiteKey) => (process.env[`REPORT_URL_${k.toUpperCase()}`] || BASE[k].url);
const opt = (ms: number) => ({ signal: AbortSignal.timeout(ms), headers: { 'User-Agent': 'TEMPO site check' } });
const and = (a: string[]) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const mins = (n: number) => (n <= 1 ? 'about 1 minute' : n < 90 ? `about ${Math.round(n)} minutes` : n < 2880 ? `about ${Math.round(n / 60)} hours` : `about ${Math.round(n / 1440)} days`);
export interface SiteReport { key: SiteKey; name: string; url: string; good: string[]; bad: string[] }

async function one(k: SiteKey): Promise<SiteReport> {
  const b = BASE[k]; const u = root(k); const r: SiteReport = { key: k, name: b.name, url: `${b.url}/`, good: [], bad: [] };
  const open = async () => { const t = Date.now(); const x = await fetch(`${u}/`, opt(25_000)); await x.text(); return { ok: x.ok, s: (Date.now() - t) / 1000 }; };
  let p = await open().catch(() => null); if (!p?.ok) { await new Promise((y) => setTimeout(y, 2500)); p = await open().catch(() => null); } // one weak moment is not reported as a fault
  if (!p?.ok) { r.bad.push('it did not open, even when I tried two times'); return r; }
  if (p.s > 5) r.bad.push(`it is slow to open, ${p.s.toFixed(0)} seconds`); else r.good.push(`it is open and ${p.s < 2 ? 'fast' : 'working'}, ${p.s.toFixed(1)} seconds`);
  if (k === 'mine') { const n = Number((await q<{ n: string }>(`SELECT count(*) AS n FROM enquiries WHERE status = 'new'`))[0]!.n); r.good.push(n ? `you have ${n} new enquir${n === 1 ? 'y' : 'ies'} waiting` : 'no new enquiries'); }
  if (!b.data) return r;
  const j = async (path: string) => { const x = await fetch(u + path, opt(15_000)); if (!x.ok) throw new Error(String(x.status)); return x.json() as Promise<any>; };
  const [c, g, d] = await Promise.all([j('/api/public/config').catch(() => null), j('/api/public/products').catch(() => null), j('/api/public/delivery').catch(() => null)]);
  if (!c || !g) { r.bad.push('the page opens, but the part behind it did not answer, so people may not be able to buy'); return r; }
  if (c.maintenance?.enabled) r.bad.push('maintenance is on, so customers cannot buy'); if (!c.payments?.enabled) r.bad.push('payments are switched off'); else if (c.payments.testMode) r.bad.push('payments are in test mode, so no real money comes in'); else r.good.push('payments are on');
  const list = (g.products ?? []).filter((x: any) => x.kind === 'data'); const sale = list.filter((x: any) => !x.soldOut); if (!sale.length) r.bad.push('no bundle is on sale'); else r.good.push(`${sale.length} bundles are on sale`);
  const empty = ['MTN', 'TELECEL', 'AT'].filter((n) => !sale.some((x: any) => x.network === n)); if (sale.length && empty.length) r.bad.push(`${and(empty.map((n) => NET[n]!))} ${empty.length === 1 ? 'has' : 'have'} nothing on sale`);
  const nets = Object.entries((d?.enabled && d.networks) || {}).filter(([n, v]: any) => NET[n] && !empty.includes(n) && Number(v?.minutes) > 0) as [string, any][];
  const slow = nets.filter(([, v]) => v.down || Number(v.minutes) > 120); const fine = nets.filter((x) => !slow.includes(x));
  if (fine.length) r.good.push(`delivery is ${and(fine.map(([n, v]) => `${NET[n]} ${mins(Number(v.minutes))}`))}`); for (const [n, v] of slow) r.bad.push(v.down ? `${NET[n]} delivery is down now` : `${NET[n]} delivery is slow, ${mins(Number(v.minutes))}`);
  if (c.notice?.enabled && c.notice.message) r.good.push(`the notice at the top says: ${String(c.notice.message).slice(0, 140)}`);
  return r;
}
export const siteReports = (which: SiteKey | 'all') => Promise.all((which === 'all' ? [...SITE_KEYS] : [which]).map(one));
