import { createHmac } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { one } from './db/pool.js';
import type { Ctx } from './http/core.js';
import { securityHeaders } from './http/security.js';
import { adminAllowList, ipAllowed } from './services/security.js';
import { foundersOf, getSetting } from './services/settings.js';

const here = dirname(fileURLToPath(import.meta.url));
const WEB_DIR = [join(here, '..', 'web'), join(here, '..', 'dist', 'web')].find((d) => existsSync(join(d, 'index.html'))) || join(here, '..', 'web');

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.mp4': 'video/mp4', '.xml': 'application/xml',
};

interface PageMeta { title: string; description: string; index: boolean }
const DEFAULT_DESC = 'Buy MTN, Telecel and AirtelTigo data bundles in Ghana. Pay with Mobile Money or card and track every order.';
const PAGES: Record<string, PageMeta> = {
  '/': { title: 'RICHIE’S DATA CENTER | Cheap data bundles', description: 'Buy MTN, Telecel and AirtelTigo data in Ghana. Pay with Mobile Money and track every order.', index: true },
  '/airtime': { title: 'Buy Airtime Online — MTN, Telecel, AT | RICHIE’S DATA CENTER', description: 'Top up airtime for any MTN, Telecel or AT number in Ghana. Pay with Mobile Money or card.', index: true },
  '/data-bundles': { title: 'Data Bundles — MTN, Telecel, AT | RICHIE’S DATA CENTER', description: 'Browse daily, weekly and monthly data bundles for MTN, Telecel and AT. Clear prices, no surprises.', index: true },
  '/rates': { title: 'Rates & Prices | RICHIE’S DATA CENTER', description: 'Current RICHIE’S DATA CENTER prices for data bundles on MTN, Telecel and AT.', index: true },
  '/how-it-works': { title: 'How It Works | RICHIE’S DATA CENTER', description: 'Choose a network, enter the number, pick a bundle and pay. Here is exactly what happens after you pay.', index: true },
  '/notifications': { title: 'Notification settings | RICHIE’S DATA CENTER', description: 'Manage RICHIE’S DATA CENTER notifications on this device.', index: false },
  '/live': { title: 'Live deliveries | RICHIE’S DATA CENTER', description: 'See real data bundles arriving now and how long each network takes at the moment.', index: true },
  '/data-calculator': { title: 'Data Calculator | RICHIE’S DATA CENTER', description: 'Choose your apps and hours, and see how much data you need for a day, a week or a month.', index: true },
  '/price-lock': { title: 'Price lock | RICHIE’S DATA CENTER', description: 'Pay once and buy your data bundles at a fixed price for weeks or months.', index: true },
  '/cart': { title: 'Your cart | RICHIE’S DATA CENTER', description: 'Different bundles and numbers, one payment.', index: false },
  '/track': { title: 'Track Your Order | RICHIE’S DATA CENTER', description: 'Enter your order number and phone number to see if your data bundle has been delivered.', index: true },
  '/hold-list': { title: 'Hold list: is my number on hold? | RICHIE’S DATA CENTER', description: 'Check if a data bundle to your number is waiting or registering with the network.', index: true },
  '/number-check': { title: 'Check a number before you buy | RICHIE’S DATA CENTER', description: 'See which network a Ghana number is on, whether it has received bundles before, and if anything is on hold.', index: true },
  '/bulk': { title: 'Bulk data orders | RICHIE’S DATA CENTER', description: 'Send data bundles to many numbers at once and pay once.', index: false },
  '/support': { title: 'Support & FAQs | RICHIE’S DATA CENTER', description: 'Answers to common questions and a direct way to reach the RICHIE’S DATA CENTER team about any order.', index: true },
  '/about': { title: 'About RICHIE’S DATA CENTER', description: 'RICHIE’S DATA CENTER is a Ghanaian platform for buying data bundles online.', index: true },
  '/contact': { title: 'Contact RICHIE’S DATA CENTER', description: 'Get in touch with the RICHIE’S DATA CENTER support team.', index: true },
  '/terms': { title: 'Terms of Service | RICHIE’S DATA CENTER', description: 'The terms that apply when you use RICHIE’S DATA CENTER.', index: true },
  '/privacy': { title: 'Privacy Policy | RICHIE’S DATA CENTER', description: 'How RICHIE’S DATA CENTER collects, uses and protects your information.', index: true },
  '/refund-policy': { title: 'Refund Policy | RICHIE’S DATA CENTER', description: 'When and how RICHIE’S DATA CENTER refunds orders that could not be delivered.', index: true },
  '/community': { title: 'Community | RICHIE’S DATA CENTER', description: 'Talk with RICHIE’S DATA CENTER customers and agents, ask questions and get news about data offers.', index: true },
  '/app': { title: 'Get the app | RICHIE’S DATA CENTER', description: 'Put RICHIE’S DATA CENTER on your phone screen and buy data faster.', index: true },
  '/result-checkers': { title: 'Result checkers | RICHIE’S DATA CENTER', description: 'Result checker cards for WASSCE and BECE on RICHIE’S DATA CENTER.', index: false },
  '/afa': { title: 'AFA registration | RICHIE’S DATA CENTER', description: 'AFA registration on RICHIE’S DATA CENTER.', index: false },
  '/mashup': { title: 'MTN Mashup | RICHIE’S DATA CENTER', description: 'MTN Mashup bundles on RICHIE’S DATA CENTER.', index: false },
  '/electricity': { title: 'Electricity | RICHIE’S DATA CENTER', description: 'Prepaid electricity on RICHIE’S DATA CENTER.', index: false },
  '/water': { title: 'Water bill | RICHIE’S DATA CENTER', description: 'Pay a water bill on RICHIE’S DATA CENTER.', index: false },
  '/login': { title: 'Log in | RICHIE’S DATA CENTER', description: DEFAULT_DESC, index: false },
  '/register': { title: 'Create an account | RICHIE’S DATA CENTER', description: DEFAULT_DESC, index: false },
};
const PRIVATE_PREFIXES = ['/account', '/admin', '/checkout', '/order', '/receipt', '/ticket', '/reset-password', '/forgot-password', '/store', '/join', '/g', '/agent', '/rewards', '/bulk', '/i', '/notifications', '/refer', '/service'];

