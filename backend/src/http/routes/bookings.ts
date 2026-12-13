import { Router } from 'express';
import { z } from 'zod';
import { exec, one, pool, query } from '../../db/pool.js';
import { toDetail, toListItem } from '../../domain/bookings/dto.js';
import { listBookings, listFiltersSchema, SORT_COLUMNS, viewableBooking, type SortKey } from '../../domain/bookings/repo.js';
import {
  cancelBooking,
  completeBooking,
  createBooking,
  decideApproval,
  placeHold,
  reassignApproval,
  retryProcessing,
  updateBooking,
} from '../../domain/bookings/service.js';
import { emailMention } from '../../domain/notifications.js';
import { EVENT_TYPES } from '../../domain/types.js';
import { badRequest, notFound } from '../../lib/errors.js';
import { emitBookingChanged, emitToUser } from '../../lib/realtime.js';
import { getObjectStream } from '../../lib/storage.js';
import { actorOf, requireRole, requireUser, userOf } from '../auth.js';
import { pdfUpload } from '../upload.js';
import { idParam, isoDate, pageSchema, parse } from '../validate.js';

export const bookingsRouter = Router();
bookingsRouter.use(requireUser);

const listQuery = listFiltersSchema.merge(pageSchema).extend({
  sort: z.enum(Object.keys(SORT_COLUMNS) as [SortKey, ...SortKey[]]).default('start_at'),
  dir: z.enum(['asc', 'desc']).default('desc'),
});

bookingsRouter.get('/', async (req, res) => {
  const q = parse(listQuery, req.query);
  const { rows, total } = await listBookings(pool, actorOf(req), q, { sort: q.sort, dir: q.dir, page: q.page, pageSize: q.page_size });
  res.json({ items: rows.map(toListItem), total, page: q.page, page_size: q.page_size });
});

bookingsRouter.post('/', requireRole('coordinator', 'admin'), pdfUpload.single('file'), async (req, res) => {
  const body = parse(z.object({ external_ref: z.string().trim().max(255).optional() }), req.body ?? {});
  const id = await createBooking(actorOf(req), {
    file: req.file?.buffer,
    filename: req.file?.originalname ?? 'request.pdf',
    externalRef: body.external_ref || null,
  });
  res.status(201).json({ id });
});

