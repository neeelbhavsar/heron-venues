/**
 * Reads booking values from the text of a request form. Runs locally, with no
 * external services: labelled lines first ("Guests: 320"), then patterns in
 * free text ("from 8:00 pm to 11:00 pm", "for 120 people"), then known room
 * names. Every value carries a confidence from 0 to 1 and the text it came from.
 *
 * Confidence guide:
 *   0.95  read from a clearly labelled line and parsed unambiguously
 *   0.75–0.85  labelled but loosely worded, or an unlabelled but specific pattern
 *   0.45–0.65  inferred from free text, or ambiguous (e.g. 03/04/2027)
 *   0     not found
 */
import { dayOfWeek, isValidIsoDate, toIsoDate, toLocalTime, type IsoDate } from '../../lib/time.js';
import { EVENT_TYPES, type EventType, type Extraction, type ExtractedField } from '../types.js';

export const ENGINE = 'heron-rules-v1';

type FieldKey = keyof Extraction['fields'] | 'time_range' | 'notes';

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

const LABELS: Record<FieldKey, string[]> = {
  organiser_name: [
    'organiser', 'organizer', 'organiser name', 'organizer name', 'event organiser', 'event organizer', 'contact', 'contact name',
    'contact person', 'name', 'your name', 'full name', 'booked by', 'requested by', 'client name', 'host', 'lead contact',
    'main contact', 'primary contact', 'submitted by', 'applicant',
  ],
  company: ['company', 'company name', 'organisation', 'organization', 'business', 'firm', 'client', 'on behalf of', 'employer', 'corporate client', 'business name'],
  contact_email: ['email', 'e-mail', 'e mail', 'email address', 'e-mail address', 'contact email', 'contact e-mail', 'mail', 'organiser email', 'organizer email'],
  event_name: ['event', 'event name', 'event title', 'title', 'occasion', 'function', 'name of event', 'event description', 'subject', 're'],
  event_date: ['date', 'event date', 'date of event', 'day', 'preferred date', 'requested date', 'when', 'date requested', 'booking date'],
  time_range: ['time', 'times', 'event time', 'event times', 'timing', 'timings', 'hours', 'time slot', 'slot', 'duration'],
  start_time: ['start', 'start time', 'starts', 'starting', 'starting time', 'begins', 'from', 'doors', 'doors open', 'arrival', 'arrival time', 'commencing'],
  end_time: ['end', 'end time', 'ends', 'finish', 'finish time', 'finishing', 'until', 'to', 'close', 'closing', 'closing time', 'departure'],
  expected_attendees: [
    'expected attendees', 'attendees', 'guests', 'number of guests', 'number of people', 'no of people', 'no. of people', 'people',
    'headcount', 'head count', 'pax', 'guest count', 'expected guests', 'attendance', 'expected attendance', 'delegates',
    'number of attendees', 'no of guests', 'no. of guests', 'covers', 'expected numbers', 'numbers', 'party size', 'group size',
    'estimated attendance', 'estimated guests', 'approximate attendance',
  ],
  preferred_room: ['preferred room', 'room', 'space', 'hall', 'venue space', 'preferred space', 'room requested', 'requested room', 'location', 'preferred location', 'room preference', 'area'],
  event_type: ['event type', 'type of event', 'type', 'category', 'kind of event', 'event category', 'format'],
  notes: ['notes', 'note', 'comments', 'additional notes', 'special requests', 'requirements', 'remarks', 'additional information', 'other requirements', 'requests'],
};

const LABEL_INDEX = new Map<string, FieldKey>();
for (const [field, labels] of Object.entries(LABELS) as [FieldKey, string[]][]) {
  for (const l of labels) LABEL_INDEX.set(normLabel(l), field);
}

