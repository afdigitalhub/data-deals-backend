// Makes the manual light/dark switch work with the same dark rules the phone's own dark setting uses.
// For every `@media (prefers-color-scheme: dark) { ... }` block we (1) guard its rules so a person who chose
// "Light" stays light, and (2) add a copy under :root[data-theme="dark"] so a person who chose "Dark" gets it.
const GUARD = ':root:not([data-theme="light"])';
const DARK = ':root[data-theme="dark"]';

function splitTop(str, sep) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of str) {
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth--;
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur); return out;
}
function blocks(css) { // split into top-level chunks: {head, body|null}
  const res = []; let i = 0;
  while (i < css.length) {
    let j = i; let depth = 0; let inStr = null;
    // read prelude up to '{' or ';'
    while (j < css.length && css[j] !== '{' && css[j] !== ';') {
      if (css.startsWith('/*', j)) { const e = css.indexOf('*/', j); j = e < 0 ? css.length : e + 2; continue; }
      j++;
    }
    if (j >= css.length) { res.push({ head: css.slice(i), body: null }); break; }
    if (css[j] === ';') { res.push({ head: css.slice(i, j + 1), body: null }); i = j + 1; continue; }
    const head = css.slice(i, j); let k = j + 1; depth = 1;
    while (k < css.length && depth) {
      const c = css[k];
      if (c === '"' || c === "'") { inStr = c; k++; while (k < css.length && css[k] !== inStr) { if (css[k] === '\\') k++; k++; } }
      else if (css.startsWith('/*', k)) { const e = css.indexOf('*/', k); k = e < 0 ? css.length : e + 1; }
      else if (c === '{') depth++; else if (c === '}') depth--;
      k++;
    }
    res.push({ head, body: css.slice(j + 1, k - 1) }); i = k;
  }
  return res;
}
function rewriteSel(sel, mode) {
  let s = sel.trim(); if (!s) return s;
  const hadGuard = s.startsWith(GUARD);
  if (hadGuard) s = s.slice(GUARD.length).trim();
  const isRoot = hadGuard ? s === '' : s === ':root';
  if (mode === 'dark') return isRoot ? DARK : `${DARK} ${s}`;
  if (hadGuard) return isRoot ? GUARD : `${GUARD} ${s}`;
  if (s === ':root') return GUARD;
  if (s.startsWith(':root')) return s; // :root[...] etc: leave
  return `:where(${GUARD}) ${s}`;
}
function rewriteBody(body, mode) {
  return blocks(body).map(({ head, body: b }) => {
    if (b === null) return head;
    const com = (head.match(/\/\*[\s\S]*?\*\//g) || []).join('\n'); const lead = (com ? com + '\n' : '') + head.match(/^\s*/)[0]; const h = head.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (h.startsWith('@')) return `${lead}${h}{${rewriteBody(b, mode)}}`;
    if (/^(from|to|[\d.]+%)/.test(h)) return `${lead}${h}{${b}}`;
    return `${lead}${splitTop(h, ',').map((x) => rewriteSel(x, mode)).join(',')}{${b}}`;
  }).join('');
}
export function themeCss(css) {
  return blocks(css).map(({ head, body }) => {
    if (body === null) return head;
    const com = (head.match(/\/\*[\s\S]*?\*\//g) || []).join('\n'); const h = head.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (/^@media\s*\(prefers-color-scheme:\s*dark\)$/.test(h)) {
      const guarded = rewriteBody(body, 'guard'); const mirrored = rewriteBody(body, 'dark');
      return `${com}\n${h}{${guarded}}\n${mirrored}\n`;
    }
    return `${head}{${body}}`;
  }).join('');
}
