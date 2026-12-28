import { config } from '../config.js';
import { q } from '../db/pool.js';

/**
 * The morning post for the RICHIE’S DATA CENTER WhatsApp channel, written from live prices. WhatsApp does not let a website post
 * to a channel by itself, so this text is prepared every morning and the owner posts it with one tap.
 * Only real numbers go in: prices come from products on sale right now.
 */
const NET = [['MTN', 'MTN'], ['TELECEL', 'Telecel'], ['AT', 'AirtelTigo']] as const;
const ghs = (minor: number) => `GHS ${(minor / 100).toFixed(2).replace(/\.00$/, '')}`;
const gb = (mb: number) => (mb % 1024 === 0 ? `${mb / 1024}GB` : `${mb}MB`);
const DAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface Row { network_code: string; data_mb: number; total: number }

async function prices(sizesGb: number[]): Promise<Map<string, Row[]>> {
  const rows = await q<Row>(`SELECT network_code, data_mb, (price_minor + fee_minor)::int AS total FROM products
      WHERE kind = 'data' AND status = 'live' AND NOT sold_out AND data_mb = ANY($1::int[]) ORDER BY network_code, data_mb`, [sizesGb.map((g) => g * 1024)]);
  const m = new Map<string, Row[]>();
  for (const r of rows) m.set(r.network_code, [...(m.get(r.network_code) || []), r]);
  return m;
}

function priceBlock(m: Map<string, Row[]>) {
  const lines: string[] = [];
  for (const [code, name] of NET) {
    const rs = m.get(code);
    if (rs?.length) lines.push(`*${name}*\n${rs.map((r) => `${gb(r.data_mb)} ${ghs(r.total)}`).join('  |  ')}`);
  }
  return lines.join('\n\n');
}

export async function buildChannelPost(now = new Date()): Promise<string> {
  const dow = now.getUTCDay(); // Ghana is on UTC all year
  const day = DAY[dow];
  const site = config.publicBaseUrl.replace(/\/$/, '');
  const head = `*RICHIE’S DATA CENTER*  |  ${day}`;
  const foot = `Pay with MoMo or card. Track every order live.\n${site}`;
  const p = await prices([1, 2, 5, 10]);
  const block = priceBlock(p);
  switch (dow) {
    case 1:
      return `${head}\n\nGood morning. A new week, and today's prices are below.\n\n${block}\n\n${foot}`;
    case 2:
      return `${head}\n\nTip of the day: check a number before you pay. Our free number check tells you if it is verified, so there are no surprises after payment.\n\n${site}/number-check\n\nToday's prices:\n\n${block}\n\n${foot}`;
    case 3:
      return `${head}\n\nWant your own data business? Open an RICHIE’S DATA CENTER store, set your own prices and withdraw your profit to Mobile Money.\n\n${site}/agent\n\nToday's prices:\n\n${block}`;
    case 4:
      return `${head}\n\nShare RICHIE’S DATA CENTER with a friend. Refer a friend, earn rewards when they buy, and get paid into your wallet.\n\n${site}/register\n\nToday's prices:\n\n${block}`;
    case 5:
      return `${head}\n\nGood morning. Stock up before the weekend.\n\n${block}\n\nBuying for many numbers? Use bulk orders: ${site}/bulk\n\n${foot}`;
    case 6:
      return `${head}\n\nWeekend rates. Clear prices, live order tracking, a real person on support.\n\n${block}\n\n${foot}`;
    default:
      return `${head}\n\nGood morning, and thank you for choosing RICHIE’S DATA CENTER. This week's starting prices:\n\n${block}\n\n${foot}`;
  }
}
