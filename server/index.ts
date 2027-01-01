import { backupMissing, queueBackup } from './services/autobackup.js';
import { config, assertProductionConfig, paymentsMode } from './config.js';
import { migrate } from './db/migrate.js';
import { pool } from './db/pool.js';
import { createApp } from './app.js';
import { loadPersistedBans } from './http/security.js';
import { finishJobs, startWorker } from './services/jobs.js';
import { periodicTasks, reconcileOpenPayments, recheckOpenDeliveries } from './services/orders.js';
import { log } from './lib/log.js';
import { adapterFor, databosshubLines, myztaPrices } from './suppliers/adapters.js';
import { checkDueNumbers } from './services/numberlists.js';
import { watchSite } from './services/watch.js';
import { chatReminders } from './services/chat.js';
import { emailConfigured } from './services/notify.js';

async function main() {
  const problems = assertProductionConfig();
  if (problems.length) {
    for (const p of problems) log.error('configuration problem', { problem: p });
    process.exit(1);
  }
  await migrate();
  await loadPersistedBans();
  const server = createApp();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;
  server.listen(config.port, () => log.info('AIG Data Solution running', { port: config.port, env: config.nodeEnv, payments: paymentsMode(), email: emailConfigured(), baseUrl: config.publicBaseUrl }));
  if (config.workerEnabled) {
    startWorker(periodicTasks, reconcileOpenPayments);
    let checking = false;
    setInterval(async () => {
      if (checking) return;
      checking = true;
      try { await recheckOpenDeliveries(); } catch (e) { log.warn('delivery recheck failed', { err: e }); } finally { checking = false; }
    }, 60_000).unref();
    // The website looks for its own problems every minute. It only reads and tells.
    let looking = false;
    setInterval(async () => {
      if (looking) return;
      looking = true;
      try { await watchSite(); } catch (e) { log.warn('site check failed', { err: e }); } finally { looking = false; }
    }, 60_000).unref();
    // DataBossHub's key is saved but it is not connected yet: read its price list once at start, for comparing. It only reads.
    void (async () => { const [c] = (await pool.query(`SELECT count(*)::int AS n FROM suppliers WHERE adapter LIKE 'databosshub%'`)).rows; if (!c.n) for (const l of await databosshubLines()) log.info('databosshub prices', l); })().catch((e) => log.warn('databosshub prices not read', { err: e }));
    // MyZtaData: its price list is read once at start until it is switched on, for comparing. It only reads.
    void (async () => { if (!process.env.MYZTADATA_API_KEY) return; const [c] = (await pool.query(`SELECT count(*)::int AS n FROM suppliers WHERE adapter = 'myztadata' AND is_enabled`)).rows; if (!c.n) log.info('myztadata prices', await myztaPrices()); })().catch((e) => log.warn('myztadata prices not read', { err: e }));
    // At start, prove the MTN Instant number check: a number Datahub refused must say no, one it delivered to must say yes. It only asks.
    void (async () => { const { rows } = await pool.query(`SELECT DISTINCT ON (t.status) t.status, o.recipient_phone AS phone, p.supplier_product_code, p.data_mb, s.adapter FROM delivery_attempts t JOIN orders o ON o.id = t.order_id JOIN products p ON p.id = o.product_id JOIN suppliers s ON s.id = p.supplier_id WHERE p.supplier_product_code = 'INSTANT' AND (t.status = 'success' OR t.error_message ILIKE '%not eligible%') ORDER BY t.status, t.started_at DESC`); for (const r of rows) { const t = Date.now(); const can = await adapterFor(r.adapter)?.canReceive?.({ requestId: 'check', kind: 'data', network: 'MTN', recipient: r.phone, productCode: r.supplier_product_code, dataMb: r.data_mb } as any); log.info('instant number check', { before: r.status === 'success' ? 'delivered' : 'refused', says: can === true ? 'yes' : can === false ? 'no' : 'no answer', ms: Date.now() - t }); } })().catch((e) => log.warn('instant number check not read', { err: e }));
    let asking = false;
    setInterval(async () => {
      if (asking) return;
      asking = true;
      try { await checkDueNumbers(); } catch (e) { log.warn('number list check failed', { err: e }); } finally { asking = false; }
    }, 20_000).unref();
    // The nightly copy of every record, locked and emailed to the owner.
    const backup = () => { queueBackup().then(() => backupMissing()).catch((e) => log.warn('backup check failed', { err: e })); };
    setTimeout(backup, 45_000).unref(); setInterval(backup, 5 * 60_000).unref();
    setInterval(() => { chatReminders().catch((e) => log.warn('chat reminders failed', { err: e })); }, 60_000).unref();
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
