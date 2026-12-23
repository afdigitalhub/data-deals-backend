import { config } from '../config.js';
import { log } from '../lib/log.js';

/**
 * Text message (SMS) providers for Ghana. Keys live only in environment variables (Render), never in the
 * database or the admin screens. With no key set, the provider reports "Not connected" and nothing is sent.
 */
export interface SmsProvider {
  code: 'arkesel' | 'mnotify' | 'sailup';
  name: string;
  envKey: string;
  connected(): boolean;
  /** Sends one message to up to 100 numbers (local format 0XXXXXXXXX). Never throws. */
  send(phones: string[], message: string, sender: string): Promise<{ ok: boolean; message: string }>;
}

const intl = (p: string) => (p.startsWith('0') ? `233${p.slice(1)}` : p.replace(/^\+/, ''));
const TIMEOUT = 20_000;

async function post(url: string, headers: Record<string, string>, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* keep null */ }
  return { http: res.status, json };
}

/** Arkesel SMS API v2: POST https://sms.arkesel.com/api/v2/sms/send, header "api-key", numbers in 233 format. */
const arkesel: SmsProvider = {
  code: 'arkesel', name: 'Arkesel', envKey: 'ARKESEL_API_KEY',
  connected: () => !!process.env.ARKESEL_API_KEY && !config.isTest,
  async send(phones, message, sender) {
    if (!this.connected()) return { ok: false, message: 'Arkesel is not connected' };
    try {
      const { http, json } = await post('https://sms.arkesel.com/api/v2/sms/send', { 'api-key': process.env.ARKESEL_API_KEY! }, { sender, message, recipients: phones.map(intl) });
      const ok = http >= 200 && http < 300 && json?.status === 'success';
      return { ok, message: ok ? 'Sent' : `Arkesel: ${json?.message || `HTTP ${http}`}` };
    } catch (e) {
      log.warn('arkesel send failed', { err: e instanceof Error ? e.message : String(e) });
      return { ok: false, message: 'Arkesel could not be reached' };
    }
  },
};

/** mNotify quick SMS: POST https://api.mnotify.com/api/sms/quick?key=KEY with { recipient[], sender, message }. */
const mnotify: SmsProvider = {
  code: 'mnotify', name: 'mNotify', envKey: 'MNOTIFY_API_KEY',
  connected: () => !!process.env.MNOTIFY_API_KEY && !config.isTest,
  async send(phones, message, sender) {
    if (!this.connected()) return { ok: false, message: 'mNotify is not connected' };
    try {
      const url = `https://api.mnotify.com/api/sms/quick?key=${encodeURIComponent(process.env.MNOTIFY_API_KEY!)}`;
      const { http, json } = await post(url, {}, { recipient: phones, sender, message, is_schedule: false, schedule_date: '' });
      const ok = http >= 200 && http < 300 && (json?.status === 'success' || json?.code === '2000');
      return { ok, message: ok ? 'Sent' : `mNotify: ${json?.message || `HTTP ${http}`}` };
    } catch (e) {
      log.warn('mnotify send failed', { err: e instanceof Error ? e.message : String(e) });
      return { ok: false, message: 'mNotify could not be reached' };
    }
  },
};

/** Sailup: POST https://api.sailup.io/v1/sms/ with "Authorization: Bearer KEY" and { from, to[], body }. Replies 202 when queued. */
const sailup: SmsProvider = {
  code: 'sailup', name: 'Sailup', envKey: 'SAILUP_API_KEY',
  connected: () => !!process.env.SAILUP_API_KEY && !config.isTest,
  async send(phones, message, sender) {
    if (!this.connected()) return { ok: false, message: 'Sailup is not connected' };
    try {
      const url = 'https://api.sailup.io/v1/sms/';
      const auth = { Authorization: `Bearer ${process.env.SAILUP_API_KEY}` };
      // Sailup validates the number format. International with + is tried first, then without +, then local.
      const formats: string[][] = [phones.map((p) => '+' + intl(p)), phones.map(intl), phones];
      let http = 0; let json: any = null;
      // "from" is required. If the sender name is not registered with Sailup yet, fall back to Sailup's shared sender.
      const senders = sender && sender !== 'Sailup' ? [sender, 'Sailup'] : ['Sailup'];
      let firstErr: { http: number; json: any } | null = null;
      outer: for (const from of senders) {
        for (const to of formats) {
          ({ http, json } = await post(url, auth, { from, to, body: message }));
          if (http >= 200 && http < 300) break outer;
          if (!firstErr) firstErr = { http, json };
          if (http === 401 || http === 402 || http === 429) break outer;
        }
      }
      if (!(http >= 200 && http < 300) && firstErr) ({ http, json } = firstErr);
      const ok = http >= 200 && http < 300;
      const why = json?.message || json?.error?.message || json?.detail || (typeof json?.error === 'string' ? json.error : '');
      const detail = !ok && (json?.errors || json?.details || json?.data) ? ' ' + JSON.stringify(json.errors || json.details || json.data).slice(0, 220) : '';
      return { ok, message: ok ? 'Sent' : `Sailup: ${why || `HTTP ${http}`}${detail}` };
    } catch (e) {
      log.warn('sailup send failed', { err: e instanceof Error ? e.message : String(e) });
      return { ok: false, message: 'Sailup could not be reached' };
    }
  },
};

export const SMS_PROVIDERS: Record<SmsProvider['code'], SmsProvider> = { arkesel, mnotify, sailup };
export const smsProvider = (code: string) => SMS_PROVIDERS[code as SmsProvider['code']] ?? arkesel;

/** GSM-7 messages fit 160 characters (153 per part when split); anything else (e.g. emoji, ₵) 70 / 67. */
const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
export function smsParts(text: string): number {
  if (!text) return 0;
  const gsm = GSM.test(text);
  const single = gsm ? 160 : 70, multi = gsm ? 153 : 67;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

/**
 * WhatsApp Business (Cloud API) adapter slot. Not connected yet: for now the admin sends WhatsApp messages by
 * opening a prepared wa.me link per person. To connect later, implement send() with the Cloud API
 * (WHATSAPP_CLOUD_TOKEN + WHATSAPP_PHONE_NUMBER_ID, approved message templates for promotions) and return it here.
 */
export interface WhatsAppProvider { name: string; send(phone: string, text: string): Promise<{ ok: boolean; message: string }> }
export function whatsappBusiness(): WhatsAppProvider | null { return null; }

export function waLink(phone: string, text: string) {
  return `https://wa.me/${intl(phone)}?text=${encodeURIComponent(text)}`;
}
