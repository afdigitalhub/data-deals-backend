import { createHmac } from 'node:crypto';
import { config, paymentsMode } from '../config.js';
import { safeEqual } from '../lib/crypto.js';
import { log } from '../lib/log.js';

export interface InitResult { authorizationUrl: string; accessCode: string | null }
export interface VerifyResult {
  found: boolean;
  status: 'success' | 'failed' | 'abandoned' | 'pending' | 'reversed' | 'unknown';
  amountMinor: number | null;
  currency: string | null;
  channel: string | null;
  gatewayResponse: string | null;
  paidAt: string | null;
  feesMinor: number | null;
  /** The Mobile Money number or card that paid, as the provider shows it (partly hidden). */
  payer?: string | null;
}
/** pending = the provider has it; unknown = no answer, it MAY have been sent; failed = surely not sent (or it came back). */
export interface TransferResult { state: 'success' | 'pending' | 'otp' | 'failed' | 'unknown'; code: string | null; message: string }
export interface RefundResult { ok: boolean; refundId: string | null; status: string | null; message: string }

export class PaymentUnavailable extends Error {}

export interface PaymentProvider {
  name: string;
  isTestMode: boolean;
  initialize(p: { reference: string; amountMinor: number; email: string; callbackUrl: string; metadata: Record<string, unknown>; channels?: string[] }): Promise<InitResult>;
  verify(reference: string): Promise<VerifyResult>;
  refund(reference: string, amountMinor: number, note: string): Promise<RefundResult>;
  refundStatus(refundId: string): Promise<'processed' | 'pending' | 'failed' | 'unknown'>;
  transfer(p: { reference: string; amountMinor: number; network: string; phone: string; name: string; reason: string }): Promise<TransferResult>;
  transferStatus(reference: string): Promise<TransferResult | { state: 'not_found'; code: null; message: string }>;
  /** Money ready to send, in pesewas. Null when the provider does not say. */
  balance(): Promise<number | null>;
  verifyWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean;
}

