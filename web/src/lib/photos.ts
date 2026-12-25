// Real photographs from Unsplash (free licence, hotlinked and credited as their terms ask). A new set is shown every
// day: the order is fixed by the date, so everyone sees the same pictures on the same day, and tomorrow is different.
// A picture that cannot load is skipped.
export type Photo = { id: string; alt: string; by: string; handle: string };
const POOL: Photo[] = [
  { id: 'photo-1660675133902-acd1b057f75d', alt: 'People in traditional dress in Ghana', by: 'Emmanuel Yeboah Okine', handle: 'emmanuelyebo' },
  { id: 'photo-1660675134062-7d3bbb340608', alt: 'People playing drums in Ghana', by: 'Emmanuel Yeboah Okine', handle: 'emmanuelyebo' },
  { id: 'photo-1660675134044-6f1990caba94', alt: 'People dancing in Ghana', by: 'Emmanuel Yeboah Okine', handle: 'emmanuelyebo' },
  { id: 'photo-1660675133223-c293889b9fb8', alt: 'A person in traditional dress dancing', by: 'Emmanuel Yeboah Okine', handle: 'emmanuelyebo' },
  { id: 'photo-1634074967416-dd24d702c93c', alt: 'A woman in a colourful costume and jewellery', by: 'Emmanuel Offei', handle: 'emmanueloffei' },
  { id: 'photo-1724428533592-df1c672429ea', alt: 'People walking down a street in Ghana', by: 'Langford Kwabena', handle: 'langfordkwabena' },
  { id: 'photo-1663919402880-1b80b17a0270', alt: 'People standing outside in Ghana', by: 'Charles William Adofo', handle: 'charlesadofo' },
  { id: 'photo-1725462749515-76759ad997a9', alt: 'A scarf in the colours of Ghana', by: 'Nene Odonkor', handle: 'neneodonkor' },
  { id: 'photo-1742108726056-172bfb232deb', alt: 'A person holding up the flag of Ghana', by: 'WyteShot', handle: 'wyteshot' },
];
/** People with their phones, for the top of the home page: a different person every day, the next one if a picture cannot load. */
const FACES = ['photo-1573496799515-eebbb63814f2', 'photo-1605896163420-830698e44fb1', 'photo-1677935708583-d044791164cf', 'photo-1522529599102-193c0d76b5b6', 'photo-1530785602389-07594beb8b73', 'photo-1540302819037-abacaf0f1e1e', 'photo-1611432579402-7037e3e2c1e4', 'photo-1587443108373-a29328846c0e'];
export function todaysFaces(now = new Date()): string[] {
  const at = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000) % FACES.length;
  return [...FACES.slice(at), ...FACES.slice(0, at)];
}
function seeded(seed: number) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
/** Four pictures for today. The pool is shuffled once per cycle and handed out four at a time, so each day is new. */
export function todaysPhotos(now = new Date(), n = 4): Photo[] {
  const day = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
  const perCycle = Math.floor(POOL.length / n);
  const cycle = Math.floor(day / perCycle);
  const rnd = seeded(cycle * 7919 + 13);
  const order = POOL.slice();
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j]!, order[i]!]; }
  const at = (day % perCycle) * n;
  return order.slice(at, at + n);
}
export const photoUrl = (id: string, w: number, h: number) => `https://images.unsplash.com/${id}?auto=format&fit=crop&crop=faces%2Centropy&fm=jpg&q=75&w=${w}&h=${h}`;
