/**
 * End-to-end tests of the HTTP API against real MySQL, Redis and S3.
 * Run inside Docker Compose:  docker compose run --rm tests
 * Uses its own database (heron_test) and Redis DB, so demo data is untouched.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_PASSWORD, ORGS, seed } from '../../src/cli/seed.js';
import { one, pool, query } from '../../src/db/pool.js';
import { migrate } from '../../src/db/migrate.js';
import { runExtraction } from '../../src/domain/extraction/job.js';
import { createApp } from '../../src/http/app.js';
import { closeQueues } from '../../src/lib/queue.js';
import { redis } from '../../src/lib/redis.js';

const app = createApp();
const samples = process.env.SAMPLES_DIR ?? join(__dirname, '..', '..', '..', 'samples');
const harbour = ORGS[0]!;
const cedar = ORGS[1]!;

type Client = Awaited<ReturnType<typeof login>>;

async function login(key: string, org = harbour) {
  const agent = request.agent(app);
  await agent.post('/api/auth/login').send({ email: `${key}@${org.domain}`, password: DEMO_PASSWORD }).expect(200);
  return {
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set('X-Requested-With', 'heron').send(body ?? {}),
    patch: (url: string, body: object) => agent.patch(url).set('X-Requested-With', 'heron').send(body),
    upload: (file: string) => agent.post('/api/bookings').set('X-Requested-With', 'heron').attach('file', readFileSync(join(samples, file)), file),
  };
}

const api = (key: string) => ({
  get: (url: string) => request(app).get(`/api/v1${url}`).set('Authorization', `Bearer ${key}`),
  post: (url: string, body?: object) => request(app).post(`/api/v1${url}`).set('Authorization', `Bearer ${key}`).send(body ?? {}),
});

let coordinator: Client;
let admin: Client;
let admin2: Client;
let manager: Client;
let manager2: Client;
let otherOrgAdmin: Client;
let rooms: Record<string, number> = {};

/** Uploads a sample, reads it, then sets the values the test needs. */
async function newBooking(by: Client, values: Record<string, unknown>, file = 'sample-1.pdf'): Promise<{ id: number; version: number }> {
  const res = await by.upload(file).expect(201);
  const id = res.body.id as number;
  const doc = await one<{ id: number }>(pool, 'SELECT id FROM booking_documents WHERE booking_id = ? ORDER BY id DESC LIMIT 1', [id]);
  await runExtraction(id, doc!.id);
  let { body } = await by.get(`/api/bookings/${id}`).expect(200);
  if (Object.keys(values).length) {
    await by.patch(`/api/bookings/${id}`, { version: body.booking.version, ...values }).expect(200);
    ({ body } = await by.get(`/api/bookings/${id}`).expect(200));
  }
  return { id, version: body.booking.version };
}

const detail = async (c: Client, id: number) => (await c.get(`/api/bookings/${id}`).expect(200)).body;

beforeAll(async () => {
  if (!process.env.DATABASE_NAME?.endsWith('_test')) throw new Error('Integration tests must run against a *_test database');
  await migrate();
  await redis.flushdb();
  await seed({ reset: true });
  coordinator = await login('coordinator');
  admin = await login('admin');
  admin2 = await login('admin2');
  manager = await login('manager');
  manager2 = await login('manager2');
  otherOrgAdmin = await login('admin', cedar);
  const { body } = await admin.get('/api/venues').expect(200);
  for (const v of body.venues) for (const r of v.rooms) rooms[r.name] = r.id;
}, 120_000);

afterAll(async () => {
  await closeQueues();
  await pool.end();
  redis.disconnect();
});

describe('sign-in', () => {
  it('rejects a wrong password and protects the API', async () => {
    await request(app).post('/api/auth/login').send({ email: `coordinator@${harbour.domain}`, password: 'nope' }).expect(401);
    await request(app).get('/api/bookings').expect(401);
  });

  it('requires the CSRF header on state-changing requests', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: `coordinator@${harbour.domain}`, password: DEMO_PASSWORD }).expect(200);
    await agent.post('/api/organisers').send({ name: 'X' }).expect(403);
  });

  it('returns the user with their timezone', async () => {
    const { body } = await coordinator.get('/api/me').expect(200);
    expect(body.user).toMatchObject({ role: 'coordinator', timezone: 'Europe/London' });
  });
});

