import { log } from '../lib/log.js';
import { config } from '../config.js';

/**
 * Supplier adapters turn a paid order into a real top-up through an AUTHORISED supplier API.
 *
 * Outcomes are deliberately strict:
 *  - success : the supplier's documented contract says the top-up is CONFIRMED delivered
 *  - pending : the supplier accepted the request but has not confirmed delivery yet
 *  - failed  : the supplier definitively says it was NOT delivered (safe to retry or refund)
 *  - unknown : timeout / network error / unexpected reply — it MAY have been delivered.
 *              Never retried automatically; goes to the admin investigation queue.
 */
export type DeliveryOutcome = 'success' | 'pending' | 'failed' | 'unknown';
export interface DeliveryResult { outcome: DeliveryOutcome; supplierReference?: string | null; message?: string; costMinor?: number | null; raw?: Record<string, unknown>;
  /** When the supplier says the order was finished (if its reply includes a time). Used so our delivery time matches theirs. */
  deliveredAt?: string | null;
  /** The supplier refused ONLY because our wallet there is empty. Nothing was sent, so it is safe to try again after a top-up. */
  lowBalance?: boolean;
  /** The supplier refused ONLY because it already has an identical order for this number in progress. Nothing was sent or charged, so the order waits and is tried again later. */
  retryLater?: boolean;
  /** The supplier refused ONLY because it is still checking a new number (minutes, not weeks). Nothing was sent or charged, so the order waits and is tried again. */
  numberChecking?: boolean;
  /** The supplier refused ONLY because of the number itself (not verified, or its check did not finish). Nothing was sent or charged. */
  numberRefused?: boolean }
export interface DeliveryRequest { requestId: string; kind: 'data' | 'airtime'; network: string; recipient: string; productCode: string | null; faceValueMinor: number | null; dataMb?: number | null }

export interface SupplierPrice { network: string; gb: number | null; priceMinor: number; label: string }

export interface SupplierAdapter {
  code: string;
  /** Automated adapters send requests to a supplier API. The manual adapter never does. */
  automated: boolean;
  missingConfig(): string[];
  testConnection(): Promise<{ ok: boolean; message: string; balanceMinor?: number | null }>;
  deliver(req: DeliveryRequest): Promise<DeliveryResult>;
  checkStatus?(req: DeliveryRequest, supplierReference: string | null): Promise<DeliveryResult>;
  /** Returns a reason if this adapter cannot deliver this request, checked BEFORE anything is sent. */
  unsupported?(req: DeliveryRequest): string | null;
  /** Read-only price list: what this supplier charges us per bundle. Places no order. */
  priceList?(): Promise<{ ok: boolean; message: string; items: SupplierPrice[] }>;
  /** Asks the supplier if this number may receive this package, before anybody pays. false = surely not, null = they did not say. Sends and charges nothing. */
  canReceive?(req: DeliveryRequest): Promise<boolean | null>;
  /** Set while a supplier is known but cannot be built yet (e.g. "Waiting for API details"). */
  waiting?: string;
}

const manual: SupplierAdapter = {
  code: 'manual',
  automated: false,
  missingConfig: () => [],
  async testConnection() { return { ok: true, message: 'Manual fulfilment is handled by authorised admins in the dashboard.' }; },
  async deliver() { throw new Error('manual adapter does not deliver automatically'); },
};

/**
 * RemaData — the founders' chosen supplier. RemaData does not publish public API documentation, so this adapter
 * is intentionally NOT wired to any guessed endpoints. Once the founders receive the official API documentation
 * and credentials, implement deliver()/checkStatus() against that contract and set the env vars below.
 */
const remadata: SupplierAdapter = {
  code: 'remadata',
  automated: true,
  waiting: 'Waiting for API documentation',
  missingConfig() {
    const m: string[] = [];
    if (!config.remadata.apiKey) m.push('REMADATA_API_KEY');
    if (!config.remadata.baseUrl) m.push('REMADATA_API_BASE_URL');
    m.push('Official RemaData API documentation (request/response contract not yet implemented)');
    return m;
  },
  async testConnection() {
    return { ok: false, message: 'Not connected. Waiting for RemaData API documentation and credentials.' };
  },
  async deliver() {
    return { outcome: 'failed', message: 'RemaData integration is not connected yet — no request was sent.' };
  },
};

/**
 * Sandbox supplier — ONLY for automated tests and local development (refuses to run in production).
 * Recipient number endings choose the simulated outcome: ...1 failed, ...2 unknown, ...3 pending→success, else success.
 */
export const sandboxCalls: DeliveryRequest[] = [];
const sandbox: SupplierAdapter = {
  code: 'sandbox',
  automated: true,
  missingConfig: () => (config.supplierSandbox ? [] : ['SUPPLIER_SANDBOX (test environments only)']),
  async testConnection() { return { ok: config.supplierSandbox, message: config.supplierSandbox ? 'Sandbox reachable (TEST ONLY)' : 'Sandbox disabled', balanceMinor: null }; },
  async deliver(req) {
    if (!config.supplierSandbox) return { outcome: 'failed', message: 'sandbox disabled' };
    sandboxCalls.push(req);
    const end = req.recipient.slice(-1);
    if (end === '1') return { outcome: 'failed', supplierReference: 'SBX-F-' + req.requestId, message: 'Sandbox: recipient not eligible' };
    if (end === '2') return { outcome: 'unknown', message: 'Sandbox: simulated timeout' };
    if (end === '3') return { outcome: 'pending', supplierReference: 'SBX-P-' + req.requestId, message: 'Sandbox: accepted, awaiting confirmation' };
    return { outcome: 'success', supplierReference: 'SBX-S-' + req.requestId, message: 'Sandbox: delivered (TEST)' };
  },
  async checkStatus(req, ref) {
    return { outcome: 'success', supplierReference: ref || 'SBX-S-' + req.requestId, message: 'Sandbox: confirmed (TEST)' };
  },
};


/**
 * DataMart GH — documented at https://www.datamartgh.shop/api-doc (Authentication + Purchase Data sections).
 *  POST {base}/purchase  headers: X-API-Key, X-Idempotency-Key (+ X-API-Secret if enabled)
 *  body: { phoneNumber: "0551234567", network: "YELLO" | "TELECEL" | "AT_PREMIUM", capacity: "5" (GB), gateway: "wallet", ref }
 *  reply: { status: "success", data: { purchaseId, orderReference, price, orderStatus: "completed" | ... } }
 *         { status: "error", message } on refusal (e.g. insufficient wallet balance) — nothing is charged.
 * The idempotency key is our attempt id, so a retry of the same attempt can never charge twice.
 */
const DM_NETWORK: Record<string, string> = { MTN: 'YELLO', TELECEL: 'TELECEL', AT: 'AT_PREMIUM' };
const DM_TIMEOUT_MS = 45_000;

export function datamartCapacity(req: DeliveryRequest): string | null {
  const code = (req.productCode || '').trim().toUpperCase().replace(/\s*GB$/, '');
  if (code) return /^\d+(\.\d+)?$/.test(code) && Number(code) > 0 ? String(Number(code)) : null;
  if (req.dataMb && req.dataMb % 1024 === 0) return String(req.dataMb / 1024);
  return null;
}

interface DmEnv { apiKey: string; apiSecret: string; refPrefix: string; baseUrl: string; keyName: string }
/** Keys for a DataMart connection. The first connection uses DATAMART_*; extra accounts use their own prefix (e.g. DATAMART2_*). */
function datamartEnv(prefix: string | null): DmEnv {
  if (!prefix || prefix === 'DATAMART') return { ...config.datamart, keyName: 'DATAMART_API_KEY' };
  const e = process.env;
  return {
    apiKey: e[`${prefix}_API_KEY`] || '', apiSecret: e[`${prefix}_API_SECRET`] || '', refPrefix: e[`${prefix}_REF_PREFIX`] || '',
    baseUrl: (e[`${prefix}_API_BASE_URL`] || config.datamart.baseUrl).replace(/\/+$/, ''), keyName: `${prefix}_API_KEY`,
  };
}

