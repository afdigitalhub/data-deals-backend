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
  /** The supplier refused ONLY because our wallet there is empty. Nothing was sent, so it is safe to try again after a top-up. */
  lowBalance?: boolean }
export interface DeliveryRequest { requestId: string; kind: 'data' | 'airtime'; network: string; recipient: string; productCode: string | null; faceValueMinor: number | null; dataMb?: number | null }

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

/** Documented at api-doc "Order Status": GET /order-status/:reference → data.orderStatus
 *  pending | waiting | processing | completed | failed | refunded | cancelled */
export function interpretDatamartStatus(http: number, json: any, ref: string | null): DeliveryResult {
  if (http >= 500 || http === 0) return { outcome: 'unknown', supplierReference: ref, message: `DataMart status check failed (HTTP ${http})` };
  if (http === 404) return { outcome: 'pending', supplierReference: ref, message: 'DataMart has not listed this order yet' };
  if (http >= 400 || !json || json.status !== 'success' || !json.data) return { outcome: 'pending', supplierReference: ref, message: `DataMart status unclear (${(json && json.message) || `HTTP ${http}`})` };
  const d = json.data;
  const st = String(d.orderStatus || '').toLowerCase();
  const sref = String(d.reference || ref || '') || null;
  if (st === 'completed') return { outcome: 'success', supplierReference: sref, costMinor: toMinor(d.price), message: 'DataMart: delivered' };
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
 * Data Sika: placeholder connection. We do not have Data Sika's API documentation yet, so this adapter
 * NEVER sends anything and can never be enabled. When the docs arrive, implement deliver(), checkStatus() and
 * testConnection() against their contract (same rules as DataMart: idempotency key = our attempt id, strict
 * outcomes, "unknown" on timeouts), read keys from DATASIKA_API_KEY / DATASIKA_API_BASE_URL, and remove the
 * documentation line from missingConfig().
 */
function makeDatasika(prefix: string | null): SupplierAdapter {
  const p = prefix || 'DATASIKA';
  return {
    code: prefix ? `datasika:${prefix}` : 'datasika',
    automated: true,
    waiting: 'Waiting for API details',
    missingConfig() {
      const m: string[] = [];
      if (!process.env[`${p}_API_KEY`]) m.push(`${p}_API_KEY`);
      m.push('Data Sika API documentation (waiting for API details)');
      return m;
    },
    async testConnection() { return { ok: false, message: 'Waiting for API details from Data Sika. Nothing has been sent.' }; },
    async deliver() { return { outcome: 'failed', message: 'Data Sika is not connected yet. No request was sent.' }; },
  };
}

/** The connection types an admin can add (up to MAX_API_SUPPLIERS API connections in total). */
export const ADAPTER_TYPES = [
  { type: 'datamart', name: 'DataMart GH', envHint: 'DATAMART_API_KEY (first account) or <PREFIX>_API_KEY for another account' },
  { type: 'remadata', name: 'RemaData', envHint: 'REMADATA_API_KEY and REMADATA_API_BASE_URL, plus their API documentation' },
  { type: 'datasika', name: 'Data Sika', envHint: 'Waiting for API details from Data Sika' },
] as const;
export const MAX_API_SUPPLIERS = 4;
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
    : type === 'datamart' ? makeDatamart(prefix) : type === 'datasika' ? makeDatasika(prefix) : null;
  if (a) cache.set(key, a);
  return a;
}
export function isAdapterReady(code: string): boolean {
  const a = adapterFor(code);
  return !!a && a.automated && a.missingConfig().length === 0;
}
