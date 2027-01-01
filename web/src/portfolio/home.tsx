import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { ArrowRight, ArrowUpRight, BriefcaseBusiness, Check, Code2, Gauge, Globe, Handshake, HeartHandshake, Layers, Mail, MapPin, MessageCircle, MonitorSmartphone, Phone, Send, ShieldCheck, Target, UserRound, Wrench, X } from 'lucide-react';
import { PRICE_NOTE, SERVICES, quoteText, type Group, type Service } from '../../../shared/services';
import { post } from '../lib/api';
import { Link, usePageTitle } from '../lib/router';
import { useShop } from '../lib/store';
import { IcWhatsApp, Tick, errMsg } from '../components/ui';
import { waLink } from '../components/layout';
import { PICS, PROJECTS, STACK, type Project } from './data';
import { calm, useRise, useTilt } from './motion';
import { Welcome, shouldWelcome } from './welcome';
import { MeetTempo } from './meet';

const PHONE = '0597652414'; const INTL = '233597652414'; const EMAIL = 'hizroyalliltempo@gmail.com';
const HELLO = 'Hello Adonle, I saw your website and I would like to talk about a project.';

/** Types each line out, waits, then clears it, like someone at a keyboard. */
function Typed({ lines }: { lines: string[] }) {
  const [text, setText] = useState(calm() ? lines[0] : '');
  useEffect(() => {
    if (calm()) return;
    let i = 0; let n = 0; let back = false; let t: ReturnType<typeof setTimeout>;
    const step = () => {
      const line = lines[i]; n += back ? -1 : 1; setText(line.slice(0, n));
      if (!back && n === line.length) { back = true; t = setTimeout(step, 2300); return; }
      if (back && n === 0) { back = false; i = (i + 1) % lines.length; t = setTimeout(step, 320); return; }
      t = setTimeout(step, back ? 26 : 62);
    };
    t = setTimeout(step, 500);
    return () => clearTimeout(t);
  }, [lines]);
  return <p className="pf-typed"><span className="sr">{lines[0]}</span><span aria-hidden="true">{text}<i /></span></p>;
}
const ROLES = ['Full-Stack Web Developer', 'Business websites', 'Online stores', 'Web applications'];

const Head = ({ id, title, text }: { id: string; title: string; text?: string }) => <div className="pf-head" data-rise><h2 id={id}>{title}</h2>{text ? <p>{text}</p> : null}</div>;