describe('booking requests', () => {
  it('reads an uploaded request and links the organiser', async () => {
    const res = await coordinator.upload('sample-1.pdf').expect(201);
    const id = res.body.id;
    expect((await detail(coordinator, id)).booking.processing_status).toBe('pending');
    const doc = await one<{ id: number }>(pool, 'SELECT id FROM booking_documents WHERE booking_id = ?', [id]);
    await runExtraction(id, doc!.id);
    const { booking } = await detail(coordinator, id);
    expect(booking).toMatchObject({
      status: 'requested',
      processing_status: 'done',
      event_name: 'Customer advisory board',
      event_type: 'conference',
      expected_attendees: 45,
      organiser: { name: 'Elena Vasquez' },
      room: { name: 'Atrium' },
    });
    expect(booking.extraction.fields.event_date).toMatchObject({ value: '2026-12-22' });
    expect(booking.extraction.fields.event_type.confidence).toBeGreaterThan(0);
  });

  it('rejects files that are not PDFs', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: `coordinator@${harbour.domain}`, password: DEMO_PASSWORD });
    await agent.post('/api/bookings').set('X-Requested-With', 'heron').attach('file', Buffer.from('hello'), 'notes.txt').expect(400);
  });

  it('does not let Managers upload', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/login').send({ email: `manager@${harbour.domain}`, password: DEMO_PASSWORD });
    await agent.post('/api/bookings').set('X-Requested-With', 'heron').attach('file', readFileSync(join(samples, 'sample-1.pdf')), 'sample-1.pdf').expect(403);
  });

  it('refuses to overwrite someone else\'s changes', async () => {
    const { id, version } = await newBooking(coordinator, {});
    await coordinator.patch(`/api/bookings/${id}`, { version, expected_attendees: 50 }).expect(200);
    const stale = await admin.patch(`/api/bookings/${id}`, { version, event_name: 'Changed by admin' }).expect(409);
    expect(stale.body.error.code).toBe('stale_version');
  });

  it('keeps bookings inside their organisation', async () => {
    const { id } = await newBooking(coordinator, {});
    await otherOrgAdmin.get(`/api/bookings/${id}`).expect(404);
    await manager.get(`/api/bookings/${id}`).expect(404); // not waiting for them
  });
});

