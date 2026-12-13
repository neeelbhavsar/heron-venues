# Practical: Heron Venues

## Background

Heron Venues is a B2B product that venue operators use to manage event bookings across their venues and rooms. Event organisers send booking request forms as PDFs, coordinators upload them, the system reads them, approval rules that each operator sets up decide who must approve each booking, and rooms are held and confirmed without ever being double-booked. Partner systems, such as ticketing, catering and digital signage software, connect through a public API and webhooks.

Many companies share one deployment, and each company is an **organisation** in the system. Organisations will use this with real customer and personal data.

This practical is larger than a typical take-home. Plan your time, and tell us in your Notes what you prioritised and what you left out.

## Users

Every user belongs to one organisation and has one role:
- **Coordinator**: uploads booking requests, checks and corrects what was read from them, manages organisers, chooses rooms and places holds. Coordinators see every booking in their organisation.
- **Manager**: approves, declines or returns for changes the bookings waiting for their approval. Managers see the bookings waiting for them and the ones they have already decided.
- **Admin**: everything a Coordinator can do, plus the organisation's settings, users, venues and rooms, approval rules, API keys and webhooks. Admins can also approve bookings when a rule asks for an Admin.

## What to build

1. **Sign-in.** Users sign in with email and password. Each user has a timezone.

2. **Venues and rooms.** Admins set up venues, each with its own timezone (venues can be in different cities and countries), and the rooms in each venue, each with a name and a seated capacity.

3. **Organisers.** Coordinators and Admins keep a list of event organisers, each with a name, company, contact email and a government ID number, which venues must record for large events. Coordinators can enter or change an organiser's ID number but can't see it once saved. Only Admins can view it.

4. **Booking requests.** A Coordinator uploads an organiser's booking request form (PDF only, up to 10 MB), which creates a booking in the Requested state. Files are stored in S3-compatible object storage.

5. **Request reading.** Request forms are text-based PDFs, such as the ones organisers fill in on a computer or export from a website. After upload, each form is read automatically: extract its text and find the organiser name, company, contact email, event name, event date, start time, end time, expected attendees and preferred room. Suggest an event type: Conference, Wedding, Concert, Corporate dinner, Exhibition or Other. Each value gets a confidence score from 0 to 1 showing how sure your extraction is of it. Users can see the processing status of each request and correct the values, and the Coordinator links the booking to an organiser from the list and chooses the room.

   Request forms don't share one layout, but many look like this:
   ```
   BOOKING REQUEST
   Organiser: Hannah Weiss
   Company: Lindqvist Pharma GmbH
   Email: h.weiss@lindqvist.example
   Event: Annual sales kickoff
   Date: 2026-11-14
   Time: 09:00 - 17:30
   Expected attendees: 240
   Preferred room: Great Hall

   Notes: Theatre seating, two microphones on stage.
   ```
   Expect variation: other labels such as "Contact", "Guests" or "Number of people"; dates written like "14 Nov 2026" or "Saturday 14 November 2026"; times on a 12-hour clock, such as "7:00 pm to 1:00 am"; events that run past midnight; and values that are missing altogether. You don't need to handle every layout in the world. Tell us in your Notes what yours copes with.

   Extraction must run locally inside your Docker Compose setup, with no external services or API keys. Scanned documents and photos are out of scope, so you don't need OCR.

6. **Workflow.** A booking moves through these states:
   - **Requested**: uploaded; the Coordinator checks the values, links the organiser, chooses the room and places a hold.
   - **Held**: the room is reserved for the booking's time and the booking is waiting for the approvals the rules require (see 7). An approver can **return it for changes**, with a comment, which sends it back to Requested and frees the room.
   - **Confirmed**: every required approval has been given, by different people.
   - **Completed**: a Coordinator or Admin marks it completed once the event has ended. This is final.
   - **Declined**: an approver declined it, with a reason, or a rule declined it automatically. This is final.
   - **Cancelled**: a Coordinator or Admin cancelled a Held or Confirmed booking, with a reason. This is final.

   Nobody can approve a booking they placed on hold. Admins can reassign a held booking's approvals to a different approver, for example when someone is on holiday.

7. **Approval rules.** Admins set up their organisation's approval rules in the app, without code changes. Each rule has:
   - **Conditions** on the booking's expected attendees, event type, room or duration in hours. The operators are equals, does not equal, greater than, less than and is one of. A rule's conditions are combined with either AND or OR.
   - **One outcome**: either *require N approvals* (1 to 3) from a group (all Managers, all Admins, or named users), with a priority of Low, Normal, High or Urgent; or *decline automatically* with a reason.

   Rules are checked when a hold is placed, in the order the Admin puts them in, and the first rule that matches decides. If none match, the booking needs one approval from any Manager, at Normal priority. Admins can add, edit, reorder, turn off and delete rules. Each booking shows which rule decided its approvals.