async function dmCall(env: DmEnv, method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<{ http: number; json: any }> {
  const headers: Record<string, string> = { 'X-API-Key': env.apiKey, Accept: 'application/json' };
  if (env.apiSecret) headers['X-API-Secret'] = env.apiSecret;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey;
  const res = await fetch(env.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(DM_TIMEOUT_MS) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { http: res.status, json };
}

const toMinor = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? Math.round(Number(v) * 100) : null);

export function interpretDatamartPurchase(http: number, json: any): DeliveryResult {
  const msg = (json && typeof json.message === 'string' ? json.message : '') || `HTTP ${http}`;
  const code = json && typeof json.code === 'string' ? json.code : '';
  // Server errors, "already processing" and odd replies: the bundle MAY have gone through. Never guess.
  if (http >= 500 || http === 408 || http === 409 || code === 'REQUEST_IN_PROGRESS') return { outcome: 'unknown', message: `DataMart: ${msg}` };
  if (http >= 400) {
    const lowBalance = /insufficient[\s\w]*balance|low\s+balance|insufficient\s+funds/i.test(msg) || /INSUFFICIENT/i.test(code);
    return { outcome: 'failed', lowBalance, message: `DataMart refused the order (nothing was sent): ${msg}${code ? ` [${code}]` : ''}` };
  }
  if (!json || json.status !== 'success' || !json.data) {
    if (json && json.status === 'error') return { outcome: 'failed', message: `DataMart refused the order: ${msg}` };
    return { outcome: 'unknown', message: `DataMart gave an unexpected reply (${msg})` };
  }
  const d = json.data;
  const ref = String(d.orderReference || d.purchaseId || d.transactionReference || '') || null;
  const status = String(d.orderStatus || '').toLowerCase();
  const costMinor = toMinor(d.price);
  if (status === 'completed' || status === 'delivered' || status === 'successful' || status === 'success') return { outcome: 'success', supplierReference: ref, costMinor, message: 'DataMart: delivered' };
  if (status === 'failed' || status === 'cancelled' || status === 'canceled' || status === 'refunded') return { outcome: 'failed', supplierReference: ref, message: `DataMart: order ${status}` };
  return { outcome: 'pending', supplierReference: ref, costMinor, message: `DataMart accepted the order (status: ${status || 'processing'}). Confirm delivery in the DataMart dashboard.` };
}

/** The time DataMart says the order finished, if its reply carries one. Never trusted blindly: orders.ts keeps it between payment and now. */
function supplierTime(d: any): string | null {
  const ok = (v: unknown) => { const t = typeof v === 'string' || typeof v === 'number' ? new Date(v as any) : null; return t && !Number.isNaN(t.getTime()) && t.getFullYear() > 2020 ? t.toISOString() : null; };
  for (const k of ['completedAt', 'completed_at', 'deliveredAt', 'delivered_at', 'finishedAt', 'finished_at', 'fulfilledAt', 'fulfilled_at', 'processedAt', 'processed_at']) { const t = ok(d?.[k]); if (t) return t; }
  // Any other field that names the finish (e.g. statusTimestamps.completed), one level deep.
  for (const [k, v] of Object.entries(d ?? {})) {
    if (/complet|deliver|finish|fulfil/i.test(k)) { const t = ok(v); if (t) return t; if (v && typeof v === 'object') for (const [k2, v2] of Object.entries(v as any)) { if (/complet|deliver|finish|fulfil/i.test(k2)) { const t2 = ok(v2); if (t2) return t2; } } }
  }
  for (const k of ['updatedAt', 'updated_at']) { const t = ok(d?.[k]); if (t) return t; }
  return null;
}

/** Documented at api-doc "Order Status": GET /order-status/:reference → data.orderStatus
 *  pending | waiting | processing | completed | failed | refunded | cancelled */
export function interpretDatamartStatus(http: number, json: any, ref: string | null): DeliveryResult {
  if (http >= 500 || http === 0) return { outcome: 'unknown', supplierReference: ref, message: `DataMart status check failed (HTTP ${http})` };
  if (http === 404) return { outcome: 'pending', supplierReference: ref, message: 'DataMart has not listed this order yet' };
  if (http >= 400 || !json || json.status !== 'success' || !json.data) return { outcome: 'pending', supplierReference: ref, message: `DataMart status unclear (${(json && json.message) || `HTTP ${http}`})` };
  const d = json.data;
  const st = String(d.orderStatus || '').toLowerCase();
  const sref = String(d.reference || ref || '') || null;
  if (st === 'completed' || st === 'delivered' || st === 'successful' || st === 'success') {
    const at = supplierTime(d);
    // Field NAMES only (never values): shows in the logs which time field DataMart really sends, so the tracker can match its dashboard exactly.
    if (!at) log.warn('datamart status carries no finish time', { keys: Object.keys(d).slice(0, 30) });
    return { outcome: 'success', supplierReference: sref, costMinor: toMinor(d.price), message: 'DataMart: delivered', deliveredAt: at };
  }
  if (st === 'failed' || st === 'refunded' || st === 'cancelled' || st === 'canceled') return { outcome: 'failed', supplierReference: sref, message: `DataMart: order ${st}` };
  return { outcome: 'pending', supplierReference: sref, message: `DataMart: ${st || 'processing'}` };
}

function makeDatamart(prefix: string | null): SupplierAdapter {
  const env = () => datamartEnv(prefix);
  return {
    code: prefix ? `datamart:${prefix}` : 'datamart',
    automated: true,
    missingConfig() { const e = env(); return e.apiKey ? [] : [e.keyName]; },
    unsupported(req) {
      if (req.kind !== 'data') return 'DataMart is only connected for data bundles';
      if (!DM_NETWORK[req.network]) return `DataMart does not support network ${req.network}`;
      if (!datamartCapacity(req)) return 'Set the DataMart bundle size in GB (e.g. 1, 2, 5) as the supplier product code';
      return null;
    },
    async testConnection() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set in Render yet.` };
      // Read-only wallet balance check. Places no order and spends nothing.
      const { http, json } = await dmCall(e, 'GET', '/balance');
      const msg = (json && json.message) || `HTTP ${http}`;
      if (http === 401 || http === 403) return { ok: false, message: `DataMart rejected the API key (${msg}). Check the key in Render, and the IP allow-list in DataMart.` };
      if (http === 404) return { ok: false, message: 'DataMart balance address not found. Send the Balance section of the DataMart docs so it can be confirmed.' };
      if (http >= 200 && http < 300 && json && json.status === 'success') {
        const d = json.data ?? json;
        const bal = toMinor(d.balance ?? d.walletBalance ?? d.currentBalance ?? d.availableBalance);
        return { ok: true, message: bal == null ? 'Connected to DataMart (key accepted).' : `Connected to DataMart. Wallet balance: GHS ${(bal / 100).toFixed(2)}`, balanceMinor: bal };
      }
      return { ok: false, message: `DataMart replied unexpectedly: ${msg}` };
    },
    async priceList() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set yet.`, items: [] };
      const items: SupplierPrice[] = [];
      let lastMsg = '';
      for (const [ours, theirs] of Object.entries(DM_NETWORK)) {
        const { http, json } = await dmCall(e, 'GET', `/data-packages?network=${encodeURIComponent(theirs)}`);
        const list = json?.data?.packages ?? json?.data ?? json?.packages;
        if (http !== 200 || !Array.isArray(list)) { lastMsg = (json && json.message) || `HTTP ${http}`; continue; }
        for (const p of list) {
          const gb = Number(String(p.capacity ?? p.size ?? '').replace(/[^\d.]/g, '')) || null;
          const price = toMinor(p.price ?? p.cost);
          if (price !== null) items.push({ network: ours, gb, priceMinor: price, label: gb ? `${gb}GB` : String(p.name || '') });
        }
      }
      return items.length ? { ok: true, message: 'Your DataMart prices', items } : { ok: false, message: `DataMart did not return a price list (${lastMsg || 'no data'}). Send the Price list section of the DataMart docs and I will fix this.`, items: [] };
    },
    async checkStatus(req, supplierReference) {
      const e = env();
      const ref = supplierReference || `${e.refPrefix}${req.requestId}`;
      const { http, json } = await dmCall(e, 'GET', `/order-status/${encodeURIComponent(ref)}`);
      return interpretDatamartStatus(http, json, ref);
    },
    async deliver(req) {
      const e = env();
      const network = DM_NETWORK[req.network];
      const capacity = datamartCapacity(req);
      if (!network || !capacity || req.kind !== 'data') return { outcome: 'failed', message: 'Not sent: product is not set up for DataMart' };
      const ref = `${e.refPrefix}${req.requestId}`;
      const { http, json } = await dmCall(e, 'POST', '/purchase', { phoneNumber: req.recipient, network, capacity, gateway: 'wallet', ref }, ref);
      return { ...interpretDatamartPurchase(http, json), raw: { http, status: json?.status ?? null } };
    },
  };
}

/**
 * Data Sika (Developer API v2, data bundles). Auth: Bearer key. Buying needs a unique Idempotency-Key, which is our
 * attempt id, so a retry can never charge twice. Products are matched from their catalog by network + GB (or a
 * product_id typed as the supplier product code). Key and optional base URL come from environment variables only.
 */
