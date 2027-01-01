import { config, assertProductionConfig } from './config.js';
import { migrate } from './db/migrate.js';
import { seedOnce } from './seed.js';
import { pool } from './db/pool.js';
import { createApp } from './app.js';
import { log } from './lib/log.js';
import { look } from './lib/look.js';
import { arm } from './lib/ring.js';
import { brainCheck } from './lib/brain.js';
import { voiceCheck } from './lib/voice.js';

async function main() {
  const problems = assertProductionConfig();
  if (problems.length) {
    for (const p of problems) log.error('configuration problem', { problem: p });
    process.exit(1);
  }
  await migrate();
  await seedOnce();
  await arm().catch((e) => log.warn('tempo bell not ready', { err: e }));
  const server = createApp();
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 60_000;
  server.listen(config.port, () => log.info('3D Interactive store running', { port: config.port, env: config.nodeEnv, baseUrl: config.publicBaseUrl }));
  // Once after each start: can TEMPO still reach the places he finds answers?
  if (config.nodeEnv === 'production') setTimeout(() => { void brainCheck(); void voiceCheck(); for (const x of ['who is the president of Ghana', 'what is photosynthesis', 'weather in Kumasi']) void look(x).then((r) => log.info('tempo lookup check', { ask: x, ok: !!r, say: r?.say.slice(0, 200) ?? '' })); }, 5000).unref();

  const shutdown = (sig: string) => {
    log.info('shutting down', { sig });
    server.close(() => pool.end().finally(() => process.exit(0)));
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (e) => log.error('unhandled rejection', { err: e }));
}

main().catch((e) => {
  log.error('startup failed', { err: e });
  process.exit(1);
});