/**
 * The admin dashboard lives at a hidden path that is never linked from the public site. Set ADMIN_PATH in Render
 * (e.g. /aig-office-7k2) to choose it; otherwise it is derived from APP_SECRET, so it is stable but unguessable.
 * /admin itself answers "page not found" to visitors; signed-in staff are sent on to the hidden path.
 */
let adminPathCache: string | null = null;
export function adminPath(): string {
  if (adminPathCache) return adminPathCache;
  const env = (process.env.ADMIN_PATH || '').trim().replace(/\/+$/, '');
  adminPathCache = /^\/[a-z0-9][a-z0-9-]{5,40}$/i.test(env) && !/^\/(admin|api|assets|icons|store|account|agent)$/i.test(env)
    ? env : `/office-${createHmac('sha256', config.appSecret || 'dev').update('admin-path').digest('hex').slice(0, 10)}`;
  return adminPathCache;
}
export const isAdminPath = (p: string) => p === adminPath() || p.startsWith(adminPath() + '/');
const isLegacyAdmin = (p: string) => (p === '/admin' || p.startsWith('/admin/')) && !p.startsWith('/admin/invite/');

/** Brand colours from Admin → Site & brand, applied to every page without a redeploy. */
const DEFAULT_BRAND = { primary: '#1C3B8C', accent: '#BFD0FF' };
function shade(hex: string, amt: number) {
  const n = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const t = amt < 0 ? 0 : 255; const f = Math.abs(amt);
  return '#' + n.map((c) => Math.round(c + (t - c) * f).toString(16).padStart(2, '0')).join('').toUpperCase();
}
export function brandCss(b: { primary: string; accent: string } | null | undefined): string {
  if (!b || (b.primary.toUpperCase() === DEFAULT_BRAND.primary && b.accent.toUpperCase() === DEFAULT_BRAND.accent)) return '';
  const p = b.primary.toUpperCase(); const a = b.accent.toUpperCase();
  return `<style id="brand-colours">:root,:root[data-theme]{--aig-green:${p};--aig-green-2:${shade(p, 0.08)};--aig-dark:${shade(p, -0.3)};--aig-gold:${a};--aig-gold-2:${shade(a, 0.25)};--yellow:${a};--yellow-2:${shade(a, 0.25)};--yellow-deep:${shade(a, -0.12)}}</style>`;
}

