// One tap to close Spin & win, promo codes or free data for everybody: customers, agents and sub agents. Turning it on again brings back
// exactly what was set before. A prize or a code a person already won is theirs, so it can still be used while an offer is closed.
import { HttpError, type Ctx } from '../http/core.js';
import { audit } from './audit.js';
import { getSetting, putSetting } from './settings.js';

export type Offer = 'spin' | 'promo' | 'free';
export type Offers = Record<Offer, boolean>;
const TEXT: Record<Offer, string> = { spin: 'Spin & win is closed for now. Please check back later.', promo: 'Promo codes are closed for now. Please check back later.', free: 'Free data is closed for now. Please check back later. Your code was not used.' };
export async function offers(): Promise<Offers> { const s = await getSetting('offers'); return { spin: s?.spin !== false, promo: s?.promo !== false, free: s?.free !== false }; }
export const offerClosed = async (k: Offer) => !(await offers())[k];
export async function assertOffer(k: Offer) { if (await offerClosed(k)) throw new HttpError(403, TEXT[k], 'offer_closed', k === 'promo' ? { promo_code: TEXT.promo } : undefined); }
export async function saveOffers(ctx: Ctx, b: Offers) { const before = await offers(); await putSetting('offers', b as any, ctx.user!.id); await audit(ctx, 'offers.switch', 'setting', 'offers', before, b); return b; }
