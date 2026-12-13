import bcrypt from 'bcryptjs';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolConnection } from 'mysql2/promise';
import { exec, one, pool, query, tx } from '../db/pool.js';
import { computeSchedule } from '../domain/bookings/service.js';
import { findConflicts } from '../domain/bookings/repo.js';
import { extractBooking } from '../domain/extraction/extract.js';
import { runExtraction } from '../domain/extraction/job.js';
import { decide, factsOf, rowToRule, type RuleInput } from '../domain/rules.js';
import type { EventType } from '../domain/types.js';
import { encryptField, sha256 } from '../lib/crypto.js';
import { ensureBucket, putObject } from '../lib/storage.js';
import { addDays, todayInTimezone } from '../lib/time.js';
import { formLines, requestFormPdf, type FormSpec, type Layout } from './requestForms.js';

export const DEMO_PASSWORD = 'Heron-demo-2026';

type Role = 'admin' | 'coordinator' | 'manager';
type SeedStatus = 'held' | 'confirmed' | 'completed' | 'declined' | 'cancelled' | 'returned';

interface SeedBooking {
  /** Days from today (in the organisation's timezone), or a fixed date. */
  day: number | string;
  start: string;
  end: string;
  room: string;
  organiser: string;
  event: string;
  type: EventType;
  attendees: number;
  status: SeedStatus;
  heldBy: string;
  /** For held bookings needing 2 approvals: one already given. */
  partial?: boolean;
  reason?: string;
  notes?: string;
  ref?: string;
  layout?: Layout;
}

interface RequestUpload {
  /** A file from samples/, or a generated form. */
  sample?: string;
  form?: { spec: Omit<FormSpec, 'date'> & { day: number }; layout: Layout };
  by: string;
  ref?: string;
}

interface OrgSeed {
  name: string;
  timezone: string;
  domain: string;
  apiKey: string;
  readApiKey: string;
  users: { key: string; name: string; role: Role; timezone: string }[];
  venues: { name: string; city: string; timezone: string; rooms: [string, number][] }[];
  organisers: { name: string; company: string | null; email: string; govId: string | null }[];
  rules: (Omit<RuleInput, 'approver_user_ids' | 'conditions'> & { approverKeys?: string[]; conditions: { field: string; op: string; value: unknown }[] })[];
  bookings: SeedBooking[];
  uploads: RequestUpload[];
}

