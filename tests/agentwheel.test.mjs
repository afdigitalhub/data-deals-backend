// The admin's reward wheel for agents and sub agents: earned by delivered store orders, the chance the admin set, never above the week's budget.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { start, stop, sql, Client, makeOwner, liveDataProduct } from './helpers.mjs';
let owner, product, agent, sub, n = 0;
const set = (p = {}) => owner.put('/api/admin/agent-wheel', { enabled: true, who: 'both', orders: 3, spins: 1, win_percent: 20, prize_gb: 1, weekly_budget_minor: 5000, ...p });
const make = async (slug, phone, parent) => { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: 'Ama Seller', email: `${slug}@example.com`, phone, password: 'Str0ng!Passw0rd' }); assert.ok(r.status < 300, JSON.stringify(r.data));
  const a = await c.post('/api/agent/apply', { store_name: slug, whatsapp: phone, slug }); assert.equal(a.status, 201, JSON.stringify(a.data)); c.id = a.data.agent.id; await sql(`UPDATE agents SET status = 'active', parent_agent_id = $2, paid_until = now() + interval '30 days' WHERE id = $1`, [c.id, parent ?? null]); return c; };
const sell = async (a, count, o = {}) => { for (let i = 0; i < count; i++) await sql(`INSERT INTO orders (reference, idempotency_key, access_token_hash, contact_email, recipient_phone, network_code, product_id, kind, product_snapshot, price_minor, total_minor, status, paid_at, delivered_at, agent_id, via_store, is_test) VALUES ($1,$2,'x','a@b.co','0241234567','MTN',$3,'data','{"name":"1GB"}',500,500,$4,now(),$5::timestamptz,$6,true,false)`,
  [`AIGW${String(++n).padStart(6, '0')}`, randomUUID(), product.id, o.status ?? 'successful', o.at ?? new Date().toISOString(), a.id]); };
const wheel = async (c) => (await c.get('/api/agent/reward-wheel')).data.wheel; const spin = (c) => c.post('/api/agent/reward-wheel/spin', {});
test.before(async () => { await start(); owner = await makeOwner(); product = await liveDataProduct(owner, { name: '1GB', network_code: 'MTN', data_mb: 1024, price_minor: 500 }); agent = await make('topseller', '0245550101'); sub = await make('subseller', '0245550102', agent.id); });
test.after(async () => { await stop(); });

test('off until the admin switches it on; only his ranges are accepted; only the admin may change it', async () => {
  await sell(agent, 5); assert.equal(await wheel(agent), null); assert.equal((await spin(agent)).status, 409);
  for (const p of [{ orders: 2 }, { orders: 9 }, { spins: 3 }, { win_percent: 4 }, { win_percent: 21 }, { prize_gb: 5 }, { who: 'x' }, { weekly_budget_minor: 0 }]) assert.equal((await set(p)).status, 400, JSON.stringify(p));
  assert.ok([401, 403].includes((await agent.put('/api/admin/agent-wheel', { enabled: true })).status)); assert.equal((await new Client().get('/api/agent/reward-wheel')).status, 401);
  assert.equal((await owner.put('/api/admin/settings/agent_wheel', { enabled: true })).status, 403);
});
test('delivered store orders after the start give spins; old, failed and unfinished orders do not', async () => {
  assert.equal((await set()).status, 200); let w = await wheel(agent); assert.deepEqual([w.available, w.have, w.need], [0, 0, 3]);
  await sell(agent, 2); await sell(agent, 2, { status: 'failed' }); await sell(agent, 1, { status: 'processing', at: null }); w = await wheel(agent); assert.deepEqual([w.available, w.have, w.need], [0, 2, 1]); assert.equal((await spin(agent)).status, 409);
  await sell(agent, 1); assert.equal((await wheel(agent)).available, 1); assert.equal((await wheel(sub)).available, 0, 'the sub agent’s count is his own');
  const two = await Promise.all([spin(agent), spin(agent)]); assert.deepEqual(two.map((x) => x.status).sort(), [200, 409], 'one spin cannot be used twice'); assert.equal((await wheel(agent)).available, 0);
  await set({ spins: 2 }); await sell(agent, 3); assert.equal((await wheel(agent)).available, 2);
});
test('who it is for', async () => {
  await set({ who: 'sub_agents' }); assert.equal((await wheel(sub)).on, true); assert.ok(!(await wheel(agent))?.on); assert.equal((await spin(agent)).status, 409);
  await set({ who: 'agents' }); assert.equal((await wheel(agent)).on, true); assert.ok(!(await wheel(sub))?.on); await set({ who: 'both' }); assert.equal((await wheel(sub)).on, true);
});
test('about the chosen percent win, the week never costs more than the budget, no money moves, and a prize is claimed once', async () => {
  await set({ who: 'both', spins: 2, orders: 3, win_percent: 20, weekly_budget_minor: 1_000_000 }); await sell(sub, 300); let won = 0; await sql('DELETE FROM rate_limits').catch(() => {});
  for (let i = 0; i < 200; i++) { const r = await spin(sub); assert.equal(r.status, 200, JSON.stringify(r.data)); if (r.data.result.won) won++; } assert.ok(won >= 18 && won <= 65, `won ${won} of 200 at 20%`);
  const st = (await owner.get('/api/admin/agent-wheel')).data; assert.ok(st.week.wins >= won); assert.equal(st.week.spentMinor, st.week.wins * 500); assert.equal((await sql('SELECT count(*)::int AS n FROM wallet_ledger'))[0].n, 0); assert.equal((await sql('SELECT count(*)::int AS n FROM agent_ledger'))[0].n, 0);
  const left = st.week.spentMinor + 1000; await set({ who: 'both', spins: 2, orders: 3, win_percent: 20, weekly_budget_minor: left }); await sell(sub, 240); let stop = null; for (let i = 0; i < 160 && !stop; i++) { const r = await spin(sub); if (r.status === 409) stop = r.data.error; }
  assert.equal(stop?.code, 'budget_used'); const w = await wheel(sub); assert.equal(w.open, false); assert.ok(w.available > 0, 'the spins are kept'); assert.equal((await owner.get('/api/admin/agent-wheel')).data.week.spentMinor, left);
  const [s] = await sql(`SELECT id FROM spins WHERE source = 'agent' AND agent_id = $1 AND free_code_id IS NOT NULL ORDER BY id LIMIT 1`, [sub.id]); assert.equal((await agent.post(`/api/rewards/spins/${s.id}/claim`, {})).status, 404);
  const c = await sub.post(`/api/rewards/spins/${s.id}/claim`, {}); assert.equal(c.status, 200, JSON.stringify(c.data)); assert.equal((await sub.post(`/api/rewards/spins/${s.id}/claim`, {})).status, 409);
  const [o] = await sql('SELECT recipient_phone, agent_id, status FROM orders WHERE reference = $1', [c.data.claim.reference]); assert.equal(o.recipient_phone, '0245550102'); assert.equal(o.status, 'paid');
  await set({ enabled: false }); const off = await wheel(sub); assert.equal(off.on, false); assert.ok(off.recent.every((x) => x.won));
});
