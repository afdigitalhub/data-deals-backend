// Build script: bundles the API server and the website with esbuild (fast, one dependency).
import { build } from 'esbuild';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { themeCss } from './scripts-theme.mjs';

const themePlugin = { name: 'theme', setup(b) { b.onLoad({ filter: /styles\.css$/ }, (a) => ({ contents: themeCss(readFileSync(a.path, 'utf8')), loader: 'css' })); } };

const serverOnly = process.argv.includes('--server-only');
const t0 = Date.now();

rmSync('dist/server', { recursive: true, force: true });
await build({
  entryPoints: ['server/index.ts', 'server/app.ts', 'server/db/pool.ts', 'server/db/migrate.ts', 'server/services/jobs.ts', 'server/services/orders.ts', 'server/services/bulk.ts', 'server/services/patience.ts', 'server/services/numberlists.ts', 'server/services/shaizy.ts', 'server/services/watch.ts', 'server/services/freecodes.ts', 'server/services/orderspin.ts', 'server/services/rewards.ts', 'server/services/shaizyowner.ts', 'server/services/morning.ts', 'server/services/records.ts', 'server/services/costs.ts', 'server/services/report.ts', 'server/payments/provider.ts', 'server/suppliers/adapters.ts', 'server/http/security.ts', 'server/services/settings.ts', 'server/services/push.ts', 'server/lib/webpush.ts', 'server/services/totp.ts', 'server/web.ts', 'server/services/command.ts', 'server/services/membership.ts', 'server/services/eta.ts', 'server/services/numbers.ts', 'server/services/serviceorders.ts', 'server/services/withdrawsecurity.ts', 'server/services/agents.ts', 'server/services/payouts.ts', 'server/services/claims.ts', 'server/services/storeservices.ts'],
  outdir: 'dist/server', outbase: 'server', bundle: true, splitting: true, platform: 'node', format: 'esm', target: 'node20',
  packages: 'external', sourcemap: true, logLevel: 'warning',
});
cpSync('server/db/migrations', 'dist/server/migrations', { recursive: true });
cpSync('server/db/migrations', 'dist/server/db/migrations', { recursive: true });

if (!serverOnly) {
  rmSync('dist/web', { recursive: true, force: true });
  const res = await build({
    entryPoints: { app: 'web/src/main.tsx' }, outdir: 'dist/web/assets', bundle: true, splitting: true, format: 'esm', minify: true,
    target: ['es2020', 'chrome87', 'safari15', 'firefox90'], entryNames: '[name]-[hash]', chunkNames: 'c-[hash]', assetNames: '[name]-[hash]',
    plugins: [themePlugin], jsx: 'automatic', metafile: true, logLevel: 'warning', legalComments: 'none',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const outputs = Object.keys(res.metafile.outputs).map((p) => p.replace(/^dist\/web/, ''));
  const entryJs = outputs.find((p) => /\/app-[A-Z0-9]+\.js$/i.test(p));
  const entryCss = outputs.find((p) => /\/app-[A-Z0-9]+\.css$/i.test(p));
  cpSync('web/public', 'dist/web', { recursive: true });
  // Self-hosted fonts from npm (no Google Fonts): hashed woff2 files under /assets (cached forever),
  // @font-face inlined into the page head and the two Latin files preloaded so text paints in the brand faces at once.
  const fontFiles = [
    { family: 'Bricolage Grotesque', file: '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-wght-normal.woff2', range: 'latin', preload: true },
    { family: 'Bricolage Grotesque', file: '@fontsource-variable/bricolage-grotesque/files/bricolage-grotesque-latin-ext-wght-normal.woff2', range: 'latin-ext' },
    { family: 'Plus Jakarta Sans', file: '@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-wght-normal.woff2', range: 'latin', preload: true },
    { family: 'Plus Jakarta Sans', file: '@fontsource-variable/plus-jakarta-sans/files/plus-jakarta-sans-latin-ext-wght-normal.woff2', range: 'latin-ext' },
    { family: 'Schibsted Grotesk', file: '@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-wght-normal.woff2', range: 'latin', preload: true },
    { family: 'Schibsted Grotesk', file: '@fontsource-variable/schibsted-grotesk/files/schibsted-grotesk-latin-ext-wght-normal.woff2', range: 'latin-ext' },
    { family: 'Instrument Sans', file: '@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2', range: 'latin', preload: true },
    { family: 'Instrument Sans', file: '@fontsource-variable/instrument-sans/files/instrument-sans-latin-ext-wght-normal.woff2', range: 'latin-ext' },
    { family: 'Poppins', weight: 500, file: '@fontsource/poppins/files/poppins-latin-500-normal.woff2', range: 'latin' },
    { family: 'Poppins', weight: 600, file: '@fontsource/poppins/files/poppins-latin-600-normal.woff2', range: 'latin' },
    { family: 'Poppins', weight: 700, file: '@fontsource/poppins/files/poppins-latin-700-normal.woff2', range: 'latin' },
    { family: 'Poppins', weight: 800, file: '@fontsource/poppins/files/poppins-latin-800-normal.woff2', range: 'latin', preload: true },
  ];
  const RANGES = {
    latin: 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD',
    'latin-ext': 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C4,U+2113,U+2C60-2C7F,U+A720-A7FF',
  };
  mkdirSync('dist/web/assets', { recursive: true });
  let fontCss = ''; let preloads = '';
  for (const f of fontFiles) {
    const buf = readFileSync(join('node_modules', f.file));
    const name = `/assets/${f.family.toLowerCase().replace(/ /g, '-')}${f.weight ? '-' + f.weight : ''}-${f.range}-${createHash('sha256').update(buf).digest('hex').slice(0, 10)}.woff2`;
    writeFileSync('dist/web' + name, buf);
    outputs.push(name);
    fontCss += `@font-face{font-family:'${f.family}';font-style:normal;font-weight:${f.weight ?? '200 800'};font-display:swap;src:url(${name}) format('woff2');unicode-range:${RANGES[f.range]}}`;
    if (f.preload) preloads += `<link rel="preload" href="${name}" as="font" type="font/woff2" crossorigin>\n    `;
  }
  const html = readFileSync('web/index.html', 'utf8')
    .replace('<!--FONTS-->', `${preloads}<style>${fontCss}</style>`)
    .replace('<!--ASSETS-->', `${entryCss ? `<link rel="stylesheet" href="${entryCss}">` : ''}\n    <script type="module" src="${entryJs}"></script>`);
  writeFileSync('dist/web/index.html', html);
  // Service worker: pre-cache the app shell (hashed assets never change) for fast repeat visits on slow networks.
  const version = Date.now().toString(36);
  const sw = readFileSync('web/sw.js', 'utf8').replace('__VERSION__', version).replace('__ASSETS__', JSON.stringify(outputs.filter((p) => !p.endsWith('.map'))));
  writeFileSync('dist/web/sw.js', sw);
  // Pre-compress text assets.
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  for (const f of walk('dist/web')) {
    if (!/\.(js|css|html|svg|webmanifest|json|txt)$/.test(f)) continue;
    const buf = readFileSync(f);
    if (buf.length < 1024) continue;
    writeFileSync(f + '.gz', gzipSync(buf, { level: 9 }));
    writeFileSync(f + '.br', brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }));
  }
  const sizes = outputs.filter((p) => p.endsWith('.js') || p.endsWith('.css')).map((p) => `${p} ${(statSync('dist/web' + p).size / 1024).toFixed(1)}kB`);
  console.log('web:', sizes.join(', '));
}
console.log(`build ok in ${Date.now() - t0}ms`);
