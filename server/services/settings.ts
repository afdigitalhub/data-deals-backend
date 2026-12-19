import { z } from 'zod';
import { one, q } from '../db/pool.js';

const zNetworkLoose = z.enum(['MTN', 'AT', 'TELECEL']);
const etaMinutes = z.number().int('Use whole minutes').min(1, 'At least 1 minute').max(1440, 'At most 1440 minutes (24 hours)');
const optStr = (max: number) => z.string().trim().max(max).nullable().transform((v) => (v ? v : null));

export const settingSchemas = {
  business: z.object({
    name: z.string().trim().min(2).max(60),
    tagline: z.string().trim().max(120),
    support_email: optStr(254).refine((v) => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), 'Enter a valid email'),
    support_phone: optStr(30),
    whatsapp_number: optStr(30).refine((v) => !v || /^\+?\d{9,15}$/.test(v.replace(/\s/g, '')), 'Use digits only, e.g. 233241234567'),
    address: optStr(200),
    show_founders: z.boolean(),
    founders: z.array(z.object({ name: z.string().trim().min(2).max(60), title: z.string().trim().min(2).max(60) })).max(4).default([]),
  }),
  limits: z.object({
    max_order_minor: z.number().int().min(100).max(10_000_000),
    max_orders_per_recipient_per_day: z.number().int().min(1).max(500),
    order_expiry_minutes: z.number().int().min(10).max(1440),
  }),
  maintenance: z.object({ enabled: z.boolean(), message: z.string().trim().max(300) }),
  notice: z.object({ enabled: z.boolean(), message: z.string().trim().max(240) }),
  policies: z.object({ refund_window_days: z.number().int().min(0).max(90) }),
  notifications: z.object({ email_enabled: z.boolean(), sms_enabled: z.boolean(), admin_alert_email: optStr(254) }),
  push: z.object({
    daily_enabled: z.boolean(),
    send_hour: z.number().int().min(6).max(21),
    reminders_enabled: z.boolean(),
    custom_title: optStr(60),
    custom_message: optStr(180),
  }),
  agents: z.object({
    enabled: z.boolean(),
    default_commission_bps: z.number().int().min(0).max(5000),
    min_withdrawal_minor: z.number().int().min(100).max(10_000_000),
    // Agent subscription: free (instant or admin-approved), a one-time fee, or a monthly fee.
    plan: z.enum(['free', 'one_time', 'monthly']).default('free'),
    fee_minor: z.number().int().min(0).max(10_000_000).default(0),
    auto_approve: z.boolean().default(false),
    // Agent cost price when no per-bundle agent price is set: retail minus this % (basis points).
    default_discount_bps: z.number().int().min(0).max(9000).default(500),
    leaderboard_enabled: z.boolean().default(true),
  }).refine((v) => v.plan === 'free' || v.fee_minor >= 100, { message: 'Set a fee of at least GHS 1.00 for a paid plan', path: ['fee_minor'] }),
  wallet: z.object({
    enabled: z.boolean(),
    min_deposit_minor: z.number().int().min(100, 'Minimum deposit cannot be below GHS 1.00').max(1_000_000),
    max_deposit_minor: z.number().int().min(100).max(1_000_000, 'Maximum deposit cannot be above GHS 10,000.00'),
  }).refine((v) => v.max_deposit_minor >= v.min_deposit_minor, { message: 'Maximum must be at least the minimum', path: ['max_deposit_minor'] }),
  rewards: z.object({
    referral: z.object({
      enabled: z.boolean(),
      commission_bps: z.number().int().min(0).max(2000),
      commission_days: z.number().int().min(1).max(3650),
      discount_min_referrals: z.number().int().min(1).max(1000),
      discount_bps: z.number().int().min(0).max(2000),
      free_store_total_minor: z.number().int().min(0).max(100_000_000),
      free_store_min_buyers: z.number().int().min(1).max(1000),
    }),
    invite: z.object({ enabled: z.boolean(), amount_minor: z.number().int().min(1).max(10_000) }),
    promos: z.object({ allow_stacking: z.boolean() }),
    claim: z.object({ enabled: z.boolean(), min_delivered_orders: z.number().int().min(1).max(1000), kind: z.enum(['percent', 'fixed']), value: z.number().int().min(1).max(1_000_000), valid_days: z.number().int().min(1).max(365) })
      .refine((v) => v.kind === 'fixed' || v.value <= 10000, { message: 'At most 100%', path: ['value'] }),
    spin: z.object({
      enabled: z.boolean(),
      mode: z.enum(['per_order', 'per_day']),
      min_order_minor: z.number().int().min(0).max(1_000_000),
      max_per_day: z.number().int().min(1).max(50),
      daily_budget_minor: z.number().int().min(0).max(100_000_000),
      prizes: z.array(z.object({
        id: z.string().trim().regex(/^[a-z0-9_-]{1,20}$/, 'Use short ids like c100'),
        label: z.string().trim().min(2).max(40),
        kind: z.enum(['wallet', 'percent_off', 'free_bundle', 'none']),
        value: z.number().int().min(0).max(1_000_000),
        weight: z.number().int().min(0).max(10_000),
        network: zNetworkLoose.optional(),
        data_mb: z.number().int().positive().max(1_000_000).optional(),
      })).min(2).max(12)
        .refine((p) => p.some((x) => x.kind === 'none'), 'Keep at least one "Try again" slice')
        .refine((p) => p.reduce((a, x) => a + x.weight, 0) > 0, 'Odds must add up to more than zero')
        .refine((p) => new Set(p.map((x) => x.id)).size === p.length, 'Each prize needs a different id'),
    }),
    leaderboard: z.object({ enabled: z.boolean(), metric: z.enum(['gb', 'amount']), reward_note: optStr(160) }),
  }),
  eta: z.object({
    enabled: z.boolean(),
    use_recent: z.boolean(),
    minutes: z.object({ MTN: etaMinutes, AT: etaMinutes, TELECEL: etaMinutes }),
  }),
};
export type SettingKey = keyof typeof settingSchemas;
export type Settings = { [K in SettingKey]: z.infer<(typeof settingSchemas)[K]> };

let cache: { at: number; data: Settings } | null = null;

export async function getSettings(): Promise<Settings> {
  if (cache && Date.now() - cache.at < 15_000) return cache.data;
  const rows = await q<{ key: SettingKey; value: any }>('SELECT key, value FROM settings');
  const data = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Settings;
  cache = { at: Date.now(), data };
  return data;
}

export async function getSetting<K extends SettingKey>(key: K): Promise<Settings[K]> {
  return (await getSettings())[key];
}

export async function putSetting<K extends SettingKey>(key: K, value: Settings[K], userId: number) {
  const before = await one('SELECT value FROM settings WHERE key = $1', [key]);
  await q(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
           ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`, [key, value, userId]);
  cache = null;
  return before?.value;
}

export function clearSettingsCache() { cache = null; }

export const DEFAULT_FOUNDERS = [{ name: 'Mohammed Shaibu', title: 'Founder & CEO' }];
export const foundersOf = (b: any): Array<{ name: string; title: string }> => (Array.isArray(b?.founders) && b.founders.length ? b.founders : DEFAULT_FOUNDERS);
