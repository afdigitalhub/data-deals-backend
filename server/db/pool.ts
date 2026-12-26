import { AsyncLocalStorage } from 'node:async_hooks';
import pg, { type PoolConfig, type PoolClient } from 'pg';
import { config } from '../config.js';
import { log } from '../lib/log.js';

// BIGINT columns hold money in pesewas and row counts; both are far below 2^53, so plain numbers are exact.
pg.types.setTypeParser(20, (v: string) => Number(v));

function buildPoolConfig(): PoolConfig {
  const raw = config.databaseUrl;
  if (!raw) return { connectionString: raw };
  const url = new URL(raw);
  const isLocal = ['localhost', '127.0.0.1', ''].includes(url.hostname) || url.searchParams.has('host') || !url.hostname.includes('.'); // a name without a dot is the host's own private network
  // We manage TLS explicitly (verified certificates for Neon), so drop URL flags that would override it.
  url.searchParams.delete('sslmode');
  url.searchParams.delete('channel_binding');
  return {
    connectionString: url.toString(),
    ssl: isLocal ? undefined : { rejectUnauthorized: true },
    max: Number(process.env.DB_POOL_MAX || 12),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 30_000,
  };
}

export const pool = new pg.Pool(buildPoolConfig());
pool.on('error', (err: Error) => log.error('db pool error', { err }));

export type Queryable = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

export async function q<T = any>(text: string, params: unknown[] = [], db: Queryable = pool): Promise<T[]> {
  const r = await db.query(text, params);
  return r.rows as T[];
}

export async function one<T = any>(text: string, params: unknown[] = [], db: Queryable = pool): Promise<T | undefined> {
  const r = await db.query(text, params);
  return r.rows[0] as T | undefined;
}

/**
 * A crowd of orders at the same second waits in line here, first come first served. Work inside a transaction also needs
 * ordinary connections (settings, prices), so some are always kept free: without that, enough orders at once would each hold
 * one connection while waiting for another, and all of them would fail.
 */
const TX_MAX = Math.max(1, Number(process.env.DB_POOL_MAX || 12) - 5);
const TX_WAIT_MS = 45_000;
let running = 0;
const line: Array<() => void> = [];
const inside = new AsyncLocalStorage<{ open: boolean }>();
export class BusyError extends Error { constructor() { super('too many orders waiting'); this.name = 'BusyError'; } }
async function turn(): Promise<() => void> {
  if (running < TX_MAX) running++;
  else await new Promise<void>((resolve, reject) => {
    const go = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { const i = line.indexOf(go); if (i >= 0) line.splice(i, 1); reject(new BusyError()); }, TX_WAIT_MS);
    line.push(go);
  });
  return () => { const next = line.shift(); if (next) next(); else running--; };
}

/** Run fn inside a single database transaction. Rolls back on any error. */
export async function tx<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  if (inside.getStore()?.open) return run(fn); // already holding a place: waiting for a second one could never end
  const leave = await turn(); const mine = { open: true };
  try { return await inside.run(mine, () => run(fn)); } finally { mine.open = false; leave(); }
}
async function run<T>(fn: (db: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be gone */ }
    throw e;
  } finally {
    client.release();
  }
}

export function isUniqueViolation(e: unknown, constraint?: string): boolean {
  const err = e as { code?: string; constraint?: string };
  return err?.code === '23505' && (!constraint || err.constraint === constraint);
}