export const ORGS: OrgSeed[] = [
  {
    name: 'Harbourlight Venues',
    timezone: 'Europe/Berlin',
    domain: 'harbourlight.example',
    apiKey: 'hv_harbour1_demo-read-write-key-for-harbourlight',
    readApiKey: 'hv_harbour2_demo-read-only-key-for-harbourlight',
    users: [
      { key: 'admin', name: 'Mara Lindqvist', role: 'admin', timezone: 'Europe/Berlin' },
      { key: 'admin2', name: 'Priya Natarajan', role: 'admin', timezone: 'Asia/Kolkata' },
      { key: 'coordinator', name: 'Tom Ashby', role: 'coordinator', timezone: 'Europe/London' },
      { key: 'coordinator2', name: 'Sofia Ruiz', role: 'coordinator', timezone: 'America/New_York' },
      { key: 'manager', name: 'Jonas Weber', role: 'manager', timezone: 'Europe/Berlin' },
      { key: 'manager2', name: 'Grace Okafor', role: 'manager', timezone: 'Europe/London' },
      { key: 'manager3', name: 'Daniel Price', role: 'manager', timezone: 'America/New_York' },
    ],
    venues: [
      { name: 'Spreewerk', city: 'Berlin', timezone: 'Europe/Berlin', rooms: [['Great Hall', 400], ['Atrium', 120], ['Studio Spree', 40]] },
      { name: 'Thameside House', city: 'London', timezone: 'Europe/London', rooms: [['River Room', 160], ['Long Gallery', 220], ['Boardroom', 18]] },
      { name: 'Pier 9', city: 'New York', timezone: 'America/New_York', rooms: [['Loft', 90], ['Terrace', 150]] },
    ],
    organisers: [
      { name: 'Hannah Weiss', company: 'Lindqvist Pharma GmbH', email: 'h.weiss@lindqvist.example', govId: 'C01X00T47' },
      { name: 'Elena Vasquez', company: 'Corvid Analytics SL', email: 'elena.vasquez@corvid.example', govId: 'X1234567-L' },
      { name: 'James Whitfield', company: 'Whitfield Music Promotions', email: 'james@whitfieldmusic.example', govId: 'GB 553 019 884' },
      { name: 'Aiko Tanaka', company: 'Ashford Bridge Partners', email: 'a.tanaka@kbpartners.example', govId: null },
      { name: 'Priya Raman', company: 'Northwind Robotics Ltd', email: 'priya.raman@northwind.example', govId: 'P7720145' },
      { name: 'Oliver & Chloe Grant', company: null, email: 'grant.wedding@mail.example', govId: 'UK-PP-558120394' },
      { name: 'Marco Bellini', company: 'Galleria Bellini', email: 'marco@galleriabellini.example', govId: null },
      { name: 'Ruth Adeyemi', company: 'Brightwater Foundation', email: 'r.adeyemi@brightwater.example', govId: 'NG-A0099812' },
      { name: 'Kevin Doyle', company: 'Hudson Yard Media', email: 'kdoyle@hudsonyard.example', govId: 'NY-D4410293' },
    ],
    rules: [
      {
        name: 'Large events: two Managers',
        enabled: true,
        combinator: 'and',
        conditions: [{ field: 'expected_attendees', op: 'gt', value: 250 }],
        outcome_type: 'require_approval',
        required_approvals: 2,
        approver_group: 'managers',
        priority: 'high',
      },
      {
        name: 'Weddings: an Admin approves',
        enabled: true,
        combinator: 'and',
        conditions: [{ field: 'event_type', op: 'eq', value: 'wedding' }],
        outcome_type: 'require_approval',
        required_approvals: 1,
        approver_group: 'admins',
        priority: 'normal',
      },
      {
        name: 'Studio Spree: no events over six hours',
        enabled: true,
        combinator: 'and',
        conditions: [
          { field: 'room_id', op: 'eq', value: 'Studio Spree' },
          { field: 'duration_hours', op: 'gt', value: 6 },
        ],
        outcome_type: 'auto_decline',
        decline_reason: 'Studio Spree is unstaffed after six hours. Offer the Atrium instead.',
      },
      {
        name: 'Concerts at Spreewerk: Jonas or Grace, urgent',
        enabled: true,
        combinator: 'and',
        conditions: [
          { field: 'event_type', op: 'eq', value: 'concert' },
          { field: 'room_id', op: 'in', value: ['Great Hall', 'Atrium'] },
        ],
        outcome_type: 'require_approval',
        required_approvals: 1,
        approver_group: 'users',
        approverKeys: ['manager', 'manager2'],
        priority: 'urgent',
      },
      {
        name: 'Long exhibitions: low priority',
        enabled: false,
        combinator: 'or',
        conditions: [
          { field: 'event_type', op: 'eq', value: 'exhibition' },
          { field: 'duration_hours', op: 'gt', value: 10 },
        ],
        outcome_type: 'require_approval',
        required_approvals: 1,
        approver_group: 'managers',
        priority: 'low',
      },
    ],
    bookings: [
      // This week and next, so the calendars have something to show.
      { day: 0, start: '09:00', end: '12:00', room: 'Atrium', organiser: 'Priya Raman', event: 'Robotics partner briefing', type: 'conference', attendees: 60, status: 'confirmed', heldBy: 'coordinator' },
      { day: 0, start: '12:30', end: '16:00', room: 'Atrium', organiser: 'Elena Vasquez', event: 'Data strategy workshop', type: 'conference', attendees: 45, status: 'held', heldBy: 'coordinator', notes: 'Starts exactly when the morning session\'s changeover ends.' },
      { day: 1, start: '18:00', end: '23:00', room: 'Great Hall', organiser: 'Ruth Adeyemi', event: 'Brightwater winter gala', type: 'corporate_dinner', attendees: 220, status: 'confirmed', heldBy: 'coordinator', ref: 'TIX-40112' },
      { day: 2, start: '18:00', end: '21:00', room: 'Loft', organiser: 'Kevin Doyle', event: 'Hudson Yard product launch', type: 'other', attendees: 85, status: 'held', heldBy: 'coordinator2' },
      { day: 3, start: '09:00', end: '17:30', room: 'Great Hall', organiser: 'Hannah Weiss', event: 'Annual sales kickoff', type: 'conference', attendees: 240, status: 'held', heldBy: 'coordinator', notes: 'Theatre seating, two microphones on stage.' },
      { day: 4, start: '10:00', end: '18:00', room: 'Long Gallery', organiser: 'Marco Bellini', event: 'Winter print exhibition', type: 'exhibition', attendees: 150, status: 'confirmed', heldBy: 'coordinator' },
      { day: 5, start: '19:00', end: '01:00', room: 'River Room', organiser: 'Oliver & Chloe Grant', event: 'Grant wedding reception', type: 'wedding', attendees: 140, status: 'held', heldBy: 'coordinator', notes: 'Runs past midnight. Band until 00:30.' },
      { day: 6, start: '13:00', end: '17:00', room: 'Boardroom', organiser: 'Aiko Tanaka', event: 'Partners quarterly review', type: 'conference', attendees: 14, status: 'confirmed', heldBy: 'coordinator' },
      { day: 9, start: '19:30', end: '23:00', room: 'Great Hall', organiser: 'James Whitfield', event: 'Midwinter strings concert', type: 'concert', attendees: 360, status: 'held', heldBy: 'coordinator', partial: true },
      { day: 12, start: '08:30', end: '17:00', room: 'Terrace', organiser: 'Kevin Doyle', event: 'Creators summit', type: 'conference', attendees: 140, status: 'confirmed', heldBy: 'coordinator2' },
      { day: 15, start: '19:00', end: '22:30', room: 'Atrium', organiser: 'Aiko Tanaka', event: 'Client appreciation dinner', type: 'corporate_dinner', attendees: 90, status: 'confirmed', heldBy: 'coordinator' },
      { day: 21, start: '20:00', end: '02:00', room: 'Great Hall', organiser: 'James Whitfield', event: 'New Year warm-up night', type: 'concert', attendees: 300, status: 'cancelled', heldBy: 'coordinator', reason: 'Promoter postponed the tour.' },
      { day: 28, start: '10:00', end: '16:00', room: 'Studio Spree', organiser: 'Priya Raman', event: 'Hardware hack day', type: 'conference', attendees: 30, status: 'returned', heldBy: 'coordinator', reason: 'Please confirm the attendee count; the studio seats 40 with tables.' },
      { day: 35, start: '09:00', end: '19:00', room: 'Studio Spree', organiser: 'Elena Vasquez', event: 'Analytics bootcamp', type: 'conference', attendees: 35, status: 'declined', heldBy: 'coordinator' },
      { day: 40, start: '18:30', end: '23:30', room: 'Long Gallery', organiser: 'Ruth Adeyemi', event: 'Donor dinner', type: 'corporate_dinner', attendees: 180, status: 'declined', heldBy: 'coordinator', reason: 'Clashes with the gallery re-hang that week.' },
      // The night the clocks go forward in Berlin: 22:00 to 04:00 local is 5 real hours.
      { day: '2027-03-27', start: '22:00', end: '04:00', room: 'Atrium', organiser: 'Marco Bellini', event: 'Spring-forward late opening', type: 'exhibition', attendees: 100, status: 'confirmed', heldBy: 'coordinator', notes: 'Clocks go forward at 02:00; the event lasts five real hours.' },
      // Past events.
      { day: -1, start: '14:00', end: '18:00', room: 'River Room', organiser: 'Priya Raman', event: 'Investor afternoon', type: 'conference', attendees: 110, status: 'confirmed', heldBy: 'coordinator', notes: 'Ended yesterday; ready to be marked completed.' },
      { day: -3, start: '19:00', end: '23:00', room: 'Great Hall', organiser: 'Ruth Adeyemi', event: 'Volunteer awards evening', type: 'corporate_dinner', attendees: 260, status: 'completed', heldBy: 'coordinator' },
      { day: -8, start: '09:00', end: '17:00', room: 'Long Gallery', organiser: 'Hannah Weiss', event: 'Regulatory affairs forum', type: 'conference', attendees: 200, status: 'completed', heldBy: 'coordinator' },
      { day: -12, start: '20:00', end: '23:30', room: 'Atrium', organiser: 'James Whitfield', event: 'Jazz quartet evening', type: 'concert', attendees: 110, status: 'completed', heldBy: 'coordinator' },
      { day: -20, start: '15:00', end: '23:59', room: 'River Room', organiser: 'Oliver & Chloe Grant', event: 'Engagement party', type: 'other', attendees: 90, status: 'completed', heldBy: 'coordinator' },
      { day: -26, start: '11:00', end: '19:00', room: 'Terrace', organiser: 'Kevin Doyle', event: 'Autumn makers market', type: 'exhibition', attendees: 150, status: 'completed', heldBy: 'coordinator2' },
      { day: -33, start: '18:00', end: '22:00', room: 'Loft', organiser: 'Kevin Doyle', event: 'Podcast live taping', type: 'other', attendees: 70, status: 'cancelled', heldBy: 'coordinator2', reason: 'Host unwell.' },
      { day: -45, start: '09:00', end: '16:00', room: 'Great Hall', organiser: 'Priya Raman', event: 'Robotics expo', type: 'exhibition', attendees: 380, status: 'completed', heldBy: 'coordinator' },
      { day: -60, start: '19:00', end: '00:30', room: 'Long Gallery', organiser: 'Oliver & Chloe Grant', event: 'Grant family wedding', type: 'wedding', attendees: 170, status: 'completed', heldBy: 'coordinator' },
    ],
    uploads: [
      { sample: 'sample-1.pdf', by: 'coordinator' },
      { sample: 'sample-2.pdf', by: 'coordinator' },
      { sample: 'sample-3.pdf', by: 'coordinator2', ref: 'PARTNER-7731' },
      {
        form: {
          layout: 'web',
          spec: { organiser: 'Lena Becker', company: 'Becker & Hart Ltd', email: 'lena@beckerhart.example', event: 'Becker-Hart wedding reception', day: 44, start: '19:00', end: '01:00', attendees: 180, room: 'River Room', notes: 'Round tables, dance floor.' },
        },
        by: 'coordinator',
      },
      {
        form: {
          layout: 'table',
          spec: { organiser: 'Marco Bellini', company: 'Galleria Bellini', email: 'marco@galleriabellini.example', event: 'Spring sculpture showcase', day: 52, start: '10:00', end: '20:00', attendees: 210, room: 'Long Gallery' },
        },
        by: 'coordinator',
      },
      {
        form: {
          layout: 'sparse',
          spec: { organiser: 'Nadia Petrova', company: null, email: null, event: 'Book club anniversary', day: 30, start: null, end: null, attendees: null, room: null },
        },
        by: 'coordinator2',
      },
    ],
  },
  {
    name: 'Cedar & Stone Events',
    timezone: 'Australia/Sydney',
    domain: 'cedarstone.example',
    apiKey: 'hv_cedar001_demo-read-write-key-for-cedar-and-stone',
    readApiKey: 'hv_cedar002_demo-read-only-key-for-cedar-and-stone',
    users: [
      { key: 'admin', name: 'Olivia Hart', role: 'admin', timezone: 'Australia/Sydney' },
      { key: 'coordinator', name: 'Ben Carter', role: 'coordinator', timezone: 'Australia/Sydney' },
      { key: 'manager', name: 'Mia Wong', role: 'manager', timezone: 'Australia/Sydney' },
      { key: 'manager2', name: 'Liam Patel', role: 'manager', timezone: 'Pacific/Auckland' },
    ],
    venues: [
      { name: 'Harbour Pavilion', city: 'Sydney', timezone: 'Australia/Sydney', rooms: [['Main Hall', 300], ['Garden Room', 80]] },
      { name: 'Waitematā House', city: 'Auckland', timezone: 'Pacific/Auckland', rooms: [['Ballroom', 250], ['Library', 30]] },
    ],
    organisers: [
      { name: 'Grace Liu', company: 'Kookaburra Software Pty Ltd', email: 'grace.liu@kookaburra.example', govId: 'PA4471093' },
      { name: 'Ari Ngata', company: 'Te Awa Collective', email: 'ari@teawa.example', govId: null },
      { name: 'Sam & Jo Fletcher', company: null, email: 'fletchers@mail.example', govId: 'N5520198' },
    ],
    rules: [
      {
        name: 'More than 150 guests: an Admin approves',
        enabled: true,
        combinator: 'and',
        conditions: [{ field: 'expected_attendees', op: 'gt', value: 150 }],
        outcome_type: 'require_approval',
        required_approvals: 1,
        approver_group: 'admins',
        priority: 'high',
      },
      {
        name: 'Short Library meetings: low priority',
        enabled: true,
        combinator: 'and',
        conditions: [
          { field: 'room_id', op: 'eq', value: 'Library' },
          { field: 'duration_hours', op: 'lt', value: 3 },
        ],
        outcome_type: 'require_approval',
        required_approvals: 1,
        approver_group: 'managers',
        priority: 'low',
      },
    ],
    bookings: [
      { day: 1, start: '09:00', end: '17:00', room: 'Main Hall', organiser: 'Grace Liu', event: 'Kookaburra developer day', type: 'conference', attendees: 220, status: 'held', heldBy: 'coordinator' },
      { day: 3, start: '10:00', end: '12:00', room: 'Library', organiser: 'Ari Ngata', event: 'Board check-in', type: 'conference', attendees: 12, status: 'confirmed', heldBy: 'coordinator' },
      { day: 8, start: '16:00', end: '23:30', room: 'Ballroom', organiser: 'Sam & Jo Fletcher', event: 'Fletcher wedding', type: 'wedding', attendees: 160, status: 'confirmed', heldBy: 'coordinator' },
      { day: 14, start: '19:00', end: '23:00', room: 'Garden Room', organiser: 'Ari Ngata', event: 'Summer songs night', type: 'concert', attendees: 75, status: 'held', heldBy: 'coordinator' },
      { day: -6, start: '18:00', end: '22:00', room: 'Main Hall', organiser: 'Grace Liu', event: 'Year-end team dinner', type: 'corporate_dinner', attendees: 140, status: 'completed', heldBy: 'coordinator' },
      { day: -15, start: '10:00', end: '16:00', room: 'Garden Room', organiser: 'Ari Ngata', event: 'Weaving exhibition', type: 'exhibition', attendees: 60, status: 'cancelled', heldBy: 'coordinator', reason: 'Artist withdrew.' },
      // Sydney's clocks go back on 4 April 2027: 22:00 to 04:00 local is 7 real hours.
      { day: '2027-04-03', start: '22:00', end: '04:00', room: 'Main Hall', organiser: 'Grace Liu', event: 'Daylight-saving hackathon', type: 'conference', attendees: 120, status: 'confirmed', heldBy: 'coordinator' },
    ],
    uploads: [
      {
        form: {
          layout: 'letter',
          spec: { organiser: 'Grace Liu', company: 'Kookaburra Software Pty Ltd', email: 'grace.liu@kookaburra.example', event: 'Autumn product summit', day: 33, start: '09:30', end: '17:00', attendees: 180, room: 'Main Hall' },
        },
        by: 'coordinator',
      },
    ],
  },
];

