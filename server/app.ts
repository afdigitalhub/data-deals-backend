import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { config } from './config.js';
import { HttpError, Router, createCtx, readBody, sendError } from './http/core.js';
import { isAttacker, wasteTime, blockedGuard, blockedMessage, csrfGuard, missedPage, probeGuard, rateLimit, securityHeaders } from './http/security.js';
import { loadSession } from './auth/sessions.js';
import { registerPublicRoutes } from './routes/public.js';
import { registerAccountRoutes } from './routes/account.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerWebhookRoutes } from './routes/webhooks.js';
import { registerPushRoutes } from './routes/push.js';
import { registerChatRoutes } from './routes/chat.js';
import { registerAgentRoutes } from './routes/agent.js';
import { registerRewardRoutes } from './routes/rewards.js';
import { enforceStaffTwoStep, registerControlRoutes } from './routes/control.js';
import { registerPlanRoutes } from './routes/plans.js';
import { registerScheduleRoutes } from './routes/schedules.js';
import { registerGuardRoutes } from './routes/guard.js';
import { enforceLockdown } from './services/guard.js';
import { registerComplaintRoutes } from './routes/complaints.js';
import { registerServiceRoutes } from './routes/services.js';
import { registerCommandRoutes } from './routes/command.js';
import { registerMembershipRoutes } from './routes/membership.js';
import { registerShopRoutes } from './routes/shop2.js';
import { registerCommunityRoutes } from './routes/community.js';
import './services/autocare.js';
import { noteActivity } from './services/jobs.js';
import { enforceAdminIp } from './services/security.js';
import { isAdminPath, serveWeb } from './web.js';
import { fakeLedger } from './payments/provider.js';
import { log } from './lib/log.js';
import { audit } from './services/audit.js';

export function buildRouter() {
  const r = new Router();
  registerPublicRoutes(r);
  registerAccountRoutes(r);
  registerAdminRoutes(r);
  registerWebhookRoutes(r);
  registerPushRoutes(r);
  registerChatRoutes(r);
  registerAgentRoutes(r);
  registerRewardRoutes(r);
  registerControlRoutes(r);
  registerGuardRoutes(r);
  registerScheduleRoutes(r);
  registerPlanRoutes(r);
  registerComplaintRoutes(r);
  registerServiceRoutes(r);
  registerCommandRoutes(r);
  registerMembershipRoutes(r);
  registerShopRoutes(r);
  registerCommunityRoutes(r);
  return r;
}

export function createApp() {
  const router = buildRouter();
  const apiLimiter = rateLimit('api', 3000, 5 * 60_000);

  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const ctx = createCtx(req, res);
    const started = Date.now();
    try {
      // Blocked addresses get nothing, on every page. Obvious hacking probes are blocked on the first try.
      if (!ctx.path.startsWith('/api/webhooks/')) {
        try { blockedGuard(ctx); probeGuard(ctx); }
        catch (e) { if (isAttacker(ctx.ip) && wasteTime(res, ctx.path)) return; res.writeHead(e instanceof HttpError && e.status === 429 ? 429 : 403, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }); res.end(blockedMessage(ctx.ip)); return; }
      }
      if (ctx.path.startsWith('/api/')) {
        securityHeaders(res);
        if (ctx.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
        const isWebhook = ctx.path.startsWith('/api/webhooks/');
        await readBody(ctx, isWebhook ? 1024 * 1024 : ctx.path === '/api/admin/assets' ? 1200 * 1024 : ctx.path === '/api/agent/flyers' ? 700 * 1024 : 100 * 1024);
        if (!isWebhook) {
          apiLimiter(ctx);
          csrfGuard(ctx);
          await loadSession(ctx);
          enforceAdminIp(ctx);
          await enforceStaffTwoStep(ctx);
          await enforceLockdown(ctx);
        }
        const m = router.match(ctx.method, ctx.path);
        if (m === null) { missedPage(ctx.ip); ctx.json(404, { error: { message: 'Not found', code: 'not_found' } }); return; }
        noteActivity();
        if (m === 'method') { ctx.json(405, { error: { message: 'Method not allowed', code: 'method' } }); return; }
        ctx.params = m.params;
        // Safety net: every successful admin change is recorded (method and path only, never the body),
        // and recorded before the reply goes out, so the record always exists once the client has its answer.
        const auditThis = ctx.path.startsWith('/api/admin/') && ctx.method !== 'GET' && !!ctx.user && ctx.user.role !== 'customer';
        if (auditThis) ctx.hold = true;
        try {
          await router.run(ctx, m.route);
          if (auditThis && ctx.held && ctx.held.status < 400) {
            await audit(ctx, 'admin.request', 'http', null, null, { method: ctx.method, path: ctx.path }).catch(() => {});
          }
        } finally {
          ctx.hold = false;
          ctx.flush();
        }
        return;
      }
      if (config.fakePayments && ctx.path === '/__fake-pay') return fakePayPage(ctx);
      if (ctx.path === '/admin' || ctx.path.startsWith('/admin/') || isAdminPath(ctx.path)) await loadSession(ctx);
      await serveWeb(ctx);
    } catch (e) {
      if (ctx.path.startsWith('/api/')) sendError(ctx, e);
      else { log.error('web error', { err: e }); if (!res.headersSent) { res.writeHead(500); res.end('Server error'); } }
    } finally {
      const ms = Date.now() - started;
      if (ctx.path.startsWith('/api/') && (ms > 2000 || res.statusCode >= 500)) log.warn('slow or failed request', { path: ctx.path, status: res.statusCode, ms, reqId: ctx.id });
    }
  });
}

/** Local-development stand-in for the Paystack checkout page. Never available in production. */
function fakePayPage(ctx: import('./http/core.js').Ctx) {
  const ref = ctx.query.get('reference') || '';
  const t = fakeLedger.get(ref);
  const outcome = ctx.query.get('outcome');
  if (t && outcome) {
    t.status = outcome === 'success' ? 'success' : 'failed';
    const back = new URL(t.callbackUrl || '/', 'http://x');
    ctx.res.writeHead(302, { Location: back.pathname + back.search + `&reference=${encodeURIComponent(ref)}` });
    ctx.res.end();
    return;
  }
  ctx.res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  ctx.res.end(`<!doctype html><meta name=viewport content="width=device-width"><body style="font-family:sans-serif;padding:24px">
    <h2>TEST payment page (not real money)</h2><p>Reference ${ref.replace(/[<>&"]/g, '')} — amount ${t ? (t.amountMinor / 100).toFixed(2) : '?'} GHS</p>
    <p><a href="?reference=${encodeURIComponent(ref)}&outcome=success">Simulate successful payment</a></p><p><a href="?reference=${encodeURIComponent(ref)}&outcome=failed">Simulate failed payment</a></p></body>`);
}