const DS_DEFAULT_BASE = 'https://nrsfvhztpzwkadwciizp.supabase.co/functions/v1';
const DS_TIMEOUT_MS = 25_000;
/** Buying is slow at busy times. Hanging up early loses their order id, and then the order can never be followed, so wait. */
const DS_BUY_TIMEOUT_MS = 100_000;
const dsEnv = (prefix: string | null) => {
  const p = prefix || 'DATASIKA'; const e = process.env;
  return { apiKey: e[`${p}_API_KEY`] || '', baseUrl: (e[`${p}_API_BASE_URL`] || DS_DEFAULT_BASE).replace(/\/+$/, ''), keyName: `${p}_API_KEY` };
};
async function dsCall(env: { apiKey: string; baseUrl: string }, method: 'GET' | 'POST', path: string, body?: unknown, idem?: string): Promise<{ http: number; json: any }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${env.apiKey}`, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idem) { headers['Idempotency-Key'] = idem; headers['X-Correlation-Id'] = idem; }
  const res = await fetch(env.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(method === 'POST' ? DS_BUY_TIMEOUT_MS : DS_TIMEOUT_MS) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { http: res.status, json };
}
const DS_NET: Record<string, RegExp> = { MTN: /mtn|yello/i, TELECEL: /telecel|vodafone/i, AT: /airtel|^at$|tigo/i };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dsErr = (json: any) => (json && (typeof json.error === 'string' ? json.error : typeof json.code === 'string' ? json.code : '')) || '';
const dsMsg = (json: any, http: number) => (json && (json.detail || json.message || json.error)) ? String(json.detail || json.message || json.error) : `HTTP ${http}`;

export function interpretDatasikaBuy(http: number, json: any): DeliveryResult {
  const code = dsErr(json); const msg = dsMsg(json, http);
  const costMinor = toMinor(json?.amount_charged);
  const ref = json?.order_id ? String(json.order_id) : null;
  if (http === 200 || http === 202) {
    if (ref) {
      const st = String(json?.status || '').toLowerCase();
      if (st === 'delivered' || st === 'completed') return { outcome: 'success', supplierReference: ref, costMinor, message: 'Data Sika: delivered' };
      if (st === 'failed' || st === 'refunded') return { outcome: 'failed', supplierReference: ref, message: `Data Sika: order ${st}` };
      return { outcome: 'pending', supplierReference: ref, costMinor, message: json?.held_for_review ? 'Data Sika is checking this number first (held for review). It moves on by itself.' : 'Data Sika accepted the order. Waiting for delivery.' };
    }
    return { outcome: 'unknown', message: `Data Sika gave an unexpected reply (${msg})` };
  }
  // Maybe in flight or unexpected server trouble: the bundle MAY go through. Never guess, never retry automatically.
  if (code === 'duplicate_in_flight') return { outcome: 'failed', retryLater: true, message: `Data Sika: ${msg}` };
  if (code === 'request_in_progress' || code === 'purchase_failed' || http === 408 || http === 409 || http === 500) return { outcome: 'unknown', message: `Data Sika: ${msg}${code ? ` [${code}]` : ''}` };
  if (http === 502 || code === 'dispatch_failed') return { outcome: 'failed', message: `Data Sika could not dispatch it and refunded our wallet: ${msg}` };
  if (http >= 400) {
    const lowBalance = http === 402 || code === 'insufficient_balance' || code === 'spend_cap_exceeded';
    // "Still being checked" clears in minutes; "submitted for verification" takes weeks and stays a plain failure.
    const numberChecking = code === 'number_check_unavailable' || (code === 'number_not_verified' && /still being checked|few minutes/i.test(msg) && !/week|month/i.test(msg));
    const numberRefused = ['number_check_unavailable', 'number_not_verified', 'number_not_eligible'].includes(code);
    return { outcome: 'failed', lowBalance, numberChecking, numberRefused, message: `Data Sika refused the order (nothing was charged): ${msg}${code ? ` [${code}]` : ''}` };
  }
  return { outcome: 'unknown', message: `Data Sika gave an unexpected reply (${msg})` };
}

let dsKeysLogged = 0;
export function interpretDatasikaStatus(http: number, json: any, ref: string | null): DeliveryResult {
  if (http >= 500 || http === 0) return { outcome: 'unknown', supplierReference: ref, message: `Data Sika status check failed (HTTP ${http})` };
  if (http >= 400 || !json) return { outcome: 'pending', supplierReference: ref, message: `Data Sika status unclear (${dsMsg(json, http)})` };
  const st = String(json.status || '').toLowerCase();
  const sref = String(json.order_id || ref || '') || null;
  if (st === 'delivered' || st === 'completed') {
    const at = supplierTime(json);
    // Field NAMES only (never values), to learn which time fields Data Sika sends so the tracker can match its own card.
    if (dsKeysLogged < 6) { dsKeysLogged++; log.info('datasika status fields', { keys: Object.keys(json).slice(0, 40), hasTime: !!at }); }
    return { outcome: 'success', supplierReference: sref, costMinor: toMinor(json.amount_charged), message: 'Data Sika: delivered', deliveredAt: at };
  }
  if (st === 'failed' || st === 'refunded' || st === 'refund_processing') return { outcome: 'failed', supplierReference: sref, message: `Data Sika: order ${st}` };
  return { outcome: 'pending', supplierReference: sref, message: `Data Sika: ${st || 'processing'}` };
}

const dsCatalog = new Map<string, { at: number; items: any[] }>();
async function dsProductId(env: { apiKey: string; baseUrl: string }, req: DeliveryRequest): Promise<string | null> {
  const code = (req.productCode || '').trim();
  if (UUID.test(code)) return code;
  const gb = datamartCapacity(req);
  if (!gb) return null;
  let hit = dsCatalog.get(env.baseUrl);
  if (!hit || Date.now() - hit.at > 5 * 60_000) {
    const { json } = await dsCall(env, 'GET', '/api-catalog');
    hit = { at: Date.now(), items: json?.services?.data_bundles?.items ?? [] };
    if (hit.items.length) dsCatalog.set(env.baseUrl, hit);
  }
  const m = hit.items.filter((i) => DS_NET[req.network]?.test(String(i.network)) && Number(i.bundle_gb) === Number(gb));
  return m.length === 1 ? String(m[0].product_id) : m.length > 1 ? String([...m].sort((x, y) => Number(x.price) - Number(y.price))[0].product_id) : null;
}

function makeDatasika(prefix: string | null): SupplierAdapter {
  const env = () => dsEnv(prefix);
  return {
    code: prefix ? `datasika:${prefix}` : 'datasika',
    automated: true,
    missingConfig() { const e = env(); return e.apiKey ? [] : [e.keyName]; },
    unsupported(req) {
      if (!DS_NET[req.network]) return `Data Sika does not support network ${req.network}`;
      if (req.kind === 'airtime') return req.faceValueMinor && req.faceValueMinor > 0 ? null : 'Airtime amount is missing';
      if (req.kind !== 'data') return 'Data Sika is only connected for data bundles and airtime';
      if (!UUID.test((req.productCode || '').trim()) && !datamartCapacity(req)) return 'Set the bundle size in GB (e.g. 1, 2, 5) as the supplier product code';
      return null;
    },
    async testConnection() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set in Render yet.` };
      // Read-only wallet check. Places no order and spends nothing.
      const { http, json } = await dsCall(e, 'GET', '/api-wallet');
      const msg = dsMsg(json, http);
      if (http === 401 || http === 403) return { ok: false, message: `Data Sika rejected the API key (${msg}). Check the key, and any IP allow-list set on it in Data Sika.` };
      if (http >= 200 && http < 300 && json) {
        const d = json.data ?? json;
        const bal = toMinor(d.balance ?? d.wallet_balance ?? d.available_balance);
        return { ok: true, message: bal == null ? 'Connected to Data Sika (key accepted).' : `Connected to Data Sika. Wallet balance: GHS ${(bal / 100).toFixed(2)}`, balanceMinor: bal };
      }
      return { ok: false, message: `Data Sika replied unexpectedly: ${msg}` };
    },
    async priceList() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set yet.`, items: [] };
      const { http, json } = await dsCall(e, 'GET', '/api-catalog');
      const items = json?.services?.data_bundles?.items;
      if (http !== 200 || !Array.isArray(items)) return { ok: false, message: `Data Sika did not return a price list (${dsMsg(json, http)}).`, items: [] };
      const net = (n: string) => Object.entries(DS_NET).find(([, re]) => re.test(String(n)))?.[0] ?? String(n);
      return { ok: true, message: 'Your Data Sika prices', items: items.map((i: any) => ({ network: net(i.network), gb: Number(i.bundle_gb) || null, priceMinor: toMinor(i.price) ?? 0, label: `${i.bundle_gb}GB${i.validity ? ` · ${i.validity}` : ''}` })) };
    },
    async checkStatus(_req, supplierReference) {
      if (!supplierReference) return { outcome: 'unknown', message: 'No Data Sika order id recorded for this attempt' };
      const { http, json } = await dsCall(env(), 'GET', `/api-order-status?order_id=${encodeURIComponent(supplierReference)}`);
      return interpretDatasikaStatus(http, json, supplierReference);
    },
    async deliver(req) {
      const e = env();
      if (this.unsupported!(req)) return { outcome: 'failed', message: 'Not sent: product is not set up for Data Sika' };
      if (req.kind === 'airtime') {
        const name = { MTN: 'MTN', TELECEL: 'Telecel', AT: 'AirtelTigo' }[req.network];
        const r = await dsCall(e, 'POST', '/api-buy-airtime', { network: name, phone: req.recipient, amount: Number(req.faceValueMinor) / 100 }, `aig-${req.requestId}`);
        return { ...interpretDatasikaBuy(r.http, r.json), raw: { http: r.http, order_id: r.json?.order_id ?? null, status: r.json?.status ?? null } };
      }
      const productId = await dsProductId(e, req);
      if (!productId) return { outcome: 'failed', message: 'Not sent: no matching Data Sika bundle for this network and size' };
      const { http, json } = await dsCall(e, 'POST', '/api-buy-data', { product_id: productId, recipient: req.recipient }, `aig-${req.requestId}`);
      return { ...interpretDatasikaBuy(http, json), raw: { http, order_id: json?.order_id ?? null, status: json?.status ?? null } };
    },
  };
}

/**
 * Data Sika's own MTN number check (GET /api-eligibility). Read-only, spends nothing. Returns 'verified' when Data Sika
 * says it can serve the number, 'not_verified' when it says it cannot or is still checking, and null when the reply is
 * not understood (the caller then falls back to our own history). The first replies are logged (no key) so the exact
 * shape can be confirmed.
 */
let dsEligLogged = 0;
export async function datasikaNumberCheck(phone: string): Promise<'verified' | 'not_verified' | null> {
  return (await datasikaNumberCheckDetail(phone))?.status ?? null;
}
/** Same check, plus whether DataSika is still working it out ("retry in a few minutes") as opposed to a final no. */
export async function datasikaNumberCheckDetail(phone: string): Promise<{ status: 'verified' | 'not_verified'; pending: boolean } | null> {
  const e = dsEnv(null);
  if (!e.apiKey) return null;
  const { http, json } = await dsCall(e, 'GET', `/api-eligibility?recipient=${encodeURIComponent(phone)}&service=data_bundles`);
  if (dsEligLogged < 5) { dsEligLogged++; console.log(JSON.stringify({ level: 'info', msg: 'datasika eligibility sample', http, body: JSON.stringify(json)?.slice(0, 400) })); }
  if (http === 403 && ['number_not_eligible', 'number_not_verified'].includes(dsErr(json))) return { status: 'not_verified', pending: false };
  if (http !== 200 || !json) return null;
  const wait = json.retry_after_sec != null || String(json.check_state ?? '').toLowerCase() === 'still_checking' || String(json.status ?? '').toLowerCase() === 'unable_to_verify';
  if (typeof json.eligible === 'boolean') return json.eligible ? { status: 'verified', pending: false } : { status: 'not_verified', pending: wait };
  // "unable_to_verify" (eligible: null, can_order_now: false): DataSika will refuse the order, so we must not take payment either. It is still checking, so the customer is told to retry shortly.
  if (json.can_order_now === false) return { status: 'not_verified', pending: wait };
  const st = String(json.status ?? json.check_state ?? json.state ?? '').toLowerCase();
  if (['ready', 'eligible', 'verified', 'ok', 'served', 'known'].includes(st)) return { status: 'verified', pending: false };
  if (['not_eligible', 'not_verified', 'still_checking', 'unknown', 'new', 'unverified', 'check_expired', 'unable_to_verify'].includes(st)) return { status: 'not_verified', pending: wait };
  return null;
}

/**
 * DataBossHub (reseller API v1, data bundles). Auth: X-API-KEY header. From the supplier's own documents:
 *  GET  /balance                          wallet balance
 *  GET  /bundles?network=<name>           price list (with the key you get your reseller prices)
 *  POST /order  { network, data_plan, beneficiary }   network is "Express(MTN)", "AT" or "Telecel"; data_plan like "1GB"
 *  GET  /order-status?reference=<ref>     one order
 * The documents do not show the exact reply bodies, so every reply is read defensively and anything unclear becomes
 * "pending" or "unknown" (never "delivered", never retried), which puts it in front of an admin instead of guessing.
 * There is no idempotency key in the API, so a timeout is always "unknown" and is never sent twice automatically.
 * Our MTN orders go to "Express(MTN)". The supplier's "MTN Unverified" line is filled by hand at their end, so it is not used.
 */
const DB_DEFAULT_BASE = 'https://bbhubportal.com/api/v1';
const DB_TIMEOUT_MS = 30_000;
const DB_NET: Record<string, string> = { MTN: 'Express(MTN)', TELECEL: 'Telecel', AT: 'AT' };
/** Their name for our network. MTN has two lines with different prices: "MTN" and "Express(MTN)". Choose with <PREFIX>_MTN_NETWORK=MTN (default Express(MTN)). */
const dbNet = (prefix: string | null, network: string): string | undefined =>
  network === 'MTN' ? (process.env[`${prefix || 'DATABOSSHUB'}_MTN_NETWORK`] === 'MTN' ? 'MTN' : 'Express(MTN)') : DB_NET[network];
/** A bundle with this supplier code always goes to their Express line, whatever the normal MTN line is set to. */
export const DB_EXPRESS = 'EXPRESS';
const dbExpress = (req: DeliveryRequest) => (req.productCode || '').trim().toUpperCase() === DB_EXPRESS;
const dbSized = (req: DeliveryRequest): DeliveryRequest => (dbExpress(req) ? { ...req, productCode: null } : req);
const dbEnv = (prefix: string | null) => {
  const p = prefix || 'DATABOSSHUB'; const e = process.env;
  return { apiKey: e[`${p}_API_KEY`] || '', baseUrl: (e[`${p}_API_BASE_URL`] || DB_DEFAULT_BASE).replace(/\/+$/, ''), keyName: `${p}_API_KEY` };
};
async function dbCall(env: { apiKey: string; baseUrl: string }, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ http: number; json: any }> {
  const headers: Record<string, string> = { 'X-API-KEY': env.apiKey, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(env.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(DB_TIMEOUT_MS) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { http: res.status, json };
}
const dbMsg = (json: any, http: number) => (json && (json.message || json.error || json.detail)) ? String(json.message || json.error || json.detail).slice(0, 200) : `HTTP ${http}`;
const dbBody = (json: any) => (json && typeof json.data === 'object' && json.data && !Array.isArray(json.data) ? json.data : json) ?? {};
const dbDone = ['delivered', 'completed', 'complete', 'success', 'successful'];
const dbBad = ['failed', 'refunded', 'cancelled', 'canceled', 'rejected', 'error'];

export function interpretDatabosshubOrder(http: number, json: any): DeliveryResult {
  const msg = dbMsg(json, http);
  const d = dbBody(json);
  const ref = d.reference ?? d.order_reference ?? d.order_id ?? d.id ?? null;
  const sref = ref !== null && ref !== undefined && String(ref) ? String(ref) : null;
  const st = String(d.status ?? json?.status ?? '').toLowerCase();
  const low = http === 402 || /insufficient|low\s+balance|not\s+enough/i.test(msg);
  if (http >= 200 && http < 300) {
    if (json?.success === false || (!sref && dbBad.includes(st))) return { outcome: 'failed', lowBalance: low, message: `DataBossHub refused the order (nothing was sent): ${msg}` };
    if (!sref) return { outcome: 'unknown', message: `DataBossHub gave an unexpected reply (${msg})` };
    const costMinor = toMinor(d.price ?? d.amount ?? d.cost ?? null);
    if (dbDone.includes(st)) return { outcome: 'success', supplierReference: sref, costMinor, message: 'DataBossHub: delivered' };
    if (dbBad.includes(st)) return { outcome: 'failed', supplierReference: sref, message: `DataBossHub: order ${st}` };
    return { outcome: 'pending', supplierReference: sref, costMinor, message: `DataBossHub accepted the order (status: ${st || 'pending'}). Waiting for delivery.` };
  }
  // Server trouble, timeouts, "already in progress": the bundle MAY have gone through. Never guess, never retry automatically.
  if (http >= 500 || http === 408 || http === 409 || http === 0) return { outcome: 'unknown', message: `DataBossHub: ${msg}` };
  return { outcome: 'failed', lowBalance: low, message: `DataBossHub refused the order (nothing was charged): ${msg}` };
}

export function interpretDatabosshubStatus(http: number, json: any, ref: string | null): DeliveryResult {
  if (http >= 500 || http === 0) return { outcome: 'unknown', supplierReference: ref, message: `DataBossHub status check failed (HTTP ${http})` };
  if (http === 404) return { outcome: 'pending', supplierReference: ref, message: 'DataBossHub has not listed this order yet' };
  if (http >= 400 || !json) return { outcome: 'pending', supplierReference: ref, message: `DataBossHub status unclear (${dbMsg(json, http)})` };
  let d = dbBody(json);
  if (Array.isArray(d)) d = d.find((x: any) => String(x?.reference ?? '') === ref) ?? d[0] ?? {};
  if (d.order && typeof d.order === 'object') d = d.order;
  const st = String(d.status ?? '').toLowerCase();
  const sref = String(d.reference ?? ref ?? '') || null;
  if (dbDone.includes(st)) return { outcome: 'success', supplierReference: sref, costMinor: toMinor(d.price ?? d.amount ?? null), message: 'DataBossHub: delivered', deliveredAt: supplierTime(d) };
  if (dbBad.includes(st)) return { outcome: 'failed', supplierReference: sref, message: `DataBossHub: order ${st}` };
  return { outcome: 'pending', supplierReference: sref, message: `DataBossHub: ${st || 'processing'}` };
}

/** First list of objects found anywhere in the reply (the exact wrapper is not in their documents). */
function dbItems(json: any, depth = 0): any[] {
  if (Array.isArray(json)) return json.length && typeof json[0] === 'object' && json[0] ? json : [];
  if (!json || typeof json !== 'object' || depth > 4) return [];
  for (const v of Object.values(json)) { const f = dbItems(v, depth + 1); if (f.length) return f; }
  return [];
}
const dbStr = (i: any, keys: string[]) => { for (const k of keys) { const v = i?.[k]; if (typeof v === 'string' || typeof v === 'number') return String(v).trim(); } return ''; };
function dbPlanName(i: any): string {
  const direct = dbStr(i, ['data_plan', 'plan', 'name', 'size', 'bundle', 'volume', 'capacity', 'package', 'title', 'label']);
  if (/\d\s*(gb|mb)/i.test(direct)) return direct;
  if (/^\d+(\.\d+)?$/.test(direct)) return `${direct}GB`;
  for (const v of Object.values(i ?? {})) if (typeof v === 'string' && /^\s*\d+(\.\d+)?\s*(gb|mb)\s*$/i.test(v)) return v.trim();
  return direct;
}
function dbGb(i: any): number | null {
  const m = dbPlanName(i).match(/(\d+(?:\.\d+)?)\s*(gb|mb)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2].toLowerCase() === 'mb' ? n / 1024 : n;
}
function dbPrice(i: any): number | null {
  for (const k of ['reseller_price', 'your_price', 'price', 'amount', 'cost', 'price_ghs']) { const v = toMinor(i?.[k]); if (v != null) return v; }
  for (const [k, v] of Object.entries(i ?? {})) if (/price|amount|cost/i.test(k)) { const m = toMinor(v); if (m != null) return m; }
  return null;
}
let dbShapeLogged = 0;
/** Field NAMES only (never values or keys), so the logs show what their price list looks like. */
function dbLogShape(json: any, http: number) {
  if (dbShapeLogged >= 12) return; dbShapeLogged++;
  const items = dbItems(json);
  const kinds = (o: any) => Object.entries(o ?? {}).slice(0, 25).map(([k, v]) => `${k}:${Array.isArray(v) ? 'array' : typeof v}`);
  log.info('databosshub bundles shape', { http, top: json && typeof json === 'object' ? kinds(json) : typeof json, count: items.length, item: kinds(items[0]),
    // Not secret: public price-list facts, so a price that looks wrong can be compared with their dashboard.
    meta: JSON.stringify(json?.meta ?? null).slice(0, 400), sample: items.slice(0, 3).map((i) => `${i.network} | ${i.plan_name} | ${i.price} ${i.currency}`) });
}

const dbCatalog = new Map<string, { at: number; items: any[] }>();
async function dbCatalogFor(env: { apiKey: string; baseUrl: string }, netName: string): Promise<any[]> {
  const k = `${env.baseUrl}|${netName}`;
  const hit = dbCatalog.get(k);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.items;
  const { json } = await dbCall(env, 'GET', `/bundles?network=${encodeURIComponent(netName)}`);
  const items = dbItems(json);
  if (!items.length) dbLogShape(json, 0);
  if (items.length) dbCatalog.set(k, { at: Date.now(), items });
  return items;
}
const dbIsExactPlan = (code: string) => !!code && !/^\d+(\.\d+)?\s*(gb)?$/i.test(code);
/** The exact plan text DataBossHub expects. A product code that is not just a number is used as typed (e.g. "1GB"). */
async function dbPlan(env: { apiKey: string; baseUrl: string }, req: DeliveryRequest, netName: string): Promise<string | null> {
  const code = (req.productCode || '').trim();
  if (dbIsExactPlan(code)) return code;
  const gb = datamartCapacity(req);
  if (!gb) return null;
  const items = await dbCatalogFor(env, netName);
  if (!items.length) return `${gb}GB`; // list not readable: fall back to the documented format; the supplier refuses it if it is wrong
  const want = netName.toLowerCase();
  const m = items.filter((i) => { const nm = dbStr(i, ['network', 'network_name']).toLowerCase(); return dbGb(i) === Number(gb) && dbPlanName(i) && (!nm || nm === want); });
  return m.length ? dbPlanName(m[0]) : null;
}

/** DataBossHub's own prices for its Express(MTN) line. Read only. */
export async function databosshubExpress(adapterCode: string): Promise<{ gb: number; priceMinor: number }[]> {
  const e = dbEnv(adapterCode.split(':')[1] ?? null); if (!e.apiKey) return [];
  const { json } = await dbCall(e, 'GET', `/bundles?network=${encodeURIComponent('Express(MTN)')}`);
  return dbItems(json).filter((i) => { const nm = dbStr(i, ['network', 'network_name']).toLowerCase(); return !nm || nm === 'express(mtn)'; })
    .map((i) => ({ gb: dbGb(i), priceMinor: dbPrice(i) })).filter((x): x is { gb: number; priceMinor: number } => !!x.gb && !!x.priceMinor && x.priceMinor > 0);
}

/** Every price line of DataBossHub (MTN has two), read only: no order is placed and nothing is spent. */
export async function databosshubLines(): Promise<{ line: string; http: number; note?: string; items: string[] }[]> {
  const e = dbEnv(null); if (!e.apiKey) return []; const out = [];
  for (const line of ['MTN', 'Express(MTN)', 'Telecel', 'AT']) {
    try {
      const { http, json } = await dbCall(e, 'GET', `/bundles?network=${encodeURIComponent(line)}`);
      const items = dbItems(json).map((i) => ({ i, gb: dbGb(i), p: dbPrice(i) })).filter((x) => x.gb && x.p != null).slice(0, 40)
        .map(({ i, gb, p }) => `${dbStr(i, ['network', 'network_name']) || line} ${gb}GB ${(p! / 100).toFixed(2)}${i.available === false ? ' (not available)' : ''}`);
      out.push({ line, http, note: http >= 400 ? dbMsg(json, http) : undefined, items });
    } catch (x) { out.push({ line, http: 0, note: x instanceof Error ? x.message.slice(0, 120) : 'failed', items: [] }); }
  }
  return out;
}

function makeDatabosshub(prefix: string | null): SupplierAdapter {
  const env = () => dbEnv(prefix);
  return {
    code: prefix ? `databosshub:${prefix}` : 'databosshub',
    automated: true,
    missingConfig() { const e = env(); return e.apiKey ? [] : [e.keyName]; },
    unsupported(req) {
      if (!DB_NET[req.network]) return `DataBossHub does not support network ${req.network}`;
      if (req.kind !== 'data') return 'DataBossHub is only connected for data bundles';
      if (dbExpress(req) && req.network !== 'MTN') return 'Express is for MTN only';
      const r = dbSized(req);
      if (!dbIsExactPlan((r.productCode || '').trim()) && !datamartCapacity(r)) return 'Set the bundle size in GB (e.g. 1, 2, 5) as the supplier product code';
      return null;
    },
    async testConnection() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set in Render yet.` };
      // Read-only wallet check. Places no order and spends nothing.
      const { http, json } = await dbCall(e, 'GET', '/balance');
      const msg = dbMsg(json, http);
      if (http === 401 || http === 403) return { ok: false, message: `DataBossHub rejected the API key (${msg}). Check the key in Render.` };
      if (http >= 200 && http < 300 && json) {
        const d = dbBody(json);
        const bal = toMinor(d.balance ?? d.wallet_balance ?? d.available_balance ?? d.wallet ?? null);
        return { ok: true, message: bal == null ? 'Connected to DataBossHub (key accepted).' : `Connected to DataBossHub. Wallet balance: GHS ${(bal / 100).toFixed(2)}`, balanceMinor: bal };
      }
      return { ok: false, message: `DataBossHub replied unexpectedly: ${msg}` };
    },
    async priceList() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set yet.`, items: [] };
      const out: SupplierPrice[] = [];
      for (const net of Object.keys(DB_NET)) {
        const name = dbNet(prefix, net)!;
        const { http, json } = await dbCall(e, 'GET', `/bundles?network=${encodeURIComponent(name)}`);
        dbLogShape(json, http);
        for (const i of dbItems(json)) {
          const nm = dbStr(i, ['network', 'network_name']).toLowerCase();
          if (nm && nm !== name.toLowerCase()) continue; // the list may carry other lines (e.g. "MTN Unverified")
          const gb = dbGb(i); const p = dbPrice(i);
          if (gb && p != null) out.push({ network: net, gb, priceMinor: p, label: dbPlanName(i) });
        }
      }
      return out.length ? { ok: true, message: 'Your DataBossHub prices', items: out } : { ok: false, message: 'DataBossHub did not return a readable price list. Send a screenshot of the Bundles reply and I will fix this.', items: [] };
    },
    async checkStatus(_req, supplierReference) {
      if (!supplierReference) return { outcome: 'unknown', message: 'No DataBossHub reference recorded for this attempt' };
      const { http, json } = await dbCall(env(), 'GET', `/order-status?reference=${encodeURIComponent(supplierReference)}`);
      return interpretDatabosshubStatus(http, json, supplierReference);
    },
    async deliver(req) {
      const e = env();
      if (this.unsupported!(req)) return { outcome: 'failed', message: 'Not sent: product is not set up for DataBossHub' };
      const netName = dbExpress(req) ? 'Express(MTN)' : dbNet(prefix, req.network)!;
      const plan = await dbPlan(e, dbSized(req), netName);
      if (!plan) return { outcome: 'failed', message: 'Not sent: no matching DataBossHub bundle for this network and size' };
      const { http, json } = await dbCall(e, 'POST', '/order', { network: netName, data_plan: plan, beneficiary: req.recipient });
      const d = dbBody(json);
      return { ...interpretDatabosshubOrder(http, json), raw: { http, reference: d?.reference ?? null, status: d?.status ?? json?.status ?? null } };
    },
  };
}

/**
 * E-Cube Tech Solutions (developer API, data bundles). From the supplier's own documents:
 *  POST /create_order  { phoneNumber, network: "mtn"|"telecel"|"at", capacity: <whole GB>, idempotencyKey }  -> 201 { success, data: { reference, orderStatus, isCompleted, price, duplicate } }
 *  GET  /order-status/:reference                    -> { success, data: { orderStatus: pending | processing | completed | failed, isCompleted } }  (failed = wallet refunded)
 *  GET  /developer/data-packages?network=mtn        -> { success, data: [{ capacity, mb, price, network, pricePerGB }] }
 * The idempotency key is our attempt id, so a repeat of the same attempt can never charge twice. The documents show no
 * balance call, so "Check connection" reads the package list (spends nothing).
 */
const EC_DEFAULT_BASE = 'https://e-cubetechsolutions.com/api';
const EC_TIMEOUT_MS = 30_000;
const EC_NET: Record<string, string> = { MTN: 'mtn', TELECEL: 'telecel', AT: 'at' };
const ecEnv = (prefix: string | null) => {
  const p = prefix || 'ECUBE'; const e = process.env;
  return { apiKey: e[`${p}_API_KEY`] || '', baseUrl: (e[`${p}_API_BASE_URL`] || EC_DEFAULT_BASE).replace(/\/+$/, ''), keyName: `${p}_API_KEY` };
};
async function ecCall(env: { apiKey: string; baseUrl: string }, method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ http: number; json: any }> {
  const headers: Record<string, string> = { 'X-API-Key': env.apiKey, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(env.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(EC_TIMEOUT_MS) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { http: res.status, json };
}
const ecMsg = (json: any, http: number) => (json && (json.message || json.error || json.data?.message)) ? String(json.message || json.error || json.data?.message).slice(0, 200) : `HTTP ${http}`;

export function interpretEcubeOrder(http: number, json: any): DeliveryResult {
  const msg = ecMsg(json, http);
  const d = (json && typeof json.data === 'object' && json.data) || {};
  const sref = d.reference ? String(d.reference) : null;
  const st = String(d.orderStatus ?? d.status ?? '').toLowerCase();
  const low = http === 402 || /insufficient|low\s+balance|not\s+enough/i.test(msg);
  if (http >= 200 && http < 300) {
    if (json?.success === false) return { outcome: 'failed', lowBalance: low, message: `E-Cube refused the order (nothing was sent): ${msg}` };
    if (!sref) return { outcome: 'unknown', message: `E-Cube gave an unexpected reply (${msg})` };
    const costMinor = toMinor(d.price ?? null);
    if (d.isCompleted === true || st === 'completed') return { outcome: 'success', supplierReference: sref, costMinor, message: 'E-Cube: delivered' };
    if (st === 'failed') return { outcome: 'failed', supplierReference: sref, message: 'E-Cube: order failed (their wallet charge is refunded)' };
    return { outcome: 'pending', supplierReference: sref, costMinor, message: `E-Cube accepted the order (status: ${st || 'processing'}). Waiting for delivery.` };
  }
  // Server trouble or a timeout: the bundle MAY have gone through. Never guess, never retry automatically.
  if (http >= 500 || http === 408 || http === 409 || http === 0) return { outcome: 'unknown', message: `E-Cube: ${msg}` };
  return { outcome: 'failed', lowBalance: low, message: `E-Cube refused the order (nothing was charged): ${msg}` };
}

export function interpretEcubeStatus(http: number, json: any, ref: string | null): DeliveryResult {
  if (http >= 500 || http === 0) return { outcome: 'unknown', supplierReference: ref, message: `E-Cube status check failed (HTTP ${http})` };
  if (http === 404) return { outcome: 'pending', supplierReference: ref, message: 'E-Cube has not listed this order yet' };
  if (http >= 400 || !json) return { outcome: 'pending', supplierReference: ref, message: `E-Cube status unclear (${ecMsg(json, http)})` };
  const d = (json && typeof json.data === 'object' && json.data) || {};
  const st = String(d.orderStatus ?? d.status ?? '').toLowerCase();
  const sref = String(d.reference ?? ref ?? '') || null;
  if (d.isCompleted === true || st === 'completed') return { outcome: 'success', supplierReference: sref, costMinor: toMinor(d.price ?? null), message: 'E-Cube: delivered', deliveredAt: supplierTime(d) };
  if (st === 'failed') return { outcome: 'failed', supplierReference: sref, message: 'E-Cube: order failed (refunded)' };
  return { outcome: 'pending', supplierReference: sref, message: `E-Cube: ${st || 'processing'}` };
}

const ecWhole = (req: DeliveryRequest): number | null => { const g = datamartCapacity(req); return g && Number.isInteger(Number(g)) ? Number(g) : null; };
const ecCatalog = new Map<string, { at: number; items: any[] }>();
async function ecPackages(env: { apiKey: string; baseUrl: string }, net: string): Promise<{ http: number; items: any[] }> {
  const k = `${env.baseUrl}|${net}`; const hit = ecCatalog.get(k);
  if (hit && Date.now() - hit.at < 5 * 60_000) return { http: 200, items: hit.items };
  const { http, json } = await ecCall(env, 'GET', `/developer/data-packages?network=${net}`);
  const items = Array.isArray(json?.data) ? json.data : [];
  if (items.length) ecCatalog.set(k, { at: Date.now(), items });
  return { http, items };
}

function makeEcube(prefix: string | null): SupplierAdapter {
  const env = () => ecEnv(prefix);
  return {
    code: prefix ? `ecube:${prefix}` : 'ecube',
    automated: true,
    missingConfig() { const e = env(); return e.apiKey ? [] : [e.keyName]; },
    unsupported(req) {
      if (!EC_NET[req.network]) return `E-Cube does not support network ${req.network}`;
      if (req.kind !== 'data') return 'E-Cube is only connected for data bundles';
      if (!ecWhole(req)) return 'E-Cube sells whole GB bundles. Set the bundle size in GB (1, 2, 5...) as the supplier product code';
      return null;
    },
    async testConnection() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set in Render yet.` };
      // Read-only package list. Places no order and spends nothing.
      const { http, json } = await ecCall(e, 'GET', '/developer/data-packages?network=mtn');
      const msg = ecMsg(json, http);
      if (http === 401 || http === 403) return { ok: false, message: `E-Cube rejected the API key (${msg}). Check the key in Render.` };
      if (http >= 200 && http < 300 && json?.success !== false) return { ok: true, message: 'Connected to E-Cube (key accepted). Their documents show no wallet balance, so none is shown here.', balanceMinor: null };
      return { ok: false, message: `E-Cube replied unexpectedly: ${msg}` };
    },
    async priceList() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set yet.`, items: [] };
      const out: SupplierPrice[] = [];
      for (const [net, name] of Object.entries(EC_NET)) {
        const { items } = await ecPackages(e, name);
        for (const i of items) { const gb = Number(i.capacity); const p = toMinor(i.price); if (gb > 0 && p != null) out.push({ network: net, gb, priceMinor: p, label: `${gb}GB` }); }
      }
      return out.length ? { ok: true, message: 'Your E-Cube prices', items: out } : { ok: false, message: 'E-Cube did not return a price list. Check the key.', items: [] };
    },
    async checkStatus(_req, supplierReference) {
      if (!supplierReference) return { outcome: 'unknown', message: 'No E-Cube reference recorded for this attempt' };
      const { http, json } = await ecCall(env(), 'GET', `/order-status/${encodeURIComponent(supplierReference)}`);
      return interpretEcubeStatus(http, json, supplierReference);
    },
    async deliver(req) {
      const e = env();
      if (this.unsupported!(req)) return { outcome: 'failed', message: 'Not sent: product is not set up for E-Cube' };
      const capacity = ecWhole(req)!; const net = EC_NET[req.network];
      const pk = await ecPackages(e, net);
      if (pk.items.length && !pk.items.some((i) => Number(i.capacity) === capacity)) return { outcome: 'failed', message: `Not sent: E-Cube has no ${capacity}GB bundle for ${req.network}` };
      const { http, json } = await ecCall(e, 'POST', '/create_order', { phoneNumber: req.recipient, network: net, capacity, idempotencyKey: `aig-${req.requestId}` });
      return { ...interpretEcubeOrder(http, json), raw: { http, reference: json?.data?.reference ?? null, status: json?.data?.orderStatus ?? null } };
    },
  };
}

/**
 * Datahub Ghana (datahubgh.com, external API). Auth: X-API-Key header. Base https://app.datahubgh.com/api/external
 *  POST /data-purchase { networkKey, recipient, capacity (GB as text), clientReference (1-64, unique) } -> { success, data: { reference, status: PROCESSING }, balance }
 *  GET  /order-status?reference=...  -> data.status: INITIATED | PENDING | PROCESSING | SUCCESSFUL | FAILED | REFUNDED | CANCELLED
 *  GET  /balance -> { success, data: { balance, currency } }   read only, used for "Check connection" and the wallet figure.
 *  POST /verify { networkKey, recipient } -> read-only number check, the fallback when an account has no /balance.
 * networkKey is exactly one of YELLO, MTN_XPRESS, MTN_INSTANT, AT_PREMIUM, TELECEL, AT_BIGTIME (capital letters, as their own reply says).
 * clientReference is our attempt id, so a repeat of the same attempt can never charge twice. Set DATAHUB_MTN_NETWORK=mtn_xpress to sell MTN through
 * MTN Express instead of the normal MTN line, and DATAHUB_AT_NETWORK=AT_BIGTIME for BigTime instead of iShare.
 */
const DH_DEFAULT_BASE = 'https://app.datahubgh.com/api/external';
const DH_TIMEOUT_MS = 30_000;
const dhEnv = (prefix: string | null) => {
  const p = prefix || 'DATAHUB'; const e = process.env;
  return { apiKey: e[`${p}_API_KEY`] || '', baseUrl: (e[`${p}_API_BASE_URL`] || DH_DEFAULT_BASE).replace(/\/+$/, ''), keyName: `${p}_API_KEY`,
    mtn: /^mtn_xpress$/i.test(e[`${p}_MTN_NETWORK`] || '') ? 'MTN_XPRESS' : 'YELLO', at: e[`${p}_AT_NETWORK`] === 'AT_BIGTIME' ? 'AT_BIGTIME' : 'AT_PREMIUM', instant: (e[`${p}_INSTANT_NETWORK`] || '').trim().toUpperCase() || 'MTN_INSTANT' };
};
async function dhCall(env: { apiKey: string; baseUrl: string }, method: 'GET' | 'POST', path: string, body?: unknown, ms = DH_TIMEOUT_MS): Promise<{ http: number; json: any }> {
  const headers: Record<string, string> = { 'X-API-Key': env.apiKey, Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(env.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(ms) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { http: res.status, json };
}
/** A bundle with this supplier code goes to their "MTN (INSTANT)" line, never the normal one. Their name for it can be changed with <PREFIX>_INSTANT_NETWORK. */
export const DH_INSTANT = 'INSTANT';
const dhInstant = (req: DeliveryRequest) => (req.productCode || '').trim().toUpperCase() === DH_INSTANT;
const dhGb = (req: DeliveryRequest) => datamartCapacity(dhInstant(req) ? { ...req, productCode: null } : req);
const dhMsg = (json: any, http: number) => (json && (json.message || json.error)) ? String(json.message || json.error).slice(0, 200) : `HTTP ${http}`;
const dhStatus = (d: any) => String(d?.status ?? d?.orderStatus ?? '').toUpperCase();

/** Their number check in plain terms: only a clear no stops a sale. */
export function interpretDatahubVerify(http: number, json: any): boolean | null {
  if (http >= 500 || http === 401 || http === 403 || http === 404 || http === 429 || !json) return null; const d = json.data && typeof json.data === 'object' ? json.data : json; const msg = `${json.message ?? ''} ${json.error ?? ''} ${d.message ?? ''} ${d.reason ?? ''}`;
  if (/not eligible|ineligible|cannot (buy|receive)|not allowed to buy/i.test(msg)) return false; for (const k of ['eligible', 'isEligible', 'canBuy', 'canReceive']) if (typeof d[k] === 'boolean') return d[k]; return http < 300 && json.success !== false && /\beligible\b/i.test(msg) ? true : null;
}

/** Asks their free number check and writes how it answers (numbers hidden), so our reading of it can be proved. Nothing is ordered. */
export async function datahubVerifyProbe(recipient: string, label: string): Promise<void> {
  const e = dhEnv('DATAHUB'); if (!e.apiKey) return; const root = e.baseUrl.replace(/\/external$/, ''); const q = `networkKey=${e.instant}&recipient=${recipient}`;
  for (const [m, u] of [['POST', `${e.baseUrl}/verify`], ['GET', `${e.baseUrl}/verify?${q}`], ['POST', `${e.baseUrl}/verify-number`], ['POST', `${e.baseUrl}/verify-recipient`], ['POST', `${e.baseUrl}/number-verification`], ['POST', `${root}/verify`]] as const) {
    try {
      const r = await fetch(u, { method: m, headers: { 'X-API-Key': e.apiKey, Accept: 'application/json', 'Content-Type': 'application/json' }, body: m === 'POST' ? JSON.stringify({ networkKey: e.instant, recipient }) : undefined, signal: AbortSignal.timeout(12_000) }); const t = (await r.text()).replace(/\s+/g, ' ').replace(/\d{7,}/g, '#');
      log.info('datahub number check answer', { label, ask: `${m} ${new URL(u).pathname}`, http: r.status, type: r.headers.get('content-type'), answer: t.slice(0, t.startsWith('<') ? 120 : 600) });
    } catch (x) { log.info('datahub number check answer', { label, ask: m, err: x instanceof Error ? x.name : 'error' }); }
  }
}

export function interpretDatahubOrder(http: number, json: any): DeliveryResult {
  const msg = dhMsg(json, http);
  if (http >= 200 && http < 300) {
    if (json?.success === false) return { outcome: 'failed', lowBalance: /insufficient/i.test(msg), message: `Datahub refused the order (nothing was sent): ${msg}` };
    const d = (json && typeof json.data === 'object' && json.data) || {};
    const sref = d.reference ? String(d.reference) : null;
    if (!sref) return { outcome: 'unknown', message: `Datahub gave an unexpected reply (${msg})` };
    const st = dhStatus(d);
    const costMinor = toMinor(d.price ?? d.amount ?? null);
    if (st === 'SUCCESSFUL') return { outcome: 'success', supplierReference: sref, costMinor, message: 'Datahub: delivered' };
    if (st === 'FAILED' || st === 'REFUNDED' || st === 'CANCELLED') return { outcome: 'failed', supplierReference: sref, message: `Datahub: order ${st.toLowerCase()}` };
    return { outcome: 'pending', supplierReference: sref, costMinor, message: `Datahub accepted the order (status: ${(st || 'PROCESSING').toLowerCase()}). Waiting for delivery.` };
  }
  // A duplicate reference, server trouble or a timeout: the bundle MAY exist. Never guess, never retry automatically.
  if (http >= 500 || http === 408 || http === 409 || http === 0) return { outcome: 'unknown', message: `Datahub: ${msg}` };
  return { outcome: 'failed', lowBalance: /insufficient/i.test(msg), message: `Datahub refused the order (nothing was charged): ${msg}` };
}

export function interpretDatahubStatus(http: number, json: any, ref: string | null): DeliveryResult {
  if (http >= 500 || http === 0) return { outcome: 'unknown', supplierReference: ref, message: `Datahub status check failed (HTTP ${http})` };
  if (http === 404) return { outcome: 'pending', supplierReference: ref, message: 'Datahub has not listed this order yet' };
  if (http >= 400 || !json) return { outcome: 'pending', supplierReference: ref, message: `Datahub status unclear (${dhMsg(json, http)})` };
  const d = (json && typeof json.data === 'object' && json.data) || json;
  const st = dhStatus(d);
  const sref = String(d.reference ?? ref ?? '') || null;
  if (st === 'SUCCESSFUL') return { outcome: 'success', supplierReference: sref, costMinor: toMinor(d.price ?? d.amount ?? null), message: 'Datahub: delivered', deliveredAt: supplierTime(d) };
  if (st === 'FAILED' || st === 'REFUNDED' || st === 'CANCELLED') return { outcome: 'failed', supplierReference: sref, message: `Datahub: order ${st.toLowerCase()}` };
  return { outcome: 'pending', supplierReference: sref, message: `Datahub: ${st ? st.toLowerCase() : 'processing'}` };
}

function makeDatahub(prefix: string | null): SupplierAdapter {
  const env = () => dhEnv(prefix);
  const net = (network: string) => { const e = env(); return network === 'MTN' ? e.mtn : network === 'TELECEL' ? 'TELECEL' : network === 'AT' ? e.at : null; };
  return {
    code: prefix ? `datahub:${prefix}` : 'datahub',
    automated: true,
    missingConfig() { const e = env(); return e.apiKey ? [] : [e.keyName]; },
    unsupported(req) {
      if (req.kind !== 'data') return 'Datahub is only connected for data bundles';
      if (dhInstant(req) && req.network !== 'MTN') return 'Instant is for MTN only';
      if (!net(req.network)) return `Datahub does not support network ${req.network}`;
      if (!dhGb(req)) return 'Set the Datahub bundle size in GB (e.g. 1, 2, 5) as the supplier product code';
      return null;
    },
    async testConnection() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set in Render yet.` };
      // Reading the wallet places no order and spends nothing.
      const b = await dhCall(e, 'GET', '/balance');
      if (b.http === 401 || b.http === 403) return { ok: false, message: `Datahub rejected the API key (${dhMsg(b.json, b.http)}). Check the key in Render.` };
      const raw = b.json?.data?.balance;
      const minor = b.http >= 200 && b.http < 300 && b.json?.success !== false && raw !== null && raw !== undefined && raw !== '' ? toMinor(raw) : null;
      if (minor !== null) return { ok: true, message: `Connected to Datahub. Wallet balance: GHS ${(minor / 100).toFixed(2)}`, balanceMinor: minor };
      // An account without the wallet call: the free number check still proves the key works.
      const { http, json } = await dhCall(e, 'POST', '/verify', { networkKey: 'YELLO', recipient: '0200000000' });
      if (http === 401 || http === 403) return { ok: false, message: `Datahub rejected the API key (${dhMsg(json, http)}). Check the key in Render.` };
      if (http >= 200 && http < 300) return { ok: true, message: 'Connected to Datahub (key accepted). They did not give the wallet balance this time.', balanceMinor: null };
      return { ok: false, message: `Datahub replied unexpectedly: ${dhMsg(json, http)}` };
    },
    async checkStatus(_req, supplierReference) {
      if (!supplierReference) return { outcome: 'unknown', message: 'No Datahub reference recorded for this attempt' };
      const { http, json } = await dhCall(env(), 'GET', `/order-status?reference=${encodeURIComponent(supplierReference)}`);
      return interpretDatahubStatus(http, json, supplierReference);
    },
    async deliver(req) {
      const e = env();
      if (this.unsupported!(req)) return { outcome: 'failed', message: 'Not sent: product is not set up for Datahub' };
      const { http, json } = await dhCall(e, 'POST', '/data-purchase', { networkKey: dhInstant(req) ? e.instant : net(req.network), recipient: req.recipient, capacity: dhGb(req), clientReference: `aig-${req.requestId}`.slice(0, 64) });
      const out = interpretDatahubOrder(http, json);
      // A refused Instant number also shows how their free number check words its answer. Only the shape is written down, never the number.
      if (dhInstant(req) && /eligible/i.test(out.message ?? '')) void dhCall(e, 'POST', '/verify', { networkKey: e.instant, recipient: req.recipient }).then((v) => log.info('datahub instant check shape', { http: v.http, top: v.json ? Object.keys(v.json).join(',') : null, data: v.json?.data && typeof v.json.data === 'object' ? Object.entries(v.json.data).map(([k, x]) => `${k}:${typeof x === 'boolean' ? x : typeof x}`).join(',') : null, message: String(v.json?.message ?? v.json?.error ?? '').replace(/\d{6,}/g, '#').slice(0, 160), means: interpretDatahubVerify(v.http, v.json) })).catch(() => {});
      return { ...out, raw: { http, reference: json?.data?.reference ?? null, status: json?.data?.status ?? null } };
    },
    async canReceive(req) {
      const e = env(); if (!dhInstant(req) || !e.apiKey) return null;
      try { const { http, json } = await dhCall(e, 'POST', '/verify', { networkKey: e.instant, recipient: req.recipient }, 7000); return interpretDatahubVerify(http, json); } catch { return null; }
    },
  };
}

