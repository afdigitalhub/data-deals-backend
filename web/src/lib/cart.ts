// The cart lives on this phone: a bundle and a number per line. Prices are never kept here; the server gives them.
import { useEffect, useState } from 'react';
import { randomKey } from './format';
export interface CartLine { id: string; productId: number; network: string; dataMb: number | null; phone: string }
export const CART_MAX = 20;
const KEY = 'rdc_cart'; const subs = new Set<() => void>(); let mem: CartLine[] | null = null;
const ok = (x: any): x is CartLine => !!x && typeof x.id === 'string' && Number.isInteger(x.productId) && typeof x.phone === 'string' && typeof x.network === 'string';
export function readCart(): CartLine[] {
  if (mem) return mem;
  try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); mem = Array.isArray(v) ? v.filter(ok).slice(0, CART_MAX) : []; } catch { mem = []; }
  return mem!;
}
function write(l: CartLine[]) { mem = l.slice(0, CART_MAX); try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch { /* the cart then lasts until the page is closed */ } subs.forEach((f) => f()); }
export const addToCart = (l: Omit<CartLine, 'id'>) => { const c = readCart(); if (c.length >= CART_MAX) return false; write([...c, { ...l, id: randomKey() }]); return true; };
export const changeLine = (id: string, p: Partial<CartLine>) => write(readCart().map((l) => (l.id === id ? { ...l, ...p } : l)));
export const removeLine = (id: string) => write(readCart().filter((l) => l.id !== id));
export const putBack = (l: CartLine, at: number) => { const c = [...readCart()]; c.splice(at, 0, l); write(c); };
export const clearCart = () => write([]);
export function useCart(): CartLine[] {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1); subs.add(f);
    const other = (e: StorageEvent) => { if (e.key === KEY) { mem = null; f(); } }; window.addEventListener('storage', other);
    return () => { subs.delete(f); window.removeEventListener('storage', other); };
  }, []);
  return readCart();
}