function Hero({ wa, ready }: { wa: string; ready: boolean }) {
  const stage = useRef<HTMLDivElement>(null); const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ready || !stage.current || !card.current) return;
    let stop: (() => void) | null = null; let off = false;
    const go = () => import('./scene').then((m) => { if (!off && stage.current && card.current) stop = m.startScene(stage.current, card.current, calm()); }).catch(() => stage.current?.classList.add('flat'));
    const t = setTimeout(go, 120);
    return () => { off = true; clearTimeout(t); stop?.(); };
  }, [ready]);
  return (
    <section className="pf-hero" id="home" aria-labelledby="hero-title">
      <div className="pf-wrap pf-hero-in">
        <div className="pf-hero-copy">
          <p className="pf-brand"><img src="/icons/logo.webp" alt="" width={360} height={176} />3D Interactive</p>
          <h1 id="hero-title"><span className="blue">Turning Ideas</span> Into Powerful Digital Experiences.</h1>
          <Typed lines={ROLES} />
          <p className="pf-lead">I'm Adonle Fameye, a Full-Stack Web Developer building modern websites, powerful web applications and digital solutions that help businesses grow.</p>
          <div className="pf-cta">
            <a className="pf-btn" href="#projects">Explore My Work<ArrowRight size={17} /></a>
            <a className="pf-btn pf-glass" href={wa} target="_blank" rel="noopener"><IcWhatsApp width={17} height={17} />Hire Me</a>
            <a className="pf-btn pf-text" href="#contact">Contact Me<ArrowRight size={16} /></a>
          </div>
          <div className="pf-find"><span>Find me</span>
            <a href={wa} target="_blank" rel="noopener" aria-label="WhatsApp"><IcWhatsApp width={18} height={18} /></a>
            <a href={`tel:+${INTL}`} aria-label="Call"><Phone size={17} /></a>
            <a href={`mailto:${EMAIL}`} aria-label="Email"><Mail size={17} /></a>
          </div>
        </div>
        <div className="pf-stage" ref={stage}>
          <div className="pf-float">
            <div className="pf-me" ref={card} data-tilt="7">
              <span className="pf-me-bg" aria-hidden="true" />
              <span className="pf-me-cut"><img src="/img/adonle.webp" alt="Adonle Fameye in a green suit and white shirt, arms folded" width={653} height={1052} fetchPriority="high" /></span>
              <div className="pf-me-tag"><div><b>Adonle Fameye<Tick label="Owner of 3D Interactive" /></b><span>Full-Stack Web Developer</span></div><span className="pf-place"><MapPin size={14} />Ghana</span></div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/** His own photo. Move a finger or the mouse over it and the same photo shows as glowing lines of light. */
function Reveal() {
  const box = useRef<HTMLDivElement>(null); const [intro, setIntro] = useState(false);
  useEffect(() => {
    const el = box.current; if (!el || calm()) return;
    const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) { setIntro(true); io.disconnect(); } }, { threshold: 0.35 });
    io.observe(el); return () => io.disconnect();
  }, []);
  const at = (e: PointerEvent<HTMLDivElement>) => { const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty('--x', `${e.clientX - r.left}px`); e.currentTarget.style.setProperty('--y', `${e.clientY - r.top}px`); e.currentTarget.classList.add('on'); };
  return (
    <div className={`pf-reveal ${intro ? 'intro' : ''}`} ref={box} onPointerMove={at} onPointerDown={at} onPointerLeave={(e) => e.currentTarget.classList.remove('on')} onPointerCancel={(e) => e.currentTarget.classList.remove('on')}>
      <img src="/img/adonle.webp" srcSet="/img/adonle-s.webp 460w, /img/adonle.webp 653w" sizes="(min-width: 900px) 440px, 78vw" alt="Adonle Fameye" width={653} height={1052} loading="lazy" />
      <img className="pf-lines" src="/img/adonle-lines.webp" alt="" width={653} height={1052} loading="lazy" draggable={false} />
    </div>
  );
}

function About({ stack }: { stack: () => void }) {
  const cards: Array<[ReactNode, string, string]> = [
    [<UserRound size={20} />, 'Background', 'I run AF Digital Hub and build under the name 3D Interactive. My work is mostly for businesses in Ghana that want to sell and serve people online.'],
    [<Layers size={20} />, 'How I work', 'I start with how your business makes money, then plan every page around it. You see a working version early and we adjust it together.'],
    [<Target size={20} />, 'Where I am going', 'I want small businesses here to have websites that stand beside the best anywhere, at prices they can plan for.'],
    [<HeartHandshake size={20} />, 'My promise', 'A clear price before I start, straight answers on WhatsApp, and free fixes for the first month after your site goes live.'],
  ];
  return (
    <section className="pf-sec" id="about" aria-labelledby="about-t">
      <div className="pf-wrap">
        <Head id="about-t" title="About Me" />
        <div className="pf-about">
          <div className="pf-hi" data-rise><h3><span className="blue">Hi, I'm</span> Adonle Fameye</h3><a className="pf-btn" href="#contact">Start a project<ArrowRight size={17} /></a></div>
          <Reveal />
          <div className="pf-bio" data-rise>
            <p>I'm a full-stack developer, so I handle both sides of a website: what your customers see, and the system behind it that takes payments, keeps records and sends orders.</p>
            <p>I design for the phone first, because that is where most of your customers are.</p>
            <a className="pf-btn pf-glass" href="#projects"><Code2 size={17} />View Projects</a>
          </div>
        </div>
        <div className="pf-cards4">{cards.map(([ic, t, d]) => <div className="pf-card pf-info" key={t} data-rise><span className="pf-ic">{ic}</span><div><h3>{t}</h3><p>{d}</p></div></div>)}</div>
        <div className="pf-stats">
          <a className="pf-card pf-stat" href="#projects" data-tilt="5" data-rise><span className="pf-ic"><Code2 size={20} /></span><b>{PROJECTS.length}</b><span>Projects</span><small>Built by me<ArrowUpRight size={15} /></small></a>
          <a className="pf-card pf-stat" href="#services" data-tilt="5" data-rise><span className="pf-ic"><BriefcaseBusiness size={20} /></span><b>{SERVICES.length}</b><span>Services</span><small>Prices shown<ArrowUpRight size={15} /></small></a>
          <a className="pf-card pf-stat" href="#projects" onClick={stack} data-tilt="5" data-rise><span className="pf-ic"><Layers size={20} /></span><b>{STACK.length}</b><span>Technologies</span><small>In daily use<ArrowUpRight size={15} /></small></a>
        </div>
      </div>
    </section>
  );
}