// ---------------------------------------------------------------------------

async function resetAll(): Promise<void> {
  const conn = await pool.getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of [
      'webhook_deliveries', 'webhooks', 'exports', 'booking_comments', 'approval_tasks', 'approval_rounds', 'booking_documents', 'bookings',
      'audit_log', 'api_keys', 'approval_rules', 'organisers', 'rooms', 'venues', 'users', 'organisations',
    ]) {
      await conn.query(`TRUNCATE TABLE ${t}`);
    }
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    conn.release();
  }
}

const samplesDir = () => {
  const candidates = [process.env.SAMPLES_DIR, join(process.cwd(), '..', 'samples'), join(process.cwd(), 'samples')].filter(Boolean) as string[];
  return candidates.find((d) => existsSync(join(d, 'sample-1.pdf')));
};

async function auditAt(conn: PoolConnection, orgId: number, bookingId: number, at: Date, action: string, actor: { type: 'user' | 'system'; id: number | null; label: string }, changes: Record<string, unknown> | null) {
  await exec(conn, 'INSERT INTO audit_log (org_id, entity_type, entity_id, action, actor_type, actor_id, actor_label, changes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    orgId,
    'booking',
    bookingId,
    action,
    actor.type,
    actor.id,
    actor.label,
    changes ? JSON.stringify(changes) : null,
    at,
  ]);
}