let template: string | null = null;
function getTemplate(): string | null {
  if (template && config.isProduction) return template;
  const f = join(WEB_DIR, 'index.html');
  template = existsSync(f) ? readFileSync(f, 'utf8') : null;
  return template;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function renderIndex(ctx: Ctx, path: string, opts: { admin?: boolean; notFound?: boolean } = {}) {
  const tpl = getTemplate();
  if (!tpl) { ctx.res.writeHead(503, { 'Content-Type': 'text/plain' }); ctx.res.end('Website build missing. Run npm run build.'); return; }
  const meta = PAGES[path];
  const isPrivate = !opts.notFound && (opts.admin || PRIVATE_PREFIXES.some((p) => path === p || path.startsWith(p + '/')));
  const known = !opts.notFound && (!!meta || isPrivate);
  const OFFICIAL_LOGO = `${config.publicBaseUrl}/images/app-icon.png`; // every shared link shows the app icon
  let title0: string | null = null; let desc0: string | null = null; let image0: string | null = OFFICIAL_LOGO;
  const sm = /^\/(?:store|join)\/([a-z0-9-]{3,40})$/.exec(path);
  if (sm) {
    const a = await one(`SELECT store_name, name, store_description, left(md5(logo_data), 8) AS logo_v FROM agents WHERE slug = $1 AND status = 'active' AND removed_at IS NULL`, [sm[1]]).catch(() => null);
    if (a) {
      const nm = String(a.store_name || a.name);
      title0 = path.startsWith('/join/') ? `Join ${nm} as a reseller` : `${nm} | Cheap data bundles`;
      desc0 = String(a.store_description || '').trim() || `Buy MTN, Telecel and AirtelTigo data from ${nm}. Pay with Mobile Money and track every order.`;
      // A shared store or join link shows that store's own logo; a store without one shows the official logo.
      if (a.logo_v) image0 = `${config.publicBaseUrl}/api/store/${sm[1]}/logo?v=${a.logo_v}`;
    }
  }
  const title = title0 ?? meta?.title ?? (isPrivate ? 'RICHIE’S DATA CENTER' : 'Page not found | RICHIE’S DATA CENTER');
  const desc = desc0 ?? meta?.description ?? DEFAULT_DESC;
  const canonical = `${config.publicBaseUrl}${path === '/' ? '/' : path}`;
  const robots = meta?.index ? 'index,follow' : 'noindex,nofollow';
  const business = await getSetting('business').catch(() => null);
  const org: Record<string, unknown> = { '@context': 'https://schema.org', '@type': 'Organization', name: business?.name || 'RICHIE’S DATA CENTER', url: config.publicBaseUrl, logo: `${config.publicBaseUrl}/icons/icon-512.png` };
  if (business?.show_founders) org.founder = foundersOf(business).map((f) => ({ '@type': 'Person', name: f.name, jobTitle: f.title }));
  if (business?.support_email || business?.support_phone) org.contactPoint = { '@type': 'ContactPoint', contactType: 'customer support', areaServed: 'GH', ...(business.support_email ? { email: business.support_email } : {}), ...(business.support_phone ? { telephone: business.support_phone } : {}) };
  const head = [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(desc)}">`,
    `<meta name="robots" content="${robots}">`,
    `<link rel="canonical" href="${esc(canonical)}">`,
    `<meta property="og:type" content="website"><meta property="og:site_name" content="RICHIE’S DATA CENTER">`,
    `<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(canonical)}"><meta property="og:image" content="${image0 ? esc(image0) : `${config.publicBaseUrl}/icons/og.png`}">`,
    `<meta name="twitter:card" content="${image0 ? 'summary' : 'summary_large_image'}">`,
    path === '/' || path === '/about' ? `<script type="application/ld+json">${JSON.stringify(org).replace(/</g, '\\u003c')}</script>` : '',
  ].join('\n    ');
  const brand = await getSetting('brand').catch(() => null);
  const css = brandCss(brand);
  let html = tpl.replace('<!--HEAD-->', head + (css ? `\n    ${css}` : '') + (opts.admin ? `\n    <meta name="dd-ab" content="${esc(adminPath())}">` : ''));
  if (css && brand) html = html.replace(/<meta name="theme-color" content="#(?:1C3B8C|1A5A3C|0D4F38)"/g, `<meta name="theme-color" content="${brand.primary}"`);
  securityHeaders(ctx.res, { html: true });
  ctx.res.writeHead(known ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
  ctx.res.end(ctx.method === 'HEAD' ? undefined : html);
}

function sendFile(ctx: Ctx, file: string, cache: string) {
  const type = TYPES[extname(file)] || 'application/octet-stream';
  const accept = String(ctx.req.headers['accept-encoding'] || '');
  let path = file;
  let encoding: string | null = null;
  if (/\bbr\b/.test(accept) && existsSync(file + '.br')) { path = file + '.br'; encoding = 'br'; }
  else if (/\bgzip\b/.test(accept) && existsSync(file + '.gz')) { path = file + '.gz'; encoding = 'gzip'; }
  let body = readFileSync(path);
  // Videos: phones ask for byte ranges so playback starts at once and seeking works.
  const range = file.endsWith('.mp4') ? /^bytes=(\d*)-(\d*)$/.exec(String(ctx.req.headers.range || '')) : null;
  if (range) {
    const size = body.length;
    const start = range[1] ? Math.min(Number(range[1]), size - 1) : Math.max(0, size - Number(range[2] || 0));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end) { ctx.res.writeHead(416, { 'Content-Range': `bytes */${size}` }); ctx.res.end(); return; }
    securityHeaders(ctx.res, {});
    ctx.res.writeHead(206, { 'Content-Type': type, 'Cache-Control': cache, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) });
    ctx.res.end(ctx.method === 'HEAD' ? undefined : body.subarray(start, end + 1));
    return;
  }
  const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': cache, 'Content-Length': String(body.length), Vary: 'Accept-Encoding', ...(file.endsWith('.mp4') ? { 'Accept-Ranges': 'bytes' } : {}) };
  if (encoding) headers['Content-Encoding'] = encoding;
  securityHeaders(ctx.res, { worker: file.endsWith('sw.js') });
  if (file.endsWith('sw.js')) ctx.res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'");
  ctx.res.writeHead(200, headers);
  ctx.res.end(ctx.method === 'HEAD' ? undefined : body);
}

