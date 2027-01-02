import { config, assertProductionConfig, paymentsMode } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { moveData } from './db/movedata.js';
import { createApp } from './app.js';
import { loadPersistedBans } from './http/security.js';
import { finishJobs, startWorker, usedWithin, hasOpenWork } from './services/jobs.js';
import { periodicTasks, checkNewSuppliers, reconcileOpenPayments, recheckOpenDeliveries } from './services/orders.js';
import { log } from './lib/log.js';
import { adapterFor } from './suppliers/adapters.js';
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
    // While Datahub is connected but still switched off, its key is checked once at start. It only reads the wallet.
    void (async () => { if (!process.env.DATAHUB_API_KEY) return; const { rows } = await pool.query(`SELECT id, adapter FROM suppliers WHERE adapter = 'datahub' AND NOT is_enabled`); if (!rows.length) return; const r = await adapterFor('datahub')!.testConnection(); await pool.query('UPDATE suppliers SET last_check_at = now(), last_check_ok = $2, last_check_message = $3, balance_minor = COALESCE($4::bigint, balance_minor), balance_checked_at = now() WHERE id = $1', [rows[0].id, r.ok, r.message, r.balanceMinor ?? null]); log.info('datahub check', { ok: r.ok, message: r.message }); })().catch((e) => log.warn('datahub check failed', { err: e }));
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
