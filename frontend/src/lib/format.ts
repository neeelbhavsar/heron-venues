import type { EventType, Priority, Role, Schedule, Status } from './types';

export const STATUS_LABEL: Record<Status, string> = {
  requested: 'Requested',
  held: 'Held',
  confirmed: 'Confirmed',
  completed: 'Completed',
  declined: 'Declined',
  cancelled: 'Cancelled',
};
export const STATUS_ORDER: Status[] = ['requested', 'held', 'confirmed', 'completed', 'declined', 'cancelled'];

export const EVENT_TYPE_LABEL: Record<EventType, string> = {
  conference: 'Conference',
  wedding: 'Wedding',
  concert: 'Concert',
  corporate_dinner: 'Corporate dinner',
  exhibition: 'Exhibition',
  other: 'Other',
};
export const EVENT_TYPES = Object.keys(EVENT_TYPE_LABEL) as EventType[];

export const PRIORITY_LABEL: Record<Priority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' };
export const ROLE_LABEL: Record<Role, string> = { coordinator: 'Coordinator', manager: 'Manager', admin: 'Admin' };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Calendar dates are strings; never pass them through Date (timezones would shift them). */
export function fmtDate(iso: string | null | undefined, weekday = false): string {
  if (!iso) return '-';
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const wd = weekday ? `${WEEKDAYS[new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay()]} ` : '';
  return `${wd}${d} ${MONTHS[m! - 1]} ${y}`;
}
export function fmtMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS[m! - 1]} ${String(y).slice(2)}`;
}

/** Instants in a given timezone (the viewer's by default). */
export function fmtDateTime(iso: string | null | undefined, timeZone?: string): string {
  if (!iso) return '-';
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso));
}
export function fmtTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso));
}
export function fmtRelative(iso: string): string {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} d ago`;
  return fmtDateTime(iso).split(',')[0]!;
}

export function fmtDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return '-';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Short abbreviation for a timezone at an instant, e.g. "CET", "GMT+1". */
export function tzShort(timeZone: string, at: string | Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'short' }).formatToParts(new Date(at));
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
}

/** "Sat 14 Nov 2026, 19:00 – 01:00 (+1 day)" in the venue's local time. */
export function fmtSchedule(s: Schedule, opts: { weekday?: boolean } = {}): string {
  if (!s.date) return 'No date yet';
  const date = fmtDate(s.date, opts.weekday ?? true);
  if (!s.start_time || !s.end_time) return date;
  return `${date}, ${s.start_time} – ${s.end_time}${s.ends_next_day ? ' (+1 day)' : ''}`;
}

/** The same schedule in another timezone, when it differs from the venue's. */
export function scheduleIn(s: Schedule, timeZone: string): string | null {
  if (!s.start || !s.end || !s.timezone || s.timezone === timeZone) return null;
  const same = tzShort(timeZone, s.start) === tzShort(s.timezone, s.start) && fmtTime(s.start, timeZone) === fmtTime(s.start, s.timezone);
  if (same) return null;
  return `${fmtDateTime(s.start, timeZone)} – ${fmtTime(s.end, timeZone)} ${tzShort(timeZone, s.start)}`;
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter((p) => /[A-Za-z]/.test(p))
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('');
}
const AVATAR_COLOURS = ['#0e7c74', '#f06a3b', '#6d4fe0', '#3567d6', '#d14b8f', '#e0a21a', '#158a57'];
export function avatarColour(id: number): string {
  return AVATAR_COLOURS[id % AVATAR_COLOURS.length]!;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function todayIn(timeZone: string): string {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  return p;
}
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}
export function mondayOf(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
  return addDays(iso, -((wd + 6) % 7));
}

export function timezones(): string[] {
  const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
  const list = fn ? fn('timeZone') : ['Europe/London', 'Europe/Berlin', 'America/New_York', 'Australia/Sydney', 'Asia/Kolkata'];
  return list.includes('UTC') ? list : ['UTC', ...list];
}
