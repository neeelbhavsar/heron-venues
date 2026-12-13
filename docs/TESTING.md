# Heron Venues: test guide and completion checklist

This guide walks through the whole application, in the order of the brief ([docs/BRIEF.md](BRIEF.md)). Each step says what to do and what you should see. The last section marks every requirement as done, with how it was verified.

**Status: complete.** Every numbered requirement in the brief (1 to 16) is built, along with all five optional extras. On 13 Dec 2026 the following were checked:
- 55 automated tests passed;
- a live check through nginx passed (health, load balancing, public API, rate limits, OpenAPI, metrics);
- scripted browser runs as Admin, Manager and Coordinator showed no console errors.

---

## 0. Before you start

You need Docker Engine and Docker Compose v2 only. From the repository root:

```sh
docker compose up -d --build          # first build takes a few minutes
docker compose run --rm cli seed      # two organisations, every role, rules, bookings
docker compose run --rm cli load-large  # 200,000 bookings into Harbourlight (~30-40 s)
```

| What | URL |
| --- | --- |
| App | http://localhost:8080 |
| Emails (Mailpit) | http://localhost:8025 |
| API docs (Swagger UI) | http://localhost:8080/api/docs |

> If 8080 or 8025 are taken, start with other ports, for example `WEB_PORT=8090 MAILPIT_PORT=8035 docker compose up -d --build` (PowerShell: `$env:WEB_PORT='8090'; $env:MAILPIT_PORT='8035'`). Use those ports everywhere below.

All demo users have the password **`Heron-demo-2026`**. The login page has one-click buttons for the main accounts.

| Short name | Email | Role |
| --- | --- | --- |
| Admin | `admin@harbourlight.example` | Admin (Berlin) |
| Admin 2 | `admin2@harbourlight.example` | Admin (Kolkata) |
| Coordinator | `coordinator@harbourlight.example` | Coordinator (London) |
| Manager | `manager@harbourlight.example` | Manager (Berlin) |
| Manager 2 | `manager2@harbourlight.example` | Manager (London) |
| Cedar Admin | `admin@cedarstone.example` | Admin of the second organisation |

**Tip:** for the multi-user tests, use one normal browser window and one private/incognito window, so two different users can be signed in at the same time.

---

## 1. Automated checks (5 minutes)

### 1.1 Test suite
```sh
docker compose run --rm tests
```
**Expected:** `Test Files 4 passed`, `Tests 55 passed`. The suite covers time maths, PDF reading, rules, the full workflow over HTTP, clashes, DST, tenant isolation, the public API and rate limits.

### 1.2 Load balancer and health endpoints
```sh
curl -i http://localhost:8080/healthz      # liveness
curl -i http://localhost:8080/readyz       # readiness (checks MySQL, Redis, S3)
for i in 1 2 3 4; do curl -s -o /dev/null -D - http://localhost:8080/healthz | grep -i x-served-by; done
```
**Expected:**
- Both endpoints return `200`.
- `X-Served-By` alternates between `api1` and `api2`, which shows two API containers behind one nginx.

### 1.3 Containers
```sh
docker compose ps
```
**Expected:**
- `api1`, `api2`, `web` (nginx + frontend), `worker`, `mysql`, `redis`, `s3` and `mailpit` are up.
- `setup` has exited successfully; it ran the migrations and created the bucket.

---

## 2. Manual walkthrough of the website

Tick each box as you go.

### 2.1 Sign-in and user timezone (brief item 1)
1. Open http://localhost:8080. You land on the sign-in page.
2. Enter a wrong password. **Expected:** a clear error, and you are not signed in.
3. Sign in as **Admin**. **Expected:** the Overview page greets you by name, and the top bar shows your name and role.
4. Open the user menu (top right) and choose **My profile & timezone**. Change **Your timezone** to `Asia/Kolkata` and save.
5. Open any booking. **Expected:** venue time is shown first, then "(you)" times in Kolkata time. Set the timezone back to `Europe/Berlin`.
6. Open the user menu and choose **Sign out**. **Expected:** you are back on the sign-in page.

- [ ] Sign-in, wrong password and sign-out work
- [ ] Each user has a timezone, and times follow it

### 2.2 Venues and rooms (brief item 2)
Sign in as **Admin**.
1. Open **Organisation → Venues & rooms**. **Expected:** venues in Berlin, London and New York, each showing its own timezone.
2. Click **Add venue**: name `Test Hall`, city `Paris`, timezone `Europe/Paris`. Save.
3. In the new venue, click **Add room**: name `Salon`, capacity `80`. Save.
4. Click **Edit** on the room and change the capacity to `90`. **Expected:** the change saves and shows straight away.

