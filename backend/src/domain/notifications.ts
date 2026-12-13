import { pool, query } from '../db/pool.js';
import { bookingUrl, emailHtml, sendEmail } from '../lib/mailer.js';
import { EVENT_TYPE_LABEL, type EventType } from './types.js';
import type { ListRow } from './bookings/repo.js';

interface Recipient {
  email: string;
  name: string;
}

async function users(ids: number[]): Promise<Recipient[]> {
  if (!ids.length) return [];
  return query<Recipient>(pool, 'SELECT email, name FROM users WHERE id IN (?) AND active = 1', [ids]);
}

const label = (b: { id: number; event_name: string | null }) => b.event_name || `Booking #${b.id}`;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Saturday 14 November 2026" from a calendar date, without passing through a Date in local time. */
export function longDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTHS[m - 1]} ${y}`;
}

/** "Saturday 14 November 2026, 19:00 to 01:00 (Sunday 15 November), Europe/Berlin time". */
export function whenText(b: Pick<ListRow, 'event_date' | 'start_time' | 'end_time' | 'venue_timezone'>, endDate: string | null): string {
  if (!b.event_date || !b.start_time || !b.end_time) return 'time to be confirmed';
  const nextDay = endDate && endDate !== b.event_date ? ` (${longDate(endDate)})` : '';
  return `${longDate(b.event_date)}, ${b.start_time} to ${b.end_time}${nextDay}, local time at the venue (${b.venue_timezone})`;
}

export async function emailApprovalNeeded(userIds: number[], b: ListRow, priority: string, endDate: string | null): Promise<void> {
  for (const u of await users(userIds)) {
    const urgent = priority === 'urgent' || priority === 'high';
    const lines = [
      `Hi ${u.name},`,
      `"${label(b)}" is waiting for your approval (priority: ${priority}).`,
      `When: ${whenText(b, endDate)}.`,
      `Where: ${b.room_name ?? 'room not set'}, ${b.venue_name ?? ''}. Expected attendees: ${b.expected_attendees ?? 'not stated'}.`,
    ];
    await sendEmail({
      to: u.email,
      subject: `${urgent ? `[${priority.toUpperCase()}] ` : ''}Approval needed: ${label(b)}`,
      text: `${lines.join('\n\n')}\n\n${bookingUrl(b.id)}`,
      html: emailHtml('A booking needs your approval', lines, { label: 'Review booking', url: bookingUrl(b.id) }),
    });
  }
}

export async function emailHolderOutcome(holderId: number | null, b: ListRow, outcome: 'declined' | 'returned', reason: string): Promise<void> {
  if (!holderId) return;
  const [u] = await users([holderId]);
  if (!u) return;
  const declined = outcome === 'declined';
  const lines = [
    `Hi ${u.name},`,
    declined
      ? `"${label(b)}" was declined. This is final, and the room has been released.`
      : `"${label(b)}" was returned for changes. It is back in Requested and the room has been released; make the changes and place the hold again.`,
    `${declined ? 'Reason' : 'Comment'}: ${reason}`,
  ];
  await sendEmail({
    to: u.email,
    subject: `${declined ? 'Declined' : 'Returned for changes'}: ${label(b)}`,
    text: `${lines.join('\n\n')}\n\n${bookingUrl(b.id)}`,
    html: emailHtml(declined ? 'A booking was declined' : 'A booking was returned for changes', lines, { label: 'Open booking', url: bookingUrl(b.id) }),
  });
}

/** Sent to the organiser's contact email. Times are in the venue's local time. */
export async function emailOrganiserConfirmed(b: ListRow, endDate: string | null): Promise<void> {
  const to = b.organiser_link_email ?? b.contact_email;
  if (!to) return;
  const name = b.organiser_link_name ?? b.organiser_name ?? 'there';
  const lines = [
    `Dear ${name},`,
    `We are pleased to confirm your booking for "${label(b)}".`,
    `Date and time: ${whenText(b, endDate)}.`,
    `Venue: ${b.venue_name ?? ''}${b.venue_city ? `, ${b.venue_city}` : ''}. Room: ${b.room_name ?? ''}.`,
    `Event type: ${b.event_type ? EVENT_TYPE_LABEL[b.event_type as EventType] : 'not stated'}. Expected attendees: ${b.expected_attendees ?? 'not stated'}.`,
    `Booking reference: #${b.id}${b.external_ref ? ` (your reference ${b.external_ref})` : ''}.`,
  ];
  await sendEmail({
    to,
    subject: `Booking confirmed: ${label(b)} on ${b.event_date ? longDate(b.event_date) : ''}`,
    text: lines.join('\n\n'),
    html: emailHtml('Your booking is confirmed', lines),
  });
}

export async function emailMention(userIds: number[], b: { id: number; event_name: string | null }, author: string, body: string): Promise<void> {
  for (const u of await users(userIds)) {
    const lines = [`${author} mentioned you on "${label(b)}":`, body];
    await sendEmail({
      to: u.email,
      subject: `${author} mentioned you: ${label(b)}`,
      text: `${lines.join('\n\n')}\n\n${bookingUrl(b.id)}`,
      html: emailHtml('You were mentioned', lines, { label: 'Open booking', url: bookingUrl(b.id) }),
    });
  }
}
