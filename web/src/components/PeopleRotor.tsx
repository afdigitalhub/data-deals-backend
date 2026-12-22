import { useEffect, useState } from 'react';

// Real photographs from Unsplash (hotlinked as their terms ask). They change every 4 seconds.
// A picture that cannot load is skipped.
export const PEOPLE = {
  woman1: { id: 'photo-1768244016569-1b4553623961', alt: 'A woman laughing at her phone' },
  man: { id: 'photo-1642165835095-528b68f00663', alt: 'A man smiling at his phone' },
  woman2: { id: 'photo-1768244016593-8ca75b15bc92', alt: 'A woman smiling, phone in hand' },
  family: { id: 'photo-1767163339439-029738a955b8', alt: 'A family by the Christmas tree' },
};
export const XMAS = [
  { id: 'photo-1640351677410-1e1ca1ba33a4', alt: 'A woman in a Santa hat, smiling' },
  { id: 'photo-1797330075274-9f1d88b89156', alt: 'Two people in Santa hats opening a gift' },
  { id: 'photo-1797330075293-16bc0fbb9367', alt: 'A family in matching pyjamas by the Christmas tree' },
];
export const OFFICE = {
  suit: { id: 'photo-1688120248420-3219fdb979b1', alt: 'A man sitting in an office chair' },
  laptop: { id: 'photo-1630659508738-74252299fa4d', alt: 'A man working on a laptop in an office' },
};
export type Person = { id: string; alt: string };

export function PeopleRotor({ people, w, h, priority, fallback }: { people: Person[]; w: number; h: number; priority?: boolean; fallback?: string }) {
  const [i, setI] = useState(0);
  const [bad, setBad] = useState<string[]>([]);
  useEffect(() => {
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') setI((n) => n + 1); }, 4000);
    return () => clearInterval(t);
  }, []);
  const ok = people.filter((p) => !bad.includes(p.id));
  const cur = ok.length ? ok[i % ok.length].id : '';
  if (!ok.length) return fallback ? <img src={fallback} alt="" width={w} height={h} /> : <div className="hero-rotor" />;
  return (
    <div className="hero-rotor">
      {people.map((p, k) => (
        <img key={p.id} className={p.id === cur ? 'on' : ''} src={`https://images.unsplash.com/${p.id}?fit=crop&crop=faces%2Ctop&fm=jpg&q=70&w=${w}&h=${h}`} alt={p.id === cur ? p.alt : ''} aria-hidden={p.id !== cur} width={w} height={h} decoding="async" loading={priority && k === 0 ? 'eager' : 'lazy'} onError={() => setBad((x) => (x.includes(p.id) ? x : [...x, p.id]))} />
      ))}
    </div>
  );
}
