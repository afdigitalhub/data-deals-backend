import { one, q } from './db/pool.js';

export interface Policy { title: string; body: string }
export type Policies = Record<string, Policy>;
export const POLICY_ORDER = ['delivery', 'returns', 'privacy', 'terms'];

/**
 * The shop's first policies. Headings start with "## " and list lines with "- ".
 * The owner edits these in the admin; what is saved there is what customers see.
 */
export const DEFAULT_POLICIES: Policies = {
  delivery: { title: "Delivery", body: `## How it is delivered
Everything is delivered online, anywhere in Ghana. There is no delivery fee. Your website, app or design is sent to you as a link or file, and we go through it with you on WhatsApp.

## When it is ready
We agree the timeline with you on WhatsApp when we confirm your order. Work starts once payment is confirmed.

## Follow your order
Every order has a number that starts with 3D-. Use it on the Track order page to see whether your order is confirmed, being prepared or delivered.

## When you receive it
Check everything when it is delivered. If anything is wrong, tell us on WhatsApp and we fix it.` },
  returns: { title: "Fixes and support", body: `## After launch
The first month after launch is free. If something is wrong or needs a small change, message us on WhatsApp and we fix it.

## Monthly care
After the first month, Monthly care is optional. It covers updates, fixes and support.

## How to start
Message us on WhatsApp with your order number and a short note or screenshot of what needs fixing. We reply with the next step.` },
  privacy: { title: "Privacy", body: `## What we collect
When you send an order we keep your name, phone number, location, any note you add, and the services you ordered. We also record the internet address the order came from, to stop abuse of the site.

## Why we keep it
We use it only to confirm your order with you, deliver it, and sort out any problem afterwards.

## Who sees it
Only our staff. We do not sell or share your details with anyone else.

## What stays on your phone
Your order list, saved items and details are stored in your own browser so the site remembers them. They are not an account. Clearing your browser data removes them.

## Payments
The site does not take payments and never asks for your mobile money PIN or card details.

## Your choices
Message us on WhatsApp to see the details we hold about your orders, correct them, or ask us to delete them.` },
  terms: { title: "Ordering and payment", body: `## How ordering works
Add services to your order and send it on WhatsApp. An order is confirmed only when we reply to confirm the services, the price and the timeline.

## Prices
Prices are in Ghana cedis. Where a service shows "Ask for price", we send you the price on WhatsApp before you pay anything.

## Payment
You pay after we confirm your order. We give you the payment details in the WhatsApp chat. Only pay to details sent from 059 765 2414, and never share your mobile money PIN with anyone.

## Questions
Message or call us on 059 765 2414. Our address is Ghana Post GPS WJ-2709-2763.` },
};

let cache: { at: number; data: Policies } | null = null;
export async function getPolicies(): Promise<Policies> {
  if (cache && Date.now() - cache.at < 15_000) return cache.data;
  const row = await one<{ value: Policies }>(`SELECT value FROM settings WHERE key = 'policies'`);
  cache = { at: Date.now(), data: row?.value || {} };
  return cache.data;
}
export async function savePolicies(p: Policies): Promise<void> {
  await q(`INSERT INTO settings (key, value, updated_at) VALUES ('policies', $1, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(p)]);
  cache = null;
}
