import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { exec, one, pool, query } from '../db/pool.js';
import { toPublicBooking } from '../domain/bookings/dto.js';
import { LIST_SELECT, loadBookingView, type ListRow } from '../domain/bookings/repo.js';
import { cancelBooking, checkAvailability, createBooking } from '../domain/bookings/service.js';
import { STATUSES } from '../domain/types.js';
import { sha256 } from '../lib/crypto.js';
import { badRequest, forbidden, HttpError, notFound } from '../lib/errors.js';
import { isoInZone, toSqlUtc } from '../lib/time.js';
import { openApiSpec } from './openapi.js';
import { hitRateLimit } from './rateLimit.js';
import { pdfUpload } from './upload.js';
import { idParam, parse } from './validate.js';

/**
 * Partner API, authenticated with "Authorization: Bearer <key>". Each key has
 * its own per-minute limit (default 120), shared across every API instance
 * through Redis. Times are ISO 8601 with a UTC offset; responses use the
 * venue's own offset so partners also see local time.
 */
export const publicApi = Router();

publicApi.get('/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});

async function apiKeyAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const header = req.get('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  if (!token) throw new HttpError(401, 'unauthorized', 'Send your API key as "Authorization: Bearer <key>".');
  const key = await one<{ id: number; org_id: number; name: string; access: 'read' | 'read_write'; rate_limit_per_minute: number; created_by: number; last_used_at: Date | null }>(
    pool,
    'SELECT id, org_id, name, access, rate_limit_per_minute, created_by, last_used_at FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL',
    [sha256(token)],
  );
  if (!key) throw new HttpError(401, 'unauthorized', 'This API key is not valid or has been revoked.');

  const rl = await hitRateLimit(`api:${key.id}`, key.rate_limit_per_minute);
  res.setHeader('X-RateLimit-Limit', String(rl.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));
  res.setHeader('X-RateLimit-Reset', String(rl.resetSeconds));
  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.resetSeconds));
    throw new HttpError(429, 'rate_limited', `Rate limit of ${rl.limit} requests per minute exceeded. Retry in ${rl.resetSeconds}s.`);
  }
  if (!key.last_used_at || Date.now() - new Date(key.last_used_at).getTime() > 60_000) {
    exec(pool, 'UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [key.id]).catch(() => undefined);
  }
  req.actor = { type: 'api_key', id: key.id, orgId: key.org_id, name: key.name, access: key.access, createdBy: key.created_by };
  next();
}

function requireWrite(req: Request, _res: Response, next: NextFunction) {
  if (req.actor?.type !== 'api_key' || req.actor.access !== 'read_write') throw forbidden('This API key is read-only.');
  next();
}

publicApi.use(apiKeyAuth);

interface Cursor {
  u: string; // updated_at, ISO
  i: number; // id
}
const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');
function decodeCursor(s: string): Cursor {
  try {
    const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Cursor;
    if (typeof c.u !== 'string' || !Number.isInteger(c.i)) throw new Error();
    return c;
  } catch {
    throw badRequest('Invalid cursor.');
  }
}

const offsetDateTime = z.string().datetime({ offset: true, message: 'Use ISO 8601 with a UTC offset, e.g. 2026-11-14T09:00:00+01:00' });