- [ ] Venues have their own timezone
- [ ] Rooms have a name and seated capacity

### 2.3 Organisers and government ID (brief item 3)
1. As **Coordinator**, open **Organisers** and click **Add organiser**. Fill in name, company and email, and enter a **Government ID number** such as `DE-123456`. Save.
2. **Expected:** the list says the ID is on file, but the Coordinator can't see the number. Opening **Edit** offers only *Keep the one on file*, *Replace it* or *Remove it*; the saved number is never shown.
3. Sign in as **Admin**, open **Organisers** and click **Show** next to that organiser's ID. **Expected:** `DE-123456` is revealed.
4. Open **Organisation → Audit history**. **Expected:** two entries: the ID being set (without the value) and the Admin's reveal.

- [ ] Coordinators can enter or change an ID but can't see it
- [ ] Only Admins can view it, and each view is audited

### 2.4 Uploading and reading a booking request (brief items 4 and 5)
Sign in as **Coordinator**.
1. Open **Bookings** and click **Upload request**. Choose a file that is not a PDF, for example a `.txt`. **Expected:** the upload is refused.
2. Upload `samples/sample-1.pdf`. **Expected:**
   - a new booking appears in **Requested** state, briefly showing "Reading request…";
   - within a few seconds the event name, organiser and dates fill in;
   - you don't need to reload the page.
3. Open the booking. **Expected:**
   - **What the reader found** shows each value with a 0–1 confidence bar, the text it came from, and a suggested **event type** with its own confidence;
   - **Request document** links to the stored PDF;
   - **Show text read from PDF** shows the extracted text.
4. Upload `samples/sample-2.pdf`, which is free text. **Expected:** values are found but with lower confidence than the labelled form.
5. Upload `samples/sample-3.pdf`. **Expected:** the suggested event type is **Corporate dinner**.
6. *Optional:* print a page to PDF with your own variations, then upload it. Examples:
   - labels like "Contact" or "Guests";
   - a date like "Saturday 14 November 2026";
   - a time range like "7:00 pm to 1:00 am".

   Missing values come back empty with a warning; the reader never guesses.
7. As **Admin**, open **Organisation → Processing failures**. **Expected:** any PDF that couldn't be read is listed, with a **Read again** button.

- [ ] PDF only, up to 10 MB, stored in S3 storage
- [ ] Fields extracted locally, each with confidence; event type suggested
- [ ] Processing status visible; values can be corrected

### 2.5 Correcting values, linking the organiser, choosing a room (brief item 5)
Continue as **Coordinator** on the `sample-1` booking.
1. In **Booking details**, correct any value, for example the attendees. Then:
   - set **Organiser record** to an organiser from the list;
   - choose a **Room**;
   - click **Save**.
2. **Expected:** "Saved." appears, and **History** shows what changed.

- [ ] Values corrected, organiser linked and room chosen

### 2.6 Room availability, changeover and clashes (brief item 8)
1. As **Coordinator**, open **Calendar** and pick a room and week that has a held or confirmed event. Note its end time.
   - **Expected:** the calendar is in venue time, and a striped block after each event shows the 30-minute changeover.
2. On a Requested booking, set the **same room**, the **same date**, and a start time that falls **inside that event or its changeover**. Then click **Place hold**.
   - **Expected:** the hold is refused with a clear message saying the room is busy until a given time.
3. Change the start to **exactly** the end of the changeover (event end + 30 min) and click **Place hold** again.
   - **Expected:** it is accepted, because back-to-back bookings exactly one changeover apart are allowed.
4. **Past midnight:** set a booking from `22:00` to `02:00`. **Expected:** the app treats it as ending the next day and shows "(+1 day)".
5. **Clock change:** open the seeded booking **Spring-forward late opening**: Berlin, 27 Mar 2027, 22:00–04:00.
   - **Expected:** **Real duration** is **5 h**, not 6, because the clocks go forward that night.
6. **Skipped hour:** try to set a Berlin booking to start at `02:30` on `28 Mar 2027`.
   - **Expected:** refused, with an explanation that this time doesn't exist that night.
7. **Reschedule:** on a Held or Confirmed booking, click **Reschedule or move** and pick a slot that clashes.
   - **Expected:** refused with the same clear message.

