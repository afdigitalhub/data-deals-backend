import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;
const S = ({ children, ...p }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>{children}</svg>
);

/** Richie’s Data Center mark: green shield, gold rim and rising signal bars. */
export const Shield = (p: P) => <svg viewBox="0 0 190 216" aria-hidden="true" {...p}><path d="M95 6 180 38v62c0 54-36 92-85 110C46 192 10 154 10 100V38z" fill="#F5B800" stroke="#F5B800" strokeWidth="10" strokeLinejoin="round" /><path d="M95 26 162 51v49c0 45-29 76-67 91-38-15-67-46-67-91V51z" fill="none" stroke="#1B3DD6" strokeWidth="6" strokeLinejoin="round" /><g stroke="#1B3DD6" strokeWidth="19" strokeLinecap="round"><path d="M60 147v-16" /><path d="M85 147v-36" /><path d="M110 147v-58" /><path d="M135 147v-80" /></g></svg>;
export const Bolt = (p: P) => <svg viewBox="0 0 64 64" aria-hidden="true" {...p}><path d="M36.5 4 13 36h15.5L25 60l26-34H35.5L36.5 4Z" fill="currentColor" /></svg>;
export const IcBolt = (p: P) => <S {...p}><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z" /></S>;
export const IcShield = (p: P) => <S {...p}><path d="M12 3 4 6v6c0 5 3.4 8.3 8 9 4.6-.7 8-4 8-9V6l-8-3Z" /><path d="m9 12 2 2 4-4" /></S>;
export const IcTag = (p: P) => <S {...p}><path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9-9-9Z" /><circle cx="7.5" cy="7.5" r="1.5" /></S>;
export const IcHeadset = (p: P) => <S {...p}><path d="M4 14v-2a8 8 0 1 1 16 0v2" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" /><path d="M19 20c0 1-1.5 2-4 2h-2" /></S>;
export const IcPhone = (p: P) => <S {...p}><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M11 18h2" /></S>;
export const IcWifi = (p: P) => <S {...p}><path d="M2 8.8a15 15 0 0 1 20 0" /><path d="M5 12.5a10 10 0 0 1 14 0" /><path d="M8.5 16a5 5 0 0 1 7 0" /><circle cx="12" cy="19.5" r="1" fill="currentColor" /></S>;
export const IcGlobe = (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3a14 14 0 0 1 0 18a14 14 0 0 1 0-18Z" /></S>;
export const IcArrow = (p: P) => <S {...p}><path d="M5 12h14" /><path d="m13 6 6 6-6 6" /></S>;
export const IcBack = (p: P) => <S {...p}><path d="m15 18-6-6 6-6" /></S>;
export const IcCheck = (p: P) => <S {...p}><path d="m5 12 5 5 9-10" /></S>;
export const IcCheckCircle = (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></S>;
export const IcX = (p: P) => <S {...p}><path d="M18 6 6 18M6 6l12 12" /></S>;
export const IcAlert = (p: P) => <S {...p}><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4" /><circle cx="12" cy="17" r=".6" fill="currentColor" /></S>;
export const IcClock = (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></S>;
export const IcMenu = (p: P) => <S {...p}><path d="M4 6h16M4 12h16M4 18h16" /></S>;
export const IcSearch = (p: P) => <S {...p}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></S>;
export const IcHome = (p: P) => <S {...p}><path d="M3 11 12 3l9 8" /><path d="M5 10v10h14V10" /></S>;
export const IcList = (p: P) => <S {...p}><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></S>;
export const IcUser = (p: P) => <S {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></S>;
export const IcUsers = (p: P) => <S {...p}><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.5a3.5 3.5 0 0 1 0 7" /><path d="M18 14a6.5 6.5 0 0 1 3.5 6" /></S>;
export const IcBookmark = (p: P) => <S {...p}><path d="M6 3h12v18l-6-4-6 4V3Z" /></S>;
export const IcLock = (p: P) => <S {...p}><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></S>;
export const IcCart = (p: P) => <S {...p}><circle cx="9" cy="20" r="1.3" /><circle cx="18" cy="20" r="1.3" /><path d="M2 3h3l2.6 12.4a1 1 0 0 0 1 .8h9.7a1 1 0 0 0 1-.8L21 7H6" /></S>;
export const IcChart = (p: P) => <S {...p}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></S>;
export const IcBox = (p: P) => <S {...p}><path d="M21 8 12 3 3 8v8l9 5 9-5V8Z" /><path d="m3 8 9 5 9-5M12 13v8" /></S>;
export const IcCard = (p: P) => <S {...p}><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20M6 15h4" /></S>;
export const IcTruck = (p: P) => <S {...p}><path d="M3 6h11v10H3zM14 9h4l3 3v4h-7" /><circle cx="7" cy="17.5" r="1.8" /><circle cx="17" cy="17.5" r="1.8" /></S>;
export const IcSettings = (p: P) => <S {...p}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></S>;
export const IcLife = (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="4" /><path d="m5.6 5.6 3.6 3.6M14.8 14.8l3.6 3.6M18.4 5.6l-3.6 3.6M9.2 14.8l-3.6 3.6" /></S>;
export const IcRefund = (p: P) => <S {...p}><path d="M3 12a9 9 0 1 0 3-6.7" /><path d="M3 4v5h5" /><path d="M12 8v8M9.5 10.5c0-1 1-1.5 2.5-1.5s2.5.6 2.5 1.6c0 2.4-5 1-5 3.4 0 1 1 1.5 2.5 1.5s2.5-.5 2.5-1.5" /></S>;
export const IcPlug = (p: P) => <S {...p}><path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0V8ZM12 17v5" /></S>;
export const IcFile = (p: P) => <S {...p}><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8l-5-5Z" /><path d="M14 3v5h5M9 13h6M9 17h6" /></S>;
export const IcBell = (p: P) => <S {...p}><path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" /><path d="M10 20a2 2 0 0 0 4 0" /></S>;
export const IcLogout = (p: P) => <S {...p}><path d="M9 21H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h4M16 17l5-5-5-5M21 12H9" /></S>;
export const IcTrash = (p: P) => <S {...p}><path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15" /></S>;
export const IcPlus = (p: P) => <S {...p}><path d="M12 5v14M5 12h14" /></S>;
export const IcCopy = (p: P) => <S {...p}><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M16 8V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h4" /></S>;
export const IcChat = (p: P) => <S {...p}><path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12Z" /></S>;
export const IcContacts = (p: P) => <S {...p}><rect x="4" y="3" width="16" height="18" rx="2" /><circle cx="12" cy="10" r="3" /><path d="M7.5 17a5 5 0 0 1 9 0" /></S>;
export const IcHistory = (p: P) => <S {...p}><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5M12 7v5l3 2" /></S>;
export const IcShare = (p: P) => <S {...p}><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.6 13.5 6.8 4M15.4 6.5l-6.8 4" /></S>;
export const IcWallet = (p: P) => <S {...p}><path d="M19 7V5a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h14a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a2 2 0 0 1-2-2V6" /><path d="M16 13.5h.01" strokeWidth={3} /></S>;
export const IcDeposit = (p: P) => <S {...p}><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M4 19h16" /></S>;
export const IcReceipt = (p: P) => <S {...p}><path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z" /><path d="M9 8h6M9 12h6" /></S>;
export const IcArrowDown = (p: P) => <S {...p}><path d="M12 5v14" /><path d="m6 13 6 6 6-6" /></S>;
export const IcArrowUp = (p: P) => <S {...p}><path d="M12 19V5" /><path d="m6 11 6-6 6 6" /></S>;
export const IcGauge = (p: P) => <S {...p}><path d="M4 18a8 8 0 1 1 16 0" /><path d="m12 18 4-6" /></S>;
export const IcBadgeCheck = (p: P) => <S {...p}><path d="M12 2.5 14.6 4l3 .2.7 2.9 2.2 2-1.1 2.8 1.1 2.8-2.2 2-.7 2.9-3 .2L12 21.5 9.4 20l-3-.2-.7-2.9-2.2-2 1.1-2.8-1.1-2.8 2.2-2 .7-2.9 3-.2L12 2.5Z" /><path d="m8.5 12 2.3 2.3 4.7-4.6" /></S>;
export const IcStore = (p: P) => <S {...p}><path d="M4 9.5 5.5 4h13L20 9.5" /><path d="M4 9.5a2.7 2.7 0 0 0 5.3 0 2.7 2.7 0 0 0 5.4 0 2.7 2.7 0 0 0 5.3 0" /><path d="M5.5 12.5V20h13v-7.5" /><path d="M10 20v-4.5h4V20" /></S>;
export const IcGift = (p: P) => <S {...p}><rect x="3.5" y="8" width="17" height="4" rx="1" /><path d="M5 12v8h14v-8M12 8v12" /><path d="M12 8c-1.5-3.5-5.5-3.5-5.5-1S9 8 12 8Zm0 0c1.5-3.5 5.5-3.5 5.5-1S15 8 12 8Z" /></S>;
export const IcTrophy = (p: P) => <S {...p}><path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" /><path d="M16 6h3v1.5A3.5 3.5 0 0 1 15.7 11M8 6H5v1.5A3.5 3.5 0 0 0 8.3 11" /><path d="M12 13v4M8.5 20h7M10 17h4v3h-4z" /></S>;
export const IcWhatsApp = (p: P) => <S {...p}><path d="M20.5 11.6a8.5 8.5 0 0 1-12.6 7.5L3.5 20.5l1.4-4.2a8.5 8.5 0 1 1 15.6-4.7Z" /><path d="M9 8.5c0 3.4 3.1 6.5 6.5 6.5l1-1.6-2-1-1 .8c-.9-.4-2.3-1.8-2.7-2.7l.8-1-1-2L9 8.5Z" /></S>;
export const IcChevron = (p: P) => <S {...p}><path d="m9 6 6 6-6 6" /></S>;
export const IcTeam = (p: P) => <S {...p}><circle cx="12" cy="7.5" r="3" /><circle cx="5" cy="10" r="2.2" /><circle cx="19" cy="10" r="2.2" /><path d="M7 20a5 5 0 0 1 10 0M1.8 19a3.5 3.5 0 0 1 5-3.2M22.2 19a3.5 3.5 0 0 0-5-3.2" /></S>;
export const IcSpin = (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="M12 3v9l7.8 4.5M12 12 4.2 16.5" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /></S>;

export const IcSun = (p: P) => <S {...p}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></S>;
export const IcMoon = (p: P) => <S {...p}><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" /></S>;