const GROUPS: Array<[Group | 'all', string, ReactNode]> = [['all', 'All', <Layers size={19} />], ['websites', 'Websites', <Globe size={19} />], ['build', 'Build & fix', <Wrench size={19} />], ['setup', 'Setup & SEO', <Gauge size={19} />]];

function Tabs<T extends string>({ items, value, onChange, label, panel }: { items: Array<[T, string, ReactNode]>; value: T; onChange: (v: T) => void; label: string; panel: string }) {
  const i = items.findIndex(([k]) => k === value);
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const n = (i + d + items.length) % items.length; onChange(items[n][0]); (e.currentTarget.querySelectorAll('button')[n] as HTMLElement).focus();
  };
  return (
    <div className="pf-tabs" role="tablist" aria-label={label} onKeyDown={key} style={{ ['--n' as string]: items.length, ['--i' as string]: i }} data-rise>
      <i aria-hidden="true" />
      {items.map(([k, t, ic]) => <button key={k} type="button" role="tab" id={`${panel}-${k}`} aria-controls={panel} aria-selected={k === value} tabIndex={k === value ? 0 : -1} onClick={() => onChange(k)}>{ic}<span>{t}</span></button>)}
    </div>
  );
}

function ServiceCard({ s, intl }: { s: Service; intl: string }) {
  const p = PICS[s.id];
  return (
    <article className="pf-card pf-svc" data-tilt="4" data-rise>
      <div className={`pf-pic ${p.site ? 'web' : ''}`}>
        {p.site && <div className="pf-chrome" aria-hidden="true"><i /><i /><i /><em>{p.site.url}</em></div>}
        <div className="pf-shot"><img src={p.src} alt={p.alt} width={640} height={400} loading="lazy" decoding="async" style={p.at ? { objectPosition: p.at } : undefined} onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
          {p.site && <div className="pf-mini" aria-hidden="true"><span>{p.site.menu.map((m) => <em key={m}>{m}</em>)}</span><b>{p.site.line}</b><i>{p.site.button}</i></div>}
        </div>
      </div>
      <h3>{s.name}</h3>
      <p>{s.text}</p>
      <p className="pf-price"><b>{s.price}</b>{s.unit ? <span>{s.unit}</span> : null}</p>
      <a className="pf-btn pf-glass" href={waLink(intl, quoteText(s))} target="_blank" rel="noopener" aria-label={`Request a quote for ${s.name}`}><IcWhatsApp width={17} height={17} />Request a Quote</a>
    </article>
  );
}

function Services({ intl }: { intl: string }) {
  const [g, setG] = useState<Group | 'all'>('all'); const grid = useRef<HTMLDivElement>(null);
  const list = SERVICES.filter((s) => g === 'all' || s.group === g);
  useRise(grid, true, g);
  return (
    <section className="pf-sec" id="services" aria-labelledby="services-t">
      <div className="pf-wrap">
        <Head id="services-t" title="Services" text="What I build and what it costs, in Ghana cedis." />
        <Tabs items={GROUPS} value={g} onChange={setG} label="Kinds of service" panel="svc-panel" />
        <div className="pf-grid" id="svc-panel" role="tabpanel" aria-labelledby={`svc-panel-${g}`} ref={grid} key={g}>
          {list.map((s) => <ServiceCard key={s.id} s={s} intl={intl} />)}
          <div className="pf-card pf-ask" data-rise>
            <span className="pf-ic"><MessageCircle size={20} /></span><h3>Not sure which one?</h3><p>Tell me what you want to achieve. I will tell you what you need and what you can leave out.</p>
            <a className="pf-btn" href={waLink(intl, 'Hello Adonle, I am not sure which service I need. This is what I want to do: ')} target="_blank" rel="noopener"><IcWhatsApp width={17} height={17} />Ask me</a>
          </div>
        </div>
        <p className="pf-note" data-rise>{PRICE_NOTE}</p>
        <p className="pf-note small">Website cards show sample layouts with stock photos. My finished work is under <a href="#projects">Projects</a>.</p>
      </div>
    </section>
  );
}