- [ ] Times entered in the venue's local time; past-midnight events work
- [ ] Changeover counted; exact-boundary booking allowed
- [ ] Holds and reschedules that would double-book are refused
- [ ] Duration is real elapsed time across clock changes

### 2.7 Approval rules (brief item 7)
Sign in as **Admin** and open **Organisation → Approval rules**.
1. **Expected:** the seeded rules are listed in order:
   - Large events: two Managers;
   - Weddings: an Admin approves;
   - Studio Spree: no events over six hours (declines automatically);
   - Concerts at Spreewerk: one approval from two named people (Jonas or Grace), Urgent;
   - Long exhibitions: turned off.
2. Click **New rule**:
   - add the conditions "Expected attendees greater than 100" **AND** "Event type equals Conference";
   - set the outcome to *2 approvals from Any Manager*, priority *High*.
3. Click **Preview**. **Expected:** a list of existing bookings this draft would match. Then click **Save rule**.
4. Use the up and down arrows (**Move up** / **Move down**) to change its position. **Expected:** the order numbers change.
5. Click **Turn off**, then **Turn on**. Open it with **Edit**, then **Delete rule**.
6. Open **Audit history**. **Expected:** each rule change is recorded.

- [ ] Conditions on attendees, type, room or duration, with every operator, combined with AND or OR
- [ ] Outcome: N approvals from a group, with priority, or automatic decline
- [ ] Add, edit, reorder, turn off and delete all work; changes are audited

