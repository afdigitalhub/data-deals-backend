// The robot on the home page. He looks at the visitor's finger or mouse and answers questions about prices, work and how to start.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, Send, Volume2, VolumeX } from 'lucide-react';
import { GUIDE_ASKS, guide, type GuideAnswer } from '../../../shared/guide';
import { IcWhatsApp } from '../components/ui';
import { waLink } from '../components/layout';
import { Robot, type Mood } from '../tempo/robot';
import { hush, speak } from '../tempo/voice';

const SHOW: Record<string, string> = { services: 'See the price list', projects: 'See his work', contact: 'Go to contact', about: 'About Adonle' };
export function MeetTempo({ intl }: { intl: string }) {
  const box = useRef<HTMLElement>(null); const pulse = useRef(0); const [near, setNear] = useState(false); const [wave, setWave] = useState(0); const [mood, setMood] = useState<Mood>('rest');
  const [a, setA] = useState<GuideAnswer>({ say: 'Hello, I am TEMPO. What do you want to build?' }); const [q, setQ] = useState(''); const [loud, setLoud] = useState(true); const turn = useRef(0);
  useEffect(() => {
    const el = box.current!; const soon = new IntersectionObserver((e) => { if (e[0]!.isIntersecting) { setNear(true); soon.disconnect(); } }, { rootMargin: '500px 0px' }); soon.observe(el);
    const here = new IntersectionObserver((e) => { if (e[0]!.isIntersecting) setWave((x) => x + 1); else { turn.current++; hush(); setMood('rest'); } }, { threshold: 0.15 }); here.observe(el);
    return () => { soon.disconnect(); here.disconnect(); turn.current++; hush(); };
  }, []);
  const ask = (text: string) => {
    const t = text.trim(); if (!t) return; setQ(''); const mine = ++turn.current; hush(); setMood('think');
    setTimeout(() => { if (mine !== turn.current) return; const r = guide(t); setA(r); setMood('speak'); const rest = () => { if (mine === turn.current) setMood('rest'); }; if (loud) speak(r.say, rest, (_p, i) => `/api/guide-voice?q=${encodeURIComponent(t.slice(0, 300))}&i=${i}`); else setTimeout(rest, Math.min(5200, 900 + r.say.length * 32)); }, 150);
  };
  const send = (e: FormEvent) => { e.preventDefault(); ask(q); };
  return (
    <section className="pf-sec pf-meet" id="tempo" aria-labelledby="tempo-t" ref={box}>
      <div className="pf-wrap pf-meet-in">
        <div className="pf-bot">{near && <Robot mood={mood} pulse={pulse} wave={wave} />}</div>
        <div className="pf-meet-copy">
          <h2 id="tempo-t">Meet <span className="blue">TEMPO</span></h2>
          <p className="pf-meet-sub">My own robot. He follows your finger or your mouse. Ask him anything about my work.</p>
          <div className="pf-said"><p aria-live="polite">{a.say}</p><button type="button" aria-label={loud ? 'Turn his voice off' : 'Turn his voice on'} onClick={() => { if (loud) { turn.current++; hush(); setMood('rest'); } setLoud(!loud); }}>{loud ? <Volume2 size={19} /> : <VolumeX size={19} />}</button></div>
          {(a.chat || a.show) && <div className="pf-meet-do">{a.chat && <a className="pf-btn" href={waLink(intl, a.chat)} target="_blank" rel="noopener"><IcWhatsApp width={17} height={17} />Message Adonle</a>}{a.show && <a className="pf-btn pf-glass" href={`#${a.show}`}>{SHOW[a.show]}<ArrowRight size={16} /></a>}</div>}
          <div className="pf-asks">{GUIDE_ASKS.map((x) => <button key={x} type="button" onClick={() => ask(x)}>{x}</button>)}</div>
          <form className="pf-askbox" onSubmit={send}><input id="ask-tempo" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Ask TEMPO a question" aria-label="Ask TEMPO a question" maxLength={300} autoComplete="off" enterKeyHint="send" /><button type="submit" aria-label="Ask" disabled={!q.trim()}><Send size={18} /></button></form>
        </div>
      </div>
    </section>
  );
}
