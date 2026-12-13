/**
 * Booking request forms in several layouts, as text-based PDFs. Used by the
 * seed, the tests, and `cli make-samples` to cover the variations in the brief:
 * different labels, written-out dates, 12-hour times, events past midnight and
 * missing values.
 */
import { makePdf, type PdfLine } from '../lib/pdfgen.js';

export interface FormSpec {
  organiser: string | null;
  company: string | null;
  email: string | null;
  event: string | null;
  date: string | null; // YYYY-MM-DD
  start: string | null; // HH:MM
  end: string | null; // HH:MM
  attendees: number | null;
  room: string | null;
  notes?: string | null;
}

export type Layout = 'standard' | 'letter' | 'table' | 'web' | 'sparse';
export const LAYOUTS: Layout[] = ['standard', 'letter', 'table', 'web', 'sparse'];

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parts(iso: string) {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return { y, m, d, wd: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}
/** "Saturday 14 November 2026" */
export const longDate = (iso: string) => {
  const p = parts(iso);
  return `${DAYS[p.wd]} ${p.d} ${MONTHS[p.m - 1]} ${p.y}`;
};
/** "14 Nov 2026" */
export const shortDate = (iso: string) => {
  const p = parts(iso);
  return `${p.d} ${MONTHS[p.m - 1]!.slice(0, 3)} ${p.y}`;
};
/** "14/11/2026" */
export const slashDate = (iso: string) => {
  const p = parts(iso);
  return `${String(p.d).padStart(2, '0')}/${String(p.m).padStart(2, '0')}/${p.y}`;
};
/** "7:00 pm", "12:30 am", "noon" */
export const twelveHour = (t: string, words = false) => {
  const [h, m] = t.split(':').map(Number) as [number, number];
  if (words && h === 12 && m === 0) return 'noon';
  if (words && h === 0 && m === 0) return 'midnight';
  const suffix = h < 12 ? 'am' : 'pm';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${suffix}`;
};

export function formLines(spec: FormSpec, layout: Layout): (string | PdfLine)[] {
  const s = spec;
  switch (layout) {
    case 'standard':
      return [
        { text: 'BOOKING REQUEST', bold: true, size: 14 },
        '',
        s.organiser ? `Organiser: ${s.organiser}` : 'Organiser:',
        s.company ? `Company: ${s.company}` : '',
        s.email ? `Email: ${s.email}` : '',
        s.event ? `Event: ${s.event}` : '',
        s.date ? `Date: ${s.date}` : '',
        s.start && s.end ? `Time: ${s.start} - ${s.end}` : '',
        s.attendees !== null ? `Expected attendees: ${s.attendees}` : '',
        s.room ? `Preferred room: ${s.room}` : '',
        '',
        s.notes ? `Notes: ${s.notes}` : '',
      ];
    case 'letter':
      return [
        { text: 'Event enquiry', bold: true, size: 13 },
        `Contact: ${s.organiser ?? 'see below'}${s.company ? ` (${s.company})` : ''}`,
        s.email ?? '',
        '',
        `Hello, we would like to book ${s.room ? `the ${s.room}` : 'a room'} for ${s.event ? `our ${s.event.toLowerCase()}` : 'an event'} on`,
        `${s.date ? longDate(s.date) : 'a date to be agreed'}${s.start && s.end ? `, from ${twelveHour(s.start)} to ${twelveHour(s.end)}` : ''}.`,
        s.attendees !== null ? `We expect around ${s.attendees} guests.` : 'We are not yet sure how many people will come.',
        s.event ? `Event name: ${s.event}` : '',
        s.notes ? s.notes : '',
        '',
        'Kind regards,',
        s.organiser ?? 'The events team',
      ];
    case 'table':
      return [
        { text: 'VENUE HIRE APPLICATION', bold: true, size: 14 },
        '',
        { text: 'Contact name', right: s.organiser ?? '' },
        { text: 'Organisation', right: s.company ?? '' },
        { text: 'E-mail', right: s.email ?? '' },
        { text: 'Name of event', right: s.event ?? '' },
        { text: 'Date of event', right: s.date ? longDate(s.date) : '' },
        { text: 'Times', right: s.start && s.end ? `${twelveHour(s.start, true)} to ${twelveHour(s.end, true)}` : '' },
        { text: 'Number of people', right: s.attendees !== null ? String(s.attendees) : '' },
        { text: 'Room requested', right: s.room ?? '' },
        '',
        s.notes ? `Special requests: ${s.notes}` : '',
      ];
    case 'web':
      return [
        { text: 'Online booking form - submission', bold: true, size: 13 },
        'Submitted via the website',
        '',
        `Your name: ${s.organiser ?? ''}`,
        `Business name: ${s.company ?? ''}`,
        `Email address: ${s.email ?? ''}`,
        `Occasion: ${s.event ?? ''}`,
        `Preferred date: ${s.date ? slashDate(s.date) : ''}`,
        `Start time: ${s.start ? twelveHour(s.start).replace(':00', '').replace(' ', '') : ''}`,
        `Finish time: ${s.end ? twelveHour(s.end).replace(':00', '').replace(' ', '') : ''}`,
        `Guests: ${s.attendees !== null ? `approx. ${s.attendees}` : ''}`,
        `Space: ${s.room ?? ''}`,
        s.notes ? `Comments: ${s.notes}` : '',
      ];
    case 'sparse':
      return [
        { text: 'Booking request', bold: true, size: 13 },
        s.organiser ? `Name: ${s.organiser}` : '',
        s.event ? `Event: ${s.event}` : '',
        s.date ? `When: ${shortDate(s.date)}` : '',
        s.notes ? `Notes: ${s.notes}` : 'Notes: details to follow',
      ];
  }
}

export function requestFormPdf(spec: FormSpec, layout: Layout): Buffer {
  return makePdf(formLines(spec, layout));
}