### 2.8 The workflow from start to finish (brief items 6, 7 and 13)
Keep Mailpit (http://localhost:8025) open in a tab.

**A. Default rule, then confirm (one Manager)**
1. As **Coordinator**, take a Requested booking that matches no rule: under 250 people, not a wedding, not in Studio Spree. Set a free room and time, then click **Place hold**.
2. **Expected:**
   - the state becomes **Held**;
   - **Next step** says who must approve;
   - the booking shows it was decided by the **default rule** (one Manager, Normal priority);
   - Mailpit has a "needs your approval" email for the Managers.
3. Sign in as **Manager**. **Expected:** the booking is in **Waiting for me**. Open it and click **Approve**.
4. **Expected:**
   - the state becomes **Confirmed**;
   - Mailpit has a confirmation to the **organiser's email**, with the times in the **venue's local time**.

**B. Two approvals from different people**
1. As **Coordinator**, place a hold on a booking with **more than 250 attendees**, in a room big enough for them (for example the Great Hall).
2. **Expected:** the decision shows **Large events: two Managers**, at High priority.
3. As **Manager**, click **Approve**. **Expected:** the booking is still **Held**, with 1 of 2 approvals. The same Manager can't approve a second time.
4. As **Manager 2**, click **Approve**. **Expected:** the booking becomes **Confirmed**.

**C. Nobody approves their own hold**
1. As **Admin**, set a Requested booking's event type to **Wedding**, then click **Place hold** (the rule asks for an Admin).
2. **Expected:** Admin is **not** offered **Approve** on this booking.
3. Sign in as **Admin 2** and click **Approve**. **Expected:** the booking becomes **Confirmed**.

**D. Automatic decline**
1. As **Coordinator**, place a hold on a booking in **Studio Spree** that lasts **more than 6 hours**.
2. **Expected:** the booking goes straight to **Declined**, with the rule's reason. This state is final.

**E. Return for changes**
1. Place a hold on a booking, then sign in as **Manager** and click **Return for changes**, with a comment.
2. **Expected:**
   - the booking goes back to **Requested** and the room is free again, as the calendar shows;
   - the Coordinator who placed the hold gets an email in Mailpit.

**F. Decline with a reason**
1. As **Manager**, open a held booking and click **Decline** with a reason.
2. **Expected:** the state becomes **Declined**, the reason is shown, and the Coordinator is emailed.

**G. Reassign an approval**
1. As **Admin**, open a held booking and click **Reassign approval**. Move it to another Manager.
2. **Expected:** the new approver sees it in **Waiting for me**, and the old approver no longer does.

**H. Cancel and complete**
1. As **Coordinator**, open a Held or Confirmed booking and click **Cancel booking** with a reason. **Expected:** the state becomes **Cancelled** (final), and the room is free again.
2. Open a Confirmed booking whose event has already ended and click **Mark completed**. **Expected:** the state becomes **Completed** (final).

- [ ] Requested → Held → Confirmed, with approvals from different people
- [ ] Return for changes (frees the room), decline with a reason, automatic decline
- [ ] Cancel with a reason, mark completed; final states can't be changed
- [ ] Nobody approves their own hold; Admins can reassign
- [ ] Each booking shows which rule decided it
- [ ] Emails: approvers, the Coordinator on decline or return, and the organiser on confirmation (in venue time)

### 2.9 Who sees what (brief "Users")
1. As **Manager**, open **Bookings**. **Expected:** only bookings this Manager was asked to approve, pending or decided. **Organisers**, **Calendar** and **Organisation** are not in the menu.
2. As **Coordinator**, open **Bookings**. **Expected:** every booking in the organisation. **Organisation** (admin pages) is not shown.
3. As **Cedar Admin**, open **Bookings**. **Expected:** only Cedar & Stone bookings, with Sydney and Auckland venues; no Harbourlight data anywhere.

- [ ] Role permissions and organisation isolation are correct

### 2.10 Booking list, detail and calendar (brief item 9)
Sign in as **Admin**; Harbourlight has 200,000+ bookings after `load-large`.
1. On **Bookings**, use the state chips (Requested, Held, …) and the **Venue**, **Room**, **Approver** and **Event from / to** filters. **Expected:** results update quickly, and the URL keeps the filters.
2. Click the column headers to sort, and page through the results. **Expected:** responses take well under a second.
3. Open a booking. **Expected:** it shows values, document, **Approvals**, **History** and **Comments**.
4. Open **Calendar**, choose a room, and use **← Previous**, **This week** and **Next →**. **Expected:** that room's week in venue time, with Confirmed, Held and Completed colours and the changeover blocks.

- [ ] Filtering, sorting and paging work
- [ ] The detail view shows values, document, approvals and history
- [ ] Coordinators and Admins have a weekly room calendar

### 2.11 Live updates, presence and edit conflicts (brief item 10)
Use **Admin** in the normal window and **Coordinator** in a private window.
1. Both users open **Bookings**. The Coordinator uploads a PDF or places a hold. **Expected:** the Admin's list updates without reloading.
2. Both users open the **same booking**. **Expected:** each one sees the other under **Also viewing**.
3. Both start editing the booking details. The Coordinator saves first; then the Admin saves.
   - **Expected:** the Admin is told someone changed the booking while they were editing and offered **Reload**. The Coordinator's change is **not** overwritten.
4. Both users open **Calendar** on the same room. Place or cancel a hold in that room. **Expected:** the other calendar updates on its own.

- [ ] Lists, calendar and detail update live
- [ ] Presence is shown on the detail page
- [ ] Stale saves are refused and the user can reload

### 2.12 API keys and the public API (brief item 11)
1. As **Admin**, open **Organisation → Settings & API → API keys** and click **Create key**. Choose **Read only**, set **Requests per minute** to `5`, and save.
   - **Expected:** the key is shown once, with a copy button. Copy it.
2. Open http://localhost:8080/api/docs. **Expected:** Swagger UI with the OpenAPI description, also available at `/api/v1/openapi.json`.
3. In a terminal (Git Bash, Linux or macOS):

```sh
B=http://localhost:8080
RW=hv_harbour1_demo-read-write-key-for-harbourlight
RO=hv_harbour2_demo-read-only-key-for-harbourlight

# list (filters + cursor paging), one booking, rooms, availability
curl -s -H "Authorization: Bearer $RW" "$B/api/v1/bookings?state=held,confirmed&limit=2"
#   -> times like 2026-11-14T19:00:00+01:00, plus "next_cursor"
curl -s -H "Authorization: Bearer $RW" "$B/api/v1/bookings?changed_since=2026-12-01T00:00:00Z&limit=2"
curl -s -H "Authorization: Bearer $RW" "$B/api/v1/rooms"
curl -s -H "Authorization: Bearer $RW" "$B/api/v1/rooms/2/availability?start=2027-02-10T09:00:00%2B01:00&end=2027-02-10T12:00:00%2B01:00"

# create a booking request from a PDF, with an external reference
curl -s -H "Authorization: Bearer $RW" -F file=@samples/sample-1.pdf -F external_reference=TIX-1001 $B/api/v1/bookings

# permissions
curl -s -o /dev/null -w "%{http_code}\n" $B/api/v1/bookings                                   # 401: no key
curl -s -o /dev/null -w "%{http_code}\n" -X POST -H "Authorization: Bearer $RO" \
     -H 'Content-Type: application/json' -d '{"reason":"test"}' $B/api/v1/bookings/1/cancel  # 403: read-only

# rate limit: use the key you created with a limit of 5/min
NEW=paste-your-new-key-here
for i in $(seq 1 7); do curl -s -o /dev/null -w "%{http_code} " -H "Authorization: Bearer $NEW" $B/api/v1/rooms; done; echo
#   -> 200 200 200 200 200 429 429   (429 responses carry Retry-After)
```
4. Cancel a Held or Confirmed booking through the API, with a reason:
   ```sh
   curl -s -X POST -H "Authorization: Bearer $RW" -H 'Content-Type: application/json' \
     -d '{"reason":"Partner cancelled"}' $B/api/v1/bookings/<id>/cancel
   ```
   **Expected:** the state becomes `cancelled`. If the booking is open in the browser, it changes live.
5. Back in **API keys**, click **Revoke key** on your new key, then repeat a request with it. **Expected:** `401`.
6. Cross-tenant check: use a Cedar key on a Harbourlight booking id:
   ```sh
   curl -s -o /dev/null -w "%{http_code}\n" -H "Authorization: Bearer hv_cedar001_demo-read-write-key-for-cedar-and-stone" $B/api/v1/bookings/1
   ```
   **Expected:** `404`.

- [ ] Read-only and read-write keys can be created and revoked
- [ ] List with filters and `changed_since`, cursor paging, get one, availability, create from PDF, cancel
- [ ] ISO 8601 times with offsets; 429 past the per-key limit
- [ ] OpenAPI is published

### 2.13 Webhooks (brief item 12)
1. As **Admin**, open **Settings & API → Webhooks** and click **Add webhook**.
   - Enter a URL you can watch. A free https://webhook.site URL works; a URL that fails is fine too, because the log shows each retry.
   - Tick `booking.status_changed`, `booking.confirmed` and `booking.cancelled`, and save.
   - **Expected:** a **Signing secret** is shown.
2. Click **Send test**, then confirm a booking (section 2.8 A) and cancel another one.
3. Open **Deliveries**. **Expected:**
   - every event, with its status, attempts and payload;
   - signed `X-Heron-Signature` headers;
   - failed deliveries retried, and **Send again** redelivers.

- [ ] All three events are delivered and signed; the delivery log can redeliver

### 2.14 Reports and CSV export (brief item 14)
Sign in as **Admin**.
1. Open **Organisation → Reports**. **Expected:**
   - booked hours per room per month (Confirmed and Completed only, real hours);
   - bookings by event type per month;
   - average days from Requested to Confirmed.
2. Change **From**, **To** and **Venue**. **Expected:** every figure updates for the new range.
3. On **Bookings**, filter for example *Confirmed* and click **Export CSV**. **Expected:** you are told it is running in the background.
4. Open **Exports**. **Expected:** the export moves to **Ready** without reloading. Click **Download**: the CSV opens, with one row per booking that matches the filter. An unfiltered export of 200k rows works too; it just takes longer.

- [ ] All three reports work, filterable by date range
- [ ] Any filtered list exports to CSV in the background, then downloads

### 2.15 Audit history (brief item 15)
1. As **Admin**, open **Organisation → Audit history**.
2. Filter **Record** by booking, approval rule, API key and organiser. **Expected:** who, what (field by field, old → new) and when, in your timezone.
3. Find the booking you cancelled through the API in 2.12. **Expected:** **By** shows the **API key's name**, not a person.

- [ ] Audit covers bookings, rules, API keys and organiser IDs, and API changes show the key

### 2.16 Organisation settings (brief item 16)
1. As **Admin**, open **Settings & API → Organisation**. Change **Changeover between bookings** to `45` and save.
2. Place a new hold. **Expected:**
   - the calendar shows a 45-minute changeover for the new booking;
   - existing bookings keep the changeover they were held with.
3. Change the organisation **Timezone**. **Expected:** the default report range follows it. Set both back afterwards (30 minutes and Europe/Berlin).
4. Under **Users**, click **Add user** with a role. **Expected:** they can sign in with the password you set.

- [ ] Timezone and changeover can be set; users can be managed

### 2.17 Optional extras
1. **Rule preview:** covered in 2.7 step 3.
2. **Webhook delivery log with "Send again":** covered in 2.13.
3. **Processing failures view:** covered in 2.4 step 7.
4. **Metrics:** open http://localhost:8080/metrics. **Expected:** Prometheus text, including `heron_http_requests_total`, `heron_http_request_duration_ms`, `heron_queue_jobs` and `heron_db_pool_connections`.
5. **Comments with @mentions:**
   - As **Coordinator**, open a booking and write a comment with `@` followed by a user. **Expected:** a suggestion list appears.
   - Post it. **Expected:** the mentioned person gets an email in Mailpit and a live notification.

- [ ] All five extras work

### 2.18 Look and feel
1. Scroll down any long page. **Expected:**
   - a thin progress bar at the very top;
   - the top bar stays pinned and gains a shadow;
   - table headers stay pinned under it;
   - cards slide in;
   - a **↑** button appears and scrolls back to the top.
2. Switch between tabs. **Expected:** each tab opens at the top, with a short fade-in.
3. Make the window narrow, about phone width. **Expected:** the layout collapses into one column and nothing overlaps.

- [ ] Scrolling is smooth on every page, and the layout is responsive

---

## 3. Completion checklist against the brief

Every line below was built and verified. "Tests" means the automated suite (`docker compose run --rm tests`, 55/55 passing). "Manual" means the matching section of this guide, last run through on 13 Dec 2026.

| # | Requirement (brief) | Status | Verified by |
| --- | --- | --- | --- |
| 1 | Sign-in with email and password; user timezone | ✅ Done | Tests (sign-in, CSRF); Manual 2.1 |
| 2 | Venues with own timezone; rooms with capacity | ✅ Done | Manual 2.2 |
| 3 | Organisers; ID enter-only for Coordinators, Admin-only view | ✅ Done | Tests (ID visibility + audit); Manual 2.3 |
| 4 | PDF upload (≤10 MB) → Requested; S3 storage | ✅ Done | Tests (upload, non-PDF rejected, Managers can't upload); Manual 2.4 |
| 5 | Local extraction of all fields, confidence 0–1, event type, corrections, organiser link, room | ✅ Done | Tests (3 samples + 5 generated layouts, 12-hour, sparse); Manual 2.4–2.5 |
| 6 | Workflow states, return for changes, reassign, no self-approval, different approvers | ✅ Done | Tests (self-approval, two approvers, return, cancel); Manual 2.8 |
| 7 | Approval rules: conditions, AND/OR, N approvals or auto-decline, order, first match, default | ✅ Done | Tests (rule engine, auto-decline, two-approver); Manual 2.7 |
| 8 | No double-booking; venue local time; changeover; past midnight; real duration across DST | ✅ Done | Tests (changeover clash, exact boundary, past midnight, skipped hour, DST hours); 0 overlaps in 200k data; Manual 2.6 |
| 9 | List filter, sort, paging; detail view; weekly room calendar | ✅ Done | Tests (room calendar); Manual 2.10 |
| 10 | Live updates, presence, stale-edit protection | ✅ Done | Tests (stale-version 409); Manual 2.11 |
| 11 | API keys (RO/RW, revoke); list, get, availability, create, cancel; ISO 8601; cursor; 429; OpenAPI | ✅ Done | Tests (whole public API); live curl check; Manual 2.12 |
| 12 | Webhooks for the three events | ✅ Done | Manual 2.13 |
| 13 | Emails to approvers, Coordinator, organiser (venue time) | ✅ Done | Manual 2.8 (Mailpit) |
| 14 | Reports (three), date filter; background CSV export | ✅ Done | Tests (booked hours across DST); Manual 2.14 |
| 15 | Audit history incl. the API key that made a change | ✅ Done | Tests (ID audit); Manual 2.15 |
| 16 | Organisation timezone and changeover | ✅ Done | Manual 2.16 |
| Tech | Node/TS/Express/MySQL 8, React/TS, Docker Compose, 2 APIs behind nginx, worker, S3, Mailpit, liveness and readiness, env config, AWS SDK | ✅ Done | Section 1.2–1.3 (`X-Served-By` alternates api1/api2; `/healthz`, `/readyz` = 200) |
| Seed | 2 orgs, every role, venues in 2+ timezones, rooms, organisers, rules, bookings in every state | ✅ Done | `cli seed` (venues in Berlin, London, New York, Sydney and Auckland; every state) |
| 200k | Load 200,000 bookings in under 10 minutes | ✅ Done | `cli load-large` in about 30–40 seconds |
| Extras | Rule preview, webhook log + redeliver, failures view, metrics, comments with @mentions | ✅ Done (all 5) | Manual 2.17 |
| README | Setup/seed/load commands, demo logins, API keys, OpenAPI location, tests, Notes | ✅ Done | [README.md](../README.md) |

**Before submitting:**
- [ ] Put the project in its own GitHub repository and push it.
- [ ] Give the company access.
- [ ] Do a fresh-clone run of the four README commands on a clean machine.