describe('holds, approvals and the room calendar', () => {
  let first: number;

  it('places a hold using the default rule and confirms after one Manager approves', async () => {
    const b = await newBooking(coordinator, { room_id: rooms['Atrium'], event_date: '2028-06-14', start_time: '13:00', end_time: '17:00' });
    first = b.id;
    const hold = await coordinator.post(`/api/bookings/${b.id}/hold`, { version: b.version }).expect(200);
    expect(hold.body).toMatchObject({ status: 'held', rule: 'Default: one approval from any Manager' });
    let d = await detail(manager, b.id);
    expect(d.permissions.decide).toBe(true);
    expect(d.booking.decided_rule.name).toBe('Default: one approval from any Manager');
    expect(d.booking.schedule).toMatchObject({ start: '2028-06-14T13:00:00+02:00', end: '2028-06-14T17:00:00+02:00', occupied_until: '2028-06-14T17:30:00+02:00' });
    await manager.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(200);
    d = await detail(coordinator, b.id);
    expect(d.booking.status).toBe('confirmed');
  });

  it('refuses a hold that overlaps the changeover, and allows one that starts exactly when it ends', async () => {
    const b = await newBooking(coordinator, { room_id: rooms['Atrium'], event_date: '2028-06-14', start_time: '17:15', end_time: '19:00' }, 'sample-3.pdf');
    const clash = await coordinator.post(`/api/bookings/${b.id}/hold`, { version: b.version }).expect(409);
    expect(clash.body.error.code).toBe('room_unavailable');
    expect(clash.body.error.message).toMatch(/17:30/);
    expect(clash.body.error.details.conflicts[0].id).toBe(first);
    const { booking } = await detail(coordinator, b.id);
    await coordinator.patch(`/api/bookings/${b.id}`, { version: booking.version, start_time: '17:30' }).expect(200);
    await coordinator.post(`/api/bookings/${b.id}/hold`).expect(200);
  });

  it('checks past-midnight events against the next morning', async () => {
    const late = await newBooking(coordinator, { room_id: rooms['Boardroom'], event_date: '2028-07-01', start_time: '19:00', end_time: '01:00', expected_attendees: 12 });
    await coordinator.post(`/api/bookings/${late.id}/hold`).expect(200);
    const early = await newBooking(coordinator, { room_id: rooms['Boardroom'], event_date: '2028-07-02', start_time: '01:00', end_time: '03:00', expected_attendees: 12 });
    await coordinator.post(`/api/bookings/${early.id}/hold`).expect(409);
  });

  it('does not let a person approve their own hold', async () => {
    // Weddings need an Admin. The Admin who places the hold is left out of the approvers.
    const b = await newBooking(admin, { room_id: rooms['River Room'], event_date: '2028-08-05', start_time: '15:00', end_time: '23:00', event_type: 'wedding', expected_attendees: 120 });
    const hold = await admin.post(`/api/bookings/${b.id}/hold`).expect(200);
    expect(hold.body.rule).toBe('Weddings: an Admin approves');
    const denied = await admin.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(403);
    expect(denied.body.error.message).toMatch(/placed this booking on hold/);
    await manager.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(403);
    await admin2.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(200);
    expect((await detail(admin, b.id)).booking.status).toBe('confirmed');
  });

  it('needs two different approvers when a rule says so', async () => {
    const b = await newBooking(coordinator, { room_id: rooms['Great Hall'], event_date: '2028-09-10', start_time: '09:00', end_time: '17:00', expected_attendees: 300 });
    const hold = await coordinator.post(`/api/bookings/${b.id}/hold`).expect(200);
    expect(hold.body.rule).toBe('Large events: two Managers');
    await manager.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(200);
    expect((await detail(coordinator, b.id)).booking.status).toBe('held');
    await manager.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(403); // already decided
    await manager2.post(`/api/bookings/${b.id}/decision`, { decision: 'approve' }).expect(200);
    expect((await detail(coordinator, b.id)).booking.status).toBe('confirmed');
  });

  it('auto-declines with the rule that decided', async () => {
    const b = await newBooking(coordinator, { room_id: rooms['Studio Spree'], event_date: '2028-10-03', start_time: '09:00', end_time: '17:00', expected_attendees: 20 });
    const hold = await coordinator.post(`/api/bookings/${b.id}/hold`).expect(200);
    expect(hold.body).toMatchObject({ status: 'declined', rule: 'Studio Spree: no events over six hours' });
    const { booking } = await detail(coordinator, b.id);
    expect(booking.decline_reason).toMatch(/six hours/);
  });

  it('returns a booking for changes', async () => {
    const b = await newBooking(coordinator, { room_id: rooms['Long Gallery'], event_date: '2028-11-20', start_time: '10:00', end_time: '12:00', expected_attendees: 30 });
    await coordinator.post(`/api/bookings/${b.id}/hold`).expect(200);
    await manager.post(`/api/bookings/${b.id}/decision`, { decision: 'return' }).expect(400); // needs a comment
    await manager.post(`/api/bookings/${b.id}/decision`, { decision: 'return', comment: 'Please confirm numbers.' }).expect(200);
    const { booking } = await detail(coordinator, b.id);
    expect(booking).toMatchObject({ status: 'requested', return_comment: 'Please confirm numbers.' });
  });

  it('shows the room week calendar in venue time', async () => {
    const { body } = await coordinator.get(`/api/venues/calendar?room_id=${rooms['Atrium']}&week=2028-06-12`).expect(200);
    const names = body.bookings.map((b: any) => b.id);
    expect(names).toContain(first);
  });

  it('refuses to start a hold in the skipped hour of a clock change', async () => {
    const b = await newBooking(coordinator, {});
    const res = await coordinator.patch(`/api/bookings/${b.id}`, { version: b.version, room_id: rooms['Atrium'], event_date: '2029-03-25', start_time: '02:30', end_time: '05:00' });
    // Values are saved on a requested booking; the hold explains the problem.
    if (res.status === 200) {
      const hold = await coordinator.post(`/api/bookings/${b.id}/hold`).expect(400);
      expect(hold.body.error.message).toMatch(/clocks go forward/);
    } else {
      expect(res.status).toBe(400);
      expect(res.body.error.message).toMatch(/clocks go forward/);
    }
  });
});

describe('organiser ID numbers', () => {
  let organiserId: number;

  it('never returns the ID number in lists or details', async () => {
    const { body } = await coordinator.get('/api/organisers?q=Hannah').expect(200);
    const o = body.items?.[0] ?? body.organisers?.[0];
    organiserId = o.id;
    expect(o.has_gov_id).toBe(true);
    expect(JSON.stringify(o)).not.toContain('C01X00T47');
    const one = await coordinator.get(`/api/organisers/${organiserId}`).expect(200);
    expect(JSON.stringify(one.body)).not.toContain('C01X00T47');
  });

  it('lets only Admins view it, and records each view', async () => {
    await coordinator.post(`/api/organisers/${organiserId}/gov-id/reveal`).expect(403);
    const { body } = await admin.post(`/api/organisers/${organiserId}/gov-id/reveal`).expect(200);
    expect(body.gov_id).toBe('C01X00T47');
    const audit = await query(pool, "SELECT action FROM audit_log WHERE entity_type = 'organiser' AND entity_id = ? AND action = 'gov_id.viewed'", [organiserId]);
    expect(audit.length).toBe(1);
  });
});

