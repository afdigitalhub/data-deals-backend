import type { ReactNode } from 'react';
import { NOT_VERIFIED_NOTE, type Eta, type NumberStatus } from '../lib/delivery';
import { IcBadgeCheck, IcClock, IcAlert } from './icons';

/** "Estimated delivery: about 5 minutes" with a clock. Renders nothing when estimates are off. */
export function EtaLine({ eta, compact = false }: { eta: Eta | null | undefined; compact?: boolean }) {
  if (!eta) return null;
  return (
    <div className={`eta-line ${compact ? 'compact' : ''}`} role="note">
      <IcClock aria-hidden="true" />
      <span>{eta.text}</span>
    </div>
  );
}

/** Verified / Not verified result for the recipient number, shown before payment. */
export function NumberStatusNote({ status, phone, short = false, children }: { status: NumberStatus | null; phone?: string; short?: boolean; children?: ReactNode }) {
  if (!status) return null;
  if (short) {
    return status === 'verified'
      ? <div className="num-check is-verified short" role="status"><span className="num-check-badge"><IcBadgeCheck aria-hidden="true" />Verified</span><span className="num-check-text">Has received bundles from us before</span></div>
      : <div className="num-check is-new short" role="status"><span className="num-check-badge"><IcAlert aria-hidden="true" />Not verified</span><span className="num-check-text">First delivery to a new number can take longer</span></div>;
  }
  if (status === 'verified') {
    return (
      <div className="num-check is-verified" role="status">
        <span className="num-check-badge"><IcBadgeCheck aria-hidden="true" />Verified</span>
        <span className="num-check-text">{phone ? `${phone} has received bundles from us before.` : 'This number has received bundles from us before.'}{children}</span>
      </div>
    );
  }
  return (
    <div className="num-check is-new" role="status">
      <span className="num-check-badge"><IcAlert aria-hidden="true" />Not verified</span>
      <span className="num-check-text">{NOT_VERIFIED_NOTE}{children}</span>
    </div>
  );
}
