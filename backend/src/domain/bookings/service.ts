import { randomUUID } from 'node:crypto';
import type { PoolConnection } from 'mysql2/promise';
import { exec, one, pool, query, tx, type Db } from '../../db/pool.js';
import { actorLabel, type Actor } from '../../lib/actor.js';
import { audit, diff } from '../../lib/audit.js';
import { sha256 } from '../../lib/crypto.js';
import { badRequest, forbidden, HttpError, invalidTransition, notFound, staleVersion } from '../../lib/errors.js';
import { enqueue } from '../../lib/queue.js';
import { emitBookingChanged } from '../../lib/realtime.js';
import { putObject } from '../../lib/storage.js';
import { localParts, resolveEventTimes, TimeRangeError } from '../../lib/time.js';
import { Effects } from '../effects.js';
import { emailApprovalNeeded, emailHolderOutcome, emailOrganiserConfirmed } from '../notifications.js';
import { getOrg } from '../orgs.js';
import { decide, factsOf, rowToRule } from '../rules.js';
import type { BookingRow, BookingStatus, EventType, OrgRow, WebhookEvent } from '../types.js';
import { dispatchWebhookEvent } from '../webhooks.js';
import { schedule, toPublicBooking } from './dto.js';
import { assertCanManage, findConflicts, getRoom, loadBookingView, lockBooking, type Conflict, type ListRow, type RoomRow } from './repo.js';

export const MAX_PDF_BYTES = 10 * 1024 * 1024;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function assertVersion(row: { version: number }, expected: number | undefined): void {
  if (expected !== undefined && expected !== row.version) throw staleVersion({ currentVersion: row.version });
}

function isUser(actor: Actor, ...roles: ('coordinator' | 'manager' | 'admin')[]): actor is Extract<Actor, { type: 'user' }> {
  return actor.type === 'user' && roles.includes(actor.role);
}

/** Queues realtime + webhook notifications for a booking change, to run after commit. */
function announce(
  fx: Effects,
  actor: Actor,
  bookingId: number,
  kind: string,
  opts: { from?: BookingStatus; to?: BookingStatus; events?: WebhookEvent[]; extra?: Record<string, unknown> } = {},
) {
  fx.add(async () => {
    const view = await loadBookingView(pool, actor.orgId, bookingId);
    emitBookingChanged(actor.orgId, { bookingId, version: view.version, status: view.status, roomId: view.room_id, by: actorLabel(actor), kind });
    const events = [...(opts.events ?? [])];
    if (opts.from && opts.to && opts.from !== opts.to) events.unshift('booking.status_changed');
    if (!events.length) return;
    const booking = toPublicBooking(view);
    const changedBy =
      actor.type === 'api_key'
        ? { type: 'api_key', id: actor.id, name: actor.name }
        : actor.type === 'user'
          ? { type: 'user', id: actor.id, name: actor.name }
          : { type: 'system', name: actor.name };
    for (const event of events) {
      await dispatchWebhookEvent(actor.orgId, event, {
        booking,
        ...(event === 'booking.status_changed' ? { previous_status: opts.from, status: opts.to } : {}),
        ...opts.extra,
        changed_by: changedBy,
      });
    }
  });
}

/** Runs fn with the booking row locked; side effects run after commit. */
async function withBooking<T>(actor: Actor, id: number, fn: (conn: PoolConnection, row: BookingRow, fx: Effects, org: OrgRow) => Promise<T>): Promise<T> {
  const fx = new Effects();
  const result = await tx(async (conn) => {
    const row = await lockBooking(conn, actor.orgId, id);
    const org = await getOrg(conn, actor.orgId);
    return fn(conn, row, fx, org);
  });
  await fx.run();
  return result;
}

async function bump(conn: Db, id: number, set: Record<string, unknown>): Promise<void> {
  const keys = Object.keys(set);
  const assignments = keys.map((k) => `\`${k}\` = ?`);
  await exec(conn, `UPDATE bookings SET ${[...assignments, 'version = version + 1'].join(', ')} WHERE id = ?`, [...keys.map((k) => set[k]), id]);
}

export function isPdf(buf: Buffer): boolean {
  return buf.length > 5 && buf.subarray(0, 1024).includes(Buffer.from('%PDF-'));
}

