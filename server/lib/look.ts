// Finds plain facts for TEMPO without any key: Wikipedia for who, what, where and when, and Open-Meteo for the weather.
// Only the question itself is sent. Names of his people, phone numbers and anything about "my" never leave the site.
import { lookFor } from '../../shared/tempo.js';
import { log } from './log.js';

const WIKI = () => (process.env.LOOK_WIKI_URL || 'https://en.wikipedia.org/w/api.php'); const GEO = () => (process.env.LOOK_GEO_URL || 'https://geocoding-api.open-meteo.com/v1/search'); const SKY = () => (process.env.LOOK_SKY_URL || 'https://api.open-meteo.com/v1/forecast');
const grab = async (u: string, q: Record<string, string>) => { const r = await fetch(`${u}?${new URLSearchParams(q)}`, { signal: AbortSignal.timeout(7000), headers: { 'User-Agent': 'TEMPO-helper/1.0 (https://threed-interactive-shop.onrender.com)', Accept: 'application/json' } }); if (!r.ok) throw new Error(`http ${r.status}`); return r.json() as Promise<any>; };
const CODE: [number, string][] = [[0, 'clear sky'], [2, 'some clouds'], [3, 'cloudy'], [48, 'foggy'], [57, 'light drizzle'], [67, 'rain'], [77, 'snow'], [82, 'rain showers'], [86, 'snow showers'], [99, 'thunderstorms']];
const STOP = new Set(['the', 'of', 'in', 'a', 'an', 'is', 'and', 'to', 'for', 'on', 'at', 'current', 'name', 'called', 'now', 'today', 'person', 'first']);
const keys = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !STOP.has(w)).map((w) => w.replace(/s$/, ''));

/** The first two sentences, without the sounds and brackets nobody wants read aloud. */
export function neat(text: string): string {
  let t = text.replace(/\s+/g, ' '); for (let i = 0; i < 4; i++) t = t.replace(/\s?\([^()]*\)/g, ''); t = t.replace(/\s+([,.;])/g, '$1').trim();
  const parts = t.match(/.+?(?:(?<!\b(?:[A-Z]|Dr|Mr|Mrs|St|Jr|Sr|c|ca|vs|No|Inc|Ltd))[.!?](?=\s+["A-Z]|$)|$)/g) ?? [t]; let out = ''; for (const p of parts.slice(0, 3)) { if (out && (out + p).length > 330) break; out += p; } return out.trim().slice(0, 600);
}

export async function look(said: string): Promise<{ say: string; from: string; url: string } | null> {
  const f = lookFor(said); if (!f) return null;
  try {
    if (f.kind === 'weather') {
      const g = (await grab(GEO(), { name: f.place, count: '5', language: 'en', format: 'json' })).results as any[] | undefined; const p = g?.find((x) => x.country_code === 'GH') ?? g?.[0]; if (!p) return null;
      const w = await grab(SKY(), { latitude: String(p.latitude), longitude: String(p.longitude), current: 'temperature_2m,weather_code', daily: 'temperature_2m_max,precipitation_probability_max', timezone: 'auto', forecast_days: '2' });
      const d = /tomorrow/i.test(said) ? 1 : 0; const sky = CODE.find(([c]) => Number(w.current.weather_code) <= c)?.[1] ?? 'mixed'; const hi = Math.round(w.daily.temperature_2m_max[d]); const rain = w.daily.precipitation_probability_max?.[d];
      return { say: `${d ? `Tomorrow in ${p.name}: up to ${hi} degrees` : `In ${p.name} it is ${Math.round(w.current.temperature_2m)} degrees now, ${sky}. It goes up to ${hi} today`}${typeof rain === 'number' ? `, with a ${rain} percent chance of rain` : ''}.`, from: 'Open-Meteo', url: 'https://open-meteo.com/' };
    }
    const j = await grab(WIKI(), { action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: f.words, gsrlimit: '4', gsrnamespace: '0', prop: 'extracts|pageprops', ppprop: 'disambiguation', exintro: '1', explaintext: '1', exlimit: '4', redirects: '1' });
    const want = keys(f.words); if (!want.length) return null;
    // The page must really be about the words asked: most of them in its title or its first lines. A weak match is not read out as if it were the answer.
    const best = ((j.query?.pages ?? []) as any[]).filter((p) => p.extract && !p.pageprops).map((p) => { const ti = keys(p.title); const ex = new Set(keys(String(p.extract).slice(0, 500))); const inT = want.filter((w) => ti.includes(w)).length / want.length; const inAll = want.filter((w) => ti.includes(w) || ex.has(w)).length / want.length; return { p, score: inAll + inT - (p.index ?? 9) * 0.06, ok: inAll >= 0.75 && inT > 0 }; }).filter((x) => x.ok).sort((a, b) => b.score - a.score)[0];
    if (!best) return null; const say = neat(best.p.extract); return say.length > 20 ? { say, from: 'Wikipedia', url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(best.p.title).replace(/ /g, '_'))}` } : null;
  } catch (e) { log.warn('tempo lookup did not answer', { kind: f.kind, err: e instanceof Error ? e.message.slice(0, 80) : 'error' }); return null; }
}
