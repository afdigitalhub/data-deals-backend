// Admin-written page text. Rendered as React elements only, never as HTML.
/** Safe rich text for admin-written pages: ## headings, - lists, **bold**, blank-line paragraphs. No HTML is ever rendered. */
export function RichText({ text }: { text: string }) {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : <span key={i}>{p}</span>));
  return (
    <>{blocks.map((b, i) => {
      const lines = b.split('\n');
      if (lines.every((l) => /^\s*[-*] /.test(l))) return <ul key={i}>{lines.map((l, j) => <li key={j}>{inline(l.replace(/^\s*[-*] /, ''))}</li>)}</ul>;
      return lines.map((l, j) => /^###? /.test(l) ? <h2 key={`${i}-${j}`}>{l.replace(/^###? /, '')}</h2> : l.trim() ? <p key={`${i}-${j}`}>{inline(l)}</p> : null);
    })}</>
  );
}