export async function seed(opts: { reset: boolean }): Promise<void> {
  if (opts.reset) await resetAll();
  await ensureBucket();
  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const dir = samplesDir();

  for (const o of ORGS) {
    const exists = await one<{ id: number }>(pool, 'SELECT id FROM organisations WHERE name = ?', [o.name]);
    if (exists) {
      console.log(`${o.name} already exists; skipping. (Use --reset to start again.)`);
      continue;
    }
    const today = todayInTimezone(o.timezone);
    const now = new Date();

    const ctx = await tx(async (conn) => {
      const orgId = (await exec(conn, 'INSERT INTO organisations (name, timezone, changeover_minutes) VALUES (?, ?, 30)', [o.name, o.timezone])).insertId;
      const users = new Map<string, { id: number; name: string; email: string; role: Role }>();
      for (const u of o.users) {
        const email = `${u.key}@${o.domain}`;
        const id = (await exec(conn, 'INSERT INTO users (org_id, email, name, password_hash, role, timezone) VALUES (?, ?, ?, ?, ?, ?)', [orgId, email, u.name, passwordHash, u.role, u.timezone])).insertId;
        users.set(u.key, { id, name: u.name, email, role: u.role });
      }
      const rooms = new Map<string, { id: number; venueId: number; timezone: string }>();
      for (const v of o.venues) {
        const venueId = (await exec(conn, 'INSERT INTO venues (org_id, name, city, timezone) VALUES (?, ?, ?, ?)', [orgId, v.name, v.city, v.timezone])).insertId;
        for (const [name, capacity] of v.rooms) {
          const id = (await exec(conn, 'INSERT INTO rooms (org_id, venue_id, name, capacity) VALUES (?, ?, ?, ?)', [orgId, venueId, name, capacity])).insertId;
          rooms.set(name, { id, venueId, timezone: v.timezone });
        }
      }
      const organisers = new Map<string, { id: number; email: string; company: string | null }>();
      for (const g of o.organisers) {
        const id = (
          await exec(conn, 'INSERT INTO organisers (org_id, name, company, email, gov_id_cipher, gov_id_updated_at) VALUES (?, ?, ?, ?, ?, ?)', [
            orgId,
            g.name,
            g.company,
            g.email,
            g.govId ? encryptField(g.govId) : null,
            g.govId ? now : null,
          ])
        ).insertId;
        organisers.set(g.name, { id, email: g.email, company: g.company });
      }
      let pos = 0;
      for (const r of o.rules) {
        const conditions = r.conditions.map((c) => ({
          ...c,
          value: c.field === 'room_id' ? (Array.isArray(c.value) ? c.value.map((n) => rooms.get(n as string)!.id) : rooms.get(c.value as string)!.id) : c.value,
        }));
        await exec(
          conn,
          `INSERT INTO approval_rules (org_id, name, position, enabled, combinator, conditions, outcome_type, required_approvals, approver_group, approver_user_ids, priority, decline_reason)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            orgId,
            r.name,
            ++pos,
            r.enabled ? 1 : 0,
            r.combinator,
            JSON.stringify(conditions),
            r.outcome_type,
            r.required_approvals ?? null,
            r.approver_group ?? null,
            r.approverKeys ? JSON.stringify(r.approverKeys.map((k) => users.get(k)!.id)) : null,
            r.priority ?? null,
            r.decline_reason ?? null,
          ],
        );
      }
      const admin = users.get('admin')!;
      for (const [key, access, name] of [
        [o.apiKey, 'read_write', 'Ticketing (demo, read-write)'],
        [o.readApiKey, 'read', 'Signage screens (demo, read-only)'],
      ] as const) {
        await exec(conn, 'INSERT INTO api_keys (org_id, name, key_prefix, key_hash, access, rate_limit_per_minute, created_by) VALUES (?, ?, ?, ?, ?, 120, ?)', [
          orgId,
          name,
          key.slice(0, 11),
          sha256(key),
          access,
          admin.id,
        ]);
      }
      return { orgId, users, rooms, organisers };
    });

    // Bookings that have been through the workflow.
    const rules = (await query(pool, 'SELECT * FROM approval_rules WHERE org_id = ? ORDER BY position', [ctx.orgId])).map(rowToRule);
    const roomNames = [...ctx.rooms.keys()];
    let n = 0;
    for (const b of o.bookings) {
      const date = typeof b.day === 'string' ? b.day : addDays(today, b.day);
      if (typeof b.day === 'string' && date < today) continue;
      const room = ctx.rooms.get(b.room)!;
      const organiser = ctx.organisers.get(b.organiser)!;
      const holder = ctx.users.get(b.heldBy)!;
      const s = computeSchedule(date, b.start, b.end, room.timezone, 30);
      const spec: FormSpec = { organiser: b.organiser, company: organiser.company, email: organiser.email, event: b.event, date, start: b.start, end: b.end, attendees: b.attendees, room: b.room, notes: b.notes ?? null };
      const layout: Layout = b.layout ?? (['standard', 'table', 'web', 'letter'] as Layout[])[n++ % 4]!;
      const pdf = requestFormPdf(spec, layout);
      const text = formLines(spec, layout)
        .map((l) => (typeof l === 'string' ? l : `${l.text}${l.right ? `  ${l.right}` : ''}`))
        .join('\n');
      const extraction = extractBooking(text, 1, { rooms: roomNames, today });
      const key = `orgs/${ctx.orgId}/requests/seed/${sha256(`${o.name}-${b.event}-${date}`).slice(0, 16)}.pdf`;
      await putObject(key, pdf, 'application/pdf');

      const occupying = b.status === 'held' || b.status === 'confirmed';
      const createdAt = new Date(Math.min(now.getTime() - 86_400_000 * (2 + (n % 5)), s.start_at.getTime() - 86_400_000 * (12 + (n % 9))));
      const heldAt = new Date(createdAt.getTime() + 86_400_000 * (0.5 + (n % 3)));
      const decidedAt = new Date(Math.min(now.getTime() - 3_600_000, heldAt.getTime() + 86_400_000 * (1 + (n % 4))));

      await tx(async (conn) => {
        if (occupying) {
          const clash = await findConflicts(conn, room.id, s.start_at, s.occupied_until);
          if (clash.length) throw new Error(`Seed data double-books ${b.room} for "${b.event}"`);
        }
        const decision = decide(rules, factsOf({ expected_attendees: b.attendees, event_type: b.type, room_id: room.id, duration_minutes: s.duration_minutes }));
        const autoDeclined = decision.outcome.type === 'auto_decline';
        const status = b.status === 'returned' ? 'requested' : b.status;
        const res = await exec(
          conn,
          `INSERT INTO bookings (org_id, status, created_by, organiser_id, room_id, venue_id, event_name, event_type, organiser_name, company, contact_email,
             event_date, start_time, end_time, start_at, end_at, occupied_until, changeover_minutes, duration_minutes, expected_attendees, preferred_room, notes,
             processing_status, extraction, external_ref, held_by, held_at, decided_rule_id, decided_rule_name, decline_reason, return_comment, cancel_reason,
             confirmed_at, completed_at, cancelled_at, created_via, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'seed', ?)`,
          [
            ctx.orgId, status, holder.id, organiser.id, room.id, room.venueId, b.event, b.type, b.organiser, organiser.company, organiser.email,
            date, b.start, b.end, s.start_at, s.end_at, s.occupied_until, 30, s.duration_minutes, b.attendees, b.room, b.notes ?? null,
            JSON.stringify(extraction), b.ref ?? null, holder.id, heldAt, decision.rule?.id ?? null, decision.ruleName,
            b.status === 'declined' ? (autoDeclined ? (decision.outcome as { reason: string }).reason : b.reason ?? 'Not suitable for this room.') : null,
            b.status === 'returned' ? b.reason ?? null : null,
            b.status === 'cancelled' ? b.reason ?? 'Cancelled by the organiser.' : null,
            ['confirmed', 'completed'].includes(b.status) || (b.status === 'cancelled' && !!(n % 2)) ? decidedAt : null,
            b.status === 'completed' ? new Date(Math.min(now.getTime(), s.end_at.getTime() + 86_400_000)) : null,
            b.status === 'cancelled' ? decidedAt : null,
            createdAt,
          ],
        );
        const id = res.insertId;
        await exec(conn, 'INSERT INTO booking_documents (booking_id, org_id, storage_key, filename, size_bytes, sha256, uploaded_by, text_content, page_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)', [
          id, ctx.orgId, key, `${b.event.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`, pdf.length, sha256(pdf), holder.id, text, createdAt,
        ]);
        const sys = { type: 'user' as const, id: holder.id, label: `${holder.name} <${holder.email}>` };
        await auditAt(conn, ctx.orgId, id, createdAt, 'booking.requested', sys, { filename: 'request form' });
        await auditAt(conn, ctx.orgId, id, new Date(createdAt.getTime() + 60_000), 'booking.read', { type: 'system', id: null, label: 'Request reader' }, { engine: extraction.engine });

        // The approval round from when the hold was placed.
        const out = decision.outcome;
        if (out.type === 'auto_decline') {
          const round = await exec(conn, "INSERT INTO approval_rounds (booking_id, org_id, round_no, rule_id, rule_name, outcome_type, status, held_by, opened_at, closed_at) VALUES (?, ?, 1, ?, ?, 'auto_decline', 'declined', ?, ?, ?)", [
            id, ctx.orgId, decision.rule?.id ?? null, decision.ruleName, holder.id, heldAt, heldAt,
          ]);
          await exec(conn, 'UPDATE bookings SET current_round_id = ? WHERE id = ?', [round.insertId, id]);
          await auditAt(conn, ctx.orgId, id, heldAt, 'booking.auto_declined', sys, { status: { from: 'requested', to: 'declined' }, rule: decision.ruleName, reason: out.reason });
          return;
        }
        const eligible = [...ctx.users.values()]
          .filter((u) => (out.group === 'users' ? out.userIds.includes(u.id) : u.role === (out.group === 'admins' ? 'admin' : 'manager')))
          .filter((u) => u.id !== holder.id);
        const roundStatus = { held: 'open', confirmed: 'approved', completed: 'approved', declined: 'declined', cancelled: n % 2 ? 'approved' : 'cancelled', returned: 'returned' }[b.status];
        const round = await exec(
          conn,
          `INSERT INTO approval_rounds (booking_id, org_id, round_no, rule_id, rule_name, outcome_type, required_approvals, approver_group, priority, status, held_by, opened_at, closed_at)
           VALUES (?, ?, 1, ?, ?, 'require_approval', ?, ?, ?, ?, ?, ?, ?)`,
          [id, ctx.orgId, decision.rule?.id ?? null, decision.ruleName, out.required, out.group, out.priority, roundStatus, holder.id, heldAt, roundStatus === 'open' ? null : decidedAt],
        );
        await exec(conn, 'UPDATE bookings SET current_round_id = ? WHERE id = ?', [round.insertId, id]);
        await auditAt(conn, ctx.orgId, id, heldAt, 'booking.held', sys, {
          status: { from: 'requested', to: 'held' },
          rule: decision.ruleName,
          required_approvals: out.required,
          approvers: eligible.map((u) => u.id),
          priority: out.priority,
        });
        let approvedCount = roundStatus === 'approved' ? out.required : b.partial ? 1 : 0;
        for (const [i, u] of eligible.entries()) {
          let taskStatus = 'pending';
          let comment: string | null = null;
          if (approvedCount > 0) {
            taskStatus = 'approved';
            approvedCount--;
          } else if (i === 0 && (b.status === 'declined' || b.status === 'returned')) {
            taskStatus = b.status === 'declined' ? 'declined' : 'returned';
            comment = b.reason ?? null;
          } else if (roundStatus !== 'open') {
            taskStatus = 'cancelled';
          }
          await exec(conn, 'INSERT INTO approval_tasks (round_id, booking_id, org_id, user_id, status, comment, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [
            round.insertId, id, ctx.orgId, u.id, taskStatus, comment, ['approved', 'declined', 'returned'].includes(taskStatus) ? decidedAt : null,
          ]);
          if (['approved', 'declined', 'returned'].includes(taskStatus)) {
            await auditAt(conn, ctx.orgId, id, decidedAt, `approval.${taskStatus}`, { type: 'user', id: u.id, label: `${u.name} <${u.email}>` }, comment ? { comment } : null);
          }
        }
        if (['confirmed', 'completed'].includes(b.status) || (b.status === 'cancelled' && roundStatus === 'approved')) {
          await auditAt(conn, ctx.orgId, id, decidedAt, 'booking.confirmed', { type: 'system', id: null, label: 'Approvals complete' }, { status: { from: 'held', to: 'confirmed' } });
        }
        if (b.status === 'completed') await auditAt(conn, ctx.orgId, id, new Date(Math.min(now.getTime(), s.end_at.getTime() + 86_400_000)), 'booking.completed', sys, { status: { from: 'confirmed', to: 'completed' } });
        if (b.status === 'cancelled') await auditAt(conn, ctx.orgId, id, decidedAt, 'booking.cancelled', sys, { reason: b.reason ?? null });
      });
    }

    // Request forms uploaded and read by the real reader.
    for (const u of o.uploads) {
      let pdf: Buffer;
      let filename: string;
      if (u.sample) {
        if (!dir) {
          console.log(`  (samples folder not found; skipping ${u.sample})`);
          continue;
        }
        pdf = readFileSync(join(dir, u.sample));
        filename = u.sample;
      } else {
        const { day, ...rest } = u.form!.spec;
        pdf = requestFormPdf({ ...rest, date: addDays(today, day) }, u.form!.layout);
        filename = `${(rest.event ?? 'request').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`;
      }
      const by = ctx.users.get(u.by)!;
      const key = `orgs/${ctx.orgId}/requests/seed/${sha256(pdf).slice(0, 16)}-${filename}`;
      await putObject(key, pdf, 'application/pdf');
      const { id, docId } = await tx(async (conn) => {
        const r = await exec(conn, "INSERT INTO bookings (org_id, status, created_by, processing_status, external_ref, created_via) VALUES (?, 'requested', ?, 'pending', ?, 'seed')", [ctx.orgId, by.id, u.ref ?? null]);
        const d = await exec(conn, 'INSERT INTO booking_documents (booking_id, org_id, storage_key, filename, size_bytes, sha256, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [
          r.insertId, ctx.orgId, key, filename, pdf.length, sha256(pdf), by.id,
        ]);
        await auditAt(conn, ctx.orgId, r.insertId, new Date(), 'booking.requested', { type: 'user', id: by.id, label: `${by.name} <${by.email}>` }, { filename });
        return { id: r.insertId, docId: d.insertId };
      });
      await runExtraction(id, docId);
    }
    console.log(`Seeded ${o.name}: ${o.bookings.length + o.uploads.length} bookings.`);
  }
}