function normLabel(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Labelled {
  field: FieldKey;
  value: string;
  line: string;
}

/** Pulls "Label: value" pairs (also "Label  value" columns and a value on the next line). */
export function labelledValues(lines: string[]): Labelled[] {
  const out: Labelled[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let label: string | undefined;
    let value: string | undefined;
    const colon = /^\s*([A-Za-z][A-Za-z .'/&()#-]{0,40}?)\s*[:：]\s*(.*)$/.exec(line);
    if (colon) {
      label = colon[1];
      value = colon[2];
    } else {
      const columns = /^\s*([A-Za-z][A-Za-z .'/&#-]{0,40}?)\s{2,}(\S.*)$/.exec(line);
      if (columns && LABEL_INDEX.has(normLabel(columns[1]!))) {
        label = columns[1];
        value = columns[2];
      }
    }
    if (!label) continue;
    const field = LABEL_INDEX.get(normLabel(label));
    if (!field) continue;
    let v = (value ?? '').trim();
    if (!v && i + 1 < lines.length && !/[:：]/.test(lines[i + 1]!)) v = lines[i + 1]!.trim();
    if (!v) continue;
    out.push({ field, value: v, line: line.trim() });
  }
  // Form tables whose column gap was lost ("Number of people 180"): a line that
  // starts with a known multi-word label. Only trusted when a document has
  // several of them, so a heading like "Event enquiry" isn't read as a value.
  const seen = new Set(out.map((o) => o.line));
  const prefixed: Labelled[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (seen.has(line)) continue;
    const words = line.split(/\s+/);
    for (let n = Math.min(4, words.length - 1); n >= 1; n--) {
      if (words.slice(0, n).some((w) => /[:：@]/.test(w))) continue;
      const label = normLabel(words.slice(0, n).join(' '));
      const field = LABEL_INDEX.get(label);
      if (field && (n >= 2 || ['organisation', 'organization', 'company', 'email', 'e-mail', 'times', 'guests', 'attendees'].includes(words[0]!.toLowerCase()))) {
        prefixed.push({ field, value: words.slice(n).join(' '), line });
        break;
      }
    }
  }
  if (prefixed.length >= 3) out.push(...prefixed);
  return out;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const WEEKDAYS: Record<string, number> = {
  sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5, sat: 6, saturday: 6,
};
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const WEEKDAY_RE = '(?:(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?)\\.?,?\\s+)?';
const ORD = '(?:st|nd|rd|th)?';

export interface ParsedDate {
  date: IsoDate;
  confidence: number;
  text: string;
  warning?: string;
}

/** Finds the first date in a string. `today` resolves dates written without a year. */
export function parseDate(input: string, today: IsoDate): ParsedDate | null {
  const s = input.replace(/\s+/g, ' ');
  const candidates: (ParsedDate & { index: number })[] = [];

  const push = (index: number, text: string, y: number | null, m: number, d: number, weekday: string | undefined, base: number, warning?: string) => {
    let year = y;
    let confidence = base;
    let warn = warning;
    const wd = weekday ? WEEKDAYS[weekday.toLowerCase().replace(/\.$/, '')] : undefined;
    if (year === null) {
      // No year: the next matching date on or after today (and on the stated weekday, if any).
      const [ty] = today.split('-').map(Number) as [number];
      const options = [ty, ty + 1, ty + 2]
        .map((yy) => toIsoDate(yy, m, d))
        .filter((iso) => isValidIsoDate(iso) && iso >= today)
        .filter((iso) => wd === undefined || dayOfWeek(iso) === wd);
      if (!options.length) return;
      year = Number(options[0]!.slice(0, 4));
      confidence = Math.min(confidence, wd !== undefined ? 0.75 : 0.6);
      warn = 'No year given; assumed the next one.';
    }
    if (year < 100) year += 2000;
    const iso = toIsoDate(year, m, d);
    if (!isValidIsoDate(iso)) return;
    if (wd !== undefined && dayOfWeek(iso) !== wd) {
      confidence = Math.min(confidence, 0.45);
      warn = `The form says ${weekday} but ${iso} is a ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][dayOfWeek(iso)]}.`;
    }
    candidates.push({ index, text, date: iso, confidence, warning: warn });
  };

  let m: RegExpExecArray | null;
  // 2026-11-14, 2026/11/14
  const isoRe = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
  while ((m = isoRe.exec(s))) push(m.index, m[0], +m[1]!, +m[2]!, +m[3]!, undefined, 0.95);

  // Saturday 14 November 2026, 14th Nov 2026, 14-Nov-2026, 14 November
  const dmy = new RegExp(`\\b${WEEKDAY_RE}(\\d{1,2})${ORD}(?:\\s+of)?[\\s-]+${MONTH_RE}(?:,?[\\s-]+(\\d{4}))?\\b`, 'gi');
  while ((m = dmy.exec(s))) push(m.index, m[0], m[4] ? +m[4] : null, MONTHS[m[3]!.toLowerCase()]!, +m[2]!, m[1], 0.95);

  // November 14, 2026; Saturday, November 14th 2026; Nov 14
  const mdy = new RegExp(`\\b${WEEKDAY_RE}${MONTH_RE}\\s+(\\d{1,2})${ORD}(?:,?\\s+(\\d{4}))?\\b`, 'gi');
  while ((m = mdy.exec(s))) push(m.index, m[0], m[4] ? +m[4] : null, MONTHS[m[2]!.toLowerCase()]!, +m[3]!, m[1], 0.95);

  // 14/11/2026, 14.11.26 (day first unless that is impossible)
  const num = /\b(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})\b/g;
  while ((m = num.exec(s))) {
    const a = +m[1]!;
    const b = +m[2]!;
    const y = +m[3]!;
    if (a > 12 && b <= 12) push(m.index, m[0], y, b, a, undefined, 0.85);
    else if (b > 12 && a <= 12) push(m.index, m[0], y, a, b, undefined, 0.75, 'Read as month/day (US order).');
    else if (a <= 12 && b <= 12) push(m.index, m[0], y, b, a, undefined, 0.55, `${m[0]} could be day/month or month/day; read as day/month.`);
  }

  if (!candidates.length) return null;
  candidates.sort((x, y) => x.index - y.index || y.confidence - x.confidence);
  const { index: _i, ...best } = candidates[0]!;
  return best;
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

type Meridiem = 'am' | 'pm' | null;
interface Clock {
  h: number;
  m: number;
  mer: Meridiem;
  /** "noon", "midnight", or written with a 24-hour hour (13–23 or leading zero). */
  explicit: boolean;
}

const CLOCK = String.raw`(noon|midday|midnight|(\d{1,2})(?:[:.h](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|am|pm|hrs|h)?)`;

function toClock(token: string): Clock | null {
  const t = token.trim().toLowerCase();
  if (t === 'noon' || t === 'midday') return { h: 12, m: 0, mer: 'pm', explicit: true };
  if (t === 'midnight') return { h: 0, m: 0, mer: 'am', explicit: true };
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|am|pm|hrs|h)?$/.exec(t);
  if (!m) return null;
  const h = +m[1]!;
  const mi = m[2] ? +m[2] : 0;
  if (mi > 59) return null;
  const suffix = m[3]?.replace(/\./g, '');
  const mer: Meridiem = suffix === 'am' ? 'am' : suffix === 'pm' ? 'pm' : null;
  if (mer && (h < 1 || h > 12)) return null;
  if (!mer && h > 23) return null;
  if (!mer && !m[2] && suffix !== 'h' && suffix !== 'hrs') {
    // A bare number like "7" is only a time inside a range ("7 - 11pm").
    return { h, m: 0, mer: null, explicit: false };
  }
  return { h, m: mi, mer, explicit: !!mer || h >= 13 || /^0\d/.test(m[1]!) || h === 0 };
}

function to24(c: Clock, mer: Meridiem = c.mer): string {
  let h = c.h;
  if (mer === 'am') h = h === 12 ? 0 : h;
  else if (mer === 'pm') h = h === 12 ? 12 : h + 12;
  return toLocalTime(h % 24, c.m);
}

function minutesBetween(a: string, b: string): number {
  const toMin = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  const diff = toMin(b) - toMin(a);
  return diff > 0 ? diff : diff + 24 * 60;
}

export interface ParsedRange {
  start: string;
  end: string;
  text: string;
  confidence: number;
}

/** "09:00 - 17:30", "7:00 pm to 1:00 am", "from 8pm until midnight", "7-11pm", "19h00–23h00". */
export function parseTimeRange(input: string): ParsedRange | null {
  const s = input.replace(/[–—]/g, '-').replace(/\s+/g, ' ');
  const re = new RegExp(`(?:\\b(?:from|between)\\s+)?${CLOCK}\\s*(?:-|to|until|till|'til|through|and)\\s*${CLOCK}`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    const a = toClock(m[1]!);
    const b = toClock(m[5]!);
    if (!a || !b) continue;
    // Reject things like dates "14-11" unless at least one side is clearly a time.
    const clearlyTime = (c: Clock, raw: string) => c.explicit || /[:.h]\d{2}|noon|midnight|midday/i.test(raw);
    if (!clearlyTime(a, m[1]!) && !clearlyTime(b, m[5]!)) continue;
    let start: string;
    let end: string;
    if (a.mer === null && b.mer !== null && !a.explicit) {
      // "7 - 11pm": try the first time with either meridiem and keep the shorter event.
      const same = to24(a, b.mer);
      const other = to24(a, b.mer === 'am' ? 'pm' : 'am');
      end = to24(b);
      start = minutesBetween(same, end) <= minutesBetween(other, end) ? same : other;
    } else {
      start = to24(a);
      end = to24(b, b.mer ?? (a.mer && !b.explicit ? a.mer : null));
    }
    if (start === end) continue;
    return { start, end, text: m[0].trim(), confidence: a.mer || b.mer || a.explicit || b.explicit ? 0.95 : 0.8 };
  }
  return null;
}

/** A single clock time, e.g. for "Start time: 7pm". */
export function parseSingleTime(input: string): string | null {
  const re = new RegExp(`\\b${CLOCK}`, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    const c = toClock(m[1]!);
    if (c && (c.explicit || /[:.h]\d{2}/.test(m[1]!))) return to24(c);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Numbers, emails, names, rooms
// ---------------------------------------------------------------------------

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const NUMBER_WORDS: Record<string, number> = {
  ten: 10, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
  'one hundred': 100, 'two hundred': 200, 'three hundred': 300, 'four hundred': 400, 'five hundred': 500, thousand: 1000,
};

export function parseCount(input: string): { value: number; confidence: number } | null {
  const s = input.toLowerCase().replace(/(\d),(\d{3})/g, '$1$2');
  const range = /(\d+)\s*(?:-|to|–)\s*(\d+)/.exec(s);
  if (range) return { value: Math.max(+range[1]!, +range[2]!), confidence: 0.75 };
  const n = /(\d+)/.exec(s);
  if (n) {
    const approx = /approx|about|around|roughly|circa|c\.|~|up to|max|estimate|\+/.test(s);
    return { value: +n[1]!, confidence: approx ? 0.85 : 0.95 };
  }
  for (const [w, v] of Object.entries(NUMBER_WORDS).sort((a, b) => b[0].length - a[0].length)) {
    if (new RegExp(`\\b${w}\\b`).test(s)) return { value: v, confidence: 0.6 };
  }
  return null;
}

const COMPANY_SUFFIX =
  /\b(ltd|limited|llc|llp|inc|plc|gmbh|ag|sa|sl|srl|bv|nv|oy|ab|as|pty|co|corp|corporation|company|group|partners|holdings|associates|agency|studio|studios|foundation|trust|society|university|college|promotions|productions|events|consulting|solutions|analytics)\.?$/i;

function cleanName(s: string): string {
  return s.replace(/\s+/g, ' ').replace(/^[\s,;:-]+|[\s,;:.-]+$/g, '').trim();
}

function normRoom(s: string): string {
  return s
    .toLowerCase()
    .replace(/\bthe\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Matches text to one of the organisation's room names. */
export function matchRoom(text: string, rooms: string[]): { name: string; exact: boolean } | null {
  const t = normRoom(text);
  if (!t) return null;
  const exact = rooms.filter((r) => normRoom(r) === t);
  if (exact.length) return { name: exact[0]!, exact: true };
  const contained = rooms.filter((r) => normRoom(r).length >= 3 && (` ${t} `.includes(` ${normRoom(r)} `) || ` ${normRoom(r)} `.includes(` ${t} `)));
  if (contained.length) {
    contained.sort((a, b) => normRoom(b).length - normRoom(a).length);
    return { name: contained[0]!, exact: false };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Event type
// ---------------------------------------------------------------------------

const TYPE_KEYWORDS: Record<Exclude<EventType, 'other'>, string[]> = {
  conference: [
    'conference', 'summit', 'kickoff', 'kick-off', 'kick off', 'symposium', 'congress', 'convention', 'forum', 'seminar', 'workshop',
    'training', 'offsite', 'off-site', 'advisory board', 'board meeting', 'agm', 'general meeting', 'town hall', 'hackathon', 'keynote',
    'breakout', 'delegates', 'panel', 'lecture', 'masterclass', 'meetup', 'briefing', 'strategy day', 'all-hands', 'all hands',
  ],
  wedding: ['wedding', 'bride', 'groom', 'nuptial', 'marriage', 'civil ceremony', 'vows', 'newlywed', 'civil partnership'],
  concert: [
    'concert', 'gig', 'recital', 'orchestra', 'symphony', 'choir', 'band', 'live music', 'quartet', 'strings', 'jazz', 'dj',
    'performance', 'tour', 'philharmonic', 'opera', 'musical evening', 'chamber music', 'headliner',
  ],
  corporate_dinner: ['dinner', 'gala', 'banquet', 'awards night', 'awards evening', 'awards ceremony', 'christmas party', 'holiday party', 'drinks reception', 'luncheon', 'appreciation'],
  exhibition: ['exhibition', 'expo', 'trade show', 'tradeshow', 'trade fair', 'fair', 'showcase', 'gallery', 'art show', 'exhibit', 'stands', 'booths', 'pop-up', 'installation', 'open studio'],
};

export function classifyEventType(eventName: string | null, body: string): ExtractedField<EventType> & { scores: Record<string, number> } {
  const scores: Record<string, number> = {};
  const name = (eventName ?? '').toLowerCase();
  const text = body.toLowerCase();
  let source: string | null = null;
  for (const [type, words] of Object.entries(TYPE_KEYWORDS)) {
    let score = 0;
    for (const w of words) {
      const re = new RegExp(`\\b${w.replace(/[-\s]/g, '[-\\s]?')}s?\\b`, 'i');
      if (name && re.test(name)) {
        score += 3;
        source ??= eventName;
      } else if (re.test(text)) {
        score += 1;
      }
    }
    if (score) scores[type] = score;
  }
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { value: 'other', confidence: 0.3, source: null, scores };
  const [bestType, best] = ranked[0]!;
  const runnerUp = ranked[1]?.[1] ?? 0;
  const margin = best - runnerUp;
  let confidence = best >= 3 ? 0.85 : best === 2 ? 0.65 : 0.5;
  if (margin === 0) confidence = Math.min(confidence, 0.4);
  else if (margin === 1 && best < 4) confidence -= 0.1;
  return { value: bestType as EventType, confidence: Math.round(confidence * 100) / 100, source: source ?? 'keywords in the form', scores };
}

function eventTypeFromLabel(v: string): EventType | null {
  const t = v.toLowerCase();
  for (const type of EVENT_TYPES) {
    if (t.includes(type.replace('_', ' '))) return type;
  }
  if (/dinner|gala|banquet/.test(t)) return 'corporate_dinner';
  if (/expo|exhibit|trade show|fair/.test(t)) return 'exhibition';
  if (/music|gig|recital|performance/.test(t)) return 'concert';
  if (/seminar|summit|meeting|workshop|training/.test(t)) return 'conference';
  if (/wedding|marriage/.test(t)) return 'wedding';
  return null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const none = <T>(): ExtractedField<T> => ({ value: null, confidence: 0, source: null });
const field = <T>(value: T, confidence: number, source: string | null): ExtractedField<T> => ({
  value,
  confidence: Math.round(Math.max(0, Math.min(1, confidence)) * 100) / 100,
  source: source ? source.slice(0, 300) : null,
});

export interface ExtractContext {
  /** Names of the organisation's rooms, to recognise "the Great Hall". */
  rooms: string[];
  /** Today's date in the organisation's timezone, for dates without a year. */
  today: IsoDate;
}

export function normaliseText(text: string): string[] {
  return text
    .replace(/\r/g, '')
    .replace(/[   ]/g, ' ')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/\f/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .filter((l, i, all) => l.trim() || (i > 0 && all[i - 1]!.trim()));
}

export function extractBooking(text: string, pageCount: number, ctx: ExtractContext): Extraction {
  const lines = normaliseText(text);
  const flat = lines.map((l) => l.trim()).filter(Boolean).join('\n');
  const prose = flat.replace(/\n/g, ' ');
  const labelled = labelledValues(lines);
  const first = (k: FieldKey) => labelled.find((l) => l.field === k);
  const warnings: string[] = [];

  const f: Extraction['fields'] = {
    organiser_name: none(),
    company: none(),
    contact_email: none(),
    event_name: none(),
    event_date: none(),
    start_time: none(),
    end_time: none(),
    expected_attendees: none(),
    preferred_room: none(),
    event_type: none(),
  };

  // --- email -----------------------------------------------------------------
  for (const l of labelled) {
    const e = EMAIL_RE.exec(l.value);
    if (e && (l.field === 'contact_email' || l.field === 'organiser_name')) {
      f.contact_email = field(e[0].toLowerCase(), l.field === 'contact_email' ? 0.97 : 0.9, l.line);
      break;
    }
  }
  if (f.contact_email.value === null) {
    const all = flat.match(new RegExp(EMAIL_RE.source, 'g')) ?? [];
    // Prefer an address that isn't the venue's own (no-reply, bookings@…).
    const pick = all.find((e) => !/^(no-?reply|bookings?|events?|info|enquiries)@/i.test(e)) ?? all[0];
    if (pick) f.contact_email = field(pick.toLowerCase(), all.length === 1 ? 0.8 : 0.6, lines.find((l) => l.includes(pick)) ?? pick);
  }

  // --- organiser and company ---------------------------------------------------
  const nameLine = first('organiser_name');
  if (nameLine) {
    let v = nameLine.value.replace(EMAIL_RE, '').replace(/[<>]/g, '');
    const paren = /^(.*?)\s*\(([^)]+)\)\s*(.*)$/.exec(v);
    if (paren) {
      v = `${paren[1]} ${paren[3]}`;
      f.company = field(cleanName(paren[2]!), 0.8, nameLine.line);
    }
    const commaCompany = /^([^,]+),\s*(.+)$/.exec(v);
    if (commaCompany && COMPANY_SUFFIX.test(commaCompany[2]!.trim()) && f.company.value === null) {
      v = commaCompany[1]!;
      f.company = field(cleanName(commaCompany[2]!), 0.75, nameLine.line);
    }
    const name = cleanName(v);
    if (name && !/\d{3}/.test(name)) {
      const generic = ['name', 'contact', 'host', 'client name'].includes(normLabel(nameLine.line.split(/[:：]/)[0] ?? ''));
      f.organiser_name = field(name, generic ? 0.85 : 0.95, nameLine.line);
    }
  }
  const companyLine = first('company');
  if (companyLine) f.company = field(cleanName(companyLine.value), 0.95, companyLine.line);

  if (f.organiser_name.value === null) {
    // Sign-offs and introductions in letters.
    const signOff = /(?:kind regards|best regards|regards|many thanks|thanks|thank you|sincerely|best wishes|cheers),?\s*\n\s*([A-Z][a-zA-Z'-]+(?:\s+[A-Z][a-zA-Z'-]+){1,3})/m.exec(flat);
    const intro = /\b(?:my name is|i am|i'm|this is)\s+([A-Z][a-zA-Z'-]+(?:\s+[A-Z][a-zA-Z'-]+){1,3})/.exec(prose);
    const hit = signOff ?? intro;
    if (hit) f.organiser_name = field(cleanName(hit[1]!), signOff ? 0.6 : 0.55, hit[0]);
  }
  if (f.company.value === null) {
    const fromWith = /\b(?:from|at|with|on behalf of|representing)\s+((?:[A-Z][\w&'.-]*\s+){0,4}[A-Z][\w&'.-]*)/g;
    let m: RegExpExecArray | null;
    while ((m = fromWith.exec(prose))) {
      const cand = cleanName(m[1]!);
      if (COMPANY_SUFFIX.test(cand)) {
        f.company = field(cand, 0.55, m[0]);
        break;
      }
    }
  }
  if (f.company.value === null) {
    const line = lines.find((l) => l.trim().length < 70 && COMPANY_SUFFIX.test(l.trim()) && !/[:@]/.test(l));
    if (line) f.company = field(cleanName(line), 0.45, line);
  }

  // --- event name ----------------------------------------------------------------
  const evLine = labelled.find((l) => l.field === 'event_name' && parseDate(l.value, ctx.today)?.text.trim() !== l.value.trim());
  if (evLine) {
    const generic = ['subject', 're', 'title', 'function'].includes(normLabel(evLine.line.split(/[:：]/)[0] ?? ''));
    f.event_name = field(cleanName(evLine.value), generic ? 0.75 : 0.95, evLine.line);
  } else {
    const purpose = /\b(?:book|hire|reserve)\b[^.]{0,80}?\bfor\s+(?:a|an|our|the|my)\s+([a-z][\w' -]{2,60}?)\s+(?:on|for|in|this|next|from|with)\b/i.exec(prose);
    if (purpose) f.event_name = field(cleanName(purpose[1]!).replace(/^\w/, (c) => c.toUpperCase()), 0.45, purpose[0]);
  }

  // --- date --------------------------------------------------------------------
  const dateLine = first('event_date');
  const parsedLabelled = dateLine ? parseDate(dateLine.value, ctx.today) : null;
  if (parsedLabelled) {
    f.event_date = field(parsedLabelled.date, parsedLabelled.confidence, dateLine!.line);
    if (parsedLabelled.warning) warnings.push(parsedLabelled.warning);
  } else {
    // First date in the body that isn't a "sent on" style date.
    for (const line of lines) {
      if (/\b(sent|submitted|received|printed|generated|dated|issued)\b/i.test(line)) continue;
      const p = parseDate(line, ctx.today);
      if (p) {
        f.event_date = field(p.date, Math.min(p.confidence, 0.7), line.trim());
        if (p.warning) warnings.push(p.warning);
        break;
      }
    }
    if (f.event_date.value === null) {
      const p = parseDate(prose, ctx.today);
      if (p) f.event_date = field(p.date, Math.min(p.confidence, 0.6), p.text);
    }
  }

  // --- times -----------------------------------------------------------------------
  const timeLine = first('time_range');
  const range = timeLine ? parseTimeRange(timeLine.value) : null;
  if (range) {
    f.start_time = field(range.start, range.confidence, timeLine!.line);
    f.end_time = field(range.end, range.confidence, timeLine!.line);
  } else {
    const startLine = first('start_time');
    const endLine = first('end_time');
    const st = startLine ? parseSingleTime(startLine.value) : null;
    const en = endLine ? parseSingleTime(endLine.value) : null;
    if (st) f.start_time = field(st, 0.9, startLine!.line);
    if (en) f.end_time = field(en, 0.9, endLine!.line);
    if (!st || !en) {
      const loose = parseTimeRange(prose) ?? (dateLine ? parseTimeRange(dateLine.value) : null);
      if (loose) {
        if (!st) f.start_time = field(loose.start, Math.min(loose.confidence, 0.75), loose.text);
        if (!en) f.end_time = field(loose.end, Math.min(loose.confidence, 0.75), loose.text);
      }
    }
  }
  if (f.start_time.value && f.end_time.value && f.end_time.value <= f.start_time.value) {
    warnings.push(`The event runs past midnight (${f.start_time.value} to ${f.end_time.value} the next day).`);
  }

  // --- attendees ----------------------------------------------------------------------
  const countLine = first('expected_attendees');
  const count = countLine ? parseCount(countLine.value) : null;
  if (count) {
    f.expected_attendees = field(count.value, count.confidence, countLine!.line);
  } else {
    const after = /\b(\d[\d,]*)\s*(?:\+\s*)?(?:guests|people|attendees|delegates|persons|pax|covers|visitors|participants|seated|seats)\b/i.exec(prose);
    const before = /\b(?:guests|attendees|people|delegates|headcount|audience)\s*(?:of|around|about|approx\.?|approximately|:)?\s*(\d[\d,]*)\b/i.exec(prose);
    const forN = /\bfor\s+(?:about|around|approximately|roughly|up to)?\s*(\d{2,5})\b(?!\s*(?:am|pm|:|h\b|hours?|minutes?))/i.exec(prose);
    const hit = after ?? before ?? forN;
    if (hit) f.expected_attendees = field(Number(hit[1]!.replace(/,/g, '')), hit === forN ? 0.5 : 0.75, hit[0]);
  }

  // --- room -------------------------------------------------------------------------
  const roomLine = first('preferred_room');
  if (roomLine) {
    const known = matchRoom(roomLine.value, ctx.rooms);
    if (known) f.preferred_room = field(known.name, known.exact ? 0.95 : 0.8, roomLine.line);
    else f.preferred_room = field(cleanName(roomLine.value), 0.6, roomLine.line);
  } else if (ctx.rooms.length) {
    const found = ctx.rooms
      .map((r) => ({ r, idx: prose.toLowerCase().search(new RegExp(`\\b${normRoom(r).replace(/ /g, '\\s+')}\\b`)) }))
      .filter((x) => x.idx >= 0 && normRoom(x.r).length >= 3)
      .sort((a, b) => a.idx - b.idx);
    if (found.length) {
      const near = prose.slice(Math.max(0, found[0]!.idx - 40), found[0]!.idx + found[0]!.r.length + 10);
      const intent = /\b(book|hire|reserve|use|in the|prefer|would like)\b/i.test(near);
      f.preferred_room = field(found[0]!.r, found.length === 1 ? (intent ? 0.75 : 0.6) : 0.5, near.trim());
    }
  }

  // --- event type ---------------------------------------------------------------------
  const typeLine = first('event_type');
  const typed = typeLine ? eventTypeFromLabel(typeLine.value) : null;
  if (typed) {
    f.event_type = field(typed, 0.95, typeLine!.line);
  } else {
    const c = classifyEventType(f.event_name.value, prose);
    f.event_type = field(c.value!, c.confidence, c.source);
  }

  const notesLine = first('notes');
  let notes: string | null = null;
  if (notesLine) {
    const idx = lines.findIndex((l) => l.trim() === notesLine.line);
    const extra: string[] = [];
    for (let i = idx + 1; i < lines.length && extra.length < 10; i++) {
      const l = lines[i]!.trim();
      if (!l || /^[A-Za-z][A-Za-z ]{0,30}:/.test(l)) break;
      extra.push(l);
    }
    notes = [notesLine.value, ...extra].join(' ').slice(0, 2000);
  }

  for (const [k, v] of Object.entries(f)) {
    if (v.value === null && k !== 'company') warnings.push(`No ${k.replace(/_/g, ' ')} found.`);
  }

  return {
    fields: f,
    notes,
    warnings,
    page_count: pageCount,
    char_count: text.length,
    extracted_at: new Date().toISOString(),
    engine: ENGINE,
  };
}