// ---------- Paystack (official REST API) ----------
async function paystackCall(method: string, path: string, body?: unknown) {
  const res = await fetch(`${config.paystack.baseUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${config.paystack.secretKey}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  let data: any = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  return { httpStatus: res.status, data };
}

const MOMO_CODE: Record<string, string> = { MTN: 'MTN', TELECEL: 'VOD', AT: 'ATL' };
export function transferState(d: any): TransferResult {
  const s = String(d?.status || '').toLowerCase(); const code = d?.transfer_code ?? null;
  if (s === 'success') return { state: 'success', code, message: 'Sent' };
  if (s === 'otp') return { state: 'otp', code, message: 'Paystack is waiting for a code before it sends. In your Paystack dashboard open Settings, Preferences, and turn off "Confirm transfers before sending", or finish this transfer there.' };
  if (['pending', 'received', 'processing', 'queued'].includes(s)) return { state: 'pending', code, message: 'Paystack is sending it' };
  if (['failed', 'reversed', 'abandoned', 'blocked', 'rejected'].includes(s)) return { state: 'failed', code, message: `Paystack says the transfer was ${s}.${d?.gateway_response ? ` ${d.gateway_response}` : ''}` };
  return { state: 'unknown', code, message: 'Paystack gave no clear answer yet' };
}
/** "MTN Mobile Money 055•••149 (Ama)" from what Paystack tells us about the payer. */
export function payerOf(d: any): string | null {
  const a = d?.authorization; if (!a) return null;
  const who = a.account_name ? ` (${String(a.account_name).slice(0, 40)})` : '';
  const full = String(a.mobile_money_number || '').replace(/\D/g, '');
  const from = String(a.bin || '').replace(/\D/g, ''); const to = String(a.last4 || '').replace(/\D/g, '');
  if ((d.channel || a.channel) === 'mobile_money') return full.length >= 9 ? `${a.bank || 'Mobile Money'} ${full}${who}` : to ? `${a.bank || 'Mobile Money'} ${from.slice(0, 3)}•••${to}${who}` : a.bank || null;
  return to ? `${a.brand || a.card_type || 'Card'} •••${to}${who}` : a.bank || null;
}

const paystack: PaymentProvider = {
  name: 'paystack',
  get isTestMode() { return paymentsMode() === 'test'; },
  async initialize(p) {
    const { httpStatus, data } = await paystackCall('POST', '/transaction/initialize', {
      reference: p.reference, amount: p.amountMinor, currency: 'GHS', email: p.email, callback_url: p.callbackUrl, metadata: p.metadata, ...(p.channels ? { channels: p.channels } : {}),
    });
    if (httpStatus !== 200 || !data?.status || !data?.data?.authorization_url) {
      log.warn('paystack initialize failed', { httpStatus, message: data?.message });
      throw new PaymentUnavailable(data?.message || 'Payment provider did not accept the request');
    }
    return { authorizationUrl: data.data.authorization_url, accessCode: data.data.access_code ?? null };
  },
  async verify(reference) {
    const { httpStatus, data } = await paystackCall('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
    if (httpStatus === 404 || (data && data.status === false && /not found/i.test(data.message || ''))) {
      return { found: false, status: 'unknown', amountMinor: null, currency: null, channel: null, gatewayResponse: null, paidAt: null, feesMinor: null };
    }
    if (httpStatus !== 200 || !data?.data) throw new PaymentUnavailable(`Verification unavailable (HTTP ${httpStatus})`);
    const d = data.data;
    const s = String(d.status || '').toLowerCase();
    const status: VerifyResult['status'] = s === 'success' ? 'success' : s === 'failed' ? 'failed' : s === 'abandoned' ? 'abandoned' : s === 'reversed' ? 'reversed' : ['ongoing', 'pending', 'processing', 'queued'].includes(s) ? 'pending' : 'unknown';
    return {
      found: true, status,
      amountMinor: typeof d.amount === 'number' ? d.amount : null,
      currency: d.currency ?? null,
      channel: d.channel ?? null,
      gatewayResponse: d.gateway_response ?? null,
      paidAt: d.paid_at ?? d.paidAt ?? null,
      feesMinor: typeof d.fees === 'number' ? d.fees : null,
      payer: payerOf(d),
    };
  },
  async refund(reference, amountMinor, note) {
    const { httpStatus, data } = await paystackCall('POST', '/refund', { transaction: reference, amount: amountMinor, merchant_note: note.slice(0, 200) });
    const ok = (httpStatus === 200 || httpStatus === 201) && data?.status === true;
    return { ok, refundId: data?.data?.id ? String(data.data.id) : null, status: data?.data?.status ?? null, message: data?.message || `HTTP ${httpStatus}` };
  },
  async refundStatus(refundId) {
    const { httpStatus, data } = await paystackCall('GET', `/refund/${encodeURIComponent(refundId)}`);
    if (httpStatus !== 200 || !data?.data) return 'unknown';
    const s = String(data.data.status || '').toLowerCase();
    return s === 'processed' ? 'processed' : s === 'failed' ? 'failed' : ['pending', 'processing', 'needs-attention'].includes(s) ? 'pending' : 'unknown';
  },
  async transfer(p) {
    // Step 1 only saves who receives the money. If it fails, nothing was sent.
    let rec: { httpStatus: number; data: any };
    try { rec = await paystackCall('POST', '/transferrecipient', { type: 'mobile_money', name: p.name, account_number: p.phone, bank_code: MOMO_CODE[p.network], currency: 'GHS' }); }
    catch { return { state: 'failed', code: null, message: 'Paystack could not be reached. Nothing was sent. Try again.' }; }
    const recipient = rec.data?.data?.recipient_code;
    if (!rec.data?.status || !recipient) return { state: 'failed', code: null, message: `${rec.data?.message || `Paystack refused the number (HTTP ${rec.httpStatus})`}. Nothing was sent.` };
    // Step 2 moves money: no clear answer means "unknown", never "failed".
    const { httpStatus, data } = await paystackCall('POST', '/transfer', { source: 'balance', amount: p.amountMinor, reference: p.reference, recipient, reason: p.reason, currency: 'GHS' });
    if (httpStatus >= 200 && httpStatus < 300 && data?.status === true) return transferState(data.data);
    if (httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 409 && data?.status === false) return { state: 'failed', code: null, message: `${data.message || 'Paystack refused it'}. Nothing was sent.` };
    return { state: 'unknown', code: null, message: data?.message || `Paystack answered HTTP ${httpStatus}` };
  },
  async transferStatus(reference) {
    const { httpStatus, data } = await paystackCall('GET', `/transfer/verify/${encodeURIComponent(reference)}`);
    if (httpStatus === 404 || (data?.status === false && /not found/i.test(data?.message || ''))) return { state: 'not_found', code: null, message: 'Not found at Paystack' };
    if (httpStatus !== 200 || !data?.data) return { state: 'unknown', code: null, message: `Paystack answered HTTP ${httpStatus}` };
    return transferState(data.data);
  },
  async balance() {
    const { httpStatus, data } = await paystackCall('GET', '/balance');
    const b = httpStatus === 200 && Array.isArray(data?.data) ? data.data.find((x: any) => x.currency === 'GHS') : null;
    return typeof b?.balance === 'number' ? b.balance : null;
  },
  verifyWebhookSignature(rawBody, signature) {
    if (!signature || !config.paystack.secretKey) return false;
    const expected = createHmac('sha512', config.paystack.secretKey).update(rawBody).digest('hex');
    return safeEqual(expected, signature);
  },
};

// ---------- Fake provider: automated tests / local development only (disabled in production) ----------
export const fakeLedger = new Map<string, { amountMinor: number; status: VerifyResult['status']; callbackUrl?: string }>();
export const fakeRefunds = new Map<string, 'processed' | 'pending' | 'failed'>();
/** Tests: what the pretend provider answers next, and every transfer it was asked to make. */
export const fakeTransfers = { next: 'pending' as TransferResult['state'] | 'throw', made: new Map<string, { state: TransferResult['state']; amountMinor: number; phone: string }>(), balanceMinor: 50_000 };
export const FAKE_WEBHOOK_SECRET = 'fake-webhook-secret';
const fake: PaymentProvider = {
  name: 'fake',
  isTestMode: true,
  async initialize(p) {
    fakeLedger.set(p.reference, { amountMinor: p.amountMinor, status: 'pending', callbackUrl: p.callbackUrl });
    return { authorizationUrl: `${config.publicBaseUrl}/__fake-pay?reference=${encodeURIComponent(p.reference)}`, accessCode: 'fake' };
  },
  async verify(reference) {
    const t = fakeLedger.get(reference);
    if (!t) return { found: false, status: 'unknown', amountMinor: null, currency: null, channel: null, gatewayResponse: null, paidAt: null, feesMinor: null };
    return { found: true, status: t.status, amountMinor: t.amountMinor, currency: 'GHS', channel: 'mobile_money', payer: 'MTN Mobile Money 055•••149 (Test Payer)', gatewayResponse: 'Approved (TEST)', paidAt: new Date().toISOString(), feesMinor: Math.round(t.amountMinor * 0.0195) };
  },
  async refund(reference) {
    const t = fakeLedger.get(reference);
    if (!t || t.status !== 'success') return { ok: false, refundId: null, status: null, message: 'Transaction not refundable' };
    fakeRefunds.set('fake-refund-' + reference, 'pending');
    return { ok: true, refundId: 'fake-refund-' + reference, status: 'pending', message: 'Refund has been queued for processing' };
  },
  async refundStatus(refundId) { return fakeRefunds.get(refundId) ?? 'unknown'; },
  async transfer(p) {
    if (fakeTransfers.next === 'throw') { fakeTransfers.made.set(p.reference, { state: 'pending', amountMinor: p.amountMinor, phone: p.phone }); throw new Error('timeout'); }
    fakeTransfers.made.set(p.reference, { state: fakeTransfers.next, amountMinor: p.amountMinor, phone: p.phone });
    return { state: fakeTransfers.next, code: `TRF_${p.reference.slice(-8)}`, message: fakeTransfers.next };
  },
  async transferStatus(reference) { const t = fakeTransfers.made.get(reference); return t ? { state: t.state, code: `TRF_${reference.slice(-8)}`, message: t.state } : { state: 'not_found', code: null, message: 'not found' }; },
  async balance() { return fakeTransfers.balanceMinor; },
  verifyWebhookSignature(rawBody, signature) {
    if (!signature) return false;
    return safeEqual(createHmac('sha512', FAKE_WEBHOOK_SECRET).update(rawBody).digest('hex'), signature);
  },
};

export function paymentProvider(): PaymentProvider | null {
  const mode = paymentsMode();
  if (mode === 'fake') return fake;
  if (mode === 'live' || mode === 'test') return paystack;
  return null;
}
