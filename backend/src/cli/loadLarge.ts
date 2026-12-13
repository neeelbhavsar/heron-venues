import { one, pool, query } from '../db/pool.js';
import { EVENT_TYPES, type BookingStatus, type EventType } from '../domain/types.js';
import { sha256 } from '../lib/crypto.js';
import { ensureBucket, putObject } from '../lib/storage.js';
import { addDays, resolveEventTimes, TimeRangeError, todayInTimezone } from '../lib/time.js';
import { requestFormPdf } from './requestForms.js';

/** Small deterministic PRNG so runs are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BULK_VENUES = [
  { name: 'Kranhaus Campus', city: 'Berlin', timezone: 'Europe/Berlin', prefix: 'Kran' },
  { name: 'Hudson Works', city: 'New York', timezone: 'America/New_York', prefix: 'Hudson' },
];
const ROOMS_PER_VENUE = 20;

/**
 * Two bookings a day per room, rotating through templates that exercise the
 * edges: a second event starting exactly when the first one's changeover ends,
 * and evenings running past midnight.
 */
const DAY_TEMPLATES: [string, string][][] = [
  [['09:00', '12:00'], ['12:30', '17:00']],
  [['10:00', '16:00'], ['19:00', '01:00']],
  [['08:00', '11:30'], ['18:00', '23:00']],
  [['09:30', '13:30'], ['14:00', '18:30']],
];

const NAMES: Record<EventType, string[]> = {
  conference: ['Strategy summit', 'Partner forum', 'Developer day', 'Sales kickoff', 'Annual meeting', 'Research symposium'],
  wedding: ['Wedding reception', 'Wedding ceremony', 'Wedding breakfast'],
  concert: ['Chamber concert', 'Jazz evening', 'Choir performance', 'Album launch show'],
  corporate_dinner: ['Client dinner', 'Board dinner', 'Awards dinner', 'Year-end dinner'],
  exhibition: ['Trade show', 'Art fair', 'Product showcase', 'Design exhibition'],
  other: ['Product launch', 'Film screening', 'Charity auction', 'Networking evening'],
};
const COMPANY_WORDS = ['Aurora', 'Basalt', 'Cobalt', 'Delta', 'Ember', 'Falcon', 'Granite', 'Harbor', 'Indigo', 'Juniper', 'Kestrel', 'Linden', 'Meridian', 'Nimbus', 'Orchid', 'Pioneer', 'Quartz', 'Redwood', 'Summit', 'Tidal'];
const COMPANY_SUFFIX = ['GmbH', 'Inc.', 'LLC', 'AG', 'Partners', 'Group', 'Ltd'];
const FIRST = ['Anna', 'Ben', 'Clara', 'David', 'Emma', 'Felix', 'Grace', 'Hugo', 'Ines', 'Jakob', 'Kira', 'Leon', 'Maya', 'Noah', 'Olga', 'Paul'];
const LAST = ['Becker', 'Carter', 'Dubois', 'Engel', 'Fischer', 'Garcia', 'Hoffmann', 'Ito', 'Jensen', 'Klein', 'Lopez', 'Meyer', 'Novak', 'Owens', 'Park', 'Quinn'];

const COLUMNS = [
  'org_id', 'status', 'created_by', 'organiser_id', 'room_id', 'venue_id', 'event_name', 'event_type', 'organiser_name', 'company', 'contact_email',
  'event_date', 'start_time', 'end_time', 'start_at', 'end_at', 'occupied_until', 'changeover_minutes', 'duration_minutes', 'expected_attendees', 'preferred_room',
  'processing_status', 'held_by', 'held_at', 'decided_rule_name', 'decline_reason', 'cancel_reason', 'confirmed_at', 'completed_at', 'cancelled_at', 'created_via', 'created_at', 'external_ref', 'updated_at',
];

