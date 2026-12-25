// Real photographs (Unsplash, hotlinked as their terms ask). A pool of people; every day a different set of five
// is shown (the order is fixed by the date, so everyone sees the same five on the same day, and each set is new).
// If one cannot load it is skipped; if none can load the old picture shows instead.
const PEOPLE_POOL = [
  { id: 'photo-1573497019418-b400bb3ab074', alt: 'A smiling woman at work' },
  { id: 'photo-1645395375692-502558949baa', alt: 'A man in a purple shirt' },
  { id: 'photo-1677935711525-1059c0cb9b44', alt: 'A woman pointing at her phone' },
  { id: 'photo-1739566583814-fcead808e96f', alt: 'A man in a white shirt smiling' },
  { id: 'photo-1563132337-f159f484226c', alt: 'A woman in an orange blazer' },
  { id: 'photo-1634313946050-3fefb86a710b', alt: 'A man with a laptop and a phone' },
  { id: 'photo-1606416132922-22ab37c1231e', alt: 'A woman in a yellow jacket and hijab' },
  { id: 'photo-1627502114754-1936ac46db65', alt: 'A man in an orange shirt with his phone' },
  { id: 'photo-1761370980969-a803951cf104', alt: 'A young woman looking at her phone' },
  { id: 'photo-1584713945776-55f3daca7a5b', alt: 'A man in a white dress shirt' },
  { id: 'photo-1573497161161-c3e73707e25c', alt: 'A smiling woman in a chair' },
  { id: 'photo-1746189907392-c0f3a373d901', alt: 'A man with his phone outdoors' },
  { id: 'photo-1677935708008-d2924bc16b4a', alt: 'A woman holding up her phone' },
  { id: 'photo-1688989667243-221eee13cbdb', alt: 'A man on a bench with his phone' },
  { id: 'photo-1666867540898-aaa1993ffabc', alt: 'A woman in a blue shirt' },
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
