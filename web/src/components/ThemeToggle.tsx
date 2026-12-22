import { useEffect, useState } from 'react';
import { IcMoon, IcSun } from './icons';

const KEY = 'aig-theme';
const systemDark = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches;
const current = (): 'light' | 'dark' => {
  const a = document.documentElement.getAttribute('data-theme');
  return a === 'dark' || a === 'light' ? a : systemDark() ? 'dark' : 'light';
};

/** Light / dark switch. The choice is remembered on this device; until a choice is made the phone's own setting is followed. */
export function ThemeToggle({ className = '' }: { className?: string }) {
  const [mode, setMode] = useState<'light' | 'dark'>('light');
  useEffect(() => setMode(current()), []);
  const flip = () => {
    const next = current() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem(KEY, next); } catch { /* private mode: the choice just lasts for this visit */ }
    setMode(next);
  };
  const dark = mode === 'dark';
  return (
    <button type="button" role="switch" aria-checked={dark} className={`icon-btn theme-toggle theme-switch ${dark ? 'is-dark' : ''} ${className}`} onClick={flip} aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} title={dark ? 'Light mode' : 'Dark mode'}>
      <span className="ts-ic ts-sun" aria-hidden="true"><IcSun /></span>
      <span className="ts-ic ts-moon" aria-hidden="true"><IcMoon /></span>
      <span className="ts-knob" aria-hidden="true">{dark ? <IcMoon /> : <IcSun />}</span>
    </button>
  );
}