function Shot({ p }: { p: Project }) {
  return (
    <div className="pf-proj-pic" style={{ ['--tone' as string]: p.tone }}>
      {p.desk ? <><img className="desk" src={p.desk} alt={`${p.name} on a computer`} width={1200} height={588} loading="lazy" /><img className="phone" src={p.phone} alt={`${p.name} on a phone`} width={460} height={995} loading="lazy" /></>
        : <img className={`photo ${p.id}`} src={p.photo} alt={p.name} loading="lazy" />}
    </div>
  );
}

function Details({ p, onClose, intl }: { p: Project; onClose: () => void; intl: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current; if (!d) return; d.showModal(); document.documentElement.style.overflow = 'hidden'; return () => { document.documentElement.style.overflow = ''; }; }, []);
  return (
    <dialog className="pf-dialog" ref={ref} onClose={onClose} onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }} aria-labelledby="proj-t">
      <div className="pf-dialog-in">
        <button type="button" className="pf-x" onClick={() => ref.current?.close()} aria-label="Close"><X size={20} /></button>
        <Shot p={p} />
        <div className="pf-dialog-body">
          <span className="pf-kind">{p.kind}</span><h3 id="proj-t">{p.name}</h3><p>{p.about}</p>
          <h4>What I built</h4><ul className="pf-ticks">{p.built.map((b) => <li key={b}><Check size={17} />{b}</li>)}</ul>
          <h4>Technologies</h4><div className="pf-chips">{p.tech.map((t) => <span key={t}>{t}</span>)}</div>
          <div className="pf-cta">
            {p.url ? <a className="pf-btn" href={p.url} target="_blank" rel="noopener">Open live site<ArrowUpRight size={17} /></a> : p.inside ? <Link className="pf-btn" to={p.inside}>See the screens<ArrowRight size={17} /></Link> : null}
            <a className="pf-btn pf-glass" href={waLink(intl, `Hello Adonle, I saw ${p.name} on your website and I want something like it. `)} target="_blank" rel="noopener"><IcWhatsApp width={17} height={17} />I want one like this</a>
          </div>
        </div>
      </div>
    </dialog>
  );
}