/**
 * MyZtaData (myztadata.com, console API v1). Auth: x-api-key header. From the supplier's own documents:
 *  GET  /check-console-balance  -> { userConsoleWalletBalance: 150.5 }
 *  GET  /fetch-data-packages    -> packages with network_id, network (name), volume (stored MB / 1000), console_price, status "In Stock" | "Out of Stock"
 *  POST /buy-other-package { recipient_msisdn, network_id, shared_bundle (stored MB, 1GB = 1000), external_api_ref } -> { success, transaction_code }
 *  POST /fetch-other-network-transaction { transaction_id } and GET /fetch-other-network-transactions -> order_items[].status (PLACED ... DELIVERED)
 * The network id and the size are read from their own package list just before sending, never guessed. "Idempotency-Key" is our attempt
 * id, so the same attempt can never be charged twice. Normal bundles use their "MTN" line; the code EXPRESS uses "MTN XPRESS" (dearer).
 */
const MZ_DEFAULT_BASE = 'https://myztadata.com/api/v1';
const MZ_TIMEOUT_MS = 30_000;
const MZ_NET: Record<string, string> = { MTN: 'MTN', TELECEL: 'TELECEL', AT: 'AT - ISHARE' };
const MZ_EXPRESS = 'MTN XPRESS';
const mzEnv = (prefix: string | null) => {
  const p = prefix || 'MYZTADATA'; const e = process.env;
  return { apiKey: e[`${p}_API_KEY`] || '', baseUrl: (e[`${p}_API_BASE_URL`] || MZ_DEFAULT_BASE).replace(/\/+$/, ''), keyName: `${p}_API_KEY` };
};
async function mzCall(env: { apiKey: string; baseUrl: string }, method: 'GET' | 'POST', path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ http: number; json: any; page?: string }> {
  const headers: Record<string, string> = { 'x-api-key': env.apiKey, Accept: 'application/json', 'User-Agent': 'AIGDataSolution/1.0 (+https://aigdatasolution.com)', ...extra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(env.baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(MZ_TIMEOUT_MS) });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  // A web page instead of an API reply is their website's protection talking, not their API: keep a short plain-text note of it.
  const page = json === null ? `${res.headers.get('server') ?? 'no server name'}: ${text.replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}` : undefined;
  return { http: res.status, json, page };
}
const mzMsg = (json: any, http: number) => (json && (json.message || json.error)) ? String(json.message || json.error).slice(0, 200) : `HTTP ${http}`;
const mzList = (json: any): any[] => (Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : Array.isArray(json?.packages) ? json.packages : Array.isArray(json?.transactions) ? json.transactions : []);
const mzLow = (m: string) => /insufficient|low balance|not enough/i.test(m);
const mzBad = ['failed', 'refunded', 'cancelled', 'canceled', 'rejected', 'reversed'];