export async function serveWeb(ctx: Ctx) {
  if (ctx.method !== 'GET' && ctx.method !== 'HEAD') { ctx.res.writeHead(405); ctx.res.end(); return; }
  const path = ctx.path;

  if (path === '/robots.txt') {
    const body = `User-agent: *\nAllow: /\n${PRIVATE_PREFIXES.map((p) => `Disallow: ${p}`).join('\n')}\nDisallow: /api/\nAllow: /api/store/*/logo\n\nSitemap: ${config.publicBaseUrl}/sitemap.xml\n`;
    ctx.res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    ctx.res.end(body);
    return;
  }
  if (path === '/sitemap.xml') {
    const urls = Object.entries(PAGES).filter(([, m]) => m.index).map(([p]) => `<url><loc>${config.publicBaseUrl}${p}</loc></url>`).join('');
    ctx.res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    ctx.res.end(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`);
    return;
  }

  // Store picture for link previews: /store-logo/<slug>.png (the agent's own logo, served as an image).
  const logoM = /^\/store-logo\/([a-z0-9-]{3,40})\.png$/.exec(path);
  if (logoM) {
    const a = await one(`SELECT logo_data FROM agents WHERE slug = $1 AND status = 'active' AND removed_at IS NULL`, [logoM[1]]).catch(() => null);
    const m = a?.logo_data ? /^data:image\/(png|jpeg|webp);base64,(.+)$/.exec(String(a.logo_data)) : null;
    if (!m) { ctx.res.writeHead(404, { 'Content-Type': 'text/plain' }); ctx.res.end('Not found'); return; }
    ctx.res.writeHead(200, { 'Content-Type': `image/${m[1]}`, 'Cache-Control': 'public, max-age=3600' });
    ctx.res.end(Buffer.from(m[2], 'base64'));
    return;
  }

  // Static files (never allow path traversal outside the web directory).
  if (extname(path)) {
    const file = normalize(join(WEB_DIR, path));
    if (file.startsWith(WEB_DIR) && existsSync(file) && statSync(file).isFile()) {
      const immutable = path.startsWith('/assets/');
      const noCache = path === '/sw.js' || path.endsWith('.webmanifest');
      sendFile(ctx, file, immutable ? 'public, max-age=31536000, immutable' : noCache ? 'no-cache' : 'public, max-age=86400');
      return;
    }
    ctx.res.writeHead(404, { 'Content-Type': 'text/plain' });
    ctx.res.end('Not found');
    return;
  }
  const clean = path.length > 1 ? path.replace(/\/+$/, '') : path;
  if (isAdminPath(clean)) {
    const allow = adminAllowList();
    if (allow.length && !ipAllowed(ctx.ip, allow)) return renderIndex(ctx, clean, { notFound: true });
    return renderIndex(ctx, clean, { admin: true });
  }
  if (isLegacyAdmin(clean)) {
    if (ctx.user && ctx.user.role !== 'customer') {
      const qs = ctx.query.toString();
      ctx.res.writeHead(302, { Location: adminPath() + clean.slice('/admin'.length) + (qs ? `?${qs}` : ''), 'Cache-Control': 'no-store' });
      ctx.res.end();
      return;
    }
    return renderIndex(ctx, clean, { notFound: true });
  }
  await renderIndex(ctx, clean);
}