bookingsRouter.get('/:id', async (req, res) => {
  const actor = actorOf(req);
  const user = userOf(req);
  const id = idParam(req);
  const row = await viewableBooking(pool, actor, id);
  const [documents, rounds, tasks] = await Promise.all([
    query(
      pool,
      `SELECT d.id, d.filename, d.size_bytes, d.page_count, d.created_at, u.name AS uploaded_by_name, k.name AS uploaded_by_key_name
       FROM booking_documents d LEFT JOIN users u ON u.id = d.uploaded_by LEFT JOIN api_keys k ON k.id = d.uploaded_by_key
       WHERE d.booking_id = ? ORDER BY d.id DESC`,
      [id],
    ),
    query(pool, 'SELECT r.*, u.name AS held_by_name FROM approval_rounds r LEFT JOIN users u ON u.id = r.held_by WHERE r.booking_id = ? ORDER BY r.round_no DESC', [id]),
    query(
      pool,
      `SELECT t.id, t.round_id, t.user_id, t.status, t.comment, t.decided_at, t.reassigned_from, u.name AS user_name, u.role AS user_role
       FROM approval_tasks t JOIN users u ON u.id = t.user_id WHERE t.booking_id = ? ORDER BY t.id`,
      [id],
    ),
  ]);
  const current = rounds.find((r: any) => r.id === row.current_round_id) as any;
  const myPending = current?.status === 'open' && tasks.some((t: any) => t.round_id === current.id && t.user_id === user.id && t.status === 'pending');
  const manages = user.role === 'coordinator' || user.role === 'admin';
  const occupying = row.status === 'held' || row.status === 'confirmed';
  const ended = !!row.end_at && new Date(row.end_at).getTime() <= Date.now();

  res.json({
    booking: toDetail(row),
    documents,
    rounds: rounds.map((r: any) => ({
      ...r,
      tasks: tasks.filter((t: any) => t.round_id === r.id),
      approved_count: tasks.filter((t: any) => t.round_id === r.id && t.status === 'approved').length,
    })),
    permissions: {
      edit: manages && row.status === 'requested',
      reschedule: manages && occupying,
      hold: manages && row.status === 'requested' && row.processing_status !== 'pending' && row.processing_status !== 'processing',
      decide: myPending && current?.held_by !== user.id,
      reassign: user.role === 'admin' && row.status === 'held',
      cancel: manages && occupying,
      complete: manages && row.status === 'confirmed' && ended,
      read_again: manages && row.status === 'requested' && row.processing_status !== 'processing',
      comment: true,
    },
  });
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)');
const patchSchema = z.object({
  version: z.number().int(),
  event_name: z.string().trim().max(255).nullish(),
  event_type: z.enum(EVENT_TYPES).nullish(),
  organiser_name: z.string().trim().max(200).nullish(),
  company: z.string().trim().max(255).nullish(),
  contact_email: z.string().trim().email().max(255).nullish().or(z.literal('').transform(() => null)),
  event_date: isoDate.nullish(),
  start_time: time.nullish(),
  end_time: time.nullish(),
  expected_attendees: z.number().int().min(1).max(1_000_000).nullish(),
  room_id: z.number().int().positive().nullish(),
  organiser_id: z.number().int().positive().nullish(),
  notes: z.string().max(5000).nullish(),
  external_ref: z.string().trim().max(255).nullish(),
});

bookingsRouter.patch('/:id', async (req, res) => {
  const { version, ...patch } = parse(patchSchema, req.body);
  await updateBooking(actorOf(req), idParam(req), version, patch);
  res.json({ ok: true });
});

const versionBody = z.object({ version: z.number().int().optional() });

bookingsRouter.post('/:id/hold', async (req, res) => {
  const { version } = parse(versionBody, req.body ?? {});
  res.json(await placeHold(actorOf(req), idParam(req), version));
});

bookingsRouter.post('/:id/decision', async (req, res) => {
  const body = parse(
    z.object({ decision: z.enum(['approve', 'decline', 'return']), comment: z.string().max(5000).optional(), version: z.number().int().optional() }),
    req.body,
  );
  res.json(await decideApproval(actorOf(req), idParam(req), body.decision, body.comment, body.version));
});

bookingsRouter.post('/:id/reassign', requireRole('admin'), async (req, res) => {
  const body = parse(z.object({ to_user_id: z.number().int().positive(), from_user_id: z.number().int().positive().optional() }), req.body);
  await reassignApproval(actorOf(req), idParam(req), body.to_user_id, body.from_user_id);
  res.json({ ok: true });
});

bookingsRouter.post('/:id/cancel', requireRole('coordinator', 'admin'), async (req, res) => {
  const body = parse(z.object({ reason: z.string().max(5000), version: z.number().int().optional() }), req.body);
  await cancelBooking(actorOf(req), idParam(req), body.reason, body.version);
  res.json({ ok: true });
});

bookingsRouter.post('/:id/complete', requireRole('coordinator', 'admin'), async (req, res) => {
  const { version } = parse(versionBody, req.body ?? {});
  await completeBooking(actorOf(req), idParam(req), version);
  res.json({ ok: true });
});

bookingsRouter.post('/:id/read-again', requireRole('coordinator', 'admin'), async (req, res) => {
  await retryProcessing(actorOf(req), idParam(req));
  res.json({ ok: true });
});

bookingsRouter.get('/:id/documents/:docId/file', async (req, res) => {
  const id = idParam(req);
  await viewableBooking(pool, actorOf(req), id);
  const doc = await one<{ storage_key: string; filename: string }>(pool, 'SELECT storage_key, filename FROM booking_documents WHERE id = ? AND booking_id = ?', [
    idParam(req, 'docId'),
    id,
  ]);
  if (!doc) throw notFound('Document');
  const obj = await getObjectStream(doc.storage_key);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${doc.filename.replace(/[^\w.\- ]/g, '_')}"`);
  res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
  if (obj.length) res.setHeader('Content-Length', String(obj.length));
  obj.body.pipe(res);
});

bookingsRouter.get('/:id/documents/:docId/text', async (req, res) => {
  const id = idParam(req);
  await viewableBooking(pool, actorOf(req), id);
  const doc = await one<{ text_content: string | null }>(pool, 'SELECT text_content FROM booking_documents WHERE id = ? AND booking_id = ?', [idParam(req, 'docId'), id]);
  if (!doc) throw notFound('Document');
  res.json({ text: doc.text_content });
});

bookingsRouter.get('/:id/history', async (req, res) => {
  const actor = actorOf(req);
  const id = idParam(req);
  await viewableBooking(pool, actor, id);
  const rows = await query(
    pool,
    "SELECT id, action, actor_type, actor_label, changes, created_at FROM audit_log WHERE org_id = ? AND entity_type = 'booking' AND entity_id = ? ORDER BY id DESC LIMIT 500",
    [actor.orgId, id],
  );
  res.json({ events: rows });
});

// --- comments with @mentions --------------------------------------------------

bookingsRouter.get('/:id/comments', async (req, res) => {
  const id = idParam(req);
  await viewableBooking(pool, actorOf(req), id);
  const rows = await query(
    pool,
    'SELECT c.id, c.body, c.mentions, c.created_at, c.user_id, u.name AS user_name FROM booking_comments c JOIN users u ON u.id = c.user_id WHERE c.booking_id = ? ORDER BY c.id',
    [id],
  );
  res.json({ comments: rows });
});

bookingsRouter.post('/:id/comments', async (req, res) => {
  const actor = actorOf(req);
  const user = userOf(req);
  const id = idParam(req);
  const row = await viewableBooking(pool, actor, id);
  const { body, mentions } = parse(
    z.object({ body: z.string().trim().min(1).max(5000), mentions: z.array(z.number().int().positive()).max(20).default([]) }),
    req.body,
  );
  // Only mention people who can open the booking: Coordinators, Admins, and its approvers.
  const valid = mentions.length
    ? await query<{ id: number }>(
        pool,
        `SELECT u.id FROM users u WHERE u.org_id = ? AND u.active = 1 AND u.id IN (?) AND (
           u.role IN ('coordinator','admin') OR EXISTS (SELECT 1 FROM approval_tasks t WHERE t.booking_id = ? AND t.user_id = u.id AND t.status IN ('pending','approved','declined','returned')))`,
        [actor.orgId, mentions, id],
      )
    : [];
  const ids = valid.map((v) => v.id).filter((uid) => uid !== user.id);
  if (mentions.length && !ids.length && mentions.some((m) => m !== user.id)) throw badRequest('The people you mentioned cannot see this booking.');
  await exec(pool, 'INSERT INTO booking_comments (booking_id, org_id, user_id, body, mentions) VALUES (?, ?, ?, ?, ?)', [id, actor.orgId, user.id, body, JSON.stringify(ids)]);
  if (ids.length) await emailMention(ids, { id, event_name: row.event_name }, user.name, body);
  for (const uid of ids) emitToUser(uid, 'mention', { bookingId: id, by: user.name });
  emitBookingChanged(actor.orgId, { bookingId: id, version: row.version, status: row.status, roomId: row.room_id, by: user.name, kind: 'comment' });
  res.status(201).json({ ok: true });
});