/** Ordered by (updated_at, id) so "changed since" sync can page through without gaps. */
publicApi.get('/bookings', async (req, res) => {
  const actor = req.actor!;
  const q = parse(
    z.object({
      state: z
        .string()
        .transform((v) => v.split(',').map((s) => s.trim()))
        .pipe(z.array(z.enum(STATUSES)))
        .optional(),
      room_id: z.coerce.number().int().positive().optional(),
      changed_since: offsetDateTime.optional(),
      limit: z.coerce.number().int().min(1).max(200).default(50),
      cursor: z.string().optional(),
    }),
    req.query,
  );
  const where = ['b.org_id = ?'];
  const params: unknown[] = [actor.orgId];
  if (q.state?.length) where.push('b.status IN (?)'), params.push(q.state);
  if (q.room_id) where.push('b.room_id = ?'), params.push(q.room_id);
  if (q.changed_since) where.push('b.updated_at >= ?'), params.push(toSqlUtc(new Date(q.changed_since)));
  if (q.cursor) {
    const c = decodeCursor(q.cursor);
    const t = toSqlUtc(new Date(c.u));
    where.push('(b.updated_at > ? OR (b.updated_at = ? AND b.id > ?))');
    params.push(t, t, c.i);
  }
  const rows = await query<ListRow>(pool, `${LIST_SELECT} WHERE ${where.join(' AND ')} ORDER BY b.updated_at ASC, b.id ASC LIMIT ?`, [...params, q.limit + 1]);
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  res.json({
    data: page.map(toPublicBooking),
    next_cursor: rows.length > q.limit && last ? encodeCursor({ u: new Date(last.updated_at).toISOString(), i: Number(last.id) }) : null,
  });
});

publicApi.get('/bookings/:id', async (req, res) => {
  res.json({ data: toPublicBooking(await loadBookingView(pool, req.actor!.orgId, idParam(req))) });
});

publicApi.post('/bookings', requireWrite, pdfUpload.single('file'), async (req, res) => {
  const actor = req.actor!;
  const body = parse(z.object({ external_reference: z.string().trim().max(255).optional() }), req.body ?? {});
  const id = await createBooking(actor, {
    file: req.file?.buffer,
    filename: req.file?.originalname ?? 'request.pdf',
    externalRef: body.external_reference || null,
  });
  res.status(201).json({ data: toPublicBooking(await loadBookingView(pool, actor.orgId, id)) });
});

publicApi.post('/bookings/:id/cancel', requireWrite, async (req, res) => {
  const actor = req.actor!;
  const id = idParam(req);
  const body = parse(z.object({ reason: z.string().trim().min(1, 'Give a reason').max(5000) }), req.body);
  await cancelBooking(actor, id, body.reason);
  res.json({ data: toPublicBooking(await loadBookingView(pool, actor.orgId, id)) });
});

publicApi.get('/rooms', async (req, res) => {
  const rows = await query<any>(
    pool,
    `SELECT r.id, r.name, r.capacity, v.id AS venue_id, v.name AS venue_name, v.city, v.timezone
     FROM rooms r JOIN venues v ON v.id = r.venue_id WHERE r.org_id = ? AND r.archived_at IS NULL AND v.archived_at IS NULL ORDER BY v.name, r.name`,
    [req.actor!.orgId],
  );
  res.json({
    data: rows.map((r) => ({ id: r.id, name: r.name, capacity: r.capacity, venue: { id: r.venue_id, name: r.venue_name, city: r.city, timezone: r.timezone } })),
  });
});

/** Is the room free from start to end (plus the organisation's changeover)? */
publicApi.get('/rooms/:id/availability', async (req, res) => {
  const actor = req.actor!;
  const q = parse(z.object({ start: offsetDateTime, end: offsetDateTime }), req.query);
  const roomId = idParam(req);
  const start = new Date(q.start);
  const end = new Date(q.end);
  const { room, org, until, conflicts } = await checkAvailability(actor.orgId, roomId, start, end);
  if (!room) throw notFound('Room');
  const tz = room.timezone;
  res.json({
    data: {
      room: { id: room.id, name: room.name, capacity: room.capacity, venue: { id: room.venue_id, name: room.venue_name, timezone: tz } },
      available: conflicts.length === 0,
      requested: { start: isoInZone(start, tz), end: isoInZone(end, tz), occupied_until: isoInZone(until, tz), changeover_minutes: org.changeover_minutes },
      conflicts: conflicts.map((c) => ({
        booking_id: Number(c.id),
        status: c.status,
        start: isoInZone(c.start_at, tz),
        end: isoInZone(c.end_at, tz),
        occupied_until: isoInZone(c.occupied_until, tz),
      })),
    },
  });
});

publicApi.use((_req, _res) => {
  throw notFound('Endpoint');
});
