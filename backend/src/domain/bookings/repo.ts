import { z } from 'zod';
import { one, query, type Db } from '../../db/pool.js';
import type { Actor } from '../../lib/actor.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { EVENT_TYPES, STATUSES, type BookingRow } from '../types.js';

/** Task states that mean "this booking is (or was) in front of this approver". */
export const VISIBLE_TASK_STATUSES = "('pending','approved','declined','returned')";

/**
 * SQL restricting bookings to those the actor may see. Always includes the org.
 * Managers see bookings waiting for them and ones they have already decided.
 */
export function visibilityClause(actor: Actor): { sql: string; params: unknown[] } {
  if (actor.type === 'user' && actor.role === 'manager') {
    return {
      sql: `b.org_id = ? AND EXISTS (SELECT 1 FROM approval_tasks vt WHERE vt.booking_id = b.id AND vt.user_id = ? AND vt.status IN ${VISIBLE_TASK_STATUSES})`,
      params: [actor.orgId, actor.id],
    };
  }
  return { sql: 'b.org_id = ?', params: [actor.orgId] };
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const csv = <T extends z.ZodTypeAny>(item: T) =>
  z
    .union([z.string(), z.array(z.string())])
    .transform((v) => (Array.isArray(v) ? v : v.split(',')).map((s) => s.trim()).filter(Boolean))
    .pipe(z.array(item));
const flag = z
  .union([z.literal('true'), z.literal('false'), z.boolean()])
  .transform((v) => v === true || v === 'true')
  .optional();

export const listFiltersSchema = z.object({
  status: csv(z.enum(STATUSES)).optional(),
  venue: z.coerce.number().int().positive().optional(),
  room: z.coerce.number().int().positive().optional(),
  approver: z.coerce.number().int().positive().optional(),
  organiser: z.coerce.number().int().positive().optional(),
  event_type: z.enum(EVENT_TYPES).optional(),
  /** Event date range, in each venue's local calendar. */
  from: isoDate.optional(),
  to: isoDate.optional(),
  waiting_for_me: flag,
  processing: z.enum(['pending', 'processing', 'done', 'failed']).optional(),
  q: z.string().trim().max(200).optional(),
});
export type ListFilters = z.infer<typeof listFiltersSchema>;

export const SORT_COLUMNS = {
  start_at: 'b.start_at',
  updated_at: 'b.updated_at',
  created_at: 'b.id',
  event_name: 'b.event_name',
  status: 'b.status',
  expected_attendees: 'b.expected_attendees',
} as const;
export type SortKey = keyof typeof SORT_COLUMNS;

export function buildWhere(actor: Actor, f: ListFilters): { sql: string; params: unknown[] } {
  const vis = visibilityClause(actor);
  const parts = [vis.sql];
  const params = [...vis.params];
  const add = (sql: string, ...p: unknown[]) => {
    parts.push(sql);
    params.push(...p);
  };
  if (f.status?.length) add('b.status IN (?)', f.status);
  if (f.venue) add('b.venue_id = ?', f.venue);
  if (f.room) add('b.room_id = ?', f.room);
  if (f.organiser) add('b.organiser_id = ?', f.organiser);
  if (f.event_type) add('b.event_type = ?', f.event_type);
  if (f.from) add('b.event_date >= ?', f.from);
  if (f.to) add('b.event_date <= ?', f.to);
  if (f.processing) add('b.processing_status = ?', f.processing);
  if (f.approver) {
    add(`EXISTS (SELECT 1 FROM approval_tasks at1 WHERE at1.booking_id = b.id AND at1.user_id = ? AND at1.status IN ${VISIBLE_TASK_STATUSES})`, f.approver);
  }
  if (f.waiting_for_me && actor.type === 'user') {
    add("EXISTS (SELECT 1 FROM approval_tasks wt WHERE wt.booking_id = b.id AND wt.user_id = ? AND wt.status = 'pending')", actor.id);
  }
  if (f.q) {
    const like = `%${f.q.replace(/[%_\\]/g, '\\$&')}%`;
    const asId = /^#?\d+$/.test(f.q) ? Number(f.q.replace('#', '')) : 0;
    add('(b.id = ? OR b.event_name LIKE ? OR b.organiser_name LIKE ? OR b.company LIKE ? OR b.external_ref = ?)', asId, like, like, like, f.q);
  }
  return { sql: parts.join(' AND '), params };
}

export const LIST_SELECT = `
  SELECT b.*, r.name AS room_name, r.capacity AS room_capacity, v.name AS venue_name, v.timezone AS venue_timezone, v.city AS venue_city,
    o.name AS organiser_link_name, o.company AS organiser_link_company, o.email AS organiser_link_email,
    hb.name AS held_by_name, cb.name AS created_by_name, ak.name AS created_by_key_name, ar.priority AS round_priority, ar.status AS round_status
  FROM bookings b
  LEFT JOIN rooms r ON r.id = b.room_id
  LEFT JOIN venues v ON v.id = b.venue_id
  LEFT JOIN organisers o ON o.id = b.organiser_id
  LEFT JOIN users hb ON hb.id = b.held_by
  LEFT JOIN users cb ON cb.id = b.created_by
  LEFT JOIN api_keys ak ON ak.id = b.created_by_key
  LEFT JOIN approval_rounds ar ON ar.id = b.current_round_id`;

export interface ListRow extends BookingRow {
  room_name: string | null;
  room_capacity: number | null;
  venue_name: string | null;
  venue_timezone: string | null;
  venue_city: string | null;
  organiser_link_name: string | null;
  organiser_link_company: string | null;
  organiser_link_email: string | null;
  held_by_name: string | null;
  created_by_name: string | null;
  created_by_key_name: string | null;
  round_priority: string | null;
  round_status: string | null;
}

export async function listBookings(
  db: Db,
  actor: Actor,
  filters: ListFilters,
  opts: { sort: SortKey; dir: 'asc' | 'desc'; page: number; pageSize: number },
): Promise<{ rows: ListRow[]; total: number }> {
  const where = buildWhere(actor, filters);
  const col = SORT_COLUMNS[opts.sort];
  const dir = opts.dir === 'asc' ? 'ASC' : 'DESC';
  const offset = (opts.page - 1) * opts.pageSize;
  // Page ids first on the narrow table, then join only those rows.
  const ids = await query<{ id: number }>(
    db,
    `SELECT b.id FROM bookings b WHERE ${where.sql} ORDER BY ${col} ${dir}, b.id ${dir} LIMIT ? OFFSET ?`,
    [...where.params, opts.pageSize, offset],
  );
  const [rows, countRow] = await Promise.all([
    ids.length
      ? query<ListRow>(db, `${LIST_SELECT} WHERE b.id IN (?) ORDER BY ${col} ${dir}, b.id ${dir}`, [ids.map((r) => r.id)])
      : Promise.resolve([]),
    one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM bookings b WHERE ${where.sql}`, where.params),
  ]);
  return { rows, total: Number(countRow?.n ?? 0) };
}

export async function lockBooking(db: Db, orgId: number, id: number): Promise<BookingRow> {
  const row = await one<BookingRow>(db, 'SELECT * FROM bookings WHERE id = ? AND org_id = ? FOR UPDATE', [id, orgId]);
  if (!row) throw notFound('Booking');
  return row;
}

export async function loadBookingView(db: Db, orgId: number, id: number): Promise<ListRow> {
  const row = await one<ListRow>(db, `${LIST_SELECT} WHERE b.id = ? AND b.org_id = ?`, [id, orgId]);
  if (!row) throw notFound('Booking');
  return row;
}

export async function canView(db: Db, actor: Actor, booking: Pick<BookingRow, 'id' | 'org_id'>): Promise<boolean> {
  if (booking.org_id !== actor.orgId) return false;
  if (actor.type !== 'user' || actor.role !== 'manager') return true;
  const t = await one(db, `SELECT 1 AS ok FROM approval_tasks WHERE booking_id = ? AND user_id = ? AND status IN ${VISIBLE_TASK_STATUSES} LIMIT 1`, [
    booking.id,
    actor.id,
  ]);
  return !!t;
}

/** Loads a booking the actor may view, or 404s (never reveals that it exists). */
export async function viewableBooking(db: Db, actor: Actor, id: number): Promise<ListRow> {
  const row = await loadBookingView(db, actor.orgId, id);
  if (!(await canView(db, actor, row))) throw notFound('Booking');
  return row;
}

/** Coordinators and Admins manage bookings (as do read-write API keys, for the actions the API offers). */
export function assertCanManage(actor: Actor): void {
  if (actor.type === 'user' && (actor.role === 'coordinator' || actor.role === 'admin')) return;
  if (actor.type === 'api_key' && actor.access === 'read_write') return;
  throw forbidden('Only Coordinators and Admins can do this.');
}

export interface Conflict {
  id: number;
  event_name: string | null;
  status: string;
  start_at: Date;
  end_at: Date;
  occupied_until: Date;
}

/**
 * Held or Confirmed bookings whose occupancy [start, end + changeover) overlaps
 * [startAt, occupiedUntil). Touching ends are fine: a booking may start exactly
 * when the previous one's changeover ends.
 */
export async function findConflicts(db: Db, roomId: number, startAt: Date, occupiedUntil: Date, excludeId?: number): Promise<Conflict[]> {
  return query<Conflict>(
    db,
    `SELECT id, event_name, status, start_at, end_at, occupied_until FROM bookings
     WHERE room_id = ? AND status IN ('held','confirmed') AND start_at < ? AND occupied_until > ? AND id <> ?
     ORDER BY start_at LIMIT 10`,
    [roomId, occupiedUntil, startAt, excludeId ?? 0],
  );
}

export interface RoomRow {
  id: number;
  org_id: number;
  venue_id: number;
  name: string;
  capacity: number;
  archived_at: Date | null;
  venue_name: string;
  timezone: string;
}

export async function getRoom(db: Db, orgId: number, roomId: number, lock = false): Promise<RoomRow | undefined> {
  if (lock) {
    // Serialises every hold / reschedule into this room across all API instances.
    await one(db, 'SELECT id FROM rooms WHERE id = ? AND org_id = ? FOR UPDATE', [roomId, orgId]);
  }
  return one<RoomRow>(
    db,
    'SELECT r.id, r.org_id, r.venue_id, r.name, r.capacity, r.archived_at, v.name AS venue_name, v.timezone FROM rooms r JOIN venues v ON v.id = r.venue_id WHERE r.id = ? AND r.org_id = ?',
    [roomId, orgId],
  );
}
