/**
 * Dates and times.
 *
 * Two different kinds of value live in this app:
 *  - Calendar dates and wall-clock times ("2026-11-14", "19:00") as written on a
 *    booking form. They mean something only together with a venue's timezone.
 *  - Instants (a booking's real start and end), stored in UTC.
 *
 * Bookings are entered in the venue's local time. This module turns a local
 * date + start time + end time into real instants, handling events that run
 * past midnight and nights when the clocks change:
 *  - A local time that does not exist (the hour skipped when clocks go forward)
 *    is refused with an explanation, rather than silently shifted.
 *  - A local time that happens twice (the hour repeated when clocks go back)
 *    means its first occurrence.
 * Durations are always real elapsed time between the two instants.
 */

export type IsoDate = string; // YYYY-MM-DD
export type LocalTime = string; // HH:MM, 24-hour

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  return [31, isLeapYear(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
}

export function isValidIsoDate(s: unknown): s is IsoDate {
  if (typeof s !== 'string') return false;
  const match = DATE_RE.exec(s);
  if (!match) return false;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  return y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
}

export function isValidLocalTime(s: unknown): s is LocalTime {
  return typeof s === 'string' && TIME_RE.test(s);
}

export function toIsoDate(y: number, m: number, d: number): IsoDate {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function toLocalTime(h: number, m: number): LocalTime {
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

function ymd(date: IsoDate): [number, number, number] {
  if (!isValidIsoDate(date)) throw new Error(`Invalid calendar date: ${date}`);
  return date.split('-').map(Number) as [number, number, number];
}

function hm(time: LocalTime): [number, number] {
  if (!isValidLocalTime(time)) throw new Error(`Invalid time: ${time}`);
  return time.split(':').map(Number) as [number, number];
}

export function addDays(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = ymd(date);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return toIsoDate(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

export function addMonths(date: IsoDate, months: number): IsoDate {
  const [y, m, d] = ymd(date);
  const zero = y * 12 + (m - 1) + months;
  const ny = Math.floor(zero / 12);
  const nm = (zero % 12) + 1;
  return toIsoDate(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function daysBetween(from: IsoDate, to: IsoDate): number {
  const [y1, m1, d1] = ymd(from);
  const [y2, m2, d2] = ymd(to);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000);
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(date: IsoDate): number {
  const [y, m, d] = ymd(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The Monday on or before a date. */
export function startOfWeek(date: IsoDate): IsoDate {
  return addDays(date, -((dayOfWeek(date) + 6) % 7));
}

export function startOfMonth(date: IsoDate): IsoDate {
  const [y, m] = ymd(date);
  return toIsoDate(y, m, 1);
}

// ---------------------------------------------------------------------------
// Timezones
// ---------------------------------------------------------------------------

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz || tz.length > 64) return false;
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  y: number;
  m: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

/** The wall-clock reading in a timezone at an instant. */
export function wallClockAt(utcMs: number, timeZone: string): WallClock {
  const parts = formatter(timeZone).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour') % 24, mi: get('minute'), s: get('second') };
}

/** Minutes the timezone is ahead of UTC at an instant (e.g. +60 for Berlin in winter). */
export function offsetMinutesAt(utcMs: number, timeZone: string): number {
  const w = wallClockAt(utcMs, timeZone);
  const asUtc = Date.UTC(w.y, w.m - 1, w.d, w.h, w.mi, w.s);
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60_000);
}

export type LocalResolution =
  | { kind: 'ok'; utcMs: number }
  | { kind: 'ambiguous'; utcMs: number; laterUtcMs: number }
  | { kind: 'gap' };

/** Every instant whose local reading in `timeZone` is the given date and time. */
export function resolveLocal(date: IsoDate, time: LocalTime, timeZone: string): LocalResolution {
  const [y, m, d] = ymd(date);
  const [h, mi] = hm(time);
  const wall = Date.UTC(y, m - 1, d, h, mi);
  // The offsets in force a day either side cover any single transition.
  const offsets = new Set([offsetMinutesAt(wall - 86_400_000, timeZone), offsetMinutesAt(wall + 86_400_000, timeZone), offsetMinutesAt(wall, timeZone)]);
  const valid = [...offsets]
    .map((o) => wall - o * 60_000)
    .filter((utc) => {
      const w = wallClockAt(utc, timeZone);
      return w.y === y && w.m === m && w.d === d && w.h === h && w.mi === mi;
    })
    .sort((a, b) => a - b);
  const unique = [...new Set(valid)];
  if (unique.length === 0) return { kind: 'gap' };
  if (unique.length === 1) return { kind: 'ok', utcMs: unique[0]! };
  return { kind: 'ambiguous', utcMs: unique[0]!, laterUtcMs: unique[unique.length - 1]! };
}

export class TimeRangeError extends Error {}

export interface EventTimes {
  startAt: Date;
  endAt: Date;
  /** The calendar date the event ends on (the day after when it runs past midnight). */
  endDate: IsoDate;
  endsNextDay: boolean;
  /** Real elapsed minutes, including any clock change during the event. */
  durationMinutes: number;
  notes: string[];
}

/**
 * Turns a venue-local date, start and end time into real instants. An end time
 * at or before the start time means the event ends the next day
 * ("19:00 to 01:00" runs past midnight; "19:00 to 00:00" ends at midnight).
 */
export function resolveEventTimes(date: IsoDate, start: LocalTime, end: LocalTime, timeZone: string): EventTimes {
  if (!isValidIsoDate(date)) throw new TimeRangeError(`${date} is not a valid date.`);
  if (!isValidLocalTime(start) || !isValidLocalTime(end)) throw new TimeRangeError('Times must be written as HH:MM (24-hour).');
  if (start === end) throw new TimeRangeError('The end time must be different from the start time.');
  const endsNextDay = end <= start;
  const endDate = endsNextDay ? addDays(date, 1) : date;
  const notes: string[] = [];

  const at = (d: IsoDate, t: LocalTime, which: string): number => {
    const r = resolveLocal(d, t, timeZone);
    if (r.kind === 'gap') {
      throw new TimeRangeError(
        `The ${which} time ${t} on ${d} does not exist in ${timeZone}: the clocks go forward that night. Choose a time outside the skipped hour.`,
      );
    }
    if (r.kind === 'ambiguous') {
      notes.push(`${t} on ${d} happens twice in ${timeZone} (the clocks go back); the first occurrence is used.`);
    }
    return r.utcMs;
  };

  const startMs = at(date, start, 'start');
  const endMs = at(endDate, end, 'end');
  if (endMs <= startMs) throw new TimeRangeError('The event must end after it starts.');
  return {
    startAt: new Date(startMs),
    endAt: new Date(endMs),
    endDate,
    endsNextDay,
    durationMinutes: Math.round((endMs - startMs) / 60_000),
    notes,
  };
}

/** Local date and time of an instant in a timezone. */
export function localParts(at: Date | number, timeZone: string): { date: IsoDate; time: LocalTime } {
  const w = wallClockAt(typeof at === 'number' ? at : at.getTime(), timeZone);
  return { date: toIsoDate(w.y, w.m, w.d), time: toLocalTime(w.h, w.mi) };
}

export function todayInTimezone(timeZone: string, at: Date = new Date()): IsoDate {
  return localParts(at, timeZone).date;
}

/** "+01:00", "-05:00", "+05:30". */
export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/** ISO 8601 with the timezone's UTC offset at that instant: 2026-11-14T09:00:00+01:00. */
export function isoInZone(at: Date | number, timeZone: string): string {
  const ms = typeof at === 'number' ? at : at.getTime();
  const w = wallClockAt(ms, timeZone);
  return `${toIsoDate(w.y, w.m, w.d)}T${toLocalTime(w.h, w.mi)}:${String(w.s).padStart(2, '0')}${formatOffset(offsetMinutesAt(ms, timeZone))}`;
}

/** Start of a local calendar day as an instant (handles days that start at 01:00 after a jump). */
export function startOfLocalDay(date: IsoDate, timeZone: string): Date {
  for (let minutes = 0; minutes < 180; minutes += 15) {
    const r = resolveLocal(date, toLocalTime(Math.floor(minutes / 60), minutes % 60), timeZone);
    if (r.kind !== 'gap') return new Date(r.utcMs);
  }
  throw new Error(`Cannot find the start of ${date} in ${timeZone}`);
}

/** MySQL DATETIME(3) literal in UTC. */
export function toSqlUtc(d: Date): string {
  return d.toISOString().replace('T', ' ').replace('Z', '');
}
