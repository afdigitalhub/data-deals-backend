// The agent community: who gets in, privacy, answers, ideas, reports and moderation.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, stop, sql, makeOwner, Client } from './helpers.mjs';
let owner; let ama; let yaw; let shopper;
async function person(n, email) { const c = new Client(); const r = await c.post('/api/auth/register', { full_name: n, email, phone: '02' + String(Math.floor(1e7 + Math.random() * 8.9e7)), password: 'Kelewele24x' }); assert.equal(r.status, 201, JSON.stringify(r.data)); return c; }
async function agent(n, slug) {
  const c = await person(`${n} Mensah`, `${slug}@example.com`);
  const r = await c.post('/api/agent/apply', { store_name: `${n} Data`, whatsapp: '0241112233', slug });
  if (r.data.agent.status === 'pending') await owner.post(`/api/admin/agents/${r.data.agent.id}/status`, { action: 'approve', note: 'Looks good' });
  return c;
}
test.before(async () => { await start(); owner = await makeOwner(); ama = await agent('Ama', 'ama-data'); yaw = await agent('Yaw', 'yaw-data'); shopper = await person('Kofi Shopper', 'kofi@example.com'); });
test.after(stop);
const ask = async (c, over = {}) => c.post('/api/community', { kind: 'question', title: 'How do I set my prices?', body: 'I want to change the price of 5GB on my store.', ...over });

test('only agents and the team can see it', async () => {
  assert.equal((await new Client().get('/api/community')).status, 401);
  assert.equal((await shopper.get('/api/community')).status, 403); assert.equal((await ask(shopper)).status, 403);
  const e = await ama.get('/api/community'); assert.equal(e.status, 200); assert.deepEqual(e.data.posts, [], 'starts empty: nothing made up');
  assert.equal((await owner.get('/api/community')).data.staff, true);
});
test('question, reply, answer, alerts, and no private details shown', async () => {
  const r = await ask(ama, { body: 'My customer 024 123 4567 (or +233501234567) paid on order RDCABC123. How do I check?' }); assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await ask(ama)).status, 409, 'same title twice');
  const id = r.data.id; let p = (await yaw.get(`/api/community/${id}`)).data;
  assert.match(p.post.body, /024\*\*\*\*567 \(or 050\*\*\*\*567\)/); assert.match(p.post.body, /RDCABC123/);
  assert.equal(p.post.author.name, 'Ama Data'); assert.doesNotMatch(JSON.stringify(p), /@example|Mensah|user_id/);
  const rep = await yaw.post(`/api/community/${id}/replies`, { body: 'Open Orders and tap Check payment.' }); assert.equal(rep.status, 200);
  assert.equal((await yaw.post(`/api/community/${id}/answer`, { reply_id: rep.data.id })).status, 403);
  assert.equal((await ama.post(`/api/community/${id}/answer`, { reply_id: rep.data.id })).status, 200);
  p = (await ama.get(`/api/community/${id}`)).data; assert.equal(p.post.answerId, rep.data.id);
  assert.equal((await ama.get('/api/community?kind=question&open=1')).data.posts.length, 0);
  assert.equal((await ama.get('/api/community?q=prices')).data.posts.length, 1); assert.equal((await ama.get('/api/community?q=%25')).data.posts.length, 0);
  const n = await sql(`SELECT u.email, n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE n.type = 'community' ORDER BY n.id`);
  assert.deepEqual(n.map((x) => x.title), ['An agent asked a question', 'New reply to your post', 'Your reply was chosen as the answer']);
});
test('ideas: one vote each, the team shows progress, agents cannot', async () => {
  const id = (await ask(yaw, { kind: 'suggestion', title: 'Send receipts on WhatsApp', body: 'My customers ask for a receipt every time.' })).data.id;
  for (let i = 0; i < 3; i++) assert.equal((await ama.post(`/api/community/${id}/vote`, { on: true })).data.votes, 1);
  assert.equal((await ama.post(`/api/community/${id}/moderate`, { idea_status: 'done' })).status, 403);
  assert.equal((await owner.post(`/api/community/${id}/moderate`, { idea_status: 'planned' })).status, 200);
  const f = (await ama.get('/api/community?kind=suggestion&sort=top')).data; assert.equal(f.posts[0].ideaLabel, 'Planned'); assert.equal(f.topIdeas[0].votes, 1); assert.equal(f.posts[0].voted, true);
  assert.equal((await ama.post(`/api/community/${id}/vote`, { on: false })).data.votes, 0);
});
test('announcements are for the team; reports, removal, closing and blocking work', async () => {
  assert.equal((await ask(ama, { kind: 'announcement', title: 'Official news today' })).status, 403);
  const a = (await ask(owner, { kind: 'announcement', title: 'Welcome to our community' })).data.id;
  assert.equal((await ama.get('/api/community')).data.posts[0].id, a, 'pinned first'); assert.equal((await ama.get('/api/community')).data.posts[0].author.team, true);
  const id = (await ask(yaw, { kind: 'discussion', title: 'Best time to sell data', body: 'Evenings are the best for me.' })).data.id;
  for (let i = 0; i < 2; i++) assert.equal((await ama.post(`/api/community/${id}/report`, { reason: 'spam' })).status, 200);
  assert.equal((await ama.get('/api/community/reports')).status, 403); assert.equal((await owner.get('/api/community/reports')).data.reports.length, 1);
  assert.equal((await owner.post(`/api/community/${id}/moderate`, { locked: true })).status, 200); assert.equal((await ama.post(`/api/community/${id}/replies`, { body: 'Same here' })).status, 409);
  assert.equal((await ama.del(`/api/community/${id}`)).status, 403); assert.equal((await owner.del(`/api/community/${id}`)).status, 200);
  assert.equal((await yaw.get(`/api/community/${id}`)).status, 404); assert.equal((await owner.get('/api/community/reports')).data.reports.length, 0);
  assert.equal((await owner.post(`/api/community/${id}/moderate`, { restore: true, block_author: true })).status, 200);
  assert.equal((await yaw.get(`/api/community/${id}`)).status, 200); assert.equal((await ask(yaw, { title: 'Another post here' })).status, 403);
  assert.equal((await owner.post(`/api/community/${id}/moderate`, { block_author: false })).status, 200); assert.equal((await ask(yaw, { title: 'Another post here' })).status, 200);
  assert.equal((await ama.get('/api/community/abc')).status, 404); assert.equal((await ama.get('/api/community/999999')).status, 404);
});

test('the owner can close and open the community; everyone can find the door', async () => {
  const c = new Client(); assert.equal((await c.get('/api/public/config')).data.communityOn, true);
  assert.equal((await owner.put('/api/community/switch', { enabled: false })).status, 200); assert.equal((await c.get('/api/public/config')).data.communityOn, false); assert.equal((await owner.get('/api/community')).data.enabled, false);
  assert.ok([401, 403].includes((await c.put('/api/community/switch', { enabled: true })).status)); await owner.put('/api/community/switch', { enabled: true });
});
