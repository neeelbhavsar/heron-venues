import { Router } from 'express';
import { z } from 'zod';
import { exec, one, pool, query } from '../../db/pool.js';
import { listFiltersSchema } from '../../domain/bookings/repo.js';
import { getOrg } from '../../domain/orgs.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { enqueue } from '../../lib/queue.js';
import { getObjectStream } from '../../lib/storage.js';
import { addDays, addMonths, startOfMonth, todayInTimezone } from '../../lib/time.js';
import { actorOf, requireRole, requireUser, userOf } from '../auth.js';
import { idParam, isoDate, parse } from '../validate.js';

export const reportsRouter = Router();
reportsRouter.use(requireUser);

const range = z.object({ from: isoDate.optional(), to: isoDate.optional(), venue: z.coerce.number().int().positive().optional() });

/** Defaults to six months back and five ahead, by month, in the organisation's calendar. */
async function resolveRange(orgId: number, q: { from?: string; to?: string }) {
  const org = await getOrg(pool, orgId);
  const today = todayInTimezone(org.timezone);
  const from = q.from ?? addMonths(startOfMonth(today), -6);
  const to = q.to ?? addDays(addMonths(startOfMonth(today), 6), -1);
  if (from > to) throw badRequest('The start of the range must be before its end.');
  const months: string[] = [];
  for (let m = startOfMonth(from); m <= to && months.length < 60; m = addMonths(m, 1)) months.push(m.slice(0, 7));
  return { from, to, months, today };
}

const round1 = (n: unknown) => (n === null || n === undefined ? null : Math.round(Number(n) * 10) / 10);

/**
 * Booked hours per room per month: Confirmed and Completed bookings, counted
 * by real elapsed time (a night when the clocks change counts 1 hour more or
 * less). A booking counts in the month of its event date, in the venue's local calendar.
 */
reportsRouter.get('/booked-hours', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const q = parse(range, req.query);
  const { from, to, months } = await resolveRange(actor.orgId, q);
  const rows = await query<{ room_id: number; room: string; venue: string; month: string; minutes: number; n: number }>(
    pool,
    `SELECT b.room_id, r.name AS room, v.name AS venue, DATE_FORMAT(b.event_date, '%Y-%m') AS month, SUM(b.duration_minutes) AS minutes, COUNT(*) AS n
     FROM bookings b JOIN rooms r ON r.id = b.room_id JOIN venues v ON v.id = b.venue_id
     WHERE b.org_id = ? AND b.status IN ('confirmed','completed') AND b.event_date BETWEEN ? AND ? ${q.venue ? 'AND b.venue_id = ?' : ''}
     GROUP BY b.room_id, r.name, v.name, month ORDER BY v.name, r.name, month`,
    [actor.orgId, from, to, ...(q.venue ? [q.venue] : [])],
  );
  const rooms = new Map<number, { room_id: number; room: string; venue: string; months: Record<string, number>; bookings: number; total_hours: number }>();
  for (const r of rows) {
    const entry = rooms.get(r.room_id) ?? { room_id: r.room_id, room: r.room, venue: r.venue, months: {}, bookings: 0, total_hours: 0 };
    const hours = Number(r.minutes) / 60;
    entry.months[r.month] = Math.round(hours * 100) / 100;
    entry.bookings += Number(r.n);
    entry.total_hours = Math.round((entry.total_hours + hours) * 100) / 100;
    rooms.set(r.room_id, entry);
  }
  const totals: Record<string, number> = {};
  for (const m of months) totals[m] = Math.round([...rooms.values()].reduce((s, r) => s + (r.months[m] ?? 0), 0) * 100) / 100;
  res.json({ from, to, months, rooms: [...rooms.values()], totals });
});

