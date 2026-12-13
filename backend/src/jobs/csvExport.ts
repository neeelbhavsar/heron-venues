import { PassThrough } from 'node:stream';
import { exec, one, pool, query } from '../db/pool.js';
import { userActor, type SessionUser } from '../http/auth.js';
import { schedule } from '../domain/bookings/dto.js';
import { buildWhere, LIST_SELECT, type ListFilters, type ListRow } from '../domain/bookings/repo.js';
import { emitToUser } from '../lib/realtime.js';
import { uploadStream } from '../lib/storage.js';

const COLUMNS: [string, (r: ListRow, s: ReturnType<typeof schedule>) => unknown][] = [
  ['id', (r) => r.id],
  ['status', (r) => r.status],
  ['event_name', (r) => r.event_name],
  ['event_type', (r) => r.event_type],
  ['venue', (r) => r.venue_name],
  ['room', (r) => r.room_name],
  ['venue_timezone', (r) => r.venue_timezone],
  ['event_date', (r) => r.event_date],
  ['start_time_local', (r) => r.start_time],
  ['end_time_local', (r) => r.end_time],
  ['start', (_r, s) => s.start],
  ['end', (_r, s) => s.end],
  ['duration_hours', (r) => (r.duration_minutes === null ? '' : (r.duration_minutes / 60).toFixed(2))],
  ['expected_attendees', (r) => r.expected_attendees],
  ['organiser', (r) => r.organiser_link_name ?? r.organiser_name],
  ['company', (r) => r.organiser_link_company ?? r.company],
  ['contact_email', (r) => r.organiser_link_email ?? r.contact_email],
  ['decided_by_rule', (r) => r.decided_rule_name],
  ['held_by', (r) => r.held_by_name],
  ['external_ref', (r) => r.external_ref],
  ['requested_at', (r) => new Date(r.created_at).toISOString()],
  ['confirmed_at', (r) => (r.confirmed_at ? new Date(r.confirmed_at).toISOString() : '')],
  ['updated_at', (r) => new Date(r.updated_at).toISOString()],
];

export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  // Neutralise spreadsheet formula injection.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const BATCH = 5000;
/** Byte-order mark so Excel opens the UTF-8 file correctly. */
const BOM = String.fromCharCode(0xfeff);

/**
 * Streams every booking matching the saved filters (keyset over id, so it
 * stays fast at hundreds of thousands of rows) into a CSV object in storage.
 * The filters are re-applied with the requesting user's visibility.
 */
export async function runCsvExport(exportId: number): Promise<void> {
  const exp = await one<{ id: number; org_id: number; user_id: number; filters: any; status: string }>(pool, 'SELECT * FROM exports WHERE id = ?', [exportId]);
  if (!exp || exp.status === 'done') return;
  const user = await one<SessionUser>(pool, 'SELECT id, org_id, email, name, role, timezone FROM users WHERE id = ?', [exp.user_id]);
  if (!user) throw new Error('Export owner no longer exists');
  await exec(pool, "UPDATE exports SET status = 'running' WHERE id = ?", [exportId]);
  emitToUser(user.id, 'export:updated', { id: exportId, status: 'running' });

  const filters = (typeof exp.filters === 'string' ? JSON.parse(exp.filters) : exp.filters) as ListFilters;
  const where = buildWhere(userActor(user), filters);
  const key = `orgs/${exp.org_id}/exports/${exportId}-${Date.now()}.csv`;

  const out = new PassThrough();
  const upload = uploadStream(key, out, 'text/csv; charset=utf-8');
  let count = 0;
  try {
    out.write(`${BOM}${COLUMNS.map(([h]) => h).join(',')}\n`);
    let lastId = 0;
    for (;;) {
      const rows = await query<ListRow>(pool, `${LIST_SELECT} WHERE ${where.sql} AND b.id > ? ORDER BY b.id LIMIT ${BATCH}`, [...where.params, lastId]);
      if (!rows.length) break;
      const chunk =
        rows
          .map((r) => {
            const s = schedule(r);
            return COLUMNS.map(([, get]) => csvCell(get(r, s))).join(',');
          })
          .join('\n') + '\n';
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      count += rows.length;
      lastId = Number(rows[rows.length - 1]!.id);
      if (count % 50_000 < BATCH) emitToUser(user.id, 'export:updated', { id: exportId, status: 'running', rows: count });
    }
    out.end();
    await upload;
  } catch (err) {
    out.destroy(err as Error);
    await upload.catch(() => undefined);
    await exec(pool, "UPDATE exports SET status = 'failed', error = ?, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [(err as Error).message.slice(0, 900), exportId]);
    emitToUser(user.id, 'export:updated', { id: exportId, status: 'failed' });
    throw err;
  }
  await exec(pool, "UPDATE exports SET status = 'done', storage_key = ?, row_count = ?, finished_at = CURRENT_TIMESTAMP(3) WHERE id = ?", [key, count, exportId]);
  emitToUser(user.id, 'export:updated', { id: exportId, status: 'done', rows: count });
}