export interface MzPackage { networkId: number; network: string; mb: number; priceMinor: number | null; inStock: boolean }
export function readMyztaPackages(json: any): MzPackage[] {
  return mzList(json).map((i) => ({ networkId: Number(i?.network_id), network: String(i?.network?.name ?? i?.network ?? '').trim().toUpperCase().replace(/\s+/g, ' '),
    mb: Math.round(Number(i?.volume) * 1000), priceMinor: toMinor(i?.console_price ?? null), inStock: String(i?.status ?? '').trim().toLowerCase() === 'in stock' }))
    .filter((x) => Number.isInteger(x.networkId) && x.networkId > 0 && x.network && x.mb > 0);
}
const mzExpress = (req: DeliveryRequest) => (req.productCode || '').trim().toUpperCase() === DB_EXPRESS;
const mzGb = (req: DeliveryRequest) => Number(datamartCapacity(mzExpress(req) ? { ...req, productCode: null } : req) ?? 0);

export function interpretMyztaOrder(http: number, json: any): DeliveryResult {
  const msg = mzMsg(json, http);
  if (http >= 200 && http < 300) {
    if (json?.success === false) return { outcome: 'failed', lowBalance: mzLow(msg), message: `MyZtaData refused the order (nothing was sent): ${msg}` };
    const code = json?.transaction_code ? String(json.transaction_code) : '';
    if (json?.success !== true || !code) return { outcome: 'unknown', supplierReference: code || null, message: `MyZtaData gave an unexpected reply (${msg})` };
    return { outcome: 'pending', supplierReference: code, costMinor: toMinor(json.amount ?? null), message: 'MyZtaData accepted the order. Waiting for delivery.' };
  }
  // 409 is their "same Idempotency-Key" reply: the first try may have gone through.
  if (http >= 500 || http === 408 || http === 409 || http === 0) return { outcome: 'unknown', message: `MyZtaData: ${msg}` };
  return { outcome: 'failed', lowBalance: mzLow(msg), message: `MyZtaData refused the order (nothing was charged): ${msg}` };
}

