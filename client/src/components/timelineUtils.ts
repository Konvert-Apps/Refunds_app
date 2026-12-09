// Pure helpers shared by the order and draft-order timelines.

export interface Money {
  amount: string;
  currencyCode: string | null;
}

export interface TimelineEvent {
  id: string | null;
  type: 'basic' | 'comment';
  action: string | null;
  createdAt: string | null;
  text: string | null;
  secondaryText: string | null;
  author: string | null;
  appTitle: string | null;
  attributeToApp: boolean;
  attributeToUser: boolean;
  criticalAlert: boolean;
  detailLines: string[];
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** "Today" / "Yesterday" / "25 Aug 26" — the day heading Shopify's timeline uses. */
export function dayLabel(iso: string | null): string {
  if (!iso) return 'Unknown date';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown date';
  const dayDiff = Math.round((startOfDay(new Date()) - startOfDay(date)) / 86_400_000);
  if (dayDiff === 0) return 'Today';
  if (dayDiff === 1) return 'Yesterday';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' });
}

export function timeLabel(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Shopify shows "1 minute ago" for recent events and clock times for older ones. */
export function relativeTime(iso: string | null): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 0 || seconds >= 86_400) return timeLabel(iso);
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

export function dateTimeLabel(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Amounts arrive with their own currency code, so this stays correct for a
 * non-INR store while still rendering ₹ like the rest of the dashboard.
 */
export function money(value: Money | null, fallbackCurrency?: string | null): string {
  if (!value || value.amount == null) return '—';
  const amount = Number(value.amount);
  if (!Number.isFinite(amount)) return '—';
  const currency = value.currencyCode || fallbackCurrency || 'INR';
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

/** "partially_refunded" → "Partially refunded" */
export function statusLabel(status: string | null): string {
  if (!status) return '';
  const words = status.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Events arrive newest-first; preserve that order while grouping by day. */
export function groupByDay(events: TimelineEvent[]): { label: string; events: TimelineEvent[] }[] {
  const groups: { label: string; events: TimelineEvent[] }[] = [];
  for (const event of events) {
    const label = dayLabel(event.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.events.push(event);
    else groups.push({ label, events: [event] });
  }
  return groups;
}

