// The website code is bundled without type checking, so a misspelt or undeclared name only shows up as a blank page.
// This catches "Cannot find name" mistakes in web/src before they ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

test('no undeclared names in the website code', () => {
  const r = spawnSync('npx', ['tsc', '-p', 'tsconfig.webcheck.json'], { encoding: 'utf8', shell: process.platform === 'win32' });
  const bad = `${r.stdout}${r.stderr}`.split('\n').filter((l) => /error TS(2304|2552|2663|2686):/.test(l));
  assert.deepEqual(bad, []);
});
