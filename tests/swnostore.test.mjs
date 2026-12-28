// A phone with no page storage (an iPhone in Lockdown Mode) must still open the site: the worker steps aside and never breaks a page.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
const code = readFileSync(new URL('../dist/web/sw.js', import.meta.url), 'utf8');
function load(extra) {
  const on = {}; let skipped = 0, claimed = 0; const self = { addEventListener: (n, f) => { on[n] = f; }, skipWaiting: async () => { skipped++; }, clients: { claim: async () => { claimed++; } }, location: { origin: 'https://shop.test' } };
  vm.runInNewContext(code, { self, location: self.location, URL, Response, setTimeout, Promise, fetch: async () => new Response('from the internet'), ...extra });
  const run = async (name, more = {}) => { let p, answered; on[name]({ waitUntil: (x) => { p = x; }, respondWith: (x) => { answered = x; }, ...more }); await p; return answered; };
  return { run, counts: () => [skipped, claimed] };
}
const page = { request: { url: 'https://shop.test/', method: 'GET', mode: 'navigate' } };
test('no storage at all: it installs, takes over, and leaves every request alone', async () => {
  const w = load({}); await w.run('install'); await w.run('activate'); assert.deepEqual(w.counts(), [1, 1]);
  for (const u of ['/', '/theme.js', '/assets/x.js', '/icons/icon-192.png']) assert.equal(await w.run('fetch', { request: { url: `https://shop.test${u}`, method: 'GET', mode: u === '/' ? 'navigate' : 'no-cors' } }), undefined, u);
});
test('storage that refuses to open: the page comes from the internet', async () => {
  const w = load({ caches: { open: async () => { throw new Error('no'); } } }); assert.equal(await (await w.run('fetch', page)).text(), 'from the internet');
});
test('a normal phone still gets the page through the worker', async () => {
  const w = load({ caches: { open: async () => ({ match: async () => null, put: async () => {} }) } }); assert.equal(await (await w.run('fetch', page)).text(), 'from the internet');
});
