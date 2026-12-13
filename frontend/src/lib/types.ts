export type Role = 'coordinator' | 'manager' | 'admin';
export type Status = 'requested' | 'held' | 'confirmed' | 'completed' | 'declined' | 'cancelled';
export type EventType = 'conference' | 'wedding' | 'concert' | 'corporate_dinner' | 'exhibition' | 'other';
export type Priority = 'low' | 'normal' | 'high' | 'urgent';
export type ProcessingStatus = 'pending' | 'processing' | 'done' | 'failed';

export interface User {
  id: number;
  org_id: number;
  email: string;
  name: string;
  role: Role;
  timezone: string;
}

export interface Organisation {
  id: number;
  name: string;
  timezone: string;
  changeover_minutes: number;
  version: number;
}

export interface Me {
  user: User;
  organisation: Organisation;
}

export interface DirectoryUser {
  id: number;
  name: string;
  email: string;
  role: Role;
  active?: number | boolean;
}

export interface Schedule {
  date: string | null;
  start_time: string | null;
  end_time: string | null;
  end_date: string | null;
  ends_next_day: boolean;
  start: string | null;
  end: string | null;
  occupied_until: string | null;
  duration_minutes: number | null;
  changeover_minutes: number | null;
  timezone: string | null;
}

export interface BookingListItem {
  id: number;
  status: Status;
  event_name: string | null;
  event_type: EventType | null;
  organiser_name: string | null;
  company: string | null;
  expected_attendees: number | null;
  schedule: Schedule;
  start_at: string | null;
  room: { id: number; name: string; capacity: number } | null;
  venue: { id: number; name: string; timezone: string; city: string | null } | null;
  organiser: { id: number; name: string; company: string | null; email?: string | null } | null;
  processing_status: ProcessingStatus;
  priority: Priority | null;
  held_by: { id: number; name: string } | null;
  external_ref: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface ExtractedField {
  value: string | number | null;
  confidence: number;
  source: string | null;
}

export interface Extraction {
  fields: Record<string, ExtractedField>;
  notes: string | null;
  warnings: string[];
  page_count: number;
  char_count: number;
  extracted_at: string;
  engine: string;
}

export interface BookingDetail extends BookingListItem {
  contact_email: string | null;
  preferred_room: string | null;
  notes: string | null;
  processing_error: string | null;
  extraction: Extraction | null;
  decided_rule: { id: number | null; name: string } | null;
  decline_reason: string | null;
  return_comment: string | null;
  cancel_reason: string | null;
  held_at: string | null;
  confirmed_at: string | null;
  completed_at: string | null;
  cancelled_at: string | null;
  created_by: { type: 'user' | 'api_key'; id: number; name: string } | null;
  created_via: 'app' | 'api' | 'seed';
}

export interface ApprovalTask {
  id: number;
  round_id: number;
  user_id: number;
  status: 'pending' | 'approved' | 'declined' | 'returned' | 'cancelled' | 'reassigned';
  comment: string | null;
  decided_at: string | null;
  reassigned_from: number | null;
  user_name: string;
  user_role: Role;
}

export interface ApprovalRound {
  id: number;
  round_no: number;
  rule_id: number | null;
  rule_name: string;
  outcome_type: 'require_approval' | 'auto_decline';
  required_approvals: number;
  approver_group: 'managers' | 'admins' | 'users' | null;
  priority: Priority | null;
  status: 'open' | 'approved' | 'declined' | 'returned' | 'cancelled';
  held_by: number | null;
  held_by_name: string | null;
  opened_at: string;
  closed_at: string | null;
  tasks: ApprovalTask[];
  approved_count: number;
}

export interface BookingResponse {
  booking: BookingDetail;
  documents: { id: number; filename: string; size_bytes: number; page_count: number | null; created_at: string; uploaded_by_name: string | null; uploaded_by_key_name: string | null }[];
  rounds: ApprovalRound[];
  permissions: Record<'edit' | 'reschedule' | 'hold' | 'decide' | 'reassign' | 'cancel' | 'complete' | 'read_again' | 'comment', boolean>;
}

export interface Room {
  id: number;
  venue_id: number;
  name: string;
  capacity: number;
  archived_at: string | null;
  version: number;
}

export interface Venue {
  id: number;
  name: string;
  city: string | null;
  timezone: string;
  archived_at: string | null;
  version: number;
  rooms: Room[];
}

export interface Organiser {
  id: number;
  name: string;
  company: string | null;
  email: string | null;
  has_gov_id: boolean;
  gov_id_updated_at: string | null;
  version: number;
  booking_count: number;
  created_at: string;
  updated_at: string;
}

export interface AuditEvent {
  id: number;
  entity_type: string;
  entity_id: number;
  action: string;
  actor_type: 'user' | 'api_key' | 'system';
  actor_label: string;
  changes: Record<string, unknown> | string | null;
  created_at: string;
}

export type RuleField = 'expected_attendees' | 'event_type' | 'room_id' | 'duration_hours';
export type Operator = 'eq' | 'neq' | 'gt' | 'lt' | 'in';
export interface Condition {
  field: RuleField;
  op: Operator;
  value: string | number | (string | number)[];
}
export interface Rule {
  id: number;
  name: string;
  position: number;
  enabled: boolean;
  combinator: 'and' | 'or';
  conditions: Condition[];
  outcome_type: 'require_approval' | 'auto_decline';
  required_approvals: number | null;
  approver_group: 'managers' | 'admins' | 'users' | null;
  approver_user_ids: number[] | null;
  priority: Priority | null;
  decline_reason: string | null;
  version: number;
  decided_count: number;
}
