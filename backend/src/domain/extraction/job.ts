import { exec, one, pool, query, tx } from '../../db/pool.js';
import { systemActor } from '../../lib/actor.js';
import { audit, diff } from '../../lib/audit.js';
import { emitBookingChanged } from '../../lib/realtime.js';
import { getObjectBuffer } from '../../lib/storage.js';
import { todayInTimezone } from '../../lib/time.js';
import { computeSchedule } from '../bookings/service.js';
import { getOrg } from '../orgs.js';
import type { BookingRow } from '../types.js';
import { extractBooking } from './extract.js';
import { extractPdfText, PdfReadError } from './pdfText.js';

const READER = 'Request reader';

async function setStatus(bookingId: number, orgId: number, status: 'processing' | 'failed', error?: string) {
  await exec(pool, 'UPDATE bookings SET processing_status = ?, processing_error = ?, version = version + 1 WHERE id = ?', [status, error?.slice(0, 1000) ?? null, bookingId]);
  const row = await one<{ version: number; status: string; room_id: number | null }>(pool, 'SELECT version, status, room_id FROM bookings WHERE id = ?', [bookingId]);
  if (row) emitBookingChanged(orgId, { bookingId, version: row.version, status: row.status, roomId: row.room_id, by: READER, kind: 'processing' });
}

export async function markExtractionFailed(bookingId: number, message: string): Promise<void> {
  const b = await one<{ org_id: number }>(pool, 'SELECT org_id FROM bookings WHERE id = ?', [bookingId]);
  if (b) {
    await setStatus(bookingId, b.org_id, 'failed', message);
    await audit(pool, systemActor(b.org_id, READER), 'booking', bookingId, 'booking.read_failed', { error: message });
  }
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\b(ltd|limited|inc|llc|gmbh|plc|sl|co|company|the)\b\.?/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Reads a request form and fills in the booking. Only empty values are filled,
 * so reading again never overwrites a coordinator's corrections. The organiser
 * is linked when exactly one organiser on the list has the same email (or name
 * and company), and the room when exactly one room has the preferred name.
 */
export async function runExtraction(bookingId: number, documentId: number): Promise<void> {
  const doc = await one<{ id: number; org_id: number; storage_key: string }>(
    pool,
    'SELECT id, org_id, storage_key FROM booking_documents WHERE id = ? AND booking_id = ?',
    [documentId, bookingId],
  );
  if (!doc) return;
  await setStatus(bookingId, doc.org_id, 'processing');

  let text: string;
  let pageCount: number;
  try {
    const pdf = await extractPdfText(new Uint8Array(await getObjectBuffer(doc.storage_key)));
    text = pdf.text;
    pageCount = pdf.pageCount;
  } catch (err) {
    if (err instanceof PdfReadError) {
      await markExtractionFailed(bookingId, err.message);
      return;
    }
    throw err;
  }

  const org = await getOrg(pool, doc.org_id);
  const rooms = await query<{ id: number; name: string; venue_id: number; timezone: string }>(
    pool,
    'SELECT r.id, r.name, r.venue_id, v.timezone FROM rooms r JOIN venues v ON v.id = r.venue_id WHERE r.org_id = ? AND r.archived_at IS NULL AND v.archived_at IS NULL',
    [doc.org_id],
  );
  const extraction = extractBooking(text, pageCount, { rooms: [...new Set(rooms.map((r) => r.name))], today: todayInTimezone(org.timezone) });
  const f = extraction.fields;

  const actor = systemActor(doc.org_id, READER);
  let version = 0;
  let status = '';
  let roomId: number | null = null;
  await tx(async (conn) => {
    await exec(conn, 'UPDATE booking_documents SET text_content = ?, page_count = ? WHERE id = ?', [text.slice(0, 4_000_000), pageCount, doc.id]);
    const row = await one<BookingRow>(conn, 'SELECT * FROM bookings WHERE id = ? FOR UPDATE', [bookingId]);
    if (!row) return;

    const next: Record<string, unknown> = { extraction: JSON.stringify(extraction), processing_status: 'done', processing_error: null };
    if (row.status === 'requested') {
      const fill = (key: keyof BookingRow, value: unknown) => {
        if (value !== null && value !== undefined && (row[key] === null || row[key] === undefined)) next[key] = value;
      };
      fill('organiser_name', f.organiser_name.value);
      fill('company', f.company.value);
      fill('contact_email', f.contact_email.value);
      fill('event_name', f.event_name.value?.slice(0, 255));
      fill('event_type', f.event_type.value);
      fill('event_date', f.event_date.value);
      fill('start_time', f.start_time.value);
      fill('end_time', f.end_time.value);
      fill('expected_attendees', f.expected_attendees.value);
      fill('preferred_room', f.preferred_room.value?.slice(0, 255));
      fill('notes', extraction.notes);

      if (!row.organiser_id) {
        const organisers = await query<{ id: number; name: string; company: string | null; email: string | null }>(
          conn,
          'SELECT id, name, company, email FROM organisers WHERE org_id = ?',
          [doc.org_id],
        );
        const email = f.contact_email.value?.toLowerCase();
        let match = email ? organisers.filter((o) => o.email?.toLowerCase() === email) : [];
        if (match.length !== 1 && f.organiser_name.value) {
          const n = norm(f.organiser_name.value);
          const c = f.company.value ? norm(f.company.value) : null;
          match = organisers.filter((o) => norm(o.name) === n && (!c || !o.company || norm(o.company) === c));
        }
        if (match.length === 1) next.organiser_id = match[0]!.id;
      }

      if (!row.room_id && f.preferred_room.value) {
        const candidates = rooms.filter((r) => r.name.toLowerCase() === f.preferred_room.value!.toLowerCase());
        if (candidates.length === 1) {
          next.room_id = candidates[0]!.id;
          next.venue_id = candidates[0]!.venue_id;
        }
      }

      const merged = { ...row, ...next } as BookingRow;
      const room = rooms.find((r) => r.id === merged.room_id);
      if (room && merged.event_date && merged.start_time && merged.end_time) {
        try {
          const s = computeSchedule(merged.event_date, merged.start_time, merged.end_time, room.timezone, org.changeover_minutes);
          Object.assign(next, {
            start_at: s.start_at,
            end_at: s.end_at,
            occupied_until: s.occupied_until,
            duration_minutes: s.duration_minutes,
            changeover_minutes: s.changeover_minutes,
          });
        } catch (err) {
          extraction.warnings.push((err as Error).message);
          next.extraction = JSON.stringify(extraction);
        }
      }
    }
    const keys = Object.keys(next);
    await exec(conn, `UPDATE bookings SET ${keys.map((k) => `\`${k}\` = ?`).join(', ')}, version = version + 1 WHERE id = ?`, [...keys.map((k) => next[k]), bookingId]);
    const changes = diff(row as unknown as Record<string, unknown>, next, [
      'organiser_name', 'company', 'contact_email', 'event_name', 'event_type', 'event_date', 'start_time', 'end_time',
      'expected_attendees', 'preferred_room', 'organiser_id', 'room_id',
    ]);
    await audit(conn, actor, 'booking', bookingId, 'booking.read', { engine: extraction.engine, ...changes });
    version = row.version + 1;
    status = row.status;
    roomId = (next.room_id as number | undefined) ?? row.room_id;
  });
  if (version) emitBookingChanged(doc.org_id, { bookingId, version, status, roomId, by: READER, kind: 'processing' });
}