export function interpretMyztaTransaction(t: any, ref: string): DeliveryResult {
  const items: any[] = Array.isArray(t?.order_items) ? t.order_items : [];
  const st = items.map((i) => String(i?.status ?? '').trim().toLowerCase());
  const costMinor = toMinor(t?.amount ?? items[0]?.price ?? null);
  if (st.length && st.every((x) => x === 'delivered')) return { outcome: 'success', supplierReference: ref, costMinor, message: 'MyZtaData: delivered' };
  if (st.length && st.every((x) => mzBad.includes(x))) return { outcome: 'failed', supplierReference: ref, message: `MyZtaData: order ${st[0]}` };
  return { outcome: 'pending', supplierReference: ref, message: `MyZtaData: ${st[0] || 'processing'}` };
}

/** Their networks and prices, read only: nothing is bought. Never contains the key. */
export async function myztaPrices(prefix: string | null = null): Promise<{ http: number; note?: string; networks: string[]; items: string[] }> {
  const e = mzEnv(prefix); if (!e.apiKey) return { http: 0, note: 'no key', networks: [], items: [] };
  const { http, json, page } = await mzCall(e, 'GET', '/fetch-data-packages'); const list = readMyztaPackages(json);
  return { http, note: list.length ? undefined : page ?? mzMsg(json, http), networks: [...new Set(list.map((x) => `${x.networkId}=${x.network}`))],
    items: list.map((x) => `${x.network} ${x.mb / 1000}GB ${x.priceMinor === null ? '?' : (x.priceMinor / 100).toFixed(2)}${x.inStock ? '' : ' (out)'}`) };
}

