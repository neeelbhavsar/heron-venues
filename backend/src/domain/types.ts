export const ROLES = ['coordinator', 'manager', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export const STATUSES = ['requested', 'held', 'confirmed', 'completed', 'declined', 'cancelled'] as const;
export type BookingStatus = (typeof STATUSES)[number];
/** States in which a booking occupies its room. */
export const OCCUPYING: BookingStatus[] = ['held', 'confirmed'];
export const FINAL: BookingStatus[] = ['completed', 'declined', 'cancelled'];

export const EVENT_TYPES = ['conference', 'wedding', 'concert', 'corporate_dinner', 'exhibition', 'other'] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const EVENT_TYPE_LABEL: Record<EventType, string> = {
  conference: 'Conference',
  wedding: 'Wedding',
  concert: 'Concert',
  corporate_dinner: 'Corporate dinner',
  exhibition: 'Exhibition',
  other: 'Other',
};

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const WEBHOOK_EVENTS = ['booking.status_changed', 'booking.confirmed', 'booking.cancelled'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export type ProcessingStatus = 'pending' | 'processing' | 'done' | 'failed';

/** A booking row as stored. Instants are UTC; local date/times are in the venue's timezone. */
export interface BookingRow {
  id: number;
  org_id: number;
  status: BookingStatus;
  created_by: number | null;
  created_by_key: number | null;
  organiser_id: number | null;
  room_id: number | null;
  venue_id: number | null;
  event_name: string | null;
  event_type: EventType | null;
  organiser_name: string | null;
  company: string | null;
  contact_email: string | null;
  event_date: string | null;
  start_time: string | null;
  end_time: string | null;
  start_at: Date | null;
  end_at: Date | null;
  occupied_until: Date | null;
  changeover_minutes: number | null;
  duration_minutes: number | null;
  expected_attendees: number | null;
  preferred_room: string | null;
  notes: string | null;
  processing_status: ProcessingStatus;
  processing_error: string | null;
  extraction: Extraction | string | null;
  external_ref: string | null;
  held_by: number | null;
  held_at: Date | null;
  current_round_id: number | null;
  decided_rule_id: number | null;
  decided_rule_name: string | null;
  decline_reason: string | null;
  return_comment: string | null;
  cancel_reason: string | null;
  confirmed_at: Date | null;
  completed_at: Date | null;
  cancelled_at: Date | null;
  created_via: 'app' | 'api' | 'seed';
  version: number;
  created_at: Date;
  updated_at: Date;
}

export interface ExtractedField<T> {
  value: T | null;
  confidence: number;
  /** The text the value was read from, to help the coordinator check it. */
  source: string | null;
}

export interface Extraction {
  fields: {
    organiser_name: ExtractedField<string>;
    company: ExtractedField<string>;
    contact_email: ExtractedField<string>;
    event_name: ExtractedField<string>;
    event_date: ExtractedField<string>;
    start_time: ExtractedField<string>;
    end_time: ExtractedField<string>;
    expected_attendees: ExtractedField<number>;
    preferred_room: ExtractedField<string>;
    event_type: ExtractedField<EventType>;
  };
  /** Free-text notes found on the form (e.g. "Notes: theatre seating"). */
  notes: string | null;
  warnings: string[];
  page_count: number;
  char_count: number;
  extracted_at: string;
  engine: string;
}

export interface OrgRow {
  id: number;
  name: string;
  timezone: string;
  changeover_minutes: number;
  version: number;
}
