import { Router } from 'express';
import { z } from 'zod';
import { exec, one, pool, query, tx } from '../../db/pool.js';
import { audit, diff } from '../../lib/audit.js';
import { decryptField, encryptField } from '../../lib/crypto.js';
import { notFound, staleVersion } from '../../lib/errors.js';
import { actorOf, requireRole, requireUser } from '../auth.js';
import { idParam, parse } from '../validate.js';

/**
 * Event organisers. The government ID number is write-only for Coordinators:
 * they can enter or replace it but never read it back. It is stored encrypted
 * (AES-256-GCM) and only Admins can view it; every set, change, removal and
 * view is written to the audit history.
 */
export const organisersRouter = Router();
organisersRouter.use(requireUser, requireRole('coordinator', 'admin'));

const govId = z
  .string()
  .trim()
  .min(3)
  .max(64)
  .regex(/^[A-Za-z0-9 ./-]+$/, 'Use letters, digits, spaces, dots, slashes or dashes');

/** Never includes the ID number itself, only whether one is on file. */
const SELECT = `SELECT o.id, o.name, o.company, o.email, o.gov_id_cipher IS NOT NULL AS has_gov_id, o.gov_id_updated_at, o.version, o.created_at, o.updated_at,
  (SELECT COUNT(*) FROM bookings b WHERE b.organiser_id = o.id) AS booking_count
  FROM organisers o`;

const shape = (r: any) => ({ ...r, has_gov_id: !!r.has_gov_id, booking_count: Number(r.booking_count) });

organisersRouter.get('/', async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().max(200).optional() }), req.query);
  const params: unknown[] = [actorOf(req).orgId];
  let where = 'o.org_id = ?';
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, '\\$&')}%`;
    where += ' AND (o.name LIKE ? OR o.company LIKE ? OR o.email LIKE ?)';
    params.push(like, like, like);
  }
  const rows = await query(pool, `${SELECT} WHERE ${where} ORDER BY o.name LIMIT 500`, params);
  res.json({ organisers: rows.map(shape) });
});

organisersRouter.get('/:id', async (req, res) => {
  const row = await one(pool, `${SELECT} WHERE o.id = ? AND o.org_id = ?`, [idParam(req), actorOf(req).orgId]);
  if (!row) throw notFound('Organiser');
  res.json({ organiser: shape(row) });
});

const input = z.object({
  name: z.string().trim().min(1).max(200),
  company: z.string().trim().max(255).nullish(),
  email: z.string().trim().toLowerCase().email().max(255).nullish().or(z.literal('').transform(() => null)),
  gov_id: govId.nullish(),
});

organisersRouter.post('/', async (req, res) => {
  const actor = actorOf(req);
  const body = parse(input, req.body);
  const id = await tx(async (conn) => {
    const r = await exec(conn, 'INSERT INTO organisers (org_id, name, company, email, gov_id_cipher, gov_id_updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
      actor.orgId,
      body.name,
      body.company ?? null,
      body.email ?? null,
      body.gov_id ? encryptField(body.gov_id) : null,
      body.gov_id ? new Date() : null,
    ]);
    await audit(conn, actor, 'organiser', r.insertId, 'organiser.created', { name: body.name, company: body.company ?? null, email: body.email ?? null });
    if (body.gov_id) await audit(conn, actor, 'organiser', r.insertId, 'gov_id.set', { gov_id: '(hidden)' });
    return r.insertId;
  });
  res.status(201).json({ id });
});

organisersRouter.patch('/:id', async (req, res) => {
  const actor = actorOf(req);
  const id = idParam(req);
  // gov_id: a string sets or replaces it; null removes it; absent leaves it alone.
  const body = parse(input.partial().extend({ version: z.number().int() }), req.body);
  await tx(async (conn) => {
    const before = await one<any>(conn, 'SELECT * FROM organisers WHERE id = ? AND org_id = ? FOR UPDATE', [id, actor.orgId]);
    if (!before) throw notFound('Organiser');
    if (before.version !== body.version) throw staleVersion({ currentVersion: before.version });
    const set: Record<string, unknown> = {};
    for (const k of ['name', 'company', 'email'] as const) if (body[k] !== undefined) set[k] = body[k];
    const changes = diff(before, set, ['name', 'company', 'email']);
    if (body.gov_id !== undefined) {
      set.gov_id_cipher = body.gov_id ? encryptField(body.gov_id) : null;
      set.gov_id_updated_at = new Date();
    }
    if (!Object.keys(set).length) return;
    await exec(conn, `UPDATE organisers SET ${Object.keys(set).map((k) => `${k} = ?`).join(', ')}, version = version + 1 WHERE id = ?`, [...Object.values(set), id]);
    if (Object.keys(changes).length) await audit(conn, actor, 'organiser', id, 'organiser.updated', changes);
    if (body.gov_id !== undefined) {
      const action = body.gov_id ? (before.gov_id_cipher ? 'gov_id.changed' : 'gov_id.set') : 'gov_id.removed';
      if (body.gov_id || before.gov_id_cipher) await audit(conn, actor, 'organiser', id, action, { gov_id: '(hidden)' });
    }
  });
  res.json({ ok: true });
});

/** Admins only. Every view is audited. */
organisersRouter.post('/:id/gov-id/reveal', requireRole('admin'), async (req, res) => {
  const actor = actorOf(req);
  const id = idParam(req);
  const o = await one<{ gov_id_cipher: string | null }>(pool, 'SELECT gov_id_cipher FROM organisers WHERE id = ? AND org_id = ?', [id, actor.orgId]);
  if (!o) throw notFound('Organiser');
  await audit(pool, actor, 'organiser', id, 'gov_id.viewed');
  res.set('Cache-Control', 'no-store');
  res.json({ gov_id: o.gov_id_cipher ? decryptField(o.gov_id_cipher) : null });
});