function makeMyzta(prefix: string | null): SupplierAdapter {
  const env = () => mzEnv(prefix);
  return {
    code: prefix ? `myztadata:${prefix}` : 'myztadata',
    automated: true,
    missingConfig() { const e = env(); return e.apiKey ? [] : [e.keyName]; },
    unsupported(req) {
      if (req.kind !== 'data') return 'MyZtaData is only connected for data bundles';
      if (!MZ_NET[req.network]) return `MyZtaData does not support network ${req.network}`;
      if (mzExpress(req) && req.network !== 'MTN') return 'Express is for MTN only';
      if (!mzGb(req)) return 'Set the bundle size in GB (e.g. 1, 2, 5) as the supplier product code';
      return null;
    },
    async testConnection() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set in Render yet.` };
      // Read-only wallet check. Places no order and spends nothing.
      const { http, json } = await mzCall(e, 'GET', '/check-console-balance');
      if (http === 403 && json === null) return { ok: false, message: 'MyZtaData\'s website blocked our server (403) before reading the API key. Ask them to allow API calls from aigdatasolution.com.' };
      if (http === 401 || http === 403) return { ok: false, message: `MyZtaData rejected the API key (${mzMsg(json, http)}). Check the key in Render.` };
      const bal = toMinor(json?.userConsoleWalletBalance ?? null);
      if (http >= 200 && http < 300 && bal !== null) return { ok: true, message: `Connected to MyZtaData. Wallet balance: GHS ${(bal / 100).toFixed(2)}`, balanceMinor: bal };
      return { ok: false, message: `MyZtaData replied unexpectedly: ${mzMsg(json, http)}` };
    },
    async priceList() {
      const e = env();
      if (!e.apiKey) return { ok: false, message: `${e.keyName} is not set yet.`, items: [] };
      const { http, json } = await mzCall(e, 'GET', '/fetch-data-packages');
      const items: SupplierPrice[] = [];
      for (const x of readMyztaPackages(json)) {
        const net = x.network === MZ_EXPRESS ? 'MTN' : Object.keys(MZ_NET).find((n) => MZ_NET[n] === x.network);
        if (net && x.priceMinor !== null) items.push({ network: net, gb: x.mb / 1000, priceMinor: x.priceMinor, label: `${x.network === MZ_EXPRESS ? 'Xpress ' : ''}${x.mb / 1000}GB${x.inStock ? '' : ' (out of stock)'}` });
      }
      return items.length ? { ok: true, message: 'Your MyZtaData prices', items } : { ok: false, message: `MyZtaData did not return a price list (${mzMsg(json, http)})`, items: [] };
    },
    async checkStatus(_req, supplierReference) {
      if (!supplierReference) return { outcome: 'unknown', message: 'No MyZtaData reference recorded for this attempt' };
      const e = env();
      const one = await mzCall(e, 'POST', '/fetch-other-network-transaction', { transaction_id: supplierReference });
      if (one.http >= 500) return { outcome: 'unknown', supplierReference, message: `MyZtaData status check failed (HTTP ${one.http})` };
      const direct = one.json?.data ?? one.json;
      if (one.http === 200 && String(direct?.transaction_code ?? '') === supplierReference) return interpretMyztaTransaction(direct, supplierReference);
      // Their single lookup does not cover every network, so the list of recent orders is read too.
      const all = await mzCall(e, 'GET', '/fetch-other-network-transactions');
      const hit = all.http === 200 ? mzList(all.json).find((t) => String(t?.transaction_code ?? '') === supplierReference) : null;
      return hit ? interpretMyztaTransaction(hit, supplierReference) : { outcome: 'pending', supplierReference, message: 'MyZtaData has not listed this order yet' };
    },
    async deliver(req) {
      const e = env();
      if (this.unsupported!(req)) return { outcome: 'failed', message: 'Not sent: product is not set up for MyZtaData' };
      const line = mzExpress(req) ? MZ_EXPRESS : MZ_NET[req.network]!; const gb = mzGb(req);
      // Nothing is bought until the reply below names the exact network and size.
      let list: MzPackage[];
      try { list = readMyztaPackages((await mzCall(e, 'GET', '/fetch-data-packages')).json); } catch { return { outcome: 'failed', message: 'Not sent: MyZtaData did not answer when asked for its bundles' }; }
      const pack = list.find((x) => x.network === line && Math.abs(x.mb / 1000 - gb) <= gb * 0.025);
      if (!pack) return { outcome: 'failed', message: `Not sent: MyZtaData has no ${line} ${gb}GB bundle now` };
      if (!pack.inStock) return { outcome: 'failed', message: `Not sent: ${line} ${gb}GB is out of stock at MyZtaData` };
      const { http, json } = await mzCall(e, 'POST', '/buy-other-package', { recipient_msisdn: req.recipient, network_id: pack.networkId, shared_bundle: pack.mb, external_api_ref: req.requestId }, { 'Idempotency-Key': `aig-${req.requestId}` });
      const r = interpretMyztaOrder(http, json);
      return { ...r, costMinor: r.outcome === 'pending' ? r.costMinor ?? pack.priceMinor : r.costMinor, raw: { http, reference: json?.transaction_code ?? null, line } };
    },
  };
}

/** The connection types an admin can add (up to MAX_API_SUPPLIERS API connections in total). */
export const ADAPTER_TYPES = [
  { type: 'datamart', name: 'DataMart GH', envHint: 'DATAMART_API_KEY (first account) or <PREFIX>_API_KEY for another account' },
  { type: 'remadata', name: 'RemaData', envHint: 'REMADATA_API_KEY and REMADATA_API_BASE_URL, plus their API documentation' },
  { type: 'datasika', name: 'Data Sika', envHint: 'DATASIKA_API_KEY (first account) or <PREFIX>_API_KEY for another account' },
  { type: 'ecube', name: 'E-Cube Tech Solutions', envHint: 'ECUBE_API_KEY (first account) or <PREFIX>_API_KEY for another account' },
  { type: 'databosshub', name: 'DataBossHub', envHint: 'DATABOSSHUB_API_KEY (first account) or <PREFIX>_API_KEY for another account' },
  { type: 'datahub', name: 'Datahub Ghana', envHint: 'DATAHUB_API_KEY (first account) or <PREFIX>_API_KEY for another account. Optional: DATAHUB_MTN_NETWORK=mtn_xpress for MTN Express' },
  { type: 'myztadata', name: 'MyZtaData', envHint: 'MYZTADATA_API_KEY (first account) or <PREFIX>_API_KEY for another account' },
] as const;
export const MAX_API_SUPPLIERS = 5;
export const isApiAdapter = (key: string) => !['manual', 'sandbox'].includes(key.split(':')[0]);

const cache = new Map<string, SupplierAdapter>();
/**
 * Adapter for a supplier's adapter key: "<type>" or "<type>:<ENV_PREFIX>" for a second account of the same
 * supplier, whose keys are read from <ENV_PREFIX>_API_KEY etc. Keys only ever live in environment variables.
 */
export function adapterFor(key: string): SupplierAdapter | null {
  const hit = cache.get(key);
  if (hit) return hit;
  const [type, prefix = null] = key.split(':');
  if (prefix !== null && !/^[A-Z][A-Z0-9_]{1,30}$/.test(prefix)) return null;
  const a = type === 'manual' ? manual : type === 'sandbox' ? sandbox : type === 'remadata' ? remadata
    : type === 'datamart' ? makeDatamart(prefix) : type === 'datasika' ? makeDatasika(prefix) : type === 'databosshub' ? makeDatabosshub(prefix) : type === 'ecube' ? makeEcube(prefix) : type === 'datahub' ? makeDatahub(prefix) : type === 'myztadata' ? makeMyzta(prefix) : null;
  if (a) cache.set(key, a);
  return a;
}
export function isAdapterReady(code: string): boolean {
  const a = adapterFor(code);
  return !!a && a.automated && a.missingConfig().length === 0;
}


// ---------- Data Sika extra services: result checkers and MTN AFA registration ----------
/** Resolve the connection for a supplier's adapter key ("datasika" or "datasika:PREFIX"). */
function dsEnvFor(adapterKey: string) { const [, prefix = null] = adapterKey.split(':'); return dsEnv(prefix); }
export function datasikaServiceReady(adapterKey: string): boolean { return adapterKey.startsWith('datasika') && !!dsEnvFor(adapterKey).apiKey; }

export interface DsChecker { id: string; name: string; costMinor: number; inStock: boolean; stock: number | null }
export async function datasikaServices(adapterKey: string): Promise<{ ok: boolean; message: string; checkers: DsChecker[]; checkersOn: boolean; afaCostMinor: number | null; afaOn: boolean; electricityOn: boolean; waterOn: boolean; seen?: string[] }> {
  try {
    const { http, json } = await dsCall(dsEnvFor(adapterKey), 'GET', '/api-catalog');
    if (http !== 200 || !json?.services) return { ok: false, message: `Data Sika catalog unavailable (${dsMsg(json, http)})`, checkers: [], checkersOn: false, afaCostMinor: null, afaOn: false, electricityOn: false, waterOn: false };
    const rc = json.services.result_checkers;
    const checkers: DsChecker[] = (rc?.items ?? []).map((i: any) => ({ id: String(i.checker_id), name: String(i.name || i.key), costMinor: toMinor(i.price) ?? 0, inStock: i.in_stock !== false, stock: typeof i.stock === 'number' ? i.stock : null })).filter((c: DsChecker) => c.id && c.costMinor > 0);
    const afa = json.services.mtn_afa;
    // Tolerate the other names a supplier might use for the same service.
    const elec = json.services.electricity ?? json.services.ecg ?? json.services.electricity_ecg;
    const water = json.services.water ?? json.services.ghana_water ?? json.services.gwcl;
    const enabled: string[] = Array.isArray(json.enabled_services) ? json.enabled_services.map((x: any) => String(x)) : [];
    return { ok: true, message: 'ok', checkers, checkersOn: rc?.available !== false && checkers.length > 0, afaCostMinor: toMinor(afa?.price), afaOn: !!afa && afa.available !== false && toMinor(afa.price) !== null, electricityOn: (!!elec && elec.available !== false) || (!elec && enabled.includes('electricity')), waterOn: (!!water && water.available !== false) || (!water && enabled.includes('water')), seen: [...Object.keys(json.services), ...enabled] };
  } catch (e) { return { ok: false, message: e instanceof Error ? e.message : 'catalog failed', checkers: [], checkersOn: false, afaCostMinor: null, afaOn: false, electricityOn: false, waterOn: false }; }
}

export type ServiceBuy =
  | { outcome: 'success'; supplierReference: string | null; costMinor: number | null; items?: Array<{ serial: string; pin: string }>; token?: string | null; message: string }
  | { outcome: 'pending'; supplierReference: string | null; costMinor: number | null; message: string }
  | { outcome: 'failed'; lowBalance?: boolean; message: string }
  | { outcome: 'unknown'; message: string };

function interpretServiceBuy(http: number, json: any, kind: 'checker' | 'afa' | 'bill'): ServiceBuy {
  const code = dsErr(json); const msg = dsMsg(json, http);
  if (http === 200 || http === 202) {
    const ref = String(json?.order_id || json?.registration_id || '') || null;
    const st = String(json?.status || '').toLowerCase();
    const cost = toMinor(json?.amount_charged);
    if (kind === 'checker') {
      const items = Array.isArray(json?.items) ? json.items.map((i: any) => ({ serial: String(i.serial), pin: String(i.pin) })) : [];
      if ((st === 'completed' || st === 'delivered') && items.length) return { outcome: 'success', supplierReference: ref, costMinor: cost, items, message: 'Data Sika: delivered' };
      if (st === 'refunded' || st === 'failed') return { outcome: 'failed', message: `Data Sika: order ${st}` };
      return { outcome: 'unknown', message: `Data Sika gave an unexpected reply (${msg})` };
    }
    if (kind === 'bill') {
      const token = json?.token ? String(json.token) : null;
      if (!ref) return { outcome: 'unknown', message: `Data Sika gave an unexpected reply (${msg})` };
      if (st === 'delivered' || st === 'completed') return { outcome: 'success', supplierReference: ref, costMinor: cost, token, message: 'Data Sika: paid' } as any;
      if (st === 'failed' || st === 'refunded') return { outcome: 'failed', message: `Data Sika: payment ${st}` };
      return { outcome: 'pending', supplierReference: ref, costMinor: cost, message: 'Data Sika is completing the payment' };
    }
    if (ref) return st === 'delivered' ? { outcome: 'success', supplierReference: ref, costMinor: cost, message: 'Data Sika: registered' } : { outcome: 'pending', supplierReference: ref, costMinor: cost, message: 'Data Sika accepted the registration' };
    return { outcome: 'unknown', message: `Data Sika gave an unexpected reply (${msg})` };
  }
  if (code === 'request_in_progress' || http === 408 || http === 500 || http === 0 || http === 504) return { outcome: 'unknown', message: `Data Sika: ${msg}${code ? ` [${code}]` : ''}` };
  if (http === 404 || (http === 400 && ['verification_required', 'invalid_amount', 'invalid_phone', 'meter_required'].includes(code))) return { outcome: 'failed', message: `Data Sika: ${msg}${code ? ` [${code}]` : ''}` };
  if (http === 409 && (code === 'already_registered' || code === 'already_in_progress' || code === 'out_of_stock')) return { outcome: 'failed', message: msg };
  if (http === 409) return { outcome: 'unknown', message: `Data Sika: ${msg}${code ? ` [${code}]` : ''}` };
  if (http === 502) return { outcome: 'failed', message: `Data Sika could not complete it and refunded our wallet: ${msg}` };
  if (http >= 400) return { outcome: 'failed', lowBalance: http === 402 || code === 'insufficient_balance' || code === 'spend_cap_exceeded', message: `Data Sika refused it (nothing was charged): ${msg}${code ? ` [${code}]` : ''}` };
  return { outcome: 'unknown', message: `Data Sika gave an unexpected reply (${msg})` };
}

export async function datasikaBuyChecker(adapterKey: string, requestId: string, p: { checkerId: string; quantity: number; phone?: string | null; email?: string | null }): Promise<ServiceBuy> {
  try {
    const body: Record<string, unknown> = { checker_id: p.checkerId, quantity: p.quantity };
    if (p.phone) body.phone = p.phone;
    if (p.email) body.email = p.email;
    const { http, json } = await dsCall(dsEnvFor(adapterKey), 'POST', '/api-buy-checker', body, `aig-${requestId}`);
    return interpretServiceBuy(http, json, 'checker');
  } catch (e) { return { outcome: 'unknown', message: `No answer from Data Sika (${e instanceof Error ? e.message : 'error'})` }; }
}

export async function datasikaAfaRegister(adapterKey: string, requestId: string, p: { fullName: string; phone: string; idNumber: string; dob: string; region: string; town: string; occupation: string }): Promise<ServiceBuy> {
  try {
    const { http, json } = await dsCall(dsEnvFor(adapterKey), 'POST', '/api-afa-register', { full_name: p.fullName, phone: p.phone, id_number: p.idNumber, dob: p.dob, region: p.region, town: p.town, occupation: p.occupation }, `aig-${requestId}`);
    return interpretServiceBuy(http, json, 'afa');
  } catch (e) { return { outcome: 'unknown', message: `No answer from Data Sika (${e instanceof Error ? e.message : 'error'})` }; }
}

/** Status of a checker (SLC-...) or AFA (AFA-...) order. */
export async function datasikaServiceStatus(adapterKey: string, supplierReference: string): Promise<{ outcome: 'success' | 'failed' | 'pending' | 'unknown'; items?: Array<{ serial: string; pin: string }>; token?: string | null; message: string }> {
  try {
    const { http, json } = await dsCall(dsEnvFor(adapterKey), 'GET', `/api-order-status?order_id=${encodeURIComponent(supplierReference)}`);
    if (http >= 500 || http === 0) return { outcome: 'unknown', message: `Status check failed (HTTP ${http})` };
    if (http >= 400 || !json) return { outcome: 'pending', message: `Status unclear (${dsMsg(json, http)})` };
    const st = String(json.status || '').toLowerCase();
    if (st === 'delivered' || st === 'completed') return { outcome: 'success', items: Array.isArray(json.items) ? json.items.map((i: any) => ({ serial: String(i.serial), pin: String(i.pin) })) : undefined, token: json.token ? String(json.token) : null, message: 'Delivered' } as any;
    if (st === 'failed' || st === 'refunded' || st === 'refund_processing') return { outcome: 'failed', message: `Supplier says ${st}` };
    return { outcome: 'pending', message: st || 'processing' };
  } catch (e) { return { outcome: 'unknown', message: e instanceof Error ? e.message : 'status failed' }; }
}


/** ECG meters registered to a phone number (read only, nothing charged). */
export async function datasikaEcgMeters(adapterKey: string, phone: string): Promise<{ ok: boolean; message: string; meters: Array<{ meter: string; label: string }> }> {
  try {
    const { http, json } = await dsCall(dsEnvFor(adapterKey), 'GET', `/api-pay-electricity?phone=${encodeURIComponent(phone)}`);
    if (http === 404) return { ok: false, message: 'No ECG prepaid meter is registered to this phone number. Use the number the meter was registered with.', meters: [] };
    if (http !== 200 || !Array.isArray(json?.meters)) return { ok: false, message: `Could not look up meters (${dsMsg(json, http)})`, meters: [] };
    return { ok: true, message: 'ok', meters: json.meters.map((m: any) => ({ meter: String(m.meter), label: String(m.label || m.meter) })) };
  } catch (e) { return { ok: false, message: 'Could not reach the supplier. Try again in a moment.', meters: [] }; }
}
export async function datasikaWaterVerify(adapterKey: string, meter: string, phone: string): Promise<{ ok: boolean; message: string; accountName?: string; amountDueMinor?: number | null; sessionId?: string }> {
  try {
    const { http, json } = await dsCall(dsEnvFor(adapterKey), 'GET', `/api-pay-water?meter=${encodeURIComponent(meter)}&phone=${encodeURIComponent(phone)}`);
    if (http === 404) return { ok: false, message: 'Ghana Water has no account with that number. Check it with the bill.' };
    if (http !== 200 || !json?.session_id) return { ok: false, message: `Could not verify the account (${dsMsg(json, http)})` };
    return { ok: true, message: 'ok', accountName: String(json.account_name || ''), amountDueMinor: toMinor(json.amount_due), sessionId: String(json.session_id) };
  } catch { return { ok: false, message: 'Could not reach the supplier. Try again in a moment.' }; }
}
export async function datasikaPayEcg(adapterKey: string, requestId: string, p: { phone: string; meter: string; amountMinor: number }): Promise<ServiceBuy> {
  try { const { http, json } = await dsCall(dsEnvFor(adapterKey), 'POST', '/api-pay-electricity', { phone: p.phone, meter: p.meter, amount: p.amountMinor / 100 }, `aig-${requestId}`); return interpretServiceBuy(http, json, 'bill'); }
  catch (e) { return { outcome: 'unknown', message: `No answer from Data Sika (${e instanceof Error ? e.message : 'error'})` }; }
}
export async function datasikaPayWater(adapterKey: string, requestId: string, p: { phone: string; meter: string; sessionId: string; amountMinor: number }): Promise<ServiceBuy> {
  try { const { http, json } = await dsCall(dsEnvFor(adapterKey), 'POST', '/api-pay-water', { phone: p.phone, meter: p.meter, session_id: p.sessionId, amount: p.amountMinor / 100 }, `aig-${requestId}`); return interpretServiceBuy(http, json, 'bill'); }
  catch (e) { return { outcome: 'unknown', message: `No answer from Data Sika (${e instanceof Error ? e.message : 'error'})` }; }
}


// ---------- DataMart MTN MashUp (GET /mashup/packages, POST /mashup/purchase, status via /order-status/:reference) ----------
function dmEnvFor(adapterKey: string): DmEnv { const [, prefix = null] = adapterKey.split(':'); return datamartEnv(prefix); }
export function datamartReady(adapterKey: string): boolean { return adapterKey.startsWith('datamart') && !!dmEnvFor(adapterKey).apiKey; }
export interface MashupPackage { comboCost: number; priceMinor: number; title: string; mb: number; onnetMins: number; offnetMins: number; sms: number; validityDays: number }
export async function datamartMashupCatalog(adapterKey: string): Promise<{ ok: boolean; open: boolean; message: string; packages: MashupPackage[] }> {
  try {
    const { http, json } = await dmCall(dmEnvFor(adapterKey), 'GET', '/mashup/packages');
    if (http === 403 || json?.code === 'MASHUP_NOT_ENABLED') return { ok: false, open: false, message: 'MashUp is not switched on for this DataMart account yet', packages: [] };
    if (http !== 200 || json?.status !== 'success' || !Array.isArray(json.data)) return { ok: false, open: false, message: `DataMart MashUp list unavailable (${json?.message || `HTTP ${http}`})`, packages: [] };
    const packages: MashupPackage[] = json.data.map((d: any) => ({ comboCost: Number(d.comboCost), priceMinor: toMinor(d.price) ?? 0, title: String(d.title || `MTN MashUp ${d.price}`), mb: Number(d.mb) || 0, onnetMins: Number(d.onnetMins) || 0, offnetMins: Number(d.offnetMins) || 0, sms: Number(d.sms) || 0, validityDays: Number(d.validityDays) || 30 })).filter((p: MashupPackage) => p.comboCost > 0 && p.priceMinor > 0);
    return { ok: true, open: json.open !== false, message: 'ok', packages };
  } catch (e) { return { ok: false, open: false, message: 'Could not reach DataMart', packages: [] }; }
}
export async function datamartMashupBuy(adapterKey: string, requestId: string, p: { phone: string; comboCost: number }): Promise<ServiceBuy> {
  try {
    const e = dmEnvFor(adapterKey);
    const ref = `${e.refPrefix}${requestId}`;
    const { http, json } = await dmCall(e, 'POST', '/mashup/purchase', { phoneNumber: p.phone, comboCost: p.comboCost, ref }, ref);
    const code = typeof json?.code === 'string' ? json.code : ''; const msg = (typeof json?.message === 'string' && json.message) || `HTTP ${http}`;
    if (http === 200 || http === 201) {
      if (json?.status !== 'success' || !json.data) return { outcome: 'unknown', message: `DataMart gave an unexpected reply (${msg})` };
      const d = json.data; const st = String(d.orderStatus || '').toLowerCase(); const cost = toMinor(d.price);
      if (st === 'completed' || st === 'delivered' || st === 'success' || st === 'successful') return { outcome: 'success', supplierReference: ref, costMinor: cost, message: 'DataMart: delivered' };
      if (st === 'failed' || st === 'cancelled' || st === 'canceled' || st === 'refunded') return { outcome: 'failed', message: `DataMart: order ${st}` };
      return { outcome: 'pending', supplierReference: ref, costMinor: cost, message: 'DataMart accepted the MashUp order' };
    }
    // Documented refusals that charge nothing.
    if (['MASHUP_NOT_ENABLED', 'MASHUP_UNAVAILABLE', 'UNKNOWN_PACKAGE', 'INVALID_PHONE', 'DUPLICATE_REFERENCE', 'INSUFFICIENT_BALANCE'].includes(code) || http === 403 || http === 401 || http === 400) {
      return { outcome: 'failed', lowBalance: code === 'INSUFFICIENT_BALANCE', message: `DataMart refused it (nothing was charged): ${msg}${code ? ` [${code}]` : ''}` };
    }
    return { outcome: 'unknown', message: `DataMart: ${msg}${code ? ` [${code}]` : ''}` };
  } catch (e) { return { outcome: 'unknown', message: `No answer from DataMart (${e instanceof Error ? e.message : 'error'})` }; }
}
export async function datamartMashupStatus(adapterKey: string, supplierReference: string): Promise<{ outcome: 'success' | 'failed' | 'pending' | 'unknown'; message: string }> {
  try {
    const { http, json } = await dmCall(dmEnvFor(adapterKey), 'GET', `/order-status/${encodeURIComponent(supplierReference)}`);
    const r = interpretDatamartStatus(http, json, supplierReference);
    return { outcome: r.outcome, message: r.message ?? 'DataMart status' };
  } catch { return { outcome: 'unknown', message: 'Status check failed' }; }
}