8. **Room availability.** No room may be double-booked:
   - Start and end times are entered in the **venue's** local time, whoever enters them and wherever they are. Events can run past midnight.
   - A booking occupies its room from its start time until its end time plus the organisation's **changeover time** (default 30 minutes), which is needed to clear and set up the room.
   - Two Held or Confirmed bookings in the same room may never occupy it at the same moment. A booking may start exactly when the previous booking's changeover ends.
   - A booking's duration is the real time that passes between its start and its end, including on nights when the clocks change.
   - Placing a hold, and changing the time or room of a Held or Confirmed booking, is refused with a clear message if it would double-book the room.

9. **Booking list and calendar.** Users can filter bookings by state, venue, room, approver and date range, sort them, and page through them. Each booking has a detail view with its values, document, approvals and history. Coordinators and Admins also see a calendar of each room for a chosen week.

10. **Live updates.** When a booking changes, everyone looking at the list, the room calendar or that booking sees the change without reloading. The detail page shows who else is viewing the booking right now. If a user saves changes to a booking that someone else has changed since they opened it, don't overwrite the other person's changes: tell the user and let them reload.

11. **Public API.** Admins create API keys for partner systems, choosing read-only or read-write access, and can revoke them. With a key, a partner can:
    - list bookings (filtered by state, room and "changed since") and get one booking;
    - check whether a room is free for a given start and end time;
    - create a booking request by uploading a PDF, with an optional external reference;
    - cancel a Held or Confirmed booking, with a reason.

    The API accepts and returns times in ISO 8601 with a UTC offset. Lists use cursor-based pagination. Each key is limited to a request rate you choose and document; past it, the API answers 429. Publish an OpenAPI description of the API.

12. **Webhooks.** Admins can register URLs to be notified of the events `booking.status_changed`, `booking.confirmed` and `booking.cancelled`, for example to update a ticketing or signage system.

13. **Email notifications.**
    - Approvers are emailed when a booking needs their approval.
    - The Coordinator who placed a hold is emailed when the booking is declined or returned for changes.
    - The organiser's contact email receives a confirmation when the booking is confirmed, showing the times in the venue's local time.

14. **Reports.** For Admins:
    - booked hours per room per month, counting Confirmed and Completed bookings by real elapsed hours;
    - bookings by event type per month;
    - average days from Requested to Confirmed.

    Reports can be filtered by date range. Any filtered booking list can be exported to CSV; organisations can have hundreds of thousands of bookings, so the export may take a while, and the user downloads the file when it is ready.

15. **Audit history.** Admins can see who changed what, and when: on each booking, on approval rules, on API keys and on organisers' ID numbers. Changes made through the public API show which key made them.

16. **Organisation settings.** Timezone and changeover time.

## If you have time

These are optional. Pick any, or something else you think matters:
- previewing which existing bookings a draft rule would match before saving it;
- a webhook delivery log, with a way to send a delivery again;
- an admin view of processing failures;
- a metrics endpoint;
- comments on bookings with @mentions.

## What we provide

This brief and a `samples/` folder with three example booking request forms as text-based PDFs. They are a starting point, not a test set: make more of your own to cover the variations described above. A word processor or a browser's print-to-PDF will produce text-based PDFs.

## Technical requirements

- The backend uses Node.js, TypeScript, Express and MySQL 8. The frontend uses React and TypeScript. Use any other libraries you like, and add Redis if you need it.
- Everything runs with Docker Compose. That includes the API, the frontend, MySQL, S3-compatible storage (MinIO or LocalStack), a local SMTP catcher such as Mailpit, and anything else you add.
- In production we run several copies of the API behind a load balancer, plus one or more background workers. Your Compose setup must do the same: **at least two API containers behind one entry point** (for example nginx), so we can test the app that way.
- The load balancer needs a liveness endpoint and a readiness endpoint.
- Write the code so it could run on AWS in production: use the AWS SDK for storage, and keep all configuration in environment variables.
- Provide a seed command that creates **two organisations, each with at least one user of every role**, plus venues in at least two timezones, rooms, organisers, a few approval rules and enough bookings in different states to make the app meaningful to explore.
- Provide a second command that loads **200,000 bookings** into the first organisation, so we can try the app at a realistic size. It should finish in under 10 minutes.

## How we will run it

We will run **exactly the commands in your README**, in order, on a clean Ubuntu 24.04 (x86_64) machine that has only Docker Engine 27 and Docker Compose v2 installed. Nothing else is installed: no Node and no make.

If the application does not start this way, the submission is not evaluated. Please test it from a fresh clone before you submit.

## What to submit

Submit a GitHub repository and give us access by the deadline in your invitation. The README must include:
- the setup, seed and large-data commands;
- the demo login for each seeded user, and how to get an API key for each organisation;
- where to find the OpenAPI description;
- how to run your tests;
- a **Notes** section, where you can tell us anything you want about your work.

## AI tools

Use any AI tools you like; we expect you to. If you want, you can include your AI session transcripts or prompts in the repo.