type PTab = 'projects' | 'stack';
const PTABS: Array<[PTab, string, ReactNode]> = [['projects', 'Projects', <Code2 size={19} />], ['stack', 'Technologies', <Layers size={19} />]];
function Portfolio({ tab, setTab, intl }: { tab: PTab; setTab: (t: PTab) => void; intl: string }) {
  const [open, setOpen] = useState<Project | null>(null); const box = useRef<HTMLDivElement>(null);
  useRise(box, true, tab);
  return (
    <section className="pf-sec" id="projects" aria-labelledby="projects-t">
      <div className="pf-wrap">
        <Head id="projects-t" title="Portfolio" text="Real projects I designed and built myself." />
        <Tabs items={PTABS} value={tab} onChange={setTab} label="Portfolio" panel="pf-panel" />
        <div id="pf-panel" role="tabpanel" aria-labelledby={`pf-panel-${tab}`} ref={box} key={tab}>
          {tab === 'projects' ? (
            <div className="pf-projects">
              {PROJECTS.map((p) => (
                <article className="pf-card pf-proj" key={p.id} data-tilt="4" data-rise>
                  <Shot p={p} />
                  <div className="pf-proj-body">
                    <span className="pf-kind">{p.kind}</span><h3>{p.name}</h3>
                    {p.url ? <a className="pf-host" href={p.url} target="_blank" rel="noopener">{p.host}<ArrowUpRight size={15} /></a> : <span className="pf-host">{p.host}</span>}
                    <p>{p.short}</p>
                    <div className="pf-chips">{p.tech.map((t) => <span key={t}>{t}</span>)}</div>
                    <div className="pf-proj-act">
                      <button type="button" className="pf-btn pf-glass" onClick={() => setOpen(p)} aria-label={`Details of ${p.name}`}>Details<ArrowRight size={16} /></button>
                      {p.url && <a className="pf-btn pf-text" href={p.url} target="_blank" rel="noopener" aria-label={`Visit ${p.name}`}>Visit site<ArrowUpRight size={16} /></a>}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <div className="pf-stack">
              {STACK.map((t) => (
                <div className="pf-card pf-tech" key={t.name} data-tilt="10" data-rise style={{ ['--c' as string]: t.color }}>
                  <svg viewBox="0 0 24 24" width="46" height="46" aria-hidden="true" fill="currentColor">{t.path ? <path d={t.path} /> : <><rect x="2" y="3" width="20" height="4.2" rx="1" /><rect x="2" y="9" width="20" height="4.2" rx="1" /><rect x="2" y="15" width="11.500" height="4.2" rx="1" /></>}</svg>
                  <b>{t.name}</b><span>{t.what}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {open && <Details p={open} intl={intl} onClose={() => setOpen(null)} />}
    </section>
  );
}

const WHY: Array<[ReactNode, string, string]> = [
  [<Code2 size={21} />, 'Professional development', 'Clean, organised code that another developer can read and continue. Nothing thrown together.'],
  [<MonitorSmartphone size={21} />, 'Responsive design', 'Your site fits small Androids, iPhones, tablets and big screens, and the buttons work on all of them.'],
  [<Handshake size={21} />, 'Reliable communication', 'You talk to me, the person building it. I tell you what is done, what is left and what it costs.'],
  [<Gauge size={21} />, 'Performance optimization', 'Small files and careful loading, so pages open quickly even on slow data.'],
  [<ShieldCheck size={21} />, 'Security-conscious development', 'Payments are confirmed on the server, private keys stay private, and every form is checked before it is saved.'],
  [<Wrench size={21} />, 'Ongoing technical support', 'I stay reachable after launch. Small fixes in the first month are free, and monthly care is there if you want it.'],
];
const Why = () => (
  <section className="pf-sec" id="why" aria-labelledby="why-t"><div className="pf-wrap">
    <Head id="why-t" title="Why Work With Me" />
    <div className="pf-grid three">{WHY.map(([ic, t, d]) => <div className="pf-card pf-why" key={t} data-tilt="5" data-rise><span className="pf-ic">{ic}</span><h3>{t}</h3><p>{d}</p></div>)}</div>
  </div></section>
);

const BUDGETS = ['Under GHS 500', 'GHS 500 to 1,500', 'GHS 1,500 to 5,000', 'Above GHS 5,000', 'Not sure yet'];
function Contact({ wa }: { wa: string }) {
  const empty = { name: '', contact: '', email: '', service: '', budget: '', message: '', website: '' };
  const [f, setF] = useState(empty); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null); const [sent, setSent] = useState<string | null>(null);
  const on = (k: keyof typeof empty) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const go = async (e: FormEvent) => {
    e.preventDefault(); if (busy) return; setErr(null);
    if (f.name.trim().length < 2) { setErr('Please enter your name.'); return; }
    if (!/^\+?\d[\d\s()-]{7,20}$/.test(f.contact.trim())) { setErr('Please enter a phone or WhatsApp number I can reach you on.'); return; }
    if (f.message.trim().length < 10) { setErr('Please tell me a little more about the project.'); return; }
    setBusy(true);
    try { const r = await post<{ whatsappUrl: string }>('/api/enquiries', f); setSent(r.whatsappUrl); setF(empty); } catch (x) { setErr(errMsg(x)); }
    setBusy(false);
  };
  return (
    <section className="pf-sec" id="contact" aria-labelledby="contact-t"><div className="pf-wrap">
      <Head id="contact-t" title="Contact Me" text="Tell me about your project. I reply on WhatsApp." />
      <div className="pf-contact">
        <div className="pf-card pf-findme" data-rise>
          <h3 className="blue">Find me</h3>
          <a href={wa} target="_blank" rel="noopener"><span className="pf-ic wa"><IcWhatsApp width={20} height={20} /></span><span><b>WhatsApp</b>0597 652 414</span><ArrowUpRight size={17} /></a>
          <a href={`tel:+${INTL}`}><span className="pf-ic"><Phone size={19} /></span><span><b>Call</b>0597 652 414</span><ArrowUpRight size={17} /></a>
          <a href={`mailto:${EMAIL}`}><span className="pf-ic"><Mail size={19} /></span><span><b>Email</b><em>hizroyalliltempo<wbr />@gmail.com</em></span><ArrowUpRight size={17} /></a>
          <div><span className="pf-ic"><MapPin size={19} /></span><span><b>Location</b>Ghana. I work online with clients anywhere.</span></div>
        </div>
        <form className="pf-card pf-form" onSubmit={go} noValidate data-rise>
          {sent ? (
            <div className="pf-sent" role="status"><span className="pf-ic"><Check size={24} /></span><h3>Your message is saved</h3><p>I have your details and will get back to you. To start the chat now, send the same message on WhatsApp.</p>
              <a className="pf-btn" href={sent} target="_blank" rel="noopener"><IcWhatsApp width={17} height={17} />Continue on WhatsApp</a><button type="button" className="pf-btn pf-text" onClick={() => setSent(null)}>Send another message</button></div>
          ) : (<>
            <h3><MessageCircle size={20} />Project enquiry</h3>
            <label><span>Your name</span><input name="name" value={f.name} onChange={on('name')} autoComplete="name" maxLength={100} required /></label>
            <div className="two">
              <label><span>Phone or WhatsApp</span><input name="tel" type="tel" inputMode="tel" value={f.contact} onChange={on('contact')} autoComplete="tel" maxLength={22} required /></label>
              <label><span>Email (optional)</span><input name="email" type="email" value={f.email} onChange={on('email')} autoComplete="email" maxLength={200} /></label>
            </div>
            <div className="two">
              <label><span>What do you need?</span><select name="service" value={f.service} onChange={on('service')}><option value="">Choose a service</option>{SERVICES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}<option value="other">Something else</option></select></label>
              <label><span>Budget</span><select name="budget" value={f.budget} onChange={on('budget')}><option value="">Choose a range</option>{BUDGETS.map((b) => <option key={b}>{b}</option>)}</select></label>
            </div>
            <label><span>About the project</span><textarea name="message" rows={5} value={f.message} onChange={on('message')} maxLength={2000} required /></label>
            <label className="pf-trap" aria-hidden="true"><span>Website</span><input name="website" tabIndex={-1} autoComplete="off" value={f.website} onChange={on('website')} /></label>
            {err && <p className="pf-err" role="alert">{err}</p>}
            <button className="pf-btn wide" disabled={busy}><Send size={17} />{busy ? 'Sending' : 'Send Message'}</button>
          </>)}
        </form>
      </div>
    </div></section>
  );
}

export function HomePage() {
  const { config } = useShop();
  usePageTitle('Adonle Fameye | Full-Stack Web Developer in Ghana | 3D Interactive');
  const [welcome, setWelcome] = useState(shouldWelcome); const [tab, setTab] = useState<PTab>('projects');
  const root = useRef<HTMLDivElement>(null);
  const intl = config?.store.whatsappIntl || INTL; const wa = waLink(intl, HELLO);
  useRise(root, !welcome); useTilt(root);
  useEffect(() => {
    const go = () => { const id = location.hash.slice(1); if (id === 'technologies') { setTab('stack'); document.getElementById('projects')?.scrollIntoView(); } else if (id) document.getElementById(id)?.scrollIntoView(); };
    const t = setTimeout(go, 60); window.addEventListener('pm:navigate', go);
    return () => { clearTimeout(t); window.removeEventListener('pm:navigate', go); };
  }, []);
  return (
    <div className={`pf ${welcome ? 'wait' : 'go'}`} ref={root}>
      {welcome && <Welcome onDone={() => setWelcome(false)} />}
      <Hero wa={wa} ready={!welcome} />
      <MeetTempo intl={intl} />
      <About stack={() => setTab('stack')} />
      <Services intl={intl} />
      <Portfolio tab={tab} setTab={setTab} intl={intl} />
      <Why />
      <Contact wa={wa} />
    </div>
  );
}
export { PHONE, EMAIL, INTL };
