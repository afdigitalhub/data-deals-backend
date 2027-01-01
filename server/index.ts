import { config, assertProductionConfig, paymentsMode } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { moveData } from './db/movedata.js';
import { createApp } from './app.js';
import { loadPersistedBans } from './http/security.js';
import { finishJobs, startWorker, usedWithin, hasOpenWork } from './services/jobs.js';
import { periodicTasks, checkNewSuppliers, reconcileOpenPayments, recheckOpenDeliveries } from './services/orders.js';
import { log } from './lib/log.js';
import { chatReminders } from './services/chat.js';
import { emailConfigured } from './services/notify.js';

async function main() {
  const problems = assertProductionConfig();
  if (problems.length) {
    for (const p of problems) log.error('configuration problem', { problem: p });
    process.exit(1);
  }
  await migrate();
  await moveData();
  await loadPersistedBans();
  const server = createApp();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;
  server.listen(config.port, () => log.info('RICHIE’S DATA CENTER running', { port: config.port, env: config.nodeEnv, payments: paymentsMode(), email: emailConfigured(), baseUrl: config.publicBaseUrl }));
  if (config.workerEnabled) {
    startWorker(periodicTasks, reconcileOpenPayments);
    // Read once at start, no names or numbers: why payments fail, and how long today's orders really took at each supplier.
    void (async () => {
      const a = await pool.query(`SELECT to_char(p.created_at, 'HH24:MI') AS t, p.status AS s, p.amount_minor::int AS amt, p.channel AS ch, left(COALESCE(p.gateway_response, ''), 90) AS why, left(o.recipient_phone, 3) AS pre, right(o.reference, 4) AS ref FROM payments p LEFT JOIN orders o ON o.id = p.order_id WHERE p.created_at > now() - interval '5 hours' ORDER BY p.created_at DESC LIMIT 60`);
      for (let i = 0; i < a.rows.length; i += 12) log.info('check payments', { rows: a.rows.slice(i, i + 12).map((r) => Object.values(r).join('|')) });
      const b = await pool.query(`SELECT right(o.reference, 4) AS ref, o.network_code AS net, o.product_snapshot->>'name' AS n, o.status AS st, s.name AS sup, to_char(o.paid_at, 'DD HH24:MI:SS') AS paid, (SELECT string_agg(to_char(t.started_at, 'HH24:MI:SS') || ' ' || x.name || ' ' || t.status, ' > ' ORDER BY t.attempt_no) FROM delivery_attempts t JOIN suppliers x ON x.id = t.supplier_id WHERE t.order_id = o.id) AS tries, to_char(o.delivered_at, 'DD HH24:MI:SS') AS done FROM orders o LEFT JOIN suppliers s ON s.id = o.supplier_id WHERE o.paid_at > now() - interval '14 hours' ORDER BY o.paid_at DESC LIMIT 60`);
      for (let i = 0; i < b.rows.length; i += 10) log.info('check orders', { rows: b.rows.slice(i, i + 10).map((r) => Object.values(r).join('|')) });
    })().catch((e) => log.warn('check not read', { err: e }));
    checkNewSuppliers().catch((e) => log.warn('new supplier check failed', { err: e }));
    let checking = false; let lastRecheck = 0;
    setInterval(async () => {
      // While the site is used or an order is open: every minute. On a quiet site once an hour, so the database can rest.
      if (checking || (!usedWithin(20 * 60_000) && !hasOpenWork() && Date.now() - lastRecheck < 60 * 60_000)) return;
      checking = true; lastRecheck = Date.now();
      try { await recheckOpenDeliveries(); } catch (e) { log.warn('delivery recheck failed', { err: e }); } finally { checking = false; }
    }, 60_000).unref();
    setInterval(() => { if (usedWithin(30 * 60_000)) chatReminders().catch((e) => log.warn('chat reminders failed', { err: e })); }, 60_000).unref();
  }

  let closing = false;
  const shutdown = (sig: string) => {
    if (closing) return;
    closing = true;
    log.info('shutting down', { sig });
    const closed = new Promise<void>((r) => server.close(() => r()));
    server.closeIdleConnections();
    void Promise.all([finishJobs(27_000), Promise.race([closed, new Promise((r) => setTimeout(r, 10_000))])])
      .then(([left]) => { log.info('closed', { jobsLeft: left }); return pool.end(); }).catch(() => {}).finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 28_500).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { err: e }));
}

main().catch((e) => {
  log.error('startup failed', { err: e });
  process.exit(1);
});
