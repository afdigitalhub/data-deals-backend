// "SMS auto-reply": an agent's own Android phone answers a customer's SMS with the agent's store link. The website only prepares the words;
// the reply leaves from the agent's SIM, so the agent pays for it and nothing is sent from here.
import { useEffect, useState } from 'react';
import { safeStorage } from '../lib/api';
import { CopyButton, Field, Input, Textarea } from './ui';

const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà]*$/;
export const smsCount = (t: string) => { const g = GSM.test(t); return !t ? 0 : t.length <= (g ? 160 : 70) ? 1 : Math.ceil(t.length / (g ? 153 : 67)); };
export const replyText = (store: string, link: string) => `Hi, welcome to ${store}. Buy data here: ${link} Choose your bundle, pay with MoMo and we send it to your number.`;
const APP = 'https://play.google.com/store/apps/details?id=com.lemi.smsautoreplytextmessagefree';

export function SmsReply({ store, link, number }: { store: string; link: string; number: string }) {
  const first = replyText(store, link); const KEY = `dd_smsreply_${link}`;
  const [v, setV] = useState<{ text: string; phone: string }>(() => { try { const s = JSON.parse(safeStorage().get(KEY) || ''); if (typeof s?.text === 'string' && typeof s?.phone === 'string') return s; } catch { /* first visit */ } return { text: first, phone: number }; });
  useEffect(() => { safeStorage().set(KEY, JSON.stringify(v)); }, [KEY, v]);
  const n = smsCount(v.text); const noLink = !v.text.includes(link); const tell = `Want to buy data? Send an SMS with the word HI to ${v.phone || 'my number'} and you will get my store link. ${store}`;
  return (
    <>
      <h2 style={{ fontSize: '1.5rem' }}>SMS auto-reply</h2>
      <p className="muted">A customer sends "Hi" to your number. Your phone replies by itself with your store link, and the customer orders there.</p>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>1. Your reply</h3>
        <Field label="Message your phone will send" hint={`${v.text.length} characters, ${n} SMS for each reply`}><Textarea value={v.text} maxLength={320} onChange={(e) => setV({ ...v, text: e.target.value })} style={{ minHeight: 190 }} /></Field>
        {noLink && <p className="small" style={{ color: 'var(--danger)', margin: '0 0 10px' }}>Your store link is not in the message, so customers cannot order. Put this in it: {link}</p>}
        <div className="row" style={{ gap: 8 }}><CopyButton text={v.text} label="Copy message" />{v.text !== first && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setV({ ...v, text: first })}>Use the first one again</button>}</div>
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>2. Put it on your phone</h3>
        <ol className="small" style={{ paddingLeft: 18, lineHeight: 1.75, margin: '0 0 12px' }}>
          <li>On your Android phone, install <b>SMS Auto Reply</b> from the Play Store.</li>
          <li>Open it and allow <b>notification access</b> when it asks. It cannot reply without this.</li>
          <li>Make a new auto-reply and paste the message you copied.</li>
          <li>Choose your SMS app, such as <b>Messages</b>, as the app to reply in.</li>
          <li>Set it to reply only to people who are <b>not in your contacts</b>, and to send <b>only one reply</b> to each person. This saves your SMS.</li>
          <li>Turn it on. Then send "Hi" from another phone to test it.</li>
        </ol>
        <a className="btn btn-yellow btn-block" href={APP} target="_blank" rel="noopener">Open in Play Store</a>
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>3. Tell your customers</h3>
        <Field label="Number customers will send SMS to"><Input inputMode="tel" value={v.phone} maxLength={15} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        <p className="pre-wrap" style={{ background: 'var(--surface-2)', border: '1px solid var(--line)', borderRadius: 12, padding: 12, margin: '0 0 12px' }}>{tell}</p>
        <CopyButton text={tell} label="Copy for WhatsApp" />
      </div>
      <div className="card" style={{ marginTop: 14 }}>
        <h3 style={{ marginTop: 0 }}>Good to know</h3>
        <ul className="small" style={{ paddingLeft: 18, lineHeight: 1.7, margin: 0 }}>
          <li>Each reply is sent from your own SIM, so your network charges you for it.</li>
          <li>Your phone must be on, with network, and the SMS app must be allowed to show notifications.</li>
          <li>If it stops replying, open your phone's battery settings and allow the app to run in the background.</li>
          <li>The app belongs to another company. It is free with adverts, and some extras are paid. It works on Android only, not iPhone.</li>
        </ul>
      </div>
    </>
  );
}