function validatePdf(buf: Buffer | undefined, filename: string | undefined): asserts buf is Buffer {
  if (!buf || !buf.length) throw badRequest('Attach a PDF file.');
  if (buf.length > MAX_PDF_BYTES) throw badRequest('The file is larger than 10 MB.');
  if (!isPdf(buf) || (filename && !/\.pdf$/i.test(filename))) throw badRequest('Only PDF files can be uploaded.');
}

/** Formats an instant as local time at the venue, for messages. */
function local(at: Date, tz: string): string {
  const p = localParts(at, tz);
  return `${p.time} on ${p.date}`;
}

export function roomUnavailable(room: Pick<RoomRow, 'name' | 'timezone'>, conflicts: Conflict[], wanted: { start: Date; until: Date }): HttpError {
  const c = conflicts[0]!;
  const tz = room.timezone;
  return new HttpError(
    409,
    'room_unavailable',
    `${room.name} is not free: booking #${c.id}${c.event_name ? ` "${c.event_name}"` : ''} (${c.status}) occupies it from ${local(c.start_at, tz)} until ${local(
      c.occupied_until,
      tz,
    )}, including changeover. This booking would need it from ${local(wanted.start, tz)} until ${local(wanted.until, tz)} (${tz}).`,
    {
      conflicts: conflicts.map((x) => ({
        id: Number(x.id),
        event_name: x.event_name,
        status: x.status,
        start_at: x.start_at,
        end_at: x.end_at,
        occupied_until: x.occupied_until,
      })),
    },
  );
}

export interface ScheduleFields {
  start_at: Date;
  end_at: Date;
  occupied_until: Date;
  duration_minutes: number;
  changeover_minutes: number;
  end_date: string;
}

/** Real instants for a venue-local date and times. Throws a 400 with a clear message for impossible times. */
export function computeSchedule(date: string, start: string, end: string, timeZone: string, changeoverMinutes: number): ScheduleFields {
  try {
    const t = resolveEventTimes(date, start, end, timeZone);
    return {
      start_at: t.startAt,
      end_at: t.endAt,
      occupied_until: new Date(t.endAt.getTime() + changeoverMinutes * 60_000),
      duration_minutes: t.durationMinutes,
      changeover_minutes: changeoverMinutes,
      end_date: t.endDate,
    };
  } catch (err) {
    if (err instanceof TimeRangeError) throw badRequest(err.message);
    throw err;
  }
}

