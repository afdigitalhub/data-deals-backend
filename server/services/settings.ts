import { z } from 'zod';
import { one, q } from '../db/pool.js';

const zNetworkLoose = z.enum(['MTN', 'AT', 'TELECEL']);
const etaMinutes = z.number().int('Use whole minutes').min(1, 'At least 1 minute').max(1440, 'At most 1440 minutes (24 hours)');
export const DEFAULT_WA_CHANNEL = 'https://whatsapp.com/channel/0029Vb7hxiHJ93wMb5eje82A';
const optStr = (max: number) => z.string().trim().max(max).nullable().transform((v) => (v ? v : null));
const supplierRef = z.number().int().positive().nullable();
const hex = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #1C3B8C');
const pageText = z.string().max(20_000).nullable().transform((v) => (v && v.trim() ? v : null));

/** WCAG relative luminance contrast ratio between two #RRGGBB colours (1 to 21). */
export function contrastRatio(a: string, b: string): number {
  const lum = (h: string) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
/** Brand colours must keep text readable: white text on the primary colour, dark text on the accent colour. */
export const BRAND_MIN_CONTRAST = 4.5;
export const BRAND_TEXT_ON_ACCENT = '#0E1014';

export const settingSchemas = {
  business: z.object({
    name: z.string().trim().min(2).max(60),
    tagline: z.string().trim().max(120),
    support_email: optStr(254).refine((v) => !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v), 'Enter a valid email'),
    support_phone: optStr(30),
    whatsapp_number: optStr(30).refine((v) => !v || /^\+?\d{9,15}$/.test(v.replace(/\s/g, '')), 'Use digits only, e.g. 233241234567'),
    address: optStr(200),
    // Public WhatsApp channel the site promotes. Left unset it falls back to RICHIE’S DATA CENTER's own channel; clear it to hide the link.
    whatsapp_channel: z.preprocess((v) => (v === undefined ? DEFAULT_WA_CHANNEL : v), optStr(200).refine((v) => !v || /^https:\/\/(www\.)?whatsapp\.com\/channel\/[A-Za-z0-9_-]+$/.test(v), 'Paste the channel link, like https://whatsapp.com/channel/…')),
    show_founders: z.boolean(),
    founders: z.array(z.object({ name: z.string().trim().min(2).max(60), title: z.string().trim().min(2).max(60) })).max(4).default([]),
    // Mobile Money numbers customers may pay or send to (shown on the contact page). Up to 4.
    payment_numbers: z.array(z.object({
      label: z.string().trim().min(2).max(40),
      number: z.string().trim().regex(/^\+?\d[\d ]{8,16}$/, 'Use a phone number, e.g. 0244123456'),
      name: z.string().trim().max(60).default(''),
    })).max(4).default([]),
  }),
  limits: z.object({
    max_order_minor: z.number().int().min(100).max(10_000_000),
    max_orders_per_recipient_per_day: z.number().int().min(1).max(500),
    order_expiry_minutes: z.number().int().min(10).max(1440),
    // The same number cannot get a second paid order within this many minutes (0 = off).
    same_number_minutes: z.number().int().min(0).max(1440).optional(),
    // A flat pause between two orders for one number, even after the first is delivered (0 = off).
    same_number_gap_minutes: z.number().int().min(0).max(1440).optional(),
    same_number_datasika_minutes: z.number().int().min(0).max(1440).optional(),
    same_number_datamart_minutes: z.number().int().min(0).max(1440).optional(),
    // Refuse payment for numbers the supplier says are not verified yet (default on).
    block_unverified: z.boolean().optional(),
    /** Also stop payment while the supplier is still checking a number (off by default: Checking numbers can pay). */
    block_checking: z.boolean().optional(),
    // Temporary: let a customer with an unverified number try a small order (up to 1GB) after accepting a warning.
    trial_unverified: z.boolean().optional(),
    /** How many times a failed delivery is sent again by itself (0 = off). */
    auto_retry_failed: z.number().int().min(0).max(5).optional(),
    /** Give the money back by itself when the supplier will not serve the number yet. */
    auto_refund_number: z.boolean().optional(),
  }),
  community: z.object({ enabled: z.boolean() }),
  agent_wheel: z.object({ enabled: z.boolean(), who: z.enum(['agents', 'sub_agents', 'both']), orders: z.number().int().min(3).max(8), spins: z.number().int().min(1).max(2), win_percent: z.number().int().min(5).max(20), prize_gb: z.number().int().min(1).max(2),
    weekly_budget_minor: z.number().int().min(100).max(1_000_000), counts_from: z.string().nullish() }),
  morning_report: z.object({ enabled: z.boolean(), hour: z.number().int().min(4).max(11), email: z.boolean(), phone: z.boolean() }),
  maintenance: z.object({ enabled: z.boolean(), message: z.string().trim().max(300) }),
  notice: z.object({ enabled: z.boolean(), message: z.string().trim().max(240) }),
  nocharge: z.object({ enabled: z.boolean(), message: z.string().trim().max(160) }),
  policies: z.object({ refund_window_days: z.number().int().min(0).max(90), refund_by_hand: z.boolean().optional() }),
  notifications: z.object({ email_enabled: z.boolean(), sms_enabled: z.boolean(), admin_alert_email: optStr(400) }),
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
    // 0 = no upper limit on one withdrawal request.
    max_withdrawal_minor: z.number().int().min(0).max(100_000_000).default(0),
    // Resellers can have their own limits. 0 or empty = same as agents.
    // Service charge kept on every agent and reseller withdrawal, in basis points (300 = 3%). Not set = 3%.
    withdraw_fee_bps: z.number().int().min(0).max(2000).optional(),
    // Who sends the money of an approved withdrawal: the owner by hand (default), or Paystack.
    withdraw_by: z.enum(['hand', 'paystack']).optional(),
    sub_min_withdrawal_minor: z.number().int().min(0).max(10_000_000).optional(),
    sub_max_withdrawal_minor: z.number().int().min(0).max(100_000_000).optional(),
    // Announcement banners the owner writes for agents and resellers (shown at the top of their dashboards).
    announcements: z.array(z.object({
      id: z.string().trim().min(1).max(20),
      title: z.string().trim().max(80).default(''),
      text: z.string().trim().max(600).default(''),
      audience: z.enum(['all', 'agents', 'resellers', 'customers', 'everyone']).default('all'),
      tone: z.enum(['green', 'gold', 'blue', 'red']).default('green'),
      link_label: z.string().trim().max(30).optional(),
      link_url: z.string().trim().max(300).optional(),
      active: z.boolean().default(true),
      ends_at: z.string().trim().max(40).optional(),
    })).max(10).optional(),
    // false = withdrawals need only the PIN (no emailed code). Default on.
    withdraw_email_code: z.boolean().optional(),
    // Agent subscription: free (instant or admin-approved), a one-time fee, or a monthly fee.
    plan: z.enum(['free', 'one_time', 'monthly']).default('free'),
    fee_minor: z.number().int().min(0).max(10_000_000).default(0),
    auto_approve: z.boolean().default(false),
    // Show the "I have a free registration code" box on the agent sign-up form.
    free_code_enabled: z.boolean().default(true),
    // Agent cost price when no per-bundle agent price is set: retail minus this % (basis points).
    default_discount_bps: z.number().int().min(0).max(9000).default(500),
    // Extra discount on the agent price for VIP and Super agents (basis points). Never takes a bundle below its supplier cost.
    level_vip_bps: z.number().int().min(0).max(3000).default(0),
    level_super_bps: z.number().int().min(0).max(3000).default(0),
    leaderboard_enabled: z.boolean().default(true),
    // Reseller fee that agents may charge, and the platform's share of every such fee (basis points; rest to the agent).
    sub_fee_min_minor: z.number().int().min(0).max(1_000_000).default(1000),
    sub_fee_max_minor: z.number().int().min(0).max(1_000_000).default(8000),
    sub_fee_platform_bps: z.number().int().min(0).max(10_000).default(3000),
    // Free data codes: the main-site Claim button, and how many delivered orders people need first.
    // Unverified (never delivered to) numbers are held for the admin to process or refund instead of being sent automatically.
    hold_unverified_numbers: z.boolean().default(false),
    free_claim_enabled: z.boolean().default(true),
    free_min_orders_customer: z.number().int().min(0).max(1000).default(0),
    // Only numbers with an order in this many days can claim free data (0 = anyone).
    free_window_days: z.number().int().min(0).max(365).default(0),
    free_min_orders_agent: z.number().int().min(0).max(1000).default(0),
  }).refine((v) => v.plan === 'free' || v.fee_minor >= 100, { message: 'Set a fee of at least GHS 1.00 for a paid plan', path: ['fee_minor'] })
    .refine((v) => v.sub_fee_max_minor >= v.sub_fee_min_minor, { message: 'The highest sub agent fee must be at least the lowest', path: ['sub_fee_max_minor'] }),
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
      // A prize the referrer wins the moment someone signs up with their code or link. The admin picks the kind.
      join_bonus: z.object({
        enabled: z.boolean(),
        kind: z.enum(['wallet', 'percent_off', 'free_bundle']),
        amount_minor: z.number().int().min(0).max(100_000),
        discount_bps: z.number().int().min(0).max(10_000),
        network: z.string().max(10),
        data_mb: z.number().int().min(0).max(1_000_000),
        valid_days: z.number().int().min(1).max(365),
        max_per_day: z.number().int().min(1).max(1000),
        // When the prize is given: at sign-up, or only once the friend's first order has been delivered.
        when: z.enum(['join', 'first_order']).default('join'),
        min_order_minor: z.number().int().min(0).max(1_000_000).default(0),
      }).default({ enabled: false, kind: 'wallet', amount_minor: 100, discount_bps: 2000, network: 'MTN', data_mb: 1024, valid_days: 30, max_per_day: 10, when: 'join', min_order_minor: 0 }),
    }),
    invite: z.object({ enabled: z.boolean(), amount_minor: z.number().int().min(1).max(10_000), min_order_minor: z.number().int().min(0).max(1_000_000).default(0) }),
    promos: z.object({ allow_stacking: z.boolean() }),
    claim: z.object({ enabled: z.boolean(), min_delivered_orders: z.number().int().min(1).max(1000), kind: z.enum(['percent', 'fixed']), value: z.number().int().min(1).max(1_000_000), valid_days: z.number().int().min(1).max(365) })
      .refine((v) => v.kind === 'fixed' || v.value <= 10000, { message: 'At most 100%', path: ['value'] }),
    spin: z.object({
      enabled: z.boolean(),
      mode: z.enum(['per_order', 'per_day']),
      min_order_minor: z.number().int().min(0).max(1_000_000),
      max_per_day: z.number().int().min(1).max(50),
      daily_budget_minor: z.number().int().min(0).max(100_000_000),
      // Store orders: charge cash prizes to the store owner's profit on that sale (never below zero; platform pays the rest).
      charge_store: z.boolean().default(false),
      // Customers only: no cash prizes, stores give prizes only from their own spin budget, agents and resellers never win.
      customers_only: z.boolean().default(false),
      // One spin for every N delivered qualifying orders (1 = every order). Agents count their store orders.
      customer_every: z.number().int().min(1, 'At least 1').max(100).default(1),
      agent_every: z.number().int().min(1, 'At least 1').max(500).default(1),
      // Guest credits and codes from spins expire after this many days.
      guest_prize_days: z.number().int().min(1, 'At least 1 day').max(365).default(30),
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
    leaderboard: z.object({ enabled: z.boolean(), metric: z.enum(['gb', 'amount']), reward_note: optStr(160),
      // Spend this week needed to appear on the leaderboard (0 = anyone with a delivered order).
      min_qualify_minor: z.number().int().min(0).max(10_000_000).default(0) }),
    // Membership tiers by delivered spend in the last window_days.
    tiers: z.object({
      window_days: z.number().int().min(7).max(365).default(90),
      silver_minor: z.number().int().min(0).max(100_000_000).default(20000),
      gold_minor: z.number().int().min(0).max(100_000_000).default(100000),
      platinum_minor: z.number().int().min(0).max(100_000_000).default(300000),
    }).refine((t) => t.silver_minor <= t.gold_minor && t.gold_minor <= t.platinum_minor, { message: 'Silver must be below Gold, and Gold below Platinum', path: ['gold_minor'] })
      .default({ window_days: 90, silver_minor: 20000, gold_minor: 100000, platinum_minor: 300000 }),
    // Loyalty points: per_cedi points for every GHS 1 on a delivered order; block_points points are worth block_minor in the wallet.
    points: z.object({ enabled: z.boolean(), per_cedi: z.number().int().min(1).max(100), block_points: z.number().int().min(1, 'At least 1').max(100_000), block_minor: z.number().int().min(1, 'At least GHS 0.01').max(100_000) })
      .refine((p) => (p.per_cedi * p.block_minor) / p.block_points <= 10, { message: 'That gives back more than 10% of what customers spend. Use more points or a smaller amount.', path: ['block_minor'] })
      .default({ enabled: false, per_cedi: 1, block_points: 100, block_minor: 50 }),
    // A wallet reward after every N delivered orders.
    milestone: z.object({ enabled: z.boolean(), every: z.number().int().min(2, 'At least 2 orders').max(10_000), amount_minor: z.number().int().min(0).max(100_000) }).default({ enabled: false, every: 50, amount_minor: 500 }),
    claim_button: z.object({ enabled: z.boolean() }).default({ enabled: true }),
  }),
  routing: z.object({
    default_supplier_id: supplierRef,
    networks: z.object({ MTN: supplierRef, AT: supplierRef, TELECEL: supplierRef }),
    // The second supplier: takes an order over when the first one surely failed, has no money, or does not answer.
    backup: z.object({ MTN: supplierRef, AT: supplierRef, TELECEL: supplierRef }).optional(),
    // One supplier per service (Airtime, Express, AFA registration, Results checkers, Bills). Empty = follow the network rule.
    services: z.object({ AIRTIME: supplierRef, EXPRESS: supplierRef, AFA: supplierRef, CHECKER: supplierRef, BILLS: supplierRef, MASHUP: supplierRef }).default({ AIRTIME: null, EXPRESS: null, AFA: null, CHECKER: null, BILLS: null, MASHUP: null }),
  }),
  brand: z.object({
    primary: hex,
    accent: hex,
    short_name: z.string().trim().min(2).max(24),
    logo_asset_id: z.number().int().positive().nullable(),
  }).superRefine((v, c) => {
    if (contrastRatio(v.primary, '#FFFFFF') < BRAND_MIN_CONTRAST) c.addIssue({ code: 'custom', path: ['primary'], message: `White text on this colour is hard to read (contrast ${contrastRatio(v.primary, '#FFFFFF').toFixed(1)}:1, needs ${BRAND_MIN_CONTRAST}:1). Pick a darker colour.` });
    if (contrastRatio(v.accent, BRAND_TEXT_ON_ACCENT) < BRAND_MIN_CONTRAST) c.addIssue({ code: 'custom', path: ['accent'], message: `Dark text on this colour is hard to read (contrast ${contrastRatio(v.accent, BRAND_TEXT_ON_ACCENT).toFixed(1)}:1, needs ${BRAND_MIN_CONTRAST}:1). Pick a lighter colour.` });
  }),
  homepage: z.object({
    kicker: z.string().trim().max(60),
    headline: z.string().trim().min(3).max(80),
    lead: z.string().trim().max(240),
    banner: z.object({
      enabled: z.boolean(),
      title: z.string().trim().max(70),
      text: z.string().trim().max(200),
      cta_label: z.string().trim().max(30),
      cta_url: z.string().trim().max(200).refine((v) => !v || /^\/[\w\-/?=&.%#]*$/.test(v) || /^https:\/\/[^\s]+$/.test(v), 'Use a page on this site like /data-bundles, or an https:// link'),
      image_asset_id: z.number().int().positive().nullable(),
    }).refine((b) => !b.enabled || b.title.length >= 3, { message: 'Give the banner a title', path: ['title'] }),
    // A welcome strip the owner words and colours freely (shown at the top of public pages).
    welcome: z.object({
      enabled: z.boolean(),
      text: z.string().trim().max(120),
      bg: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      font: z.enum(['normal', 'bold', 'serif', 'script', 'round']),
    }).optional(),
    // Pictures / flyers the owner adds or removes. Shown as a slider on the home page and dashboards.
    flyers: z.array(z.object({
      image_asset_id: z.number().int().positive(),
      link: z.string().trim().max(200).refine((v) => !v || /^\/[\w\-/?=&.%#]*$/.test(v) || /^https:\/\/[^\s]+$/.test(v), 'Use a page on this site like /data-bundles, or an https:// link'),
    })).max(12).optional(),
    // Photos of the owner's choice for the welcome picture. When any are added they replace the stock photos.
    hero_photos_off: z.boolean().optional(),
    hero_photos: z.array(z.object({ image_asset_id: z.number().int().positive() })).max(12).optional(),
  }),
  pages: z.object({ about: pageText, terms: pageText, privacy: pageText, refund_policy: pageText, faq: pageText }),
  messaging: z.object({
    sms_provider: z.enum(['arkesel', 'mnotify', 'sailup']),
    sender_id: z.string().trim().regex(/^[A-Za-z0-9 ]{3,11}$/, 'Sender ID: 3 to 11 letters or numbers'),
    sms_unit_cost_minor: z.number().int().min(0).max(1000),
  }),
  security: z.object({ require_staff_2fa: z.boolean() }),
  bonus: z.object({ enabled: z.boolean(), low_minor: z.number().int().min(0).max(100_000_000) }),
  pay_later: z.object({ enabled: z.boolean(), days: z.number().int().min(1).max(60), checked_rules: z.boolean() }),
  live_page: z.object({ enabled: z.boolean() }),
  margin: z.object({ enabled: z.boolean(), min_minor: z.number().int().min(0).max(100_000), min_bps: z.number().int().min(0, 'Use 0 or more').max(5000, 'Use at most 50%'), fee_bps: z.number().int().min(0).max(1000, 'Use at most 10%'),
    stop_sales: z.boolean(), auto_raise: z.boolean(), auto_max_minor: z.number().int().min(10, 'Use at least 0.10').max(10_000, 'Use at most 100') }),
  guard: z.object({ lockdown: z.boolean(), lockdown_at: z.string().nullable(), pay_momo: z.boolean(), pay_card: z.boolean(), pay_wallet: z.boolean(), confirm_number: z.boolean(),
    low_balance_minor: z.number().int().min(0).max(100_000_000), price_alerts: z.boolean(), auto_refund_failed: z.boolean(), auto_refund_after_minutes: z.number().int().min(15).max(2880) }),
  // Moving words strip (home page, dashboard, stores).
  marquee: z.object({
    enabled: z.boolean(),
    live_facts: z.boolean(),
    items: z.array(z.string().trim().min(2, 'Each line needs at least 2 characters').max(60, 'Keep each line to 60 characters or fewer'))
      .min(1, 'Add at least one line').max(10, 'Use at most 10 lines'),
  }),
  services: z.object({
    checker_enabled: z.boolean().default(true),
    afa_enabled: z.boolean().default(true),
    checker_markup_minor: z.number().int().min(0).max(100_000).default(200),
    afa_markup_minor: z.number().int().min(0).max(100_000).default(300),
    bills_enabled: z.boolean().default(true),
    bills_fee_minor: z.number().int().min(0).max(100_000).default(100),
    mashup_enabled: z.boolean().default(true),
    mashup_markup_minor: z.number().int().min(0).max(100_000).default(100),
  }),
  eta: z.object({
    enabled: z.boolean(),
    use_recent: z.boolean(),
    // 'live' shows the tracker of the latest real delivery; 'fixed' shows only the minutes typed here. Never both.
    mode: z.enum(['live', 'fixed']).default('live'),
    // Colour of the delivery card and tracker: 'auto' follows the real speed, '1' to '6' pins one colour.
    look: z.enum(['auto', '1', '2', '3', '4', '5', '6']).default('auto'),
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

export const DEFAULT_FOUNDERS = [{ name: 'Richard Tetteh', title: 'Founder & CEO' }];
export const channelOf = (b: any): string | null => (b?.whatsapp_channel === undefined ? DEFAULT_WA_CHANNEL : b.whatsapp_channel || null);
export const foundersOf = (b: any): Array<{ name: string; title: string }> => (Array.isArray(b?.founders) && b.founders.length ? b.founders : DEFAULT_FOUNDERS);
