// Average data used in one hour, in MB: [saver, normal, high]. Taken from published tests by StarHub, WhistleOut and Meter.net, December 2026.
// X: published ranges by Roamless (text 50-60, normal 150-300, video 500-1000). Telegram: 300-400 an hour by ITGeared; its saver figure is our own estimate.
export interface Activity { id: string; name: string; mb: [number, number, number] }
export const ACTIVITIES: Activity[] = [
  { id: 'whatsapp', name: 'WhatsApp chat', mb: [5, 10, 10] },
  { id: 'wacall', name: 'WhatsApp voice call', mb: [30, 40, 40] },
  { id: 'wavideo', name: 'WhatsApp video call', mb: [250, 250, 500] },
  { id: 'tiktok', name: 'TikTok', mb: [360, 840, 1800] },
  { id: 'youtube', name: 'YouTube', mb: [225, 560, 1800] },
  { id: 'facebook', name: 'Facebook', mb: [80, 160, 500] },
  { id: 'instagram', name: 'Instagram', mb: [120, 600, 720] },
  { id: 'x', name: 'X (Twitter)', mb: [55, 225, 750] },
  { id: 'telegram', name: 'Telegram', mb: [100, 350, 400] },
  { id: 'browsing', name: 'Browsing websites', mb: [60, 60, 60] },
  { id: 'music', name: 'Music streaming', mb: [40, 72, 150] },
  { id: 'films', name: 'Films and series', mb: [300, 700, 3000] },
];
export type Quality = 0 | 1 | 2;
export const dailyMb = (hours: Record<string, number>, q: Quality) => Math.round(ACTIVITIES.reduce((n, a) => n + a.mb[q] * (hours[a.id] || 0), 0));
/** The cheapest way to cover the need with one bundle size: one bundle when one is big enough, else the biggest several times. */
export function suggest<T extends { dataMb: number | null; priceMinor: number | null; feeMinor: number }>(bundles: T[], needMb: number): { p: T; times: number } | null {
  const l = bundles.filter((b) => b.dataMb && b.priceMinor).sort((a, b) => a.dataMb! - b.dataMb! || (a.priceMinor! + a.feeMinor) - (b.priceMinor! + b.feeMinor));
  if (!l.length || needMb <= 0) return null;
  const fits = l.filter((b) => b.dataMb! >= needMb).sort((a, b) => (a.priceMinor! + a.feeMinor) - (b.priceMinor! + b.feeMinor) || a.dataMb! - b.dataMb!);
  if (fits[0]) return { p: fits[0], times: 1 };
  const big = l[l.length - 1]!; return { p: big, times: Math.ceil(needMb / big.dataMb!) };
}
