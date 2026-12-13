import { Router } from 'express';
import { z } from 'zod';
import { exec, one, pool, query, tx } from '../../db/pool.js';
import { audit, diff } from '../../lib/audit.js';
import { badRequest, invalidTransition, notFound, staleVersion } from '../../lib/errors.js';
import { emitToOrg } from '../../lib/realtime.js';
import { addDays, isoInZone, isValidTimezone, localParts, startOfLocalDay, startOfWeek, todayInTimezone } from '../../lib/time.js';
import { actorOf, requireRole, requireUser, userOf } from '../auth.js';
import { idParam, isoDate, parse } from '../validate.js';

export const venuesRouter = Router();
venuesRouter.use(requireUser);

const timezone = z.string().refine(isValidTimezone, 'Unknown timezone (use an IANA name such as Europe/London)');

/** Venues with their rooms. Everyone in the organisation can read these (for pickers and filters). */
venuesRouter.get('/', async (req, res) => {
  const orgId = userOf(req).org_id;
  const { include_archived } = parse(z.object({ include_archived: z.enum(['true', 'false']).optional() }), req.query);
  const all = include_archived === 'true';
  const [venues, rooms] = await Promise.all([
    query(pool, `SELECT id, name, city, timezone, archived_at, version FROM venues WHERE org_id = ? ${all ? '' : 'AND archived_at IS NULL'} ORDER BY name`, [orgId]),
    query(pool, `SELECT id, venue_id, name, capacity, archived_at, version FROM rooms WHERE org_id = ? ${all ? '' : 'AND archived_at IS NULL'} ORDER BY name`, [orgId]),
  ]);
  res.json({ venues: venues.map((v: any) => ({ ...v, rooms: rooms.filter((r: any) => r.venue_id === v.id) })) });
});

const venueInput = z.object({
  name: z.string().trim().min(1).max(200),
  city: z.string().trim().max(120).nullish(),
  timezone,
});

venuesRouter.post('/', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const body = parse(venueInput, req.body);
  const id = await tx(async (conn) => {
    const r = await exec(conn, 'INSERT INTO venues (org_id, name, city, timezone) VALUES (?, ?, ?, ?)', [actor.orgId, body.name, body.city ?? null, body.timezone]);
    await audit(conn, actor, 'venue', r.insertId, 'venue.created', body);
    return r.insertId;
  });
  emitToOrg(actor.orgId, 'venues:changed', {});
  res.status(201).json({ id });
});

venuesRouter.patch('/:id', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const id = idParam(req);
  const body = parse(venueInput.partial().extend({ version: z.number().int(), archived: z.boolean().optional() }), req.body);
  await tx(async (conn) => {
    const before = await one<any>(conn, 'SELECT * FROM venues WHERE id = ? AND org_id = ? FOR UPDATE', [id, actor.orgId]);
    if (!before) throw notFound('Venue');
    if (before.version !== body.version) throw staleVersion({ currentVersion: before.version });
    const set: Record<string, unknown> = {};
    for (const k of ['name', 'city', 'timezone'] as const) if (body[k] !== undefined) set[k] = body[k];
    if (set.timezone && set.timezone !== before.timezone) {
      // Held and confirmed bookings were checked for clashes in the old timezone.
      const live = await one<{ n: number }>(conn, "SELECT COUNT(*) AS n FROM bookings WHERE venue_id = ? AND status IN ('held','confirmed')", [id]);
      if (Number(live?.n)) throw invalidTransition(`This venue has ${live!.n} held or confirmed bookings; its timezone can't change while they are live.`);
      // Requested bookings are re-timed when they are next saved or held; clear their derived instants now.
      await exec(conn, "UPDATE bookings SET start_at = NULL, end_at = NULL, occupied_until = NULL, duration_minutes = NULL, version = version + 1 WHERE venue_id = ? AND status = 'requested'", [id]);
    }
    if (body.archived !== undefined) set.archived_at = body.archived ? new Date() : null;
    const changes = diff(before, set, ['name', 'city', 'timezone']);
    if (body.archived !== undefined && !!before.archived_at !== body.archived) changes.archived = { from: !!before.archived_at, to: body.archived };
    if (!Object.keys(changes).length) return;
    await exec(conn, `UPDATE venues SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')}, version = version + 1 WHERE id = ?`, [...Object.values(set), id]);
    await audit(conn, actor, 'venue', id, 'venue.updated', changes);
  });
  emitToOrg(actor.orgId, 'venues:changed', {});
  res.json({ ok: true });
});

const roomInput = z.object({
  venue_id: z.number().int().positive(),
  name: z.string().trim().min(1).max(200),
  capacity: z.number().int().min(1).max(100_000),
});

venuesRouter.post('/rooms', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const body = parse(roomInput, req.body);
  const venue = await one(pool, 'SELECT id FROM venues WHERE id = ? AND org_id = ?', [body.venue_id, actor.orgId]);
  if (!venue) throw badRequest('Choose one of your venues.');
  const id = await tx(async (conn) => {
    const r = await exec(conn, 'INSERT INTO rooms (org_id, venue_id, name, capacity) VALUES (?, ?, ?, ?)', [actor.orgId, body.venue_id, body.name, body.capacity]);
    await audit(conn, actor, 'room', r.insertId, 'room.created', body);
    return r.insertId;
  });
  emitToOrg(actor.orgId, 'venues:changed', {});
  res.status(201).json({ id });
});

