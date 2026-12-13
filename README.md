# Heron Venues

[![CI](https://github.com/neeelbhavsar/heron-venues/actions/workflows/ci.yml/badge.svg)](https://github.com/neeelbhavsar/heron-venues/actions/workflows/ci.yml)
![Node 22](https://img.shields.io/badge/node-22-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Express 5](https://img.shields.io/badge/Express-5-000000?logo=express&logoColor=white)
![MySQL 8.4](https://img.shields.io/badge/MySQL-8.4-4479A1?logo=mysql&logoColor=white)
![Redis](https://img.shields.io/badge/Redis-7-DC382D?logo=redis&logoColor=white)
![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![Tests](https://img.shields.io/badge/tests-55%20passing-brightgreen?logo=vitest&logoColor=white)

A multi-tenant booking app for event venues. Coordinators upload booking-request PDFs. The app reads them locally and suggests an event type. When a Coordinator places a hold, the room is checked for clashes (changeover included). Each organisation's own approval rules then decide who must approve it. Confirmed bookings email the organiser in the venue's local time. Partner systems connect through a public API and webhooks.

The original brief is in [docs/BRIEF.md](docs/BRIEF.md).

**Status: complete.** All 16 requirements in the brief are built, plus all five optional extras. [docs/TESTING.md](docs/TESTING.md) gives step-by-step instructions to test the whole website, and ends with a checklist of every requirement and how it was verified.

- **Backend:** Node 22, TypeScript, Express 5, MySQL 8.4, Redis (sessions, queues, rate limits, live updates), BullMQ worker.
- **Frontend:** React 19, TypeScript, Vite.
- **Infrastructure:** Docker Compose runs two API containers behind nginx, one worker, MySQL, Redis, S3-compatible storage (SeaweedFS) and Mailpit.

## Screenshots

| | |
| --- | --- |
| ![Sign-in page with one-click demo accounts](docs/screenshots/login.png) | ![Overview dashboard](docs/screenshots/overview.png) |
| **Sign in:** one-click demo accounts for every role | **Overview:** approvals waiting, holds and the coming fortnight |
| ![Bookings list with filters](docs/screenshots/bookings.png) | ![Booking detail](docs/screenshots/booking-detail.png) |
| **Bookings:** filter by state, venue, room, type and approver | **Booking detail:** fields read from the PDF, approvals and next step |
| ![Room calendar with changeover blocks](docs/screenshots/calendar.png) | ![Approval rules](docs/screenshots/rules.png) |
| **Room calendar:** venue-local week view; hatched blocks are changeovers | **Approval rules:** ordered, first match decides, with auto-decline |
| ![Reports](docs/screenshots/reports.png) | ![Swagger UI](docs/screenshots/api-docs.png) |
| **Reports:** booked hours per room per month, over 200k bookings | **Public API:** OpenAPI description served through Swagger UI |

## Run it

You only need Docker Engine and Docker Compose v2. **Run these four commands, in order, from the repository root.** They are the only commands needed to set up and test the app. Every other command in this README is optional.

```sh
# 1. Build and start everything (the first build takes a few minutes)
docker compose up -d --build

# 2. Seed two demo organisations: users of every role, venues in four timezones, rooms,
#    organisers, approval rules and bookings in every state
docker compose run --rm cli seed

# 3. Load 200,000 bookings into the first organisation (about 30–40 seconds on a laptop)
docker compose run --rm cli load-large

# 4. Run the tests (unit + integration, against a separate test database)
docker compose run --rm tests
```

On every push, [CI](https://github.com/neeelbhavsar/heron-venues/actions/workflows/ci.yml) reads this exact block from the README and runs it on a fresh Ubuntu runner, then checks the app answers through nginx.

`docker compose up` waits for the `setup` container, which applies the database migrations and creates the storage bucket.

| What | Where |
| --- | --- |
| The app | http://localhost:8080 |
| Emails (Mailpit) | http://localhost:8025 |
| API docs (Swagger UI) | http://localhost:8080/api/docs |
| OpenAPI description | http://localhost:8080/api/v1/openapi.json (source: [backend/src/http/openapi.ts](backend/src/http/openapi.ts)) |
| Liveness / readiness | http://localhost:8080/healthz, http://localhost:8080/readyz |
| Metrics (Prometheus text) | http://localhost:8080/metrics |

### Optional commands

None of these are needed for setup.

- **See the load balancing** (needs `curl`): each API container names itself in an `X-Served-By` response header, so you can watch nginx switch between them:

  ```sh
  for i in 1 2 3 4; do curl -s -o /dev/null -D - http://localhost:8080/healthz | grep -i x-served-by; done
  ```

- **Ports already taken:** if 8080 or 8025 is in use on your machine, set `WEB_PORT` / `MAILPIT_PORT` before `docker compose up`.
- **Seeding again** is safe: `seed` skips organisations that already exist. Run `load-large` only once per seed. It refuses to run a second time because the slots would clash.
- **Starting over (deletes all data):** `docker compose run --rm cli seed --reset` reseeds a clean database. `docker compose down -v` removes every volume.

## Demo logins

Every seeded user has the password **`Heron-demo-2026`**. The login page also has one-click buttons for the main accounts.

| Organisation | Role | Email | Timezone |
| --- | --- | --- | --- |
| **Harbourlight Venues** (Europe/Berlin) | Admin | `admin@harbourlight.example` | Europe/Berlin |
| | Admin | `admin2@harbourlight.example` | Asia/Kolkata |
| | Coordinator | `coordinator@harbourlight.example` | Europe/London |
| | Coordinator | `coordinator2@harbourlight.example` | America/New_York |
| | Manager | `manager@harbourlight.example` | Europe/Berlin |
| | Manager | `manager2@harbourlight.example` | Europe/London |
| | Manager | `manager3@harbourlight.example` | America/New_York |
| **Cedar & Stone Events** (Australia/Sydney) | Admin | `admin@cedarstone.example` | Australia/Sydney |
| | Coordinator | `coordinator@cedarstone.example` | Australia/Sydney |
| | Manager | `manager@cedarstone.example` | Australia/Sydney |
| | Manager | `manager2@cedarstone.example` | Pacific/Auckland |

Harbourlight has venues in Berlin, London and New York. Cedar & Stone has venues in Sydney and Auckland.

The seed bookings are placed relative to the day you run it, so the calendars and the "Waiting for me" lists always have current work. They include:
- every state, including a booking returned for changes;
- a hold that is already half-approved under a two-approval rule;
- a booking declined automatically by a rule;
- bookings that run past midnight;
- a booking that starts exactly when the previous one's changeover ends;
- two nights when the clocks change: Berlin on 27 March 2027 (22:00 to 04:00 is 5 real hours) and Sydney on 3 April 2027 (22:00 to 04:00 is 7 real hours).

The three sample PDFs, plus generated forms in other layouts, go through the real upload and reading pipeline.

## Try it in the browser

A short tour of the main workflow. It needs only clicks, at http://localhost:8080:

1. **Upload a request.** Sign in as `coordinator@harbourlight.example`. Go to **Bookings → Upload request** and choose `samples/sample-2.pdf`. It appears as *Requested*, and the reading status updates live.
2. **Check what was read.** Open the booking. **Booking details** shows each value with its confidence, and values the reader was unsure of are highlighted. **Show text read from PDF** shows the source text. Use **Edit** to correct values, link an organiser record and choose a room, then **Save**.
3. **Place the hold.** Click **Place hold**. The room is checked for clashes, changeover included, and the approval rules pick the approvers. The booking shows which rule decided. If the room is already taken, you get a message saying so and nothing is held.
4. **Approve it.** In another browser or a private window, sign in as `manager@harbourlight.example`. Open **Waiting for me**, open the booking and click **Approve**. If its rule needs two approvals, approve it again as `manager2@harbourlight.example`. The Coordinator's window updates without a reload.
5. **See the emails.** Open Mailpit at http://localhost:8025 to see the approval requests and the organiser's confirmation, with times shown in the venue's local time.

Sign in as `admin@harbourlight.example` to see **Approval rules**, **Reports** and **Audit history** in the **Organisation** menu, and **Calendar** for each room's week.

## API keys

The seed creates two keys for each organisation:

| Organisation | Access | Key |
| --- | --- | --- |
| Harbourlight Venues | read-write | `hv_harbour1_demo-read-write-key-for-harbourlight` |
| Harbourlight Venues | read-only | `hv_harbour2_demo-read-only-key-for-harbourlight` |
| Cedar & Stone Events | read-write | `hv_cedar001_demo-read-write-key-for-cedar-and-stone` |
| Cedar & Stone Events | read-only | `hv_cedar002_demo-read-only-key-for-cedar-and-stone` |

To create a new key, use either of these:
- **In the app:** sign in as an Admin and go to **Settings & API → API keys → Create key**. Choose read-only or read-write and a per-minute limit. The key is shown once; creating and revoking keys is recorded in the audit history.
- **From the command line:** `docker compose run --rm cli create-api-key --org 1 --name "Ticketing" --access read_write`. Use `--org 2` for Cedar & Stone. The command prints the new key.

Optional: try the API from a terminal (needs `curl`):

```sh
KEY=hv_harbour1_demo-read-write-key-for-harbourlight
curl -s -H "Authorization: Bearer $KEY" "http://localhost:8080/api/v1/bookings?state=held,confirmed&limit=5"
curl -s -H "Authorization: Bearer $KEY" "http://localhost:8080/api/v1/rooms"
curl -s -H "Authorization: Bearer $KEY" "http://localhost:8080/api/v1/rooms/2/availability?start=2027-02-10T09:00:00%2B01:00&end=2027-02-10T12:00:00%2B01:00"
curl -s -H "Authorization: Bearer $KEY" -F file=@samples/sample-1.pdf -F external_reference=TIX-1001 http://localhost:8080/api/v1/bookings
```

All times in the API are ISO 8601 with the venue's UTC offset, for example `2026-11-14T19:00:00+01:00`. The response also carries the local date and times and the venue's timezone name. Lists are ordered by last change, and `changed_since` plus `next_cursor` give a gap-free sync. Every response carries `X-RateLimit-Limit` / `X-RateLimit-Remaining`. Going over the limit returns `429` with `Retry-After`.

## Tests

Step 4 of [Run it](#run-it) already runs the tests. To run them again: `docker compose run --rm tests`.

This runs 55 tests in the backend image against real MySQL, Redis and S3. It uses its own `heron_test` database and Redis DB, so demo data is left alone.

- **Unit:** venue-local time maths (past midnight, both clock changes in both hemispheres, the skipped hour, the repeated hour), the request reader (the three samples, four generated layouts, a sparse form, 12-hour ranges, weekday mismatch, event-type suggestion), and the rule engine.
- **Integration (HTTP):**
  - sign-in and CSRF;
  - upload and reading, organiser linking, non-PDF rejection;
  - Managers can't upload;
  - stale-version conflict;
  - tenant isolation;
  - holds under the default rule;
  - the changeover clash and the exact-boundary case;
  - past-midnight clashes;
  - self-approval refused;
  - two-approver rules;
  - auto-decline;
  - return for changes;
  - the room calendar;
  - the skipped DST hour;
  - government ID visibility and audit;
  - the public API (auth, cursor paging, `changed_since`, tenant isolation, availability, create with external reference, read-only keys refused, cancel, rate limiting, revoked keys);
  - booked hours across the spring clock change.

For a manual walkthrough of every screen, with expected results, see [docs/TESTING.md](docs/TESTING.md).

## Architecture

```mermaid
flowchart LR
  U[Browser] -->|:8080| N
  P[Partner systems] -->|API key| N
  N["nginx<br/>React app + load balancer"] -->|/api, /socket.io| A1[api1]
  N --> A2[api2]
  A1 & A2 --> DB[(MySQL 8.4)]
  A1 & A2 --> R[(Redis)]
  A1 & A2 --> S3[(S3 storage<br/>SeaweedFS)]
  R -->|BullMQ jobs| W[worker]
  W --> DB
  W --> S3
  W -->|SMTP| M["Mailpit<br/>:8025"]
  W -->|signed webhooks| P
```

- **nginx** serves the React app and spreads `/api` and the websocket traffic across both API containers.
- **api1 and api2** are identical and keep no state of their own. Sessions, rate limits and the Socket.IO adapter live in Redis, so a user can land on either container. Uploaded PDFs go to S3.
- **worker** takes jobs from Redis queues (BullMQ): reading PDFs, sending emails, delivering webhooks with retries, and building CSV exports. Its live updates reach browsers through Redis.
- **MySQL** holds all data. The room-row lock that prevents double-booking is taken inside a MySQL transaction, so it works whichever API container handles the request.

## Project layout

```
backend/
  src/server.ts, worker.ts, cli.ts     API process, queue worker, operational commands
  src/domain/bookings/                 workflow (service.ts), queries (repo.ts), response shapes (dto.ts)
  src/domain/extraction/               PDF text (pdf.js) and the request reader (extract.ts)
  src/domain/rules.ts                  rule conditions, ordering, decision, SQL preview
  src/lib/time.ts                      venue-local ↔ instant conversion, DST handling
  src/http/                            routes, public API, OpenAPI, auth, rate limits
  src/cli/                             seed, 200k loader, request-form generator
  test/unit, test/integration
frontend/src/pages/                    one file per screen
docker/                                nginx and MySQL init
samples/                               the provided request PDFs
```

## Notes

### What I prioritised

1. **Never double-booking, across both API containers.** Placing a hold or rescheduling locks the room row (`SELECT … FOR UPDATE`) inside the transaction, then checks for overlaps. The check covers held and confirmed bookings over the half-open range `[start, end + changeover)`. Two Coordinators racing for the same slot therefore can't both win, whichever container they reach. A booking that starts exactly when the previous changeover ends is allowed.
2. **Getting time right.**
   - A booking stores what people typed (venue-local date, start, end) and the real instants in UTC.
   - The real instants are worked out from the venue's timezone with `Intl`, so no timezone library is needed.
   - An end time at or before the start means the event ends the next day.
   - Duration is real elapsed time, so a night when the clocks change counts one hour more or less. The approval rules' "duration" condition and the booked-hours report both use it.
   - A start or end in the skipped spring hour is refused with an explanation.
   - A time that happens twice in autumn uses the first occurrence, and the app notes that it did.
   - Screens show venue time first, then the viewer's own time when it differs. The API uses ISO 8601 with offsets.
3. **The workflow and its rules.**
   - The first matching enabled rule decides. When none match, the default is one Manager at Normal priority.
   - Each booking shows which rule decided it, and it keeps that rule's name even if the rule is later edited or deleted.
   - The person who placed a hold is removed from its approver list. If that leaves too few approvers, the hold is refused with a clear message.
   - Two approvals must come from two different people.
   - Admins can reassign a pending approval.
   - Every step writes to the audit log and is announced live.
4. **The 200k data set.** It loads in about 30 seconds with batched multi-row inserts, and the approval rounds, tasks, documents and history are built with `INSERT … SELECT`. The generated slots never overlap. They include past-midnight evenings and back-to-back bookings exactly one changeover apart. A SQL check over the loaded data finds zero overlaps. The list, filters, sorting, paging and the three reports each answer in under 300 ms on this data, using indexes on the common filter and sort columns.

The optional extras I built:
- the rule preview, which shows which existing bookings a draft rule would match;
- the webhook delivery log with redeliver;
- the processing-failures view;
- a Prometheus metrics endpoint;
- comments with @mentions, which send an email and a live notification.

### Request reading: what it copes with

The reader runs entirely locally: pdf.js extracts text with its layout, then rules work on the text. It handles:
- **Labelled forms** with labels such as Organiser / Contact / Name, Company / Organisation, Email, Event / Event name, Date, Time / Start / End, Expected attendees / Guests / Number of people, Preferred room / Room / Venue. The value can sit after a colon, in a column, or on the next line. It also reads two-column tables whose spacing pdf.js collapses.
- **Free text**, as in `sample-2.pdf`:
  - "We would like to book the Great Hall for a concert on Tuesday 29 December 2026, from 8:00 pm to 11:00 pm";
  - an email anywhere on the page;
  - "Name (Company)" contact lines;
  - sign-off names;
  - "for 80 people".
- **Dates:** ISO dates, "14 Nov 2026", "Saturday 14 November 2026", "14th", "November 14, 2026" and numeric D/M/Y. A numeric date that could be read two ways gets low confidence. A date with no year is taken as the next such date. A weekday that doesn't match the date raises a warning.
- **Times:** 24-hour and 12-hour clocks, "7:00 pm to 1:00 am", "7–11pm", noon and midnight, and "19h00". Past-midnight ranges work.
- **Rooms:** the room is matched against the organisation's room names. It is linked automatically only on an exact match; otherwise the wording is kept as "room asked for".

Each field gets a 0–1 confidence that depends on how it was found: a clear label scores higher than a guess from prose. The screen shows the confidence and the text it came from. Missing fields come back empty with confidence 0 and a warning; the reader never invents values.

The event-type suggestion scores keywords. Words in the event name count three times as much as words in the body, and the suggestion carries its own confidence.

It does not cope with scanned PDFs, which have no text layer (there is no OCR), with handwriting, or with requests that list several events in one document. These show up on the **Processing failures** page, or as empty values to fill in by hand. Seed and test PDFs come from a small generator ([backend/src/cli/requestForms.ts](backend/src/cli/requestForms.ts)) in five layouts: standard, letter, table, web export and sparse.

### Decisions and assumptions

- **Changeover:**
  - Each booking keeps the changeover it was held with.
  - Changing the organisation's setting affects new holds and reschedules, not existing bookings. Otherwise, shrinking or growing it would silently create or hide clashes in the past.
  - The changeover counts against the room after an event, not before it.
- **Rescheduling a held or confirmed booking** re-checks the room but keeps its approvals and state. I read the brief's "return for changes" as the route for changes that need fresh approval.
- **Capacity:** attendees over a room's capacity produce a warning on the list and the booking, but don't block a hold. Rules can still act on attendee numbers.
- **Visibility:**
  - Coordinators and Admins see all of their organisation's bookings.
  - Managers see only bookings they were asked to approve, both pending and decided. @mentions are limited to people who can already see the booking.
  - Organisers (and their ID numbers) are visible to Coordinators and Admins only.
- **Government ID numbers** are encrypted at rest with AES-256-GCM. No list or detail response includes them. Only an Admin can reveal one, with an explicit action, and each reveal is audited. Setting, changing and removing them are audited too, without the value.
- **Venue timezone** can't change while the venue has held or confirmed bookings, because their instants would no longer match what was agreed.
- **Reports:**
  - A booking counts in the month of its event date, in the venue's calendar. An event from 30 to 31 January counts in January.
  - Booked hours include Confirmed and Completed bookings only.
  - "Days from request to confirmed" runs from upload to final approval, grouped by the month of confirmation.
  - The default range runs from six months back to five months ahead.
- **Completed** is set by hand ("Mark completed") once a confirmed event has ended. I didn't add a scheduler for this.
- **Webhooks** are signed with HMAC-SHA256 (`X-Heron-Signature: t=…,v1=…`). They are retried six times with exponential backoff, and each attempt appears in the delivery log, which has a redeliver button.
- **Live updates** use Socket.IO over websockets only, with a Redis adapter, so events reach users on either API container. A booking page shows who else is viewing it. If someone else saves while you are editing, the page tells you and asks you to reload; a save based on an old version is refused (`409 stale_version`).

### What I left out or kept simple

- No OCR, no SSO or password reset, and no email verification. Users are created by Admins with a password.
- The room calendar shows one room per week and draws clock-change nights by wall-clock time. There is no drag-to-reschedule.
- The frontend has no automated tests. I checked it by hand, following [docs/TESTING.md](docs/TESTING.md), and with scripted browser runs across the roles.
- Rate limiting uses a fixed one-minute window per key, which is simple and good enough here.
- Seeded bookings are dated relative to the day you run the seed. The two clock-change examples use fixed 2027 dates, so they disappear from the seed once those dates have passed.
