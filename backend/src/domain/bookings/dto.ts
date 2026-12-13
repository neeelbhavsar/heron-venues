import { isoInZone, localParts } from '../../lib/time.js';
import type { Extraction } from '../types.js';
import type { ListRow } from './repo.js';

export function parseJson<T>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  return (typeof v === 'string' ? JSON.parse(v) : v) as T;
}

/** Start and end in the venue's local time and as ISO 8601 with the venue's UTC offset. */
export function schedule(row: ListRow) {
  const tz = row.venue_timezone;
  if (!row.start_at || !row.end_at || !tz) {
    return {
      date: row.event_date,
      start_time: row.start_time,
      end_time: row.end_time,
      end_date: null as string | null,
      ends_next_day: !!(row.start_time && row.end_time && row.end_time <= row.start_time),
      start: null as string | null,
      end: null as string | null,
      occupied_until: null as string | null,
      duration_minutes: row.duration_minutes,
      changeover_minutes: row.changeover_minutes,
      timezone: tz,
    };
  }
  const end = localParts(row.end_at, tz);
  return {
    date: row.event_date,
    start_time: row.start_time,
    end_time: row.end_time,
    end_date: end.date,
    ends_next_day: end.date !== row.event_date,
    start: isoInZone(row.start_at, tz),
    end: isoInZone(row.end_at, tz),
    occupied_until: row.occupied_until ? isoInZone(row.occupied_until, tz) : null,
    duration_minutes: row.duration_minutes,
    changeover_minutes: row.changeover_minutes,
    timezone: tz,
  };
}

export function toListItem(row: ListRow) {
  return {
    id: Number(row.id),
    status: row.status,
    event_name: row.event_name,
    event_type: row.event_type,
    organiser_name: row.organiser_name,
    company: row.company,
    expected_attendees: row.expected_attendees,
    schedule: schedule(row),
    start_at: row.start_at,
    room: row.room_id ? { id: row.room_id, name: row.room_name, capacity: row.room_capacity } : null,
    venue: row.venue_id ? { id: row.venue_id, name: row.venue_name, timezone: row.venue_timezone, city: row.venue_city } : null,
    organiser: row.organiser_id ? { id: row.organiser_id, name: row.organiser_link_name, company: row.organiser_link_company } : null,
    processing_status: row.processing_status,
    priority: row.round_status === 'open' ? row.round_priority : null,
    held_by: row.held_by ? { id: row.held_by, name: row.held_by_name } : null,
    external_ref: row.external_ref,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function toDetail(row: ListRow) {
  return {
    ...toListItem(row),
    contact_email: row.contact_email,
    preferred_room: row.preferred_room,
    notes: row.notes,
    processing_error: row.processing_error,
    extraction: parseJson<Extraction>(row.extraction),
    organiser: row.organiser_id
      ? { id: row.organiser_id, name: row.organiser_link_name, company: row.organiser_link_company, email: row.organiser_link_email }
      : null,
    decided_rule: row.decided_rule_name ? { id: row.decided_rule_id, name: row.decided_rule_name } : null,
    decline_reason: row.decline_reason,
    return_comment: row.return_comment,
    cancel_reason: row.cancel_reason,
    held_at: row.held_at,
    confirmed_at: row.confirmed_at,
    completed_at: row.completed_at,
    cancelled_at: row.cancelled_at,
    created_by: row.created_by ? { type: 'user', id: row.created_by, name: row.created_by_name } : row.created_by_key ? { type: 'api_key', id: row.created_by_key, name: row.created_by_key_name } : null,
    created_via: row.created_via,
  };
}

/** Shape used by the public API and webhooks: stable, snake_case, no internals. */
export function toPublicBooking(row: ListRow) {
  const s = schedule(row);
  return {
    id: Number(row.id),
    external_reference: row.external_ref,
    status: row.status,
    event_name: row.event_name,
    event_type: row.event_type,
    expected_attendees: row.expected_attendees,
    start: s.start,
    end: s.end,
    duration_minutes: row.duration_minutes,
    occupied_until: s.occupied_until,
    local: { date: row.event_date, start_time: row.start_time, end_time: row.end_time, timezone: row.venue_timezone },
    room: row.room_id ? { id: row.room_id, name: row.room_name } : null,
    venue: row.venue_id ? { id: row.venue_id, name: row.venue_name, timezone: row.venue_timezone } : null,
    organiser: row.organiser_id
      ? { id: row.organiser_id, name: row.organiser_link_name, company: row.organiser_link_company, email: row.organiser_link_email }
      : { id: null, name: row.organiser_name, company: row.company, email: row.contact_email },
    processing_status: row.processing_status,
    decline_reason: row.decline_reason,
    cancel_reason: row.cancel_reason,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
