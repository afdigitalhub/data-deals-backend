// Real photographs (Unsplash, hotlinked as their terms ask). A pool of people; every day a different set of five
// is shown (the order is fixed by the date, so everyone sees the same five on the same day, and each set is new).
// If one cannot load it is skipped; if none can load the old picture shows instead.
const PEOPLE_POOL = [
  { id: 'photo-1642165835095-528b68f00663', alt: 'A man smiling at his phone' },
  { id: 'photo-1689857538296-b6e1a392a91d', alt: 'A man online on his laptop' },
  { id: 'photo-1622556498246-755f44ca76f3', alt: 'A man holding his smartphone' },
  { id: 'photo-1614249702451-df0ca26a4d93', alt: 'A man holding his smartphone' },
  { id: 'photo-1548002265-fb19782d00e7', alt: 'A smiling man using his phone' },
  { id: 'photo-1790575547154-6cb9fb78de09', alt: 'A smiling man looking at his smartphone' },
  { id: 'photo-1670930775415-8c4c5bd0add1', alt: 'A man smiling, phone in hand' },
  { id: 'photo-1726690323438-addd828bbccb', alt: 'A man using his phone at a desk' },
  { id: 'photo-1726690394405-1a65bf4ba50a', alt: 'A man looking at his phone' },
  { id: 'photo-1726690359537-eee80ac30c41', alt: 'A man in a white shirt holding a phone' },
  { id: 'photo-1733246548418-3465c565bc9d', alt: 'A man looking at his phone' },
  { id: 'photo-1688386007312-94920c722ef5', alt: 'A man on a couch with his phone' },
  { id: 'photo-1676151216180-730ba55119f5', alt: 'A man pointing at his phone' },
  { id: 'photo-1600377257249-722d396fa7c2', alt: 'A young man in a cap' },
  { id: 'photo-1771327385095-acd5907e3f9e', alt: 'A man looking at his phone outdoors' },
  { id: 'photo-1758519291531-e96279895745', alt: 'A businessman laughing at his phone' },
  { id: 'photo-1649532345697-12f864b9062b', alt: 'A man in an orange suit with his phone' },
  { id: 'photo-1645736593731-4eef033ac37a', alt: 'A well-dressed man in a dark suit' },
  { id: 'photo-1645736593932-2c877741fd6c', alt: 'A man in a suit and tie' },
  { id: 'photo-1758525588535-cdc30ca71692', alt: 'A businessman talking on his phone' },
  { id: 'photo-1635856556040-81ebb25ad169', alt: 'A man smiling with his smartphone' },
];
function seeded(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
/** Five different people for today. The pool is shuffled once per cycle and handed out five at a time. */
/** Photos the owner chose in Admin. Empty list: keep the stock photos. */
export const ownPhotos = (urls?: string[] | null) => (urls ?? []).map((u, i) => ({ id: `own-${i}-${u}`, alt: 'Welcome photo', src: u }));
export function todaysPeople(now = new Date()) {
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
  const perCycle = Math.floor(PEOPLE_POOL.length / 5);
  const cycle = Math.floor(day / perCycle);
  const rnd = seeded(cycle * 7919 + 13);
  const order = PEOPLE_POOL.slice();
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
  const at = (day % perCycle) * 5;
  return order.slice(at, at + 5);
}