/** Number of bookings by event type, per month of the event date. */
reportsRouter.get('/event-types', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const q = parse(range, req.query);
  const { from, to, months } = await resolveRange(actor.orgId, q);
  const rows = await query<{ month: string; event_type: string | null; n: number }>(
    pool,
    `SELECT DATE_FORMAT(event_date, '%Y-%m') AS month, event_type, COUNT(*) AS n FROM bookings
     WHERE org_id = ? AND event_date BETWEEN ? AND ? ${q.venue ? 'AND venue_id = ?' : ''}
     GROUP BY month, event_type ORDER BY month`,
    [actor.orgId, from, to, ...(q.venue ? [q.venue] : [])],
  );
  const byMonth: Record<string, Record<string, number>> = {};
  for (const m of months) byMonth[m] = {};
  const totals: Record<string, number> = {};
  for (const r of rows) {
    const type = r.event_type ?? 'unknown';
    (byMonth[r.month] ??= {})[type] = Number(r.n);
    totals[type] = (totals[type] ?? 0) + Number(r.n);
  }
  res.json({ from, to, months, by_month: byMonth, totals });
});

/** Average days from Requested (upload) to Confirmed, for bookings confirmed in the range. */
reportsRouter.get('/time-to-confirm', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const q = parse(range, req.query);
  const { from, to } = await resolveRange(actor.orgId, q);
  const params = [actor.orgId, `${from} 00:00:00`, `${addDays(to, 1)} 00:00:00`, ...(q.venue ? [q.venue] : [])];
  const where = `org_id = ? AND confirmed_at >= ? AND confirmed_at < ? ${q.venue ? 'AND venue_id = ?' : ''}`;
  const days = 'TIMESTAMPDIFF(SECOND, created_at, confirmed_at) / 86400';
  const [overall, monthly] = await Promise.all([
    one<{ n: number; avg_days: number | null; min_days: number | null; max_days: number | null }>(
      pool,
      `SELECT COUNT(*) AS n, AVG(${days}) AS avg_days, MIN(${days}) AS min_days, MAX(${days}) AS max_days FROM bookings WHERE ${where}`,
      params,
    ),
    query<{ month: string; n: number; avg_days: number }>(
      pool,
      `SELECT DATE_FORMAT(confirmed_at, '%Y-%m') AS month, COUNT(*) AS n, AVG(${days}) AS avg_days FROM bookings WHERE ${where} GROUP BY month ORDER BY month`,
      params,
    ),
  ]);
  res.json({
    from,
    to,
    count: Number(overall?.n ?? 0),
    average_days: round1(overall?.avg_days),
    min_days: round1(overall?.min_days),
    max_days: round1(overall?.max_days),
    months: monthly.map((m) => ({ month: m.month, count: Number(m.n), average_days: round1(m.avg_days) })),
  });
});

// --- CSV exports (every role; an export contains only what its user can see) -----

reportsRouter.post('/exports', async (req, res) => {
  const actor = actorOf(req);
  const user = userOf(req);
  const filters = parse(listFiltersSchema, req.body?.filters ?? {});
  const running = await one<{ n: number }>(pool, "SELECT COUNT(*) AS n FROM exports WHERE user_id = ? AND status IN ('queued','running')", [user.id]);
  if (Number(running?.n) >= 3) throw badRequest('You already have exports in progress. Wait for them to finish.');
  const r = await exec(pool, 'INSERT INTO exports (org_id, user_id, filters) VALUES (?, ?, ?)', [actor.orgId, user.id, JSON.stringify(filters)]);
  await enqueue('export', 'csv', { exportId: r.insertId }, { attempts: 2 });
  res.status(202).json({ id: r.insertId });
});

reportsRouter.get('/exports', async (req, res) => {
  const rows = await query(pool, 'SELECT id, filters, status, row_count, error, created_at, finished_at FROM exports WHERE user_id = ? ORDER BY id DESC LIMIT 20', [userOf(req).id]);
  res.json({ exports: rows });
});

reportsRouter.get('/exports/:id/download', async (req, res) => {
  const row = await one<{ storage_key: string | null; status: string }>(pool, 'SELECT storage_key, status FROM exports WHERE id = ? AND user_id = ?', [idParam(req), userOf(req).id]);
  if (!row) throw notFound('Export');
  if (row.status !== 'done' || !row.storage_key) throw badRequest('This export is not ready yet.');
  const obj = await getObjectStream(row.storage_key);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bookings-export-${req.params.id}.csv"`);
  if (obj.length) res.setHeader('Content-Length', String(obj.length));
  obj.body.pipe(res);
});