describe('public API', () => {
  const rw = () => api(harbour.apiKey);
  const ro = () => api(harbour.readApiKey);

  it('needs a valid key', async () => {
    await request(app).get('/api/v1/bookings').expect(401);
    await api('hv_nope_123').get('/bookings').expect(401);
  });

  it('lists bookings with offsets and pages with a cursor', async () => {
    const first = await ro().get('/bookings?state=confirmed&limit=2').expect(200);
    expect(first.body.data.length).toBe(2);
    expect(first.body.data[0].start).toMatch(/[+-]\d\d:\d\d$/);
    expect(first.body.next_cursor).toBeTruthy();
    const next = await ro().get(`/bookings?state=confirmed&limit=2&cursor=${encodeURIComponent(first.body.next_cursor)}`).expect(200);
    expect(next.body.data[0].id).not.toBe(first.body.data[0].id);
    const since = await ro().get(`/bookings?changed_since=${encodeURIComponent('2000-01-01T00:00:00+00:00')}&limit=1`).expect(200);
    expect(since.body.data.length).toBe(1);
    await ro().get('/bookings?changed_since=2026-01-01').expect(400);
  });

  it('does not show other organisations\' bookings', async () => {
    const { body } = await api(cedar.readApiKey).get('/bookings?limit=200').expect(200);
    const ours = await ro().get('/bookings?limit=1').expect(200);
    expect(body.data.map((b: any) => b.id)).not.toContain(ours.body.data[0].id);
    await api(cedar.readApiKey).get(`/bookings/${ours.body.data[0].id}`).expect(404);
  });

  it('checks room availability including changeover', async () => {
    const busy = await ro().get(`/rooms/${rooms['Atrium']}/availability?start=${encodeURIComponent('2028-06-14T17:00:00+02:00')}&end=${encodeURIComponent('2028-06-14T17:20:00+02:00')}`).expect(200);
    expect(busy.body.data.available).toBe(false);
    const free = await ro().get(`/rooms/${rooms['Atrium']}/availability?start=${encodeURIComponent('2028-06-15T09:00:00+02:00')}&end=${encodeURIComponent('2028-06-15T10:00:00+02:00')}`).expect(200);
    expect(free.body.data.available).toBe(true);
  });

  it('creates from a PDF with an external reference, and cancels', async () => {
    await request(app).post('/api/v1/bookings').set('Authorization', `Bearer ${harbour.readApiKey}`).attach('file', readFileSync(join(samples, 'sample-2.pdf')), 'sample-2.pdf').expect(403);
    const created = await request(app)
      .post('/api/v1/bookings')
      .set('Authorization', `Bearer ${harbour.apiKey}`)
      .field('external_reference', 'TIX-999')
      .attach('file', readFileSync(join(samples, 'sample-2.pdf')), 'sample-2.pdf')
      .expect(201);
    expect(created.body.data).toMatchObject({ status: 'requested', external_reference: 'TIX-999' });
    const [held] = (await rw().get('/bookings?state=held&limit=1').expect(200)).body.data;
    await ro().post(`/bookings/${held.id}/cancel`, { reason: 'x' }).expect(403);
    const cancelled = await rw().post(`/bookings/${held.id}/cancel`, { reason: 'Client changed plans' }).expect(200);
    expect(cancelled.body.data.status).toBe('cancelled');
  });

  it('rate-limits each key', async () => {
    const created = await admin.post('/api/admin/api-keys', { name: 'Tiny limit', access: 'read', rate_limit_per_minute: 3 }).expect(201);
    const key = created.body.key as string;
    for (let i = 0; i < 3; i++) await api(key).get('/rooms').expect(200);
    const limited = await api(key).get('/rooms').expect(429);
    expect(limited.headers['retry-after']).toBeTruthy();
  });

  it('stops working once revoked', async () => {
    const created = await admin.post('/api/admin/api-keys', { name: 'Short-lived', access: 'read' }).expect(201);
    await api(created.body.key).get('/rooms').expect(200);
    await admin.post(`/api/admin/api-keys/${created.body.id}/revoke`).expect(200);
    await api(created.body.key).get('/rooms').expect(401);
  });
});

describe('reports', () => {
  it('counts real hours for confirmed and completed bookings', async () => {
    const { body } = await admin.get('/api/reports/booked-hours?from=2027-03-01&to=2027-03-31').expect(200);
    const atrium = (body.rooms ?? body.items ?? []).find((r: any) => r.room === 'Atrium');
    // The spring-forward late opening: 22:00 to 04:00 local is five real hours.
    expect(atrium.total_hours ?? atrium.total).toBe(5);
  });

  it('is for Admins only', async () => {
    await coordinator.get('/api/reports/booked-hours').expect(403);
  });
});
