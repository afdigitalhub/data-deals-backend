// Real photographs (Unsplash, hotlinked as their terms ask). A pool of people; every day a different set of five
// is shown (the order is fixed by the date, so everyone sees the same five on the same day, and each set is new).
// If one cannot load it is skipped; if none can load the old picture shows instead.
const PEOPLE_POOL = [
  { id: 'photo-1768244016569-1b4553623961', alt: 'A woman laughing at her phone' },
  { id: 'photo-1642165835095-528b68f00663', alt: 'A man smiling at his phone' },
  { id: 'photo-1768244016593-8ca75b15bc92', alt: 'A woman smiling, phone in hand' },
  { id: 'photo-1689857538296-b6e1a392a91d', alt: 'A man online on his laptop' },
  { id: 'photo-1765648684671-db09402b2d48', alt: 'A woman smiling at her laptop' },
  { id: 'photo-1751065218619-2fbeeed838ed', alt: 'A woman smiling at the camera' },
  { id: 'photo-1751065218524-2f27c1bc7027', alt: 'A smiling woman giving a thumbs-up' },
  { id: 'photo-1751065218523-3c1780fef7d7', alt: 'A smiling woman with braids' },
  { id: 'photo-1632612721495-b201b62b786c', alt: 'A smiling woman with braids' },
  { id: 'photo-1620829813616-bf91af9a21e6', alt: 'A woman in a denim jacket' },
  { id: 'photo-1742006157503-863749f668a1', alt: 'A woman posing for a photo' },
  { id: 'photo-1742006157463-565fcbd8311f', alt: 'A woman posing for the camera' },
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
];
function seeded(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
/** Five different people for today. The pool is shuffled once per cycle and handed out five at a time. */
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
