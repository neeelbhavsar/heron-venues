CREATE TABLE organisations (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  changeover_minutes INT UNSIGNED NOT NULL DEFAULT 30,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  email VARCHAR(255) NOT NULL,
  name VARCHAR(200) NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  role ENUM('coordinator','manager','admin') NOT NULL,
  timezone VARCHAR(64) NOT NULL DEFAULT 'UTC',
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_users_email (email),
  KEY ix_users_org_role (org_id, role, active),
  CONSTRAINT fk_users_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE venues (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NOT NULL,
  city VARCHAR(120) NULL,
  timezone VARCHAR(64) NOT NULL,
  archived_at DATETIME(3) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_venues_org (org_id, archived_at, name),
  CONSTRAINT fk_venues_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE rooms (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  venue_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NOT NULL,
  capacity INT UNSIGNED NOT NULL,
  archived_at DATETIME(3) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_rooms_org (org_id, venue_id, archived_at),
  CONSTRAINT fk_rooms_venue FOREIGN KEY (venue_id) REFERENCES venues(id),
  CONSTRAINT fk_rooms_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE organisers (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NOT NULL,
  company VARCHAR(255) NULL,
  email VARCHAR(255) NULL,
  -- AES-256-GCM ciphertext (base64 iv.tag.data). Returned only to Admins, and every view is audited.
  gov_id_cipher VARCHAR(512) NULL,
  gov_id_updated_at DATETIME(3) NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_org_name (org_id, name),
  KEY ix_org_email (org_id, email),
  CONSTRAINT fk_organisers_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_rules (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NOT NULL,
  position INT NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  combinator ENUM('and','or') NOT NULL DEFAULT 'and',
  conditions JSON NOT NULL,
  outcome_type ENUM('require_approval','auto_decline') NOT NULL,
  required_approvals TINYINT UNSIGNED NULL,
  approver_group ENUM('managers','admins','users') NULL,
  approver_user_ids JSON NULL,
  priority ENUM('low','normal','high','urgent') NULL,
  decline_reason TEXT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  deleted_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_rules_org_pos (org_id, deleted_at, position),
  CONSTRAINT fk_rules_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE api_keys (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  name VARCHAR(200) NOT NULL,
  key_prefix VARCHAR(16) NOT NULL,
  key_hash CHAR(64) NOT NULL,
  access ENUM('read','read_write') NOT NULL,
  rate_limit_per_minute INT UNSIGNED NOT NULL,
  created_by INT UNSIGNED NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_used_at DATETIME(3) NULL,
  revoked_at DATETIME(3) NULL,
  revoked_by INT UNSIGNED NULL,
  UNIQUE KEY uq_key_hash (key_hash),
  KEY ix_key_org (org_id),
  CONSTRAINT fk_key_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE bookings (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  status ENUM('requested','held','confirmed','completed','declined','cancelled') NOT NULL DEFAULT 'requested',
  created_by INT UNSIGNED NULL,
  created_by_key INT UNSIGNED NULL,
  organiser_id INT UNSIGNED NULL,
  room_id INT UNSIGNED NULL,
  venue_id INT UNSIGNED NULL,
  event_name VARCHAR(255) NULL,
  event_type ENUM('conference','wedding','concert','corporate_dinner','exhibition','other') NULL,
  organiser_name VARCHAR(200) NULL,
  company VARCHAR(255) NULL,
  contact_email VARCHAR(255) NULL,
  -- As entered, in the venue's local time.
  event_date DATE NULL,
  start_time CHAR(5) NULL,
  end_time CHAR(5) NULL,
  -- Real instants (UTC), derived from the local values and the venue's timezone.
  start_at DATETIME(3) NULL,
  end_at DATETIME(3) NULL,
  -- end_at + changeover: the room is busy until then.
  occupied_until DATETIME(3) NULL,
  changeover_minutes INT UNSIGNED NULL,
  duration_minutes INT UNSIGNED NULL,
  expected_attendees INT UNSIGNED NULL,
  preferred_room VARCHAR(255) NULL,
  notes TEXT NULL,
  processing_status ENUM('pending','processing','done','failed') NOT NULL DEFAULT 'pending',
  processing_error VARCHAR(1000) NULL,
  extraction JSON NULL,
  external_ref VARCHAR(255) NULL,
  held_by INT UNSIGNED NULL,
  held_at DATETIME(3) NULL,
  current_round_id BIGINT UNSIGNED NULL,
  decided_rule_id INT UNSIGNED NULL,
  decided_rule_name VARCHAR(200) NULL,
  decline_reason TEXT NULL,
  return_comment TEXT NULL,
  cancel_reason TEXT NULL,
  confirmed_at DATETIME(3) NULL,
  completed_at DATETIME(3) NULL,
  cancelled_at DATETIME(3) NULL,
  created_via ENUM('app','api','seed') NOT NULL DEFAULT 'app',
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_b_org_start (org_id, start_at, id),
  KEY ix_b_org_status_start (org_id, status, start_at),
  KEY ix_b_room_busy (room_id, status, start_at, occupied_until),
  KEY ix_b_org_venue_start (org_id, venue_id, start_at),
  KEY ix_b_org_updated (org_id, updated_at, id),
  KEY ix_b_org_event_date (org_id, event_date),
  KEY ix_b_org_confirmed (org_id, confirmed_at),
  KEY ix_b_org_processing (org_id, processing_status),
  KEY ix_b_org_extref (org_id, external_ref),
  KEY ix_b_org_organiser (org_id, organiser_id),
  CONSTRAINT fk_b_org FOREIGN KEY (org_id) REFERENCES organisations(id),
  CONSTRAINT fk_b_room FOREIGN KEY (room_id) REFERENCES rooms(id),
  CONSTRAINT fk_b_organiser FOREIGN KEY (organiser_id) REFERENCES organisers(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE booking_documents (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id BIGINT UNSIGNED NOT NULL,
  org_id INT UNSIGNED NOT NULL,
  storage_key VARCHAR(500) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  size_bytes INT UNSIGNED NOT NULL,
  sha256 CHAR(64) NOT NULL,
  uploaded_by INT UNSIGNED NULL,
  uploaded_by_key INT UNSIGNED NULL,
  text_content MEDIUMTEXT NULL,
  page_count INT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_doc_booking (booking_id),
  CONSTRAINT fk_doc_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- One row each time a hold is placed: which rule decided, and how many approvals it needs.
CREATE TABLE approval_rounds (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id BIGINT UNSIGNED NOT NULL,
  org_id INT UNSIGNED NOT NULL,
  round_no INT UNSIGNED NOT NULL,
  rule_id INT UNSIGNED NULL,
  rule_name VARCHAR(200) NOT NULL,
  outcome_type ENUM('require_approval','auto_decline') NOT NULL,
  required_approvals TINYINT UNSIGNED NOT NULL DEFAULT 0,
  approver_group ENUM('managers','admins','users') NULL,
  priority ENUM('low','normal','high','urgent') NULL,
  status ENUM('open','approved','declined','returned','cancelled') NOT NULL,
  held_by INT UNSIGNED NULL,
  opened_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  closed_at DATETIME(3) NULL,
  KEY ix_round_booking (booking_id, round_no),
  CONSTRAINT fk_round_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_tasks (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  round_id BIGINT UNSIGNED NOT NULL,
  booking_id BIGINT UNSIGNED NOT NULL,
  org_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  status ENUM('pending','approved','declined','returned','cancelled','reassigned') NOT NULL DEFAULT 'pending',
  comment TEXT NULL,
  reassigned_from INT UNSIGNED NULL,
  decided_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_task_round_user (round_id, user_id),
  KEY ix_task_user (org_id, user_id, status, booking_id),
  KEY ix_task_booking (booking_id),
  CONSTRAINT fk_task_round FOREIGN KEY (round_id) REFERENCES approval_rounds(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE booking_comments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  booking_id BIGINT UNSIGNED NOT NULL,
  org_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  body TEXT NOT NULL,
  mentions JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_bc_booking (booking_id, id),
  CONSTRAINT fk_bc_booking FOREIGN KEY (booking_id) REFERENCES bookings(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE audit_log (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  entity_type VARCHAR(40) NOT NULL,
  entity_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  actor_type ENUM('user','api_key','system') NOT NULL,
  actor_id INT UNSIGNED NULL,
  actor_label VARCHAR(255) NOT NULL,
  changes JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY ix_audit_entity (org_id, entity_type, entity_id, id),
  KEY ix_audit_org (org_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE webhooks (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  url VARCHAR(1000) NOT NULL,
  description VARCHAR(255) NULL,
  secret VARCHAR(100) NOT NULL,
  events JSON NOT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NOT NULL,
  deleted_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY ix_wh_org (org_id, deleted_at),
  CONSTRAINT fk_wh_org FOREIGN KEY (org_id) REFERENCES organisations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE webhook_deliveries (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  webhook_id INT UNSIGNED NOT NULL,
  event_id CHAR(36) NOT NULL,
  event VARCHAR(60) NOT NULL,
  payload JSON NOT NULL,
  status ENUM('pending','succeeded','failed') NOT NULL DEFAULT 'pending',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  response_status INT NULL,
  last_error VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_attempt_at DATETIME(3) NULL,
  KEY ix_whd_webhook (webhook_id, id),
  KEY ix_whd_org (org_id, id),
  CONSTRAINT fk_whd_wh FOREIGN KEY (webhook_id) REFERENCES webhooks(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE exports (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  org_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  filters JSON NOT NULL,
  status ENUM('queued','running','done','failed') NOT NULL DEFAULT 'queued',
  row_count INT UNSIGNED NULL,
  storage_key VARCHAR(500) NULL,
  error VARCHAR(1000) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finished_at DATETIME(3) NULL,
  KEY ix_exp_user (org_id, user_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