venuesRouter.patch('/rooms/:id', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const id = idParam(req);
  const body = parse(
    z.object({ version: z.number().int(), name: z.string().trim().min(1).max(200).optional(), capacity: z.number().int().min(1).max(100_000).optional(), archived: z.boolean().optional() }),
    req.body,
  );
  await tx(async (conn) => {
    const before = await one<any>(conn, 'SELECT * FROM rooms WHERE id = ? AND org_id = ? FOR UPDATE', [id, actor.orgId]);
    if (!before) throw notFound('Room');
    if (before.version !== body.version) throw staleVersion({ currentVersion: before.version });
    const set: Record<string, unknown> = {};
    if (body.name !== undefined) set.name = body.name;
    if (body.capacity !== undefined) set.capacity = body.capacity;
    if (body.archived === true && !before.archived_at) {
      const live = await one<{ n: number }>(conn, "SELECT COUNT(*) AS n FROM bookings WHERE room_id = ? AND status IN ('held','confirmed') AND end_at > CURRENT_TIMESTAMP(3)", [id]);
      if (Number(live?.n)) throw invalidTransition(`${before.name} has ${live!.n} upcoming held or confirmed bookings. Move or cancel them first.`);
      set.archived_at = new Date();
    } else if (body.archived === false) set.archived_at = null;
    const changes = diff(before, set, ['name', 'capacity']);
    if (body.archived !== undefined && !!before.archived_at !== body.archived) changes.archived = { from: !!before.archived_at, to: body.archived };
    if (!Object.keys(changes).length) return;
    await exec(conn, `UPDATE rooms SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')}, version = version + 1 WHERE id = ?`, [...Object.values(set), id]);
    await audit(conn, actor, 'room', id, 'room.updated', changes);
  });
  emitToOrg(actor.orgId, 'venues:changed', {});
  res.json({ ok: true });
});

// --- calendar ------------------------------------------------------------------

/**
 * A week of one room (or every room of a venue), in the venue's local time.
 * The week runs Monday to Sunday; days are local calendar days, so a week with a
 * clock change is 167 or 169 hours long.
 */
venuesRouter.get('/calendar', requireRole('coordinator', 'admin'), async (req, res) => {
  const actor = actorOf(req);
  const q = parse(
    z.object({ room_id: z.coerce.number().int().positive().optional(), venue_id: z.coerce.number().int().positive().optional(), week: isoDate.optional() }).refine((v) => v.room_id || v.venue_id, 'Choose a room or a venue'),
    req.query,
  );
  const venue = q.room_id
    ? await one<any>(pool, 'SELECT v.* FROM rooms r JOIN venues v ON v.id = r.venue_id WHERE r.id = ? AND r.org_id = ?', [q.room_id, actor.orgId])
    : await one<any>(pool, 'SELECT * FROM venues WHERE id = ? AND org_id = ?', [q.venue_id, actor.orgId]);
  if (!venue) throw notFound(q.room_id ? 'Room' : 'Venue');
  const tz = venue.timezone as string;
  const monday = startOfWeek(q.week ?? todayInTimezone(tz));
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const from = startOfLocalDay(monday, tz);
  const to = startOfLocalDay(addDays(monday, 7), tz);
  const rooms = await query<any>(
    pool,
    `SELECT id, name, capacity FROM rooms WHERE org_id = ? AND ${q.room_id ? 'id = ?' : 'venue_id = ? AND archived_at IS NULL'} ORDER BY name`,
    [actor.orgId, q.room_id ?? venue.id],
  );
  const bookings = rooms.length
    ? await query<any>(
        pool,
        `SELECT b.id, b.room_id, b.status, b.event_name, b.event_type, b.expected_attendees, b.organiser_name, b.company, b.event_date, b.start_time, b.end_time,
           b.start_at, b.end_at, b.occupied_until, b.changeover_minutes, b.duration_minutes, b.version
         FROM bookings b WHERE b.room_id IN (?) AND b.status IN ('held','confirmed','completed') AND b.start_at < ? AND b.occupied_until > ?
         ORDER BY b.start_at LIMIT 2000`,
        [rooms.map((r) => r.id), to, from],
      )
    : [];
  res.json({
    venue: { id: venue.id, name: venue.name, city: venue.city, timezone: tz },
    rooms,
    week: monday,
    days,
    range: { from: isoInZone(from, tz), to: isoInZone(to, tz) },
    bookings: bookings.map((b) => {
      const s = localParts(b.start_at, tz);
      const e = localParts(b.end_at, tz);
      const o = localParts(b.occupied_until, tz);
      return {
        id: Number(b.id),
        room_id: b.room_id,
        status: b.status,
        event_name: b.event_name,
        event_type: b.event_type,
        expected_attendees: b.expected_attendees,
        organiser_name: b.organiser_name,
        company: b.company,
        start: isoInZone(b.start_at, tz),
        end: isoInZone(b.end_at, tz),
        occupied_until: isoInZone(b.occupied_until, tz),
        local: { start_date: s.date, start_time: s.time, end_date: e.date, end_time: e.time, until_date: o.date, until_time: o.time },
        duration_minutes: b.duration_minutes,
        changeover_minutes: b.changeover_minutes,
        version: b.version,
      };
    }),
  });
});