async function afterCommitView(orgId: number, id: number): Promise<ListRow> {
  return loadBookingView(pool, orgId, id);
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateInput {
  file: Buffer | undefined;
  filename: string;
  externalRef?: string | null;
}

export async function createBooking(actor: Actor, input: CreateInput): Promise<number> {
  const file = input.file;
  validatePdf(file, input.filename);
  if (!(isUser(actor, 'coordinator', 'admin') || (actor.type === 'api_key' && actor.access === 'read_write'))) {
    throw forbidden('Only Coordinators and Admins can upload booking requests.');
  }
  const key = `orgs/${actor.orgId}/requests/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.pdf`;
  await putObject(key, file, 'application/pdf');

  const fx = new Effects();
  const id = await tx(async (conn) => {
    const res = await exec(
      conn,
      `INSERT INTO bookings (org_id, status, created_by, created_by_key, processing_status, external_ref, created_via)
       VALUES (?, 'requested', ?, ?, 'pending', ?, ?)`,
      [actor.orgId, actor.type === 'user' ? actor.id : null, actor.type === 'api_key' ? actor.id : null, input.externalRef ?? null, actor.type === 'api_key' ? 'api' : 'app'],
    );
    const bookingId = res.insertId;
    const doc = await exec(
      conn,
      `INSERT INTO booking_documents (booking_id, org_id, storage_key, filename, size_bytes, sha256, uploaded_by, uploaded_by_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [bookingId, actor.orgId, key, input.filename.slice(0, 255), file.length, sha256(file), actor.type === 'user' ? actor.id : null, actor.type === 'api_key' ? actor.id : null],
    );
    await audit(conn, actor, 'booking', bookingId, 'booking.requested', { filename: input.filename, external_ref: input.externalRef ?? null });
    fx.add(() => enqueue('extraction', 'read', { bookingId, documentId: doc.insertId }, { attempts: 2 }));
    announce(fx, actor, bookingId, 'created');
    return bookingId;
  });
  await fx.run();
  return id;
}

export async function retryProcessing(actor: Actor, id: number): Promise<void> {
  assertCanManage(actor);
  await withBooking(actor, id, async (conn, row, fx) => {
    if (row.status !== 'requested') throw invalidTransition('Only Requested bookings can be read again.');
    const doc = await one<{ id: number }>(conn, 'SELECT id FROM booking_documents WHERE booking_id = ? ORDER BY id DESC LIMIT 1', [id]);
    if (!doc) throw notFound('Document');
    await bump(conn, id, { processing_status: 'pending', processing_error: null });
    await audit(conn, actor, 'booking', id, 'booking.read_again');
    fx.add(() => enqueue('extraction', 'read', { bookingId: id, documentId: doc.id }, { attempts: 2 }));
    announce(fx, actor, id, 'processing');
  });
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

export interface BookingPatch {
  event_name?: string | null;
  event_type?: EventType | null;
  organiser_name?: string | null;
  company?: string | null;
  contact_email?: string | null;
  event_date?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  expected_attendees?: number | null;
  room_id?: number | null;
  organiser_id?: number | null;
  notes?: string | null;
  external_ref?: string | null;
}

const VALUE_KEYS = [
  'event_name',
  'event_type',
  'organiser_name',
  'company',
  'contact_email',
  'event_date',
  'start_time',
  'end_time',
  'expected_attendees',
  'room_id',
  'organiser_id',
  'notes',
  'external_ref',
] as const;
/** What may still change once the room is held: when and where (re-checked for clashes), and notes. */
const SCHEDULE_KEYS = ['event_date', 'start_time', 'end_time', 'room_id', 'notes'] as const;

export async function updateBooking(actor: Actor, id: number, expectedVersion: number, patch: BookingPatch, now = new Date()): Promise<void> {
  if (!isUser(actor, 'coordinator', 'admin')) throw forbidden('Only Coordinators and Admins can change bookings.');
  await withBooking(actor, id, async (conn, row, fx, org) => {
    assertVersion(row, expectedVersion);
    const occupying = row.status === 'held' || row.status === 'confirmed';
    if (row.status !== 'requested' && !occupying) throw invalidTransition(`A ${row.status} booking can no longer be changed.`);
    const allowed: readonly string[] = occupying ? SCHEDULE_KEYS : VALUE_KEYS;
    const next: Record<string, unknown> = {};
    for (const k of VALUE_KEYS) {
      if (patch[k] === undefined) continue;
      if (!allowed.includes(k)) {
        throw invalidTransition(`Once a room is held only the date, times, room and notes can change (not ${k.replace(/_/g, ' ')}).`);
      }
      next[k] = patch[k];
    }
    if (typeof next.contact_email === 'string') next.contact_email = next.contact_email.toLowerCase();

    if (next.organiser_id) {
      const o = await one(conn, 'SELECT id FROM organisers WHERE id = ? AND org_id = ?', [next.organiser_id, actor.orgId]);
      if (!o) throw badRequest('Choose an organiser from your list.');
    }

    const merged = { ...row, ...next } as BookingRow;
    const scheduleTouched = ['event_date', 'start_time', 'end_time', 'room_id'].some((k) => k in next);
    let room: RoomRow | undefined;
    if (merged.room_id && (scheduleTouched || 'room_id' in next)) {
      // Lock the target room so two people can't move bookings into the same slot at once.
      room = await getRoom(conn, actor.orgId, merged.room_id, occupying);
      if (!room) throw badRequest('Choose a room from your venues.');
      if (room.archived_at && next.room_id) throw badRequest(`${room.name} is no longer in use.`);
      next.venue_id = room.venue_id;
    } else if ('room_id' in next && !next.room_id) {
      next.venue_id = null;
    }

    if (scheduleTouched) {
      if (occupying && (!merged.room_id || !merged.event_date || !merged.start_time || !merged.end_time)) {
        throw badRequest('A held or confirmed booking needs a room, a date and start and end times.');
      }
      if (merged.room_id && merged.event_date && merged.start_time && merged.end_time && room) {
        const changeover = occupying ? (row.changeover_minutes ?? org.changeover_minutes) : org.changeover_minutes;
        const s = computeSchedule(merged.event_date, merged.start_time, merged.end_time, room.timezone, changeover);
        if (occupying) {
          if (s.start_at.getTime() <= now.getTime()) throw badRequest('A held or confirmed booking cannot be moved into the past.');
          const conflicts = await findConflicts(conn, room.id, s.start_at, s.occupied_until, id);
          if (conflicts.length) throw roomUnavailable(room, conflicts, { start: s.start_at, until: s.occupied_until });
        }
        Object.assign(next, {
          start_at: s.start_at,
          end_at: s.end_at,
          occupied_until: s.occupied_until,
          duration_minutes: s.duration_minutes,
          changeover_minutes: s.changeover_minutes,
        });
      } else {
        Object.assign(next, { start_at: null, end_at: null, occupied_until: null, duration_minutes: null });
      }
    }

    const changes = diff(row as unknown as Record<string, unknown>, next, [...VALUE_KEYS, 'start_at', 'end_at', 'duration_minutes'] as string[]);
    if (!Object.keys(changes).length) return;
    await bump(conn, id, next);
    await audit(conn, actor, 'booking', id, occupying && scheduleTouched ? 'booking.rescheduled' : 'booking.updated', changes);
    announce(fx, actor, id, occupying && scheduleTouched ? 'rescheduled' : 'updated');
  });
}

// ---------------------------------------------------------------------------
// Workflow
// ---------------------------------------------------------------------------

export async function placeHold(actor: Actor, id: number, expectedVersion?: number, now = new Date()): Promise<{ status: BookingStatus; rule: string }> {
  if (!isUser(actor, 'coordinator', 'admin')) throw forbidden('Only Coordinators and Admins can place holds.');
  return withBooking(actor, id, async (conn, row, fx, org) => {
    assertVersion(row, expectedVersion);
    if (row.status !== 'requested') throw invalidTransition('Only Requested bookings can be put on hold.');
    if (row.processing_status === 'pending' || row.processing_status === 'processing') {
      throw invalidTransition('Wait until the request form has been read before placing a hold.');
    }
    const missing = [
      !row.organiser_id && 'organiser (link one from your list)',
      !row.room_id && 'room',
      !row.event_name && 'event name',
      !row.event_type && 'event type',
      !row.event_date && 'event date',
      !row.start_time && 'start time',
      !row.end_time && 'end time',
      row.expected_attendees === null && 'expected attendees',
    ].filter(Boolean);
    if (missing.length) throw badRequest(`Fill in the ${missing.join(', ')} before placing a hold.`);

    const room = await getRoom(conn, actor.orgId, row.room_id!, true);
    if (!room) throw badRequest('The chosen room no longer exists.');
    if (room.archived_at) throw badRequest(`${room.name} is no longer in use. Choose another room.`);
    const s = computeSchedule(row.event_date!, row.start_time!, row.end_time!, room.timezone, org.changeover_minutes);
    if (s.start_at.getTime() <= now.getTime()) throw invalidTransition('This event starts in the past, so its room cannot be held.');
    const conflicts = await findConflicts(conn, room.id, s.start_at, s.occupied_until, id);
    if (conflicts.length) throw roomUnavailable(room, conflicts, { start: s.start_at, until: s.occupied_until });

    const rules = (await query(conn, 'SELECT * FROM approval_rules WHERE org_id = ? AND deleted_at IS NULL ORDER BY position, id', [actor.orgId])).map(rowToRule);
    const decision = decide(rules, factsOf({ ...row, duration_minutes: s.duration_minutes }));
    const roundRow = await one<{ n: number }>(conn, 'SELECT COALESCE(MAX(round_no), 0) AS n FROM approval_rounds WHERE booking_id = ?', [id]);
    const roundNo = Number(roundRow?.n ?? 0) + 1;
    const scheduleSet = {
      venue_id: room.venue_id,
      start_at: s.start_at,
      end_at: s.end_at,
      occupied_until: s.occupied_until,
      duration_minutes: s.duration_minutes,
      changeover_minutes: s.changeover_minutes,
    };

    if (decision.outcome.type === 'auto_decline') {
      const round = await exec(
        conn,
        `INSERT INTO approval_rounds (booking_id, org_id, round_no, rule_id, rule_name, outcome_type, required_approvals, status, held_by, closed_at)
         VALUES (?, ?, ?, ?, ?, 'auto_decline', 0, 'declined', ?, CURRENT_TIMESTAMP(3))`,
        [id, actor.orgId, roundNo, decision.rule?.id ?? null, decision.ruleName, actor.id],
      );
      const reason = decision.outcome.reason;
      await bump(conn, id, {
        ...scheduleSet,
        status: 'declined',
        decline_reason: reason,
        held_by: actor.id,
        held_at: now,
        current_round_id: round.insertId,
        decided_rule_id: decision.rule?.id ?? null,
        decided_rule_name: decision.ruleName,
      });
      await audit(conn, actor, 'booking', id, 'booking.auto_declined', { status: { from: row.status, to: 'declined' }, rule: decision.ruleName, reason });
      fx.add(async () => emailHolderOutcome(actor.id, await afterCommitView(actor.orgId, id), 'declined', `${reason} (approval rule "${decision.ruleName}")`));
      announce(fx, actor, id, 'status', { from: row.status, to: 'declined' });
      return { status: 'declined' as const, rule: decision.ruleName };
    }

    const { required, group, userIds, priority } = decision.outcome;
    const eligible =
      group === 'users'
        ? userIds.length
          ? await query<{ id: number }>(conn, "SELECT id FROM users WHERE org_id = ? AND active = 1 AND role IN ('manager','admin') AND id IN (?)", [actor.orgId, userIds])
          : []
        : await query<{ id: number }>(conn, 'SELECT id FROM users WHERE org_id = ? AND active = 1 AND role = ?', [actor.orgId, group === 'admins' ? 'admin' : 'manager']);
    // Nobody can approve a booking they placed on hold.
    const approvers = eligible.map((u) => u.id).filter((uid) => uid !== actor.id);
    if (approvers.length < required) {
      throw invalidTransition(
        `The rule "${decision.ruleName}" needs ${required} approval${required === 1 ? '' : 's'}, but only ${approvers.length} active ${
          approvers.length === 1 ? 'person' : 'people'
        } other than you can give ${required === 1 ? 'it' : 'them'}. Ask an Admin to adjust the rule or add approvers.`,
      );
    }

    const round = await exec(
      conn,
      `INSERT INTO approval_rounds (booking_id, org_id, round_no, rule_id, rule_name, outcome_type, required_approvals, approver_group, priority, status, held_by)
       VALUES (?, ?, ?, ?, ?, 'require_approval', ?, ?, ?, 'open', ?)`,
      [id, actor.orgId, roundNo, decision.rule?.id ?? null, decision.ruleName, required, group, priority, actor.id],
    );
    for (const uid of approvers) {
      await exec(conn, 'INSERT INTO approval_tasks (round_id, booking_id, org_id, user_id) VALUES (?, ?, ?, ?)', [round.insertId, id, actor.orgId, uid]);
    }
    await bump(conn, id, {
      ...scheduleSet,
      status: 'held',
      held_by: actor.id,
      held_at: now,
      current_round_id: round.insertId,
      decided_rule_id: decision.rule?.id ?? null,
      decided_rule_name: decision.ruleName,
      return_comment: null,
    });
    await audit(conn, actor, 'booking', id, 'booking.held', {
      status: { from: row.status, to: 'held' },
      round: roundNo,
      rule: decision.ruleName,
      required_approvals: required,
      approvers,
      priority,
    });
    fx.add(async () => emailApprovalNeeded(approvers, await afterCommitView(actor.orgId, id), priority, s.end_date));
    announce(fx, actor, id, 'status', { from: row.status, to: 'held' });
    return { status: 'held' as const, rule: decision.ruleName };
  });
}

export type ApprovalDecision = 'approve' | 'decline' | 'return';

export async function decideApproval(
  actor: Actor,
  id: number,
  kind: ApprovalDecision,
  comment?: string,
  expectedVersion?: number,
): Promise<{ status: BookingStatus }> {
  if (!isUser(actor, 'manager', 'admin')) throw forbidden('Only Managers and Admins can decide on approvals.');
  const text = comment?.trim() ?? '';
  if (kind === 'decline' && !text) throw badRequest('Give a reason for declining.');
  if (kind === 'return' && !text) throw badRequest('Say what needs to change.');

  return withBooking(actor, id, async (conn, row, fx) => {
    assertVersion(row, expectedVersion);
    if (row.status !== 'held' || !row.current_round_id) throw invalidTransition('This booking is not waiting for approval.');
    const round = await one<{ id: number; required_approvals: number; held_by: number | null }>(
      conn,
      "SELECT id, required_approvals, held_by FROM approval_rounds WHERE id = ? AND status = 'open' FOR UPDATE",
      [row.current_round_id],
    );
    if (!round) throw invalidTransition('This booking is not waiting for approval.');
    if (round.held_by === actor.id) throw forbidden('You placed this booking on hold, so you cannot approve it.');
    const task = await one<{ id: number }>(conn, "SELECT id FROM approval_tasks WHERE round_id = ? AND user_id = ? AND status = 'pending'", [round.id, actor.id]);
    if (!task) throw forbidden('This booking is not waiting for your approval.');

    const taskStatus = kind === 'approve' ? 'approved' : kind === 'decline' ? 'declined' : 'returned';
    await exec(conn, 'UPDATE approval_tasks SET status = ?, comment = ?, decided_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [taskStatus, text || null, task.id]);

    let next: BookingStatus = 'held';
    if (kind === 'approve') {
      // Tasks are unique per person, so this counts different people.
      const approved = await one<{ n: number }>(conn, "SELECT COUNT(DISTINCT user_id) AS n FROM approval_tasks WHERE round_id = ? AND status = 'approved'", [round.id]);
      if (Number(approved?.n) >= round.required_approvals) next = 'confirmed';
    } else {
      next = kind === 'decline' ? 'declined' : 'requested';
    }

    const set: Record<string, unknown> = {};
    if (next !== 'held') {
      await exec(conn, 'UPDATE approval_rounds SET status = ?, closed_at = CURRENT_TIMESTAMP(3) WHERE id = ?', [
        next === 'confirmed' ? 'approved' : next === 'declined' ? 'declined' : 'returned',
        round.id,
      ]);
      await exec(conn, "UPDATE approval_tasks SET status = 'cancelled' WHERE round_id = ? AND status = 'pending'", [round.id]);
      set.status = next;
      if (next === 'confirmed') set.confirmed_at = new Date();
      if (next === 'declined') set.decline_reason = text;
      if (next === 'requested') set.return_comment = text;
    }
    await bump(conn, id, set);
    await audit(conn, actor, 'booking', id, `approval.${taskStatus}`, {
      ...(next !== row.status ? { status: { from: row.status, to: next } } : {}),
      ...(text ? { comment: text } : {}),
    });

    if (next === 'declined' || next === 'requested') {
      fx.add(async () => emailHolderOutcome(round.held_by, await afterCommitView(actor.orgId, id), next === 'declined' ? 'declined' : 'returned', text));
    }
    if (next === 'confirmed') {
      fx.add(async () => {
        const view = await afterCommitView(actor.orgId, id);
        await emailOrganiserConfirmed(view, schedule(view).end_date);
      });
    }
    announce(fx, actor, id, 'approval', { from: row.status, to: next, events: next === 'confirmed' ? ['booking.confirmed'] : [] });
    return { status: next };
  });
}

/**
 * Moves a pending approval from one person to another (e.g. holidays). With no
 * `fromUserId` it adds an approver, for when the rule's group had too few people.
 */
export async function reassignApproval(actor: Actor, id: number, toUserId: number, fromUserId?: number): Promise<void> {
  if (!isUser(actor, 'admin')) throw forbidden('Only Admins can reassign approvals.');
  await withBooking(actor, id, async (conn, row, fx) => {
    if (row.status !== 'held' || !row.current_round_id) throw invalidTransition('Only held bookings have approvals to reassign.');
    const round = await one<{ id: number; held_by: number | null; priority: string }>(conn, 'SELECT id, held_by, priority FROM approval_rounds WHERE id = ? FOR UPDATE', [
      row.current_round_id,
    ]);
    if (!round) throw invalidTransition('Only held bookings have approvals to reassign.');
    const to = await one<{ id: number; role: string; name: string }>(conn, 'SELECT id, role, name FROM users WHERE id = ? AND org_id = ? AND active = 1', [toUserId, actor.orgId]);
    if (!to || to.role === 'coordinator') throw badRequest('Approvals can only go to an active Manager or Admin.');
    if (to.id === round.held_by) throw badRequest(`${to.name} placed this hold, so they cannot approve it.`);

    const existing = await one<{ id: number; status: string }>(conn, 'SELECT id, status FROM approval_tasks WHERE round_id = ? AND user_id = ?', [round.id, to.id]);
    if (existing && ['pending', 'approved'].includes(existing.status)) throw badRequest(`${to.name} is already an approver on this booking.`);

    if (fromUserId) {
      const from = await one<{ id: number }>(conn, "SELECT id FROM approval_tasks WHERE round_id = ? AND user_id = ? AND status = 'pending'", [round.id, fromUserId]);
      if (!from) throw badRequest('That person has no pending approval on this booking.');
      await exec(conn, "UPDATE approval_tasks SET status = 'reassigned', decided_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [from.id]);
    }
    if (existing) {
      await exec(conn, "UPDATE approval_tasks SET status = 'pending', comment = NULL, decided_at = NULL, reassigned_from = ? WHERE id = ?", [fromUserId ?? null, existing.id]);
    } else {
      await exec(conn, 'INSERT INTO approval_tasks (round_id, booking_id, org_id, user_id, reassigned_from) VALUES (?, ?, ?, ?, ?)', [
        round.id,
        id,
        actor.orgId,
        to.id,
        fromUserId ?? null,
      ]);
    }
    await bump(conn, id, {});
    await audit(conn, actor, 'booking', id, fromUserId ? 'approval.reassigned' : 'approval.assigned', { from_user_id: fromUserId ?? null, to_user_id: to.id });
    fx.add(async () => {
      const view = await afterCommitView(actor.orgId, id);
      await emailApprovalNeeded([to.id], view, round.priority ?? 'normal', schedule(view).end_date);
    });
    announce(fx, actor, id, 'approval');
  });
}

export async function cancelBooking(actor: Actor, id: number, reason: string, expectedVersion?: number): Promise<void> {
  assertCanManage(actor);
  const text = reason.trim();
  if (!text) throw badRequest('Give a reason for cancelling.');
  await withBooking(actor, id, async (conn, row, fx) => {
    assertVersion(row, expectedVersion);
    if (row.status !== 'held' && row.status !== 'confirmed') throw invalidTransition('Only Held or Confirmed bookings can be cancelled.');
    if (row.current_round_id) {
      await exec(conn, "UPDATE approval_rounds SET status = 'cancelled', closed_at = CURRENT_TIMESTAMP(3) WHERE id = ? AND status = 'open'", [row.current_round_id]);
      await exec(conn, "UPDATE approval_tasks SET status = 'cancelled' WHERE round_id = ? AND status = 'pending'", [row.current_round_id]);
    }
    await bump(conn, id, { status: 'cancelled', cancel_reason: text, cancelled_at: new Date() });
    await audit(conn, actor, 'booking', id, 'booking.cancelled', { status: { from: row.status, to: 'cancelled' }, reason: text });
    announce(fx, actor, id, 'status', { from: row.status, to: 'cancelled', events: ['booking.cancelled'], extra: { reason: text } });
  });
}

export async function completeBooking(actor: Actor, id: number, expectedVersion?: number, now = new Date()): Promise<void> {
  if (!isUser(actor, 'coordinator', 'admin')) throw forbidden('Only Coordinators and Admins can mark bookings completed.');
  await withBooking(actor, id, async (conn, row, fx) => {
    assertVersion(row, expectedVersion);
    if (row.status !== 'confirmed') throw invalidTransition('Only Confirmed bookings can be marked completed.');
    if (!row.end_at || row.end_at.getTime() > now.getTime()) throw invalidTransition('A booking can be marked completed once its event has ended.');
    await bump(conn, id, { status: 'completed', completed_at: now });
    await audit(conn, actor, 'booking', id, 'booking.completed', { status: { from: 'confirmed', to: 'completed' } });
    announce(fx, actor, id, 'status', { from: 'confirmed', to: 'completed' });
  });
}

/** Is a room free for [start, end)? Uses the organisation's current changeover time. */
export async function checkAvailability(orgId: number, roomId: number, start: Date, end: Date, excludeId?: number) {
  const org = await getOrg(pool, orgId);
  const room = await getRoom(pool, orgId, roomId);
  if (!room) throw notFound('Room');
  if (end.getTime() <= start.getTime()) throw badRequest('The end must be after the start.');
  const until = new Date(end.getTime() + org.changeover_minutes * 60_000);
  const conflicts = await findConflicts(pool, roomId, start, until, excludeId);
  return { room, org, until, conflicts };
}