export async function loadLarge(opts: { count: number; orgId?: number }): Promise<void> {
  const started = Date.now();
  const org = await one<{ id: number; name: string; timezone: string; changeover_minutes: number }>(
    pool,
    `SELECT id, name, timezone, changeover_minutes FROM organisations ${opts.orgId ? 'WHERE id = ?' : 'ORDER BY id LIMIT 1'}`,
    opts.orgId ? [opts.orgId] : [],
  );
  if (!org) throw new Error('No organisation found. Run the seed first.');
  const coordinators = await query<{ id: number }>(pool, "SELECT id FROM users WHERE org_id = ? AND role IN ('coordinator','admin') AND active = 1 ORDER BY id", [org.id]);
  const managers = await query<{ id: number }>(pool, "SELECT id FROM users WHERE org_id = ? AND role = 'manager' AND active = 1 ORDER BY id", [org.id]);
  if (!coordinators.length || !managers.length) throw new Error('The organisation needs Coordinators and Managers. Run the seed first.');
  const already = await one<{ n: number }>(pool, 'SELECT COUNT(*) AS n FROM venues WHERE org_id = ? AND name = ?', [org.id, BULK_VENUES[0]!.name]);
  if (already && already.n > 0) throw new Error(`${org.name} already has the large data set. Run "seed --reset" first to start again.`);

  const random = rng(20261213 + org.id);
  const pick = <T>(arr: readonly T[]) => arr[Math.floor(random() * arr.length)]!;
  const changeover = org.changeover_minutes;

  // Venues and rooms for the bulk data.
  const rooms: { id: number; venueId: number; name: string; capacity: number; timezone: string }[] = [];
  for (const v of BULK_VENUES) {
    const [res] = await pool.query<any>('INSERT INTO venues (org_id, name, city, timezone) VALUES (?, ?, ?, ?)', [org.id, v.name, v.city, v.timezone]);
    for (let i = 1; i <= ROOMS_PER_VENUE; i++) {
      const capacity = [30, 60, 120, 200, 350][i % 5]!;
      const name = `${v.prefix} ${String(i).padStart(2, '0')}`;
      const [r] = await pool.query<any>('INSERT INTO rooms (org_id, venue_id, name, capacity) VALUES (?, ?, ?, ?)', [org.id, res.insertId, name, capacity]);
      rooms.push({ id: r.insertId, venueId: res.insertId, name, capacity, timezone: v.timezone });
    }
  }

  // Organisers for the bulk data.
  const organisers: { id: number; name: string; company: string; email: string }[] = [];
  const orgRows: unknown[][] = [];
  for (let i = 0; i < 400; i++) {
    const name = `${pick(FIRST)} ${pick(LAST)}`;
    const company = `${pick(COMPANY_WORDS)} ${pick(COMPANY_WORDS)} ${pick(COMPANY_SUFFIX)}`;
    const email = `${name.toLowerCase().replace(/[^a-z]+/g, '.')}.${i}@${company.split(' ')[0]!.toLowerCase()}.example`;
    orgRows.push([org.id, name, company, email]);
    organisers.push({ id: 0, name, company, email });
  }
  const [orgRes] = await pool.query<any>('INSERT INTO organisers (org_id, name, company, email) VALUES ?', [orgRows]);
  organisers.forEach((o, i) => (o.id = orgRes.insertId + i));

  // One shared request form for every bulk booking.
  await ensureBucket();
  const pdf = requestFormPdf(
    { organiser: 'Bulk Loader', company: 'Heron Venues', email: null, event: 'Generated booking', date: null, start: null, end: null, attendees: null, room: null, notes: 'Placeholder document shared by generated bookings.' },
    'standard',
  );
  const pdfKey = `orgs/${org.id}/requests/bulk/shared-request.pdf`;
  await putObject(pdfKey, pdf, 'application/pdf');

  // Spread the bookings over days, centred so about 70% are in the past.
  const slotsPerDay = rooms.length * 2;
  const days = Math.ceil(opts.count / slotsPerDay) + 1;
  const today = todayInTimezone(org.timezone);
  const firstDay = addDays(today, -Math.round(days * 0.7));
  const now = Date.now();

  const [maxRow] = await pool.query<any>('SELECT COALESCE(MAX(id), 0) AS m FROM bookings');
  const firstIdAfter = Number(maxRow[0].m);

  let made = 0;
  let skipped = 0;
  let batch: unknown[][] = [];
  const flush = async () => {
    if (!batch.length) return;
    await pool.query(`INSERT INTO bookings (${COLUMNS.join(', ')}) VALUES ?`, [batch]);
    batch = [];
  };

  outer: for (let d = 0; d < days + 30; d++) {
    const date = addDays(firstDay, d);
    for (const [ri, room] of rooms.entries()) {
      const template = DAY_TEMPLATES[(d + ri) % DAY_TEMPLATES.length]!;
      for (const [start, end] of template) {
        if (made >= opts.count) break outer;
        let t;
        try {
          t = resolveEventTimes(date, start, end, room.timezone);
        } catch (err) {
          if (err instanceof TimeRangeError) {
            skipped++;
            continue;
          }
          throw err;
        }
        const type = pick(EVENT_TYPES);
        const organiser = pick(organisers);
        const creator = pick(coordinators);
        const attendees = Math.max(5, Math.round(room.capacity * (0.3 + random() * 0.7)));
        const past = t.endAt.getTime() < now;
        const roll = random();
        let status: BookingStatus;
        if (past) status = roll < 0.75 ? 'completed' : roll < 0.85 ? 'cancelled' : roll < 0.95 ? 'declined' : 'confirmed';
        else status = roll < 0.5 ? 'confirmed' : roll < 0.75 ? 'held' : roll < 0.85 ? 'requested' : roll < 0.95 ? 'cancelled' : 'declined';
        // A believable timeline, every step in the past: requested, held, then decided.
        const DAY = 86_400_000;
        const lead = DAY * (7 + Math.floor(random() * 120));
        const createdAt = new Date(Math.min(now - 3_600_000 - random() * 45 * DAY, t.startAt.getTime() - lead));
        const after = (from: Date, maxDays: number) => new Date(from.getTime() + random() * Math.min(maxDays * DAY, (now - 60_000 - from.getTime()) * 0.9));
        const heldAt = status === 'requested' ? null : after(createdAt, 3);
        // Days from request to confirmation, for the report.
        const confirmedAt = heldAt && (status === 'confirmed' || status === 'completed' || (status === 'cancelled' && roll < 0.9)) ? after(heldAt, 10) : null;
        const cancelledAt = status === 'cancelled' ? after(confirmedAt ?? heldAt ?? createdAt, 5) : null;
        const completedAt = status === 'completed' ? new Date(Math.min(now - 60_000, t.endAt.getTime() + 86_400_000)) : null;
        const updatedAt = new Date(Math.max(createdAt.getTime(), heldAt?.getTime() ?? 0, confirmedAt?.getTime() ?? 0, cancelledAt?.getTime() ?? 0, completedAt?.getTime() ?? 0));
        batch.push([
          org.id, status, creator.id, organiser.id, room.id, room.venueId, `${pick(NAMES[type])}`, type, organiser.name, organiser.company, organiser.email,
          date, start, end, t.startAt, t.endAt, new Date(t.endAt.getTime() + changeover * 60_000), changeover, t.durationMinutes, attendees, room.name,
          'done', heldAt ? creator.id : null, heldAt, heldAt ? 'Default: one approval from any Manager' : null,
          status === 'declined' ? 'Not available for this event.' : null,
          status === 'cancelled' ? 'Cancelled by the organiser.' : null,
          confirmedAt,
          completedAt,
          cancelledAt,
          'seed', createdAt, null, updatedAt,
        ]);
        made++;
        if (batch.length >= 2000) {
          await flush();
          if (made % 20_000 === 0) console.log(`  ${made.toLocaleString('en')} bookings (${((Date.now() - started) / 1000).toFixed(0)}s)`);
        }
      }
    }
  }
  await flush();

  const [lastRow] = await pool.query<any>('SELECT COALESCE(MAX(id), 0) AS m FROM bookings');
  const lastId = Number(lastRow[0].m);
  const range = [org.id, firstIdAfter, lastId];
  console.log(`  bookings inserted; adding documents, approval rounds and history...`);

  // Documents: every bulk booking points at the shared form.
  await pool.query(
    `INSERT INTO booking_documents (booking_id, org_id, storage_key, filename, size_bytes, sha256, uploaded_by, page_count, created_at)
     SELECT id, org_id, ?, 'request.pdf', ?, ?, created_by, 1, created_at FROM bookings WHERE org_id = ? AND id > ? AND id <= ?`,
    [pdfKey, pdf.length, sha256(pdf), ...range],
  );

  // One approval round for every booking that was held.
  await pool.query(
    `INSERT INTO approval_rounds (booking_id, org_id, round_no, rule_name, outcome_type, required_approvals, approver_group, priority, status, held_by, opened_at, closed_at)
     SELECT id, org_id, 1, decided_rule_name, 'require_approval', 1, 'managers', 'normal',
       CASE WHEN status = 'held' THEN 'open'
            WHEN status = 'declined' THEN 'declined'
            WHEN confirmed_at IS NOT NULL THEN 'approved'
            ELSE 'cancelled' END,
       held_by, held_at,
       CASE WHEN status = 'held' THEN NULL ELSE COALESCE(confirmed_at, cancelled_at, held_at) END
     FROM bookings WHERE org_id = ? AND id > ? AND id <= ? AND held_at IS NOT NULL`,
    range,
  );
  await pool.query(
    `UPDATE bookings b JOIN approval_rounds r ON r.booking_id = b.id
       SET b.current_round_id = r.id, b.updated_at = b.updated_at
     WHERE b.org_id = ? AND b.id > ? AND b.id <= ?`,
    range,
  );
  // One Manager task per round, spread across the Managers.
  const managerIds = managers.map((m) => m.id);
  const managerCase = `CASE MOD(r.booking_id, ${managerIds.length}) ${managerIds.map((id, i) => `WHEN ${i} THEN ${id}`).join(' ')} END`;
  await pool.query(
    `INSERT INTO approval_tasks (round_id, booking_id, org_id, user_id, status, comment, decided_at, created_at)
     SELECT r.id, r.booking_id, r.org_id, ${managerCase},
       CASE r.status WHEN 'open' THEN 'pending' WHEN 'approved' THEN 'approved' WHEN 'declined' THEN 'declined' ELSE 'cancelled' END,
       CASE r.status WHEN 'declined' THEN 'Not available for this event.' ELSE NULL END,
       CASE WHEN r.status IN ('approved','declined') THEN r.closed_at ELSE NULL END,
       r.opened_at
     FROM approval_rounds r WHERE r.org_id = ? AND r.booking_id > ? AND r.booking_id <= ?`,
    range,
  );
  // A history entry so the detail page explains where the booking came from.
  await pool.query(
    `INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor_type, actor_id, actor_label, changes, created_at)
     SELECT org_id, 'booking', id, 'booking.imported', 'system', NULL, 'Large data loader', JSON_OBJECT('status', status), created_at
     FROM bookings WHERE org_id = ? AND id > ? AND id <= ?`,
    range,
  );

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`Loaded ${made.toLocaleString('en')} bookings into ${org.name} (org ${org.id}) across ${rooms.length} rooms in ${secs}s.${skipped ? ` Skipped ${skipped} slots that fall in a clock change.` : ''}`);
}
