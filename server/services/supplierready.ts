// Which supplier can serve a number, for the numbers on the unverified and verified lists. Only what we really know: a supplier's own number
// check, and what happened when an order for that number went to each one. The numbers are asked about again by themselves.
import { q } from '../db/pool.js';
import { adapterFor, isAdapterReady, isApiAdapter } from '../suppliers/adapters.js';
import { alertAdmins } from './notify.js';
import { VERIFIED_SINCE } from './verifiednow.js';

export type Ready = { id: number; name: string; state: 'ready' | 'checking' | 'refused' | 'worked' | 'try'; at: string | null };
/** ready, checking, refused: the supplier's own check. worked: it delivered to this number before. try: this supplier has no number check, so it can only be tried. */
export async function supplierStates(phones: string[]): Promise<Record<string, Ready[]>> {
  const out: Record<string, Ready[]> = {}; if (!phones.length) return out;
  const sups = (await q<any>('SELECT id, name, adapter FROM suppliers WHERE is_enabled ORDER BY id')).filter((s) => isApiAdapter(s.adapter) && isAdapterReady(s.adapter) && adapterFor(s.adapter)?.automated); if (!sups.length) return out;
  const checks = new Map((await q<any>(`SELECT p AS phone, c.status, c.checked_at, c.ready_at, EXISTS (SELECT 1 FROM blocked_numbers b WHERE b.phone = p AND b.state = 'unverified' AND (c.ready_at IS NULL OR b.last_seen > c.ready_at)) AS refused FROM unnest($1::text[]) p LEFT JOIN number_checks c ON c.phone = p`, [phones])).map((x) => [x.phone, x]));
  const tries = await q<any>(`SELECT DISTINCT ON (o.recipient_phone, a.supplier_id) o.recipient_phone AS phone, a.supplier_id, a.status, a.error_message, COALESCE(a.completed_at, a.started_at) AS at FROM delivery_attempts a JOIN orders o ON o.id = a.order_id
      WHERE o.recipient_phone = ANY($1::text[]) AND (a.status = 'success' OR a.error_message ~ '\\[number_(not_verified|not_eligible|check_unavailable)\\]') ORDER BY o.recipient_phone, a.supplier_id, a.id DESC`, [phones]);
  const last = new Map(tries.map((t) => [`${t.phone}|${t.supplier_id}`, t]));
  for (const p of phones) out[p] = sups.map((s) => {
    const t = last.get(`${p}|${s.id}`); const base = { id: Number(s.id), name: s.name as string };
    if (String(s.adapter).startsWith('datasika')) {
      const c = checks.get(p); if (c?.status === 'ready' && !c.refused) return { ...base, state: 'ready', at: c.ready_at }; if (t?.status === 'success') return { ...base, state: 'worked', at: t.at };
      return c?.status === 'checking' || (!c?.status && !c?.refused) ? { ...base, state: 'checking', at: c?.checked_at ?? null } : { ...base, state: 'refused', at: c?.checked_at ?? null };
    }
    return t ? { ...base, state: t.status === 'success' ? 'worked' : 'refused', at: t.at } : { ...base, state: 'try', at: null };
  });
  return out;
}

/** Keeps every unverified number on the list the website works through, so nobody has to tap Check all again. Numbers nobody tried for 45 days rest. */
export async function keepChecking() {
  await q(`INSERT INTO number_checks (phone, asked_at) SELECT DISTINCT b.phone, now() - interval '31 minutes' FROM blocked_numbers b LEFT JOIN number_checks c ON c.phone = b.phone WHERE b.network_code = 'MTN' AND b.last_seen > now() - interval '45 days' AND NOT ${VERIFIED_SINCE}
      AND (c.phone IS NULL OR c.asked_at < now() - interval '6 days' OR c.status = 'ready') ON CONFLICT (phone) DO UPDATE SET asked_at = EXCLUDED.asked_at, status = 'checking'`);
}
/** Numbers people tried to buy for are ready now: the owner hears it once, with the numbers. */
export async function tellOwnerReady(phones: string[]) {
  const l = (await q<{ phone: string }>('SELECT DISTINCT phone FROM blocked_numbers WHERE phone = ANY($1::text[])', [phones])).map((x) => x.phone); if (!l.length) return;
  await alertAdmins(`${l.length === 1 ? `${l[0]} is` : `${l.length} numbers are`} verified now`, `${l.slice(0, 30).join(', ')} could not receive data before and ${l.length === 1 ? 'is' : 'are'} verified now. Open Unverified numbers, Verified, to order or tell them.`);
}
