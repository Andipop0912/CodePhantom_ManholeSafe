# ManholeSafe

A permit-to-work system for confined-space manhole entry. A supervisor opens a permit
in the field by scanning a manhole's QR code, capturing GPS, and taking a live photo of
the worker; the worker is texted a link and confirms their own safe exit by tapping it;
an admin watches every open permit, every escalation, and every risk signal from a
single live control room. Nothing about "is this permit safe" depends on someone
remembering to check a spreadsheet — it is enforced by the server, on a fixed timer,
whether anyone is watching or not.

---

## 🚀 Current Status

**Core safety flow** — supervisor scans QR → captures GPS + live entry photo → worker
texted → worker exits, supervisor logs it (photo optional at exit) → worker taps their
own "I'm safe" link (their own GPS logged independently) → permit closes, payment
unlocks. Two independent guardrails on top of the flow itself: a supervisor can't sign a
worker in under the supervisor's own number, and one worker can't hold two open permits
at once.

**PPE detection** — local YOLO-World service, no cloud dependency, tuned for recall over
precision (advisory only, never blocks). Checked independently at entry and exit; exit
photo is optional, so a skipped exit check is recorded as "no photo taken," not a false
negative. **Disabled entirely in production** (`NODE_ENV=production`) — there's no
production deployment of `ppe-service`, so the check short-circuits before ever making a
network call, and the admin UI/PDF export show a distinct "Disabled in production" state
rather than conflating it with a genuine "not verified" or an infrastructure "check
failed." See [PPE detection](#7-ppe-detection-local-yolo-world-service).

**Escalation, in three tiers** — L1 (supervisor) → L2 (nodal officer, same SMS moment as
the worker's family, with a plain-language PPE summary and a Maps link to the manhole) →
admin-resolvable. Each of L1/L2 carries its own single-use acknowledgement link, tracked
separately from permit status (acknowledging is not resolving).

**Per-work-order escalation timer** — a work order's own `estimated_end_time`, when set,
now drives when its L1 escalation actually fires (estimated end + a configurable buffer)
instead of every job sharing one global "overdue" threshold. Strictly optional: no
estimate (or a nonsensical one) falls straight through to the existing global default,
unchanged. L2 stays a fixed offset after L1, exactly as before. See
[Per-work-order escalation timer](#per-work-order-escalation-timer).

**Supervisor assignment is claim-based, not admin-selected.** An admin creating a work
order no longer names a supervisor — the job goes out unclaimed, and any supervisor
employed by the assigned contractor claims it simply by being first to scan its QR and
open the permit (`WorkOrder.claimed_by_supervisor_id`, `claimed_at`). The claim is an
atomic, race-safe database update: two supervisors scanning within moments of each other
can never both succeed, and the loser gets a clear "already claimed" error, not a
double-open. Once claimed, no other supervisor — including a colleague at the same
contractor — can act on that work order's permit, at any step. See
[Work order claim model](#work-order-claim-model).

**Ward-based QR management** — the QR codes admin page groups manholes by ward with a
numeric-aware sort, a ward filter + manhole-ID search, and windowed rendering so a ward
with hundreds of manholes never renders all of them at once. Bulk label export respects
the active ward filter (`?ward=`), so "print just this ward's labels" is a first-class
action, not all-or-nothing.

**Worker SOS** — a self-service distress link, independent of the timer-driven
escalation ladder. Generated at permit-**open** time (`PermitEntry.sos_token`, same
`crypto.randomBytes(32)` pattern as every other token on this model) and appended to the
entry SMS as a second, plain-English sentence. Tapping it (`GET /api/public/sos/:token`,
no login) immediately fires the existing L1 supervisor-alert SMS — reusing the exact
same function the timer job uses, not a duplicate — and flips the permit straight to
`escalated`, skipping the normal L1 timer wait entirely. The token is deliberately
reusable (not single-use like `worker_confirm_token`): a repeat or accidental tap
re-flags (`worker_flagged_at` updates) but does not re-send the SMS a second time, so
there's no spam risk from someone tapping it more than once. Surfaced on both the admin
ledger and the permit detail view with a distinct 🚩 icon and explainer text, so "worker
asked for help" reads differently from "timer expired," even though both leave the
permit `escalated`. See [Worker SOS](#worker-sos) under Core safety flow.

**Admin/Supervisor/Worker UX pass** — plain-language status badges with icons (never
color alone), one-click filter reset, inline reasons on `unconfirmed`/`escalated`/
`never_entered` rows; larger tap targets and a persistent step indicator on the
supervisor's one-handed, on-site flow; the worker's "I'm safe" button sized to dominate
its page; inline field-level validation on the contractor's supervisor form.

**Ring-motif status badges + a concrete/ochre redesign pass.** The design tokens moved
to a concrete-white surface (`#F2F0EA`) with a muted-ochre accent (`#C98A2E`) reserved
strictly for urgent/active states — supervisor countdowns, primary CTAs mid-flow — never
used as decoration. `StatusBadge.jsx` (admin ledger/table) now renders a small filled
ring next to its icon+label, the same motif as the supervisor's countdown ring, so a
row's status is scannable as "how far through its lifecycle" at a glance across a dense
table — never a color-only signal, icon and text label still ride alongside it. The
supervisor's active-permit screen replaced its raw MM:SS text countdown with that same
`TimerRing` component, captioned in plain language ("until supervisor alert") instead of
technical jargon. The contractor dashboard deliberately opted **out** of the ring motif
and urgency colors — it shows a plain text status label — since that surface is meant to
read as the calmest one in the app, a roster to check, not an incident board.

**SMS is mock by default.** `MOCK_SMS=true`/`SMS_PROVIDER=mock` in `.env` — switch to a
real provider only for an actual rehearsal/demo, and switch back after. The Jest suite
additionally forces mock mode itself (`tests/jest.setup.js`, wired via `jest.config.js`)
regardless of `.env`, so running `npm test` can never hit a live SMS provider or spend
real credits by accident — see [§8 SMS integration](#8-sms-integration).

**PDF compliance export, escalation acknowledgement, and audit trail** — every permit
exports as a printable PDF (GPS, PPE confidence, photos, SMS log, resolution). Manual
admin resolution records who and when (`resolved_by_admin_id`, `resolved_at`), never
anonymous.

**Contractor compliance score + certificate** — a 0–100 score per contractor
(`clean / (clean + escalated + unconfirmed + never_entered)`, where "clean" means closed
with no L1/L2 escalation SMS *ever* sent, checked from history, not a status snapshot)
plus a one-page PDF certificate, both admin-only. See
[complianceScoreService.js](#3-data-model) and the "Export Compliance Certificate"
button on the admin ledger's per-contractor risk table.

**Never-entered detection** — `timerJob.detectNeverEntered` flags a work order
(`WorkOrder.never_entered`) whose `scheduled_time` plus a grace period has passed with no
permit ever opened for it — a distinct failure mode from an escalation, which requires a
permit to already exist. Feeds directly into the compliance score above.

**City/Ward scoping (Mumbai-only for now)** — `Manhole` and the new `Ward` reference
table both carry a real `city_id`, seeded with exactly one `City` row (Mumbai, code
`MMC`). The app only operates in one city today, but every manhole having a real
`city_id` from day one means adding a second city later is a data change, not a schema
migration. `GET /api/reference/manholes` accepts an optional `?city_id`, composable with
the existing `?ward` filter.

**Worker-facing SMS is in Hindi.** The entry (duty-of-care) and exit
(confirmation-link) messages a worker actually receives are in Hindi; every
operational message (L1 supervisor alert, L2 nodal alert, family alert) stays English,
since those go to roles that operate the system, not the worker. Fast2SMS's
`language` parameter is now content-detected (ASCII → `english`, anything else →
`unicode`) rather than hardcoded, so the translated text actually renders correctly on
the wire instead of being mis-encoded.

**Test coverage** — 46 backend tests across 13 Jest suites (state machine, PPE
confidence semantics, entry/exit independence, resolve audit, safety-rule guards,
per-work-order timer, work order claim model including a real concurrent-request race
test, never-entered detection, contractor compliance score, city scoping, worker SOS
bypassing the normal escalation timer) + 11 PPE golden-image pytest tests against the
real local model.

---

## Quick Start

```bash
# Terminal 1: Backend (Express + Prisma + SQLite)
cd backend
npm install
npx prisma db seed        # Restore 4 contractors, 6 supervisors, 17 manholes, 4 work orders
npm run dev               # or: node server.js — listens :5000, warns if PPE service down

# Terminal 2: PPE Service (FastAPI + YOLO-World)
cd ppe-service
./venv/Scripts/python.exe -m uvicorn main:app --port 8000    # :8000, ~12s startup (model load)

# Terminal 3: Frontend (Vite React)
cd frontend
npm install
npm run dev               # :3000, opens in browser

# All three running? Log in as admin / password123 on http://localhost:3000
# See the seeded work orders, tap "View more" for PPE/GPS detail, PDF export, escalation-ack indicators
```

**Test everything locally first:**
```bash
cd backend && npm test                                        # 46 passing (13 suites) — always mock SMS, regardless of .env
cd ppe-service && ./venv/Scripts/python.exe -m pytest tests/ -v   # 11 passing
```

---

## Contents

1. [Architecture at a glance](#1-architecture-at-a-glance)
2. [Tech stack](#2-tech-stack)
3. [Data model](#3-data-model)
4. [Core safety flow, step by step](#4-core-safety-flow-step-by-step)
5. [Escalation state machine](#5-escalation-state-machine)
6. [Security model](#6-security-model)
7. [PPE detection (local YOLO-World service)](#7-ppe-detection-local-yolo-world-service)
8. [SMS integration](#8-sms-integration)
   - [8a. PDF compliance export](#8a-pdf-compliance-export)
9. [API reference](#9-api-reference)
10. [Frontend surfaces](#10-frontend-surfaces)
11. [Running the project](#11-running-the-project)
12. [Environment variables](#12-environment-variables)
13. [Seeded demo accounts](#13-seeded-demo-accounts)
14. [Known limitations / things left advisory on purpose](#14-known-limitations--things-left-advisory-on-purpose)

---

## 1. Architecture at a glance

Three independent processes run side by side. None of them are a single point of
failure for permit safety — the second and third are advisory inputs, not gates.

```
┌─────────────────────┐        ┌──────────────────────┐        ┌───────────────────────┐
│   Frontend (Vite)    │  REST  │   Backend (Express)   │  REST  │  PPE service (FastAPI) │
│   React + Router     │◄──────►│   Prisma + SQLite      │◄──────►│  YOLO-World, local-only │
│   :3000              │        │   :5000                │        │  :8000                  │
└─────────────────────┘        └───────────┬───────────┘        └───────────────────────┘
                                             │
                                             │ node-cron, every 10s
                                             ▼
                                  ┌────────────────────┐        ┌────────────────────┐
                                  │  Escalation timer   │  SMS   │  Fast2SMS (or Mock)  │
                                  │  job (timerJob.js)  │───────►│  provider             │
                                  └────────────────────┘        └────────────────────┘
```

- **Frontend** — three logged-in surfaces (Admin, Supervisor, Contractor) plus one
  public, unauthenticated surface (Worker confirmation page).
- **Backend** — the only thing that ever writes to the database. Every authorization
  decision (does this supervisor own this work order, does this QR match, has this
  confirmation link already been used) happens here, never trusted from the client.
- **PPE service** — a separate local Python process. The backend calls it over
  `localhost` only; if it's not running, permit-opening still works, it just records
  that the PPE check wasn't done.
- **Escalation timer job** — runs inside the backend process itself, polling the
  database on a fixed interval regardless of whether any browser tab is open.

---

## 2. Tech stack

### Backend — `backend/`

| Package | Role |
|---|---|
| `express` 5 | HTTP server / routing |
| `@prisma/client` + `prisma` | ORM and migration tooling, against SQLite |
| `jsonwebtoken` | Signs/verifies session tokens for admin, supervisor, contractor |
| `bcryptjs` | Password hashing |
| `multer` | Multipart file upload handling (entry/exit photos) |
| `qrcode` | Generates the actual QR images for manhole labels |
| `archiver` | Zips all manhole QR labels for bulk download |
| `pdfkit` | Renders the per-permit compliance audit-trail PDF |
| `node-cron` | Runs the escalation/timeout polling job every 10 seconds |
| `joi` | Request body/query validation |
| `express-rate-limit` | Rate limits login, public confirmation, and QR scan endpoints |
| `winston` | Structured logging |
| `cors`, `dotenv` | Cross-origin config, environment loading |
| `jest`, `supertest` (dev) | Test suite |

Node 24+, native `fetch`/`FormData`/`Blob` used directly (no polyfills) for the SMS and
PPE service HTTP calls.

### Frontend — `frontend/`

| Package | Role |
|---|---|
| `react` 18 + `react-dom` | UI |
| `react-router-dom` 6 | Client-side routing across all four surfaces |
| `html5-qrcode` | In-browser camera QR scanning |
| `vite` | Dev server + production bundler |

Deliberately minimal beyond this — no CSS framework, no chart library (all charts are
hand-rolled SVG/inline-style components under `components/charts/`), no state
management library (plain `useState`/`useEffect`, data fetched per-page).

**Design tokens** (`frontend/src/styles/tokens.css`) are the single source of truth for
color across every page — every component reads CSS custom properties
(`var(--surface-0)`, `var(--accent)`, etc.), never a hardcoded hex, so retheming the
whole app is a one-file change. The current default palette is concrete/ochre: page
surface `#F2F0EA` → hover/hairline `#D8D4C7` → raised card `#E6E3DA`, with `#C98A2E`
(muted ochre) as the brand accent — reserved **strictly for urgent/active states**
(the supervisor's escalation-countdown ring, a primary CTA mid-flow), never used as
plain decoration. `--signal-safe`/`--signal-risk`/`--steel`/`--iron` are additional
semantic tones layered on top for the ring/badge motif. Status colors
(good/warning/serious/critical) and chart series are deliberately kept out of this
palette and fixed separately — they're safety signals and data identity, not brand
decoration, and shouldn't shift with a theme change. The previous all-dark palette is
preserved as an opt-in `[data-theme='dark']` block in the same file (accent updated to
match), unused by default but ready if a toggle is added later.

### PPE service — `ppe-service/`

| Package | Role |
|---|---|
| `ultralytics` | Loads and runs the YOLO-World model |
| `fastapi` + `uvicorn` | Thin HTTP wrapper exposing `/health` and `/detect` |
| `python-multipart` | Parses the uploaded image file |

Python 3.13, isolated in its own `venv/`. Runs entirely on-machine — the only network
call it ever makes is the one-time model weight download on first start.

---

## 3. Data model

Eight tables (SQLite via Prisma), defined in `backend/prisma/schema.prisma`:

- **City** — scaffolding for eventual multi-city support. Exactly one row exists today
  (Mumbai, code `MMC`, seeded by `seed.js`) — the app is Mumbai-only in practice, but
  `Manhole` carries a real `city_id` from day one so a second city is a data change
  later, not a schema migration.
- **Ward** — a reference table (`name`, `city_id`) seeded with Ward A–F, all linked to
  Mumbai. **Not** a relation `Manhole.ward` points to — that stays the free-text label it
  always was (see the schema comment on `Ward` for why the two aren't linked: normalizing
  every existing ward filter/group-by across the admin UI onto a relation would be a much
  larger, separate change).
- **Contractor** — a company doing the work. Has login credentials, a name, and an
  optional sub-contractor name. Owns many supervisors and work orders.
- **Manhole** — a physical entry point. Has a human-readable `qr_code_id` (e.g.
  `MH-1102`, printed under the QR as a fallback label) and a separate, unguessable
  `qr_token` (the value actually encoded inside the QR — see [Security model](#6-security-model)).
  Also carries `lat`/`lng` (editable from the admin QR page) and `city_id` (FK → `City`,
  defaults to Mumbai).
- **Supervisor** — field staff. Logs in by phone number (unique, doubles as the login
  identifier) and password. Belongs to one contractor. Can be soft-deactivated
  (`is_active`) without deleting history.
- **Admin** — back-office/control-room user. Username + password only.
- **WorkOrder** — a scheduled job: one manhole, one contractor, a scheduled time.
  Status moves `pending → in_progress → completed`. Payment status (`pending → paid`)
  flips automatically when the worker confirms their exit. `estimated_end_time` is
  optional and, when set, now drives that job's own L1 escalation deadline instead of
  the global default — see [Per-work-order escalation timer](#per-work-order-escalation-timer)
  below. Supervisor assignment is claim-based, not set at creation — see
  [Work order claim model](#work-order-claim-model) below for `supervisor_id` (legacy,
  unused going forward) vs. `claimed_by_supervisor_id`/`claimed_at` (the real thing).
  `never_entered` is set once, idempotently, by `timerJob.detectNeverEntered` when
  `scheduled_time` plus a grace period (the same duration as the global L1 timer) passes
  with no `PermitEntry` ever created — nobody scanned in at all. Never cleared once true.
- **PermitEntry** — the actual safety record, one-to-one with a WorkOrder. This is the
  object everything else in the app is really about. Holds:
  - Entry evidence: photo path, timestamp, GPS lat/lng
  - Exit evidence: same, plus a worker safety-confirmation token
  - PPE check results, recorded independently for entry and exit: `ppe_verified`
    boolean, `ppe_max_confidence` float, and the raw detection JSON — plus the matching
    `exit_ppe_*` trio
  - GPS mismatch/missing flags, computed independently for entry and exit
  - Manual-resolution audit trail: `admin_resolution_note`, `resolved_by_admin_id`
    (FK → `Admin`), `resolved_at`
  - Escalation acknowledgement: two independent token pairs,
    `l1_ack_token`/`l1_ack_used`/`l1_acked_by`/`l1_acked_at` and the matching `l2_*`
    set — see [Escalation acknowledgement](#escalation-acknowledgement) under Security model
  - Worker SOS: `sos_token` (generated at open time, reusable for the permit's whole
    `in_progress` duration — not single-use), `worker_flagged`, `worker_flagged_at` —
    see [Worker SOS](#worker-sos) under Core safety flow
  - Status lifecycle: `in_progress → pending_confirmation → unconfirmed | escalated → closed`
- **SmsLog** — one row per SMS actually attempted, with delivery status. Every
  escalation and confirmation SMS is logged here — this table is also how the
  escalation timer job knows what's already been sent, so it never double-sends.

**Contractor compliance score is computed, not stored.** There's no dedicated table for
it — `complianceScoreService.getContractorComplianceScore(contractorId)` derives it live
from `PermitEntry` (status + whether an escalation `SmsLog` was ever sent) and
`WorkOrder.never_entered` every time it's requested, via
`GET /api/admin/contractors/:id/compliance-score` or the certificate PDF. See
[§9 API reference](#9-api-reference) for both endpoints.

### Per-work-order escalation timer

L1 (supervisor) escalation used to fire at a single global offset from `entry_time` —
45 minutes in production, 2 minutes in demo mode — the same for every manhole
regardless of how long the actual job was expected to take. `backend/src/config/timers.js`'s
`getEffectiveL1Deadline(entryTime, estimatedEndTime)` is now the one place that decides
the real deadline, and both `timerJob.js` (deciding whether to escalate) and
`permitService.getPermitByWorkOrder` (exposing the deadline to the Admin detail view and
the Supervisor countdown) call it, so neither can drift from the other:

- If the work order has an `estimated_end_time`, L1 fires at `estimated_end_time` + a
  buffer (15 min in production, overridable via `L1_BUFFER_MINUTES`; scaled down in demo
  mode like every other timer here).
- If it doesn't — or if the estimate would derive a deadline at or before `entry_time`
  itself (a mistyped/stale estimate) — this falls straight through to the existing
  global default, unchanged. `estimated_end_time` stays optional; there is no path where
  omitting it is treated as an error or blocks anything.
- L2 (nodal) escalation is unaffected: it stays a fixed offset after L1 actually fires,
  exactly as before. Only L1's *timing* becomes work-order-specific.

### Work order claim model

Supersedes an earlier admin-selects-one-supervisor-at-creation design (and the
per-permit `actual_supervisor_id` reassignment fallback that briefly followed it — both
are gone from the schema now). This is a deliberate trade: it gives up
pre-assignment accountability ("admin decided X would do this job") in exchange for
matching how contractors actually staff jobs day to day — whoever's free and on-site
takes it — and it required solving a real race condition, not just relaxing a
foreign key.

- **Creation**: `AdminWorkOrderCreate.jsx` no longer has a supervisor field. A work
  order is created with `manhole_id`, `contractor_id`, `scheduled_time`, and optional
  `estimated_end_time` only — `WorkOrder.claimed_by_supervisor_id` and `claimed_at`
  start `null`. `WorkOrder.supervisor_id` still exists as a nullable legacy column
  (old rows keep their historical value) but nothing writes to it anymore; every
  authorization and display path uses `claimed_by_supervisor_id`.
- **Claiming**: any supervisor employed by the work order's `contractor_id` is
  eligible to claim it, and does so automatically the moment they successfully scan
  its QR to open a permit (`permitService.authorizeManholeForWorkOrder`, called with
  `allowClaim: true` only from `openPermit` — never from `exitPermit`, so exiting can't
  have the side effect of claiming a job nobody opened). A supervisor from a
  *different* contractor is rejected before the claim logic even runs — that boundary
  is unchanged from before.
- **The race condition, handled explicitly**: two supervisors from the same contractor
  can scan within moments of each other. `workOrderService.attemptClaim` performs the
  claim as a single atomic, conditional `UPDATE ... WHERE claimed_by_supervisor_id IS
  NULL` (via Prisma's `updateMany`, checking `result.count`) — never a separate
  read-then-write. Whichever request's UPDATE statement the database engine executes
  first wins, unconditionally; the second one's WHERE clause matches zero rows and
  `attemptClaim` returns `null`. The loser gets a specific "This job was just claimed
  by another supervisor" error, not a generic failure and not a silent double-open —
  covered directly in `tests/workOrderClaim.test.js` by firing two real concurrent
  `openPermit` calls at the same work order and asserting exactly one succeeds.
- **After claiming**: locked to that supervisor for the job's whole duration.
  `authorizeManholeForWorkOrder` re-checks `claimed_by_supervisor_id` against the
  caller on *every* action, not just the claim — a same-contractor colleague who lost
  the race can never log that permit's exit either. No re-claiming or transferring a
  claimed work order to a different supervisor in this pass; if the claiming
  supervisor becomes unavailable mid-job, that's an explicit admin-override scenario
  left as a follow-up, not something this handles.
- **Display**: the Admin work-order list, permit detail view, and the Contractor's
  read-only work-order list all show "Claimed by: [name] at [time]" once claimed, or
  an explicit "Unclaimed — awaiting a supervisor" state otherwise — never a blank
  field. The Supervisor's own "Today" list shows unclaimed jobs available at their
  contractor alongside jobs they've already claimed, labeled "Claim & open permit"
  vs. "Open permit" so it's clear which action a tap performs.
- The self-number guard (a supervisor can't sign a worker in under their own number —
  see [Core safety flow](#4-core-safety-flow-step-by-step)) checks whoever is actually
  claiming/opening the permit, which is always the correct person to check against
  under this model.

> **A bug this change introduced and then caught before shipping:** `timerJob.js`
> (escalation SMS) and `pdfExportService.js` (compliance PDF) both still queried the
> *legacy* `workOrder.supervisor` relation and read `.phone`/`.name` off it directly.
> Under the claim model that relation is never populated for a new work order — so
> both would have thrown a `TypeError` on `null` the first time an L1/L2 escalation
> fired or a PDF was exported for any claim-model permit. The cron job's own
> `try/catch` would have swallowed the escalation crash silently — no error surfaced
> to a user, no escalation SMS ever sent. Caught by grepping the whole backend for the
> legacy relation after the schema change (not by a failing test — nothing exercised
> that code path), fixed by switching both to `workOrder.claimedBy`, and locked in with
> a regression test (`workOrderClaim.test.js`) that queries a real claimed permit the
> exact way `timerJob.js` does and asserts `claimedBy.phone`/`.name` resolve. Worth
> remembering as a general lesson for this codebase: renaming/relaxing a relation used
> in one service's authorization logic doesn't guarantee every *other* place reading
> that same relation for display purposes gets updated in step — grep for the old name
> everywhere, not just in the file you're editing.

---

## 4. Core safety flow, step by step

1. **Admin sets up the work.** Creates manholes (seeded, or added directly in the DB),
   generates and prints a QR label per manhole (`AdminQrCodes.jsx`), calibrates each
   manhole's real GPS coordinates once, and creates a work order for a manhole +
   contractor at a scheduled time. No supervisor is named here — see
   [Work order claim model](#work-order-claim-model): the job goes out unclaimed,
   and any supervisor at that contractor claims it in step 2 below.

2. **Supervisor opens the permit** (`SupervisorPermitFlow.jsx`, mode `open`), on their
   phone, standing at the manhole:
   - Scans the printed QR (camera) or pastes the scan link (manual fallback).
   - The scan is a **pure identity lookup** — it tells the supervisor which manhole
     this is, but authorizes nothing yet. Authorization (including the claim, if this
     work order doesn't have one yet) happens on the actual open request below.
   - GPS is captured immediately. If the supervisor scanned with the camera, a denied
     or unavailable GPS reading is tolerated (flagged `location_missing`, permit still
     opens). If the supervisor typed the code manually, GPS becomes **mandatory** —
     manual entry has no camera-proximity signal at all, so GPS is the only remaining
     evidence of physical presence, and the flow hard-blocks until it succeeds.
   - A live photo is taken (camera stream + canvas snapshot, not a file picker — see
     [Security model](#6-security-model) for why).
   - Worker's phone number is entered.
   - On submit, the backend re-runs the real authorization check (see below), runs the
     PPE check against the photo, calculates GPS distance from the manhole's registered
     coordinates, creates the `PermitEntry`, and texts the worker an entry
     notification.

3. **Worker does the confined-space work.** The permit is `in_progress`. The escalation
   timer job is now watching this permit on every poll.

4. **Supervisor logs the exit** (same flow, mode `exit`): scans the manhole again,
   captures GPS, takes an exit photo. The backend generates a single-use,
   cryptographically random confirmation token, sets a confirmation deadline, and texts
   the worker a link: `<app>/confirm/<token>`. Permit status becomes
   `pending_confirmation`.

5. **Worker taps the link** on their own phone — no login required. They see a plain
   fact block (which manhole, when they entered) and one button: "I'm Safe." Tapping it
   closes the permit, timestamps the confirmation, and unlocks the work order's payment
   status. The token can only be used once; a second tap (or a stale/expired link)
   shows a clear "already confirmed" or "window closed" message instead of silently
   failing.

6. **If the worker doesn't tap in time**, the timer job flips the permit to
   `unconfirmed` — visible to admins, resolvable manually, but not further escalated
   (see [Escalation state machine](#5-escalation-state-machine) for why).

7. **Admin watches all of this live** from the ledger (`AdminLedger.jsx`): every open
   permit, live countdown timers, GPS/PPE risk badges, and four charts summarizing
   status breakdown, GPS risk, close-time trend, and per-contractor risk — all computed
   from data already in memory, no extra requests.

### Worker SOS

Independent of the step-by-step flow above — a self-service escape hatch for the
worker, not something a supervisor triggers.

- `PermitEntry.sos_token` is generated at **permit-open** time (step 2 above), not exit,
  since the worker needs it available for the entire time they're actually in the
  manhole. Same `crypto.randomBytes(32).toString('hex')` pattern as every other token on
  this model.
- The entry SMS the worker receives in step 2 carries a second sentence appended to the
  Hindi duty-of-care message: `Having a problem? Tap here: <app>/sos/<sos_token>` — the
  link itself stays untranslated, same as a manhole ID, since a URL isn't
  language-dependent content.
- Tapping it (`WorkerSos.jsx`, `/sos/:token`, no login, same one-big-button style as
  `WorkerConfirm.jsx`) hits `GET /api/public/sos/:token`, which:
  - Sets `worker_flagged = true` and `worker_flagged_at = now` on the permit.
  - Immediately calls the **same** `sendL1EscalationSms` function the timer job's own
    L1 step uses (extracted out of `timerJob.js` specifically so there's one code path,
    not two that could drift) — texting the claiming supervisor right away rather than
    waiting for the normal L1 window to elapse.
  - Sets permit status straight to `escalated`, skipping the timer-driven ladder
    entirely for this permit — the normal cron loop only polls
    `in_progress`/`pending_confirmation`/`unconfirmed` permits, so once SOS has flipped
    status to `escalated` there's no risk of a duplicate L1/L2 firing later.
- **Reusable, not single-use** (unlike `worker_confirm_token`): there's no `_used`
  boolean. A second or accidental tap re-flags (`worker_flagged_at` updates to the new
  tap time) but does not re-send the supervisor SMS — that send is guarded by checking
  whether the permit is already `escalated` — so repeat taps can't spam the supervisor.
- Surfaced on the admin ledger (a 🚩 icon next to the status badge, distinct from the
  existing escalation-acknowledgement dot) and the permit detail view (a header badge
  plus a timeline row with the exact tap time), and the `StatusExplainer` text under an
  `escalated` row reads differently depending on whether `worker_flagged` is true —
  "the worker tapped Get Help Now themself" vs. "entry ran past the safety time limit" —
  so an admin can tell the two apart without opening the row.

---

## 5. Escalation state machine

Implemented in `backend/src/jobs/timerJob.js`, running on a `node-cron` schedule every
**10 seconds** — deliberately smaller than the shortest configured timeout, so
escalation detection doesn't drift far behind real time.

Two timer profiles exist (`backend/src/config/timers.js`), switched by the `DEMO_MODE`
env var:

| | Demo mode | Production mode |
|---|---|---|
| L1 (supervisor alert) | 2 minutes | 45 minutes |
| L2 (nodal escalation) | 1 minute after L1 | 10 minutes after L1 |
| Worker confirmation window | 180 seconds | 1800 seconds (30 min) |

On every tick, for every permit that's `in_progress`, `pending_confirmation`, or
`unconfirmed`:

- **`pending_confirmation`** → if the confirmation deadline has passed, status becomes
  `unconfirmed`.
- **`unconfirmed`** → deliberately **not** escalated further. The supervisor already
  confirmed the worker was physically out (they scanned the exit themselves); what's
  missing is only the worker's own independent SMS confirmation, which is judged
  lower-severity than a permit with no supervisor sign-off at all. Stays visible to
  admins, resolvable manually — it does not silently disappear, it just doesn't page
  anyone further.
- **`in_progress`** → the real escalation ladder:
  - **Level 1** — if no supervisor-alert SMS has been sent yet, and the entry time is
    older than the L1 window, text the supervisor who **claimed** the work order
    (`WorkOrder.claimedBy` — see [Work order claim model](#work-order-claim-model)).
    Status is unchanged at this point — it's a nudge, not yet a declared incident.
  - **Level 2** — if a Level 1 SMS was sent but no nodal SMS yet, and it's been longer
    than the L2 window since Level 1 fired, text the nodal officer (`NODAL_PHONE`, or
    the claiming supervisor's own phone as a fallback) and set status to `escalated`.

The job is idempotent by checking `SmsLog` for what's already been sent, not by
tracking state anywhere else — so a server restart mid-cycle can't cause a duplicate or
missed escalation SMS.

> **A bug worth knowing about, since it shaped this design:** the Level 2 step used to
> send the SMS and update the permit status inside one `prisma.$transaction`. A live SMS
> provider call occasionally took longer than Prisma's 5-second interactive-transaction
> timeout, which silently rolled back the status update — while the SMS itself, and its
> `SmsLog` row (written on a separate connection), had already gone through. The permit
> looked stuck `in_progress` forever even though the nodal officer had actually been
> texted. Fixed by sending the SMS first and updating status after, outside any
> transaction — nothing here needed atomicity in the first place, since idempotency
> comes from `SmsLog`, not from the status field.

---

## 6. Security model

### Authentication

Three roles — `admin`, `supervisor`, `contractor` — each with their own login endpoint,
sharing one JWT shape (`{ id, role }`) and one `auth(['role', ...])` middleware. Missing
or invalid tokens return 401; a valid token for the wrong role returns 403. Login
endpoints and the public worker-confirmation endpoint are both rate-limited
(`express-rate-limit`) against brute-forcing.

### QR token vs. QR code — "identify, don't authorize"

Every manhole has **two** separate identifiers, and this split is the core of the
system's anti-tampering design:

- `qr_code_id` — a human-readable label (`MH-1102`), printed as text under the QR
  purely so a damaged sticker is still identifiable by eye.
- `qr_token` — a long, unguessable, server-generated value. **This is what's actually
  encoded inside the QR code**, as a full URL (`<app>/scan/<qr_token>`) — never the
  manhole's id or its human-readable label.

Scanning a QR (`GET /api/scan/:qr_token`) is a **pure identity lookup**: unauthenticated,
rate-limited, and tells you only "this token belongs to manhole X." It does not create a
permit and does not check whether the scanning supervisor is allowed to act on it. A
photographed or reused QR sticker is therefore harmless by itself — it identifies a
manhole, nothing more.

The real authorization only happens when a permit is actually opened or exited
(`permitService.authorizeManholeForWorkOrder`), and runs a fixed sequence of checks —
see [Work order claim model](#work-order-claim-model) for the full claim/ownership
logic, which is the check that replaced a simple "does this supervisor own this work
order" comparison:

1. Does the scanned token resolve to a known manhole?
2. Does the **logged-in** supervisor (from their JWT, never trusted from the request
   body) belong to the same contractor as the work order?
3. Does that manhole match the work order's actually-assigned manhole?
4. Is the work order unclaimed (eligible to be claimed right now) or already claimed by
   this exact supervisor? A work order claimed by someone else is rejected outright,
   even for a colleague at the same contractor.

A QR photo alone satisfies check 1. It grants nothing without also matching a specific
contractor's manhole and either claiming or already owning that work order's permit.

### Worker confirmation tokens

Generated at **exit** time (not entry), via `crypto.randomBytes(32).toString('hex')`,
stored directly on the `PermitEntry` row rather than signed as a JWT — a `used` boolean
column enforces genuine single-use, since a replayed or guessed token has nothing to
decode, only a database row that already says "used." Tokens also expire on a fixed
window (see the escalation table above).

### Photo capture

Entry and exit photos are taken via `getUserMedia()` + a canvas snapshot, not
`<input type="file" capture="environment">`. The file-input `capture` hint is not
reliably honored across mobile browsers — both iOS Safari and Android Chrome can still
surface a gallery picker next to the camera option — so it doesn't actually guarantee a
freshly taken photo. Opening the camera stream directly and rendering the frame
ourselves removes the gallery path entirely.

### Uploaded evidence

`/uploads/*` (entry/exit photos) is served statically but gated behind
`auth(['admin', 'supervisor'])` — it was previously reachable by anyone who guessed a
filename, exposing worker photos and GPS-linked evidence with no auth at all.

### Manual-resolution audit trail

Manually resolving a stuck (`unconfirmed`/`escalated`) permit is the single most
sensitive action in the system — it closes a permit on a human's say-so, overriding the
safety state machine. So it records **who** (`resolved_by_admin_id`, a real FK to
`Admin`), **when** (`resolved_at`), and **why** (`admin_resolution_note`, already
required by validation). The admin id is taken from the caller's verified JWT in the
controller, never from the request body, and all three are shown on the permit detail
view. Previously only the note was persisted — the acting admin was passed into the
service layer and silently dropped, which left the most auditable action in the app
effectively anonymous.

### Escalation acknowledgement

Reuses `worker_confirm_token`'s exact architecture (cryptographically random,
single-use, stored on the row, no login) for a second use case: recording that a human
has actually seen an escalation SMS. When the Level 1 (supervisor) alert fires, the
timer job generates an `l1_ack_token` and appends a tap-to-acknowledge link
(`<app>/escalation-ack/l1/<token>`) to that same SMS; Level 2 (nodal) gets an
independent `l2_ack_token` and link when it fires. Two separate tokens, not one reused
across both, because a supervisor tapping the L1 link should never be able to silently
satisfy an L2 alert nobody's actually seen.

Tapping the link (`POST /api/public/escalation/:level/ack/:token`, public,
rate-limited) sets `*_ack_used`, `*_acked_by` (a fixed label — `"Supervisor"` or
`"Nodal officer"` — since there's no login on this link, "who" is only as specific as
which token was used), and `*_acked_at`. It deliberately **never touches
`PermitEntry.status`** — an acknowledged escalation is exactly as urgent as an
unacknowledged one; this only tells an admin whether anyone is already on it, shown as
a dot next to the status badge on the ledger row (red = sent, not acknowledged; green =
acknowledged) and as a full row in the permit detail view. It does not block or replace
the manual admin-resolve flow — acknowledging and resolving remain two fully
independent actions on two independent sets of columns.

### Advisory-only checks, by design

GPS mismatch/missing and PPE-not-verified are both **recorded and surfaced, never
blocking**. A worker who is physically present and needs to start or end confined-space
work must be able to do so even if their phone's GPS is flaky or a local detection
service happens to be down — the alternative (blocking a real safety action on an
unreliable secondary signal) is worse than a false negative an admin can review later.

---

## 7. PPE detection (local YOLO-World service)

`ppe-service/` is a small FastAPI service that checks the entry photo for visible PPE,
running **entirely on the local machine** — not a hosted/cloud API.

**Why local instead of a hosted API:** a per-call-billed cloud model is a live-demo
failure mode twice over — API credits can run out mid-presentation, and it adds a hard
dependency on venue wifi for one specific feature. Running the model locally removes
both risks: once the model weights are cached (the only network call this service ever
makes), it works completely offline.

**Disabled entirely in production.** `ppeDetectionService.detectPpe` checks
`NODE_ENV` first and, when it's `"production"`, returns immediately — no file read, no
network call to `ppe-service` at all — with `ppe_verified: false` and
`ppe_detection_result: { predictions: [], model: "skipped-in-production", checked_at }`.
There is no production deployment of `ppe-service`; without this check, every permit in
production would spend the full 10-second timeout failing to reach a service that was
never going to be there. The backend's own startup log reflects this too: it logs
`"PPE detection disabled for production"` instead of probing `ppe-service`'s `/health`
endpoint (see below) in that case. Local development is unaffected — `NODE_ENV` is
`"development"` in `.env` by default, so PPE detection runs exactly as described in the
rest of this section.

**Model:** `yolov8s-worldv2.pt` (YOLO-World small), loaded via the `ultralytics`
library. YOLO-World is zero-shot / open-vocabulary — rather than fixed pretrained
classes, it's given a list of text prompts at startup and detects anything matching
them:

```
hard hat, helmet, vest, reflective vest, orange vest, gloves, boots
```

That list is edited directly in `ppe-service/main.py` (`PPE_CLASSES`) — no retraining
needed to tune it.

> **Prompt wording matters more than it looks.** These prompts started out as formal
> safety terminology (`safety helmet`, `safety vest`, `high visibility vest`,
> `safety gloves`, `safety boots`) and the service reported "not verified" on
> essentially every photo. The cause wasn't the pipeline — it was the wording. YOLO-World
> matches against its training-time phrase distribution, which skews toward short,
> common language. Measured on the same construction photo: `safety vest` /
> `high visibility vest` peaked around **5%** confidence, while `vest` /
> `reflective vest` / `orange vest` scored **40–63%** on the identical pixels. Prefer
> short, plain phrasing over formal safety terms when tuning this list.

**Checked at entry *and* exit.** Both photos run through the same service call, into
separate columns (`ppe_*` and `exit_ppe_*`). Keeping them separate rather than
overwriting is the point: "wore PPE going in" and "still wore it coming out" are
independent facts, and the admin UI badges them separately so a verified entry can't
imply an exit that was never checked. The exit section and badge only render once an
exit has actually been logged.

**`ppe_max_confidence`** stores the highest single-detection confidence alongside the
boolean, denormalized out of the JSON so it is sortable/filterable in SQL. The boolean
alone flattens a marginal 16% hit and a clear 63% one into the same "verified"; the
permit detail view shows the percentage and flags anything under 30% as low. It is
`null` — not `0` — when the check failed or produced no detections, since "no score" and
"scored zero" are different facts.

**Confidence threshold:** default **0.15**, overridable via `PPE_CONFIDENCE_THRESHOLD`.
This was lowered from 0.25, which was dropping real detections — on a photo of seven
clearly hard-hatted workers, 0.25 kept only 2 of 7 hits. The current value deliberately
favours **recall over precision**: PPE detection is advisory and never blocks a permit,
so a missed real detection (a false "not verified" on a compliant worker) is treated as
worse than an occasional weak false positive on unrelated gear, which an admin can see
through by reading the per-class confidences on the permit detail view.

**Endpoints:**
- `GET /health` — confirms the service is up and lists the active detection classes.
- `POST /detect` (multipart image upload) — runs inference, returns
  `{ ppe_verified: bool, predictions: [{class, confidence}], model: "<weights file>" }`.
  `ppe_verified` is true if any class was detected above the confidence threshold.

**How the backend calls it:** `backend/src/services/ppeDetectionService.js` sends the
entry photo to `PPE_SERVICE_URL` (default `http://localhost:8000`) with a 10-second
timeout. On any failure — service not running, timeout, bad response — it logs a
warning and returns `ppe_verified: false` with the error recorded in the detection JSON,
exactly like a GPS mismatch: recorded, never blocking. The result (verified flag + raw
detection JSON, including per-class confidence) is stored on the `PermitEntry` and shown
as a badge plus a detail section on the admin permit view.

**"Not verified", "check failed", and "disabled in production" are shown as three
distinct states, not collapsed into one.** All three leave `ppe_verified: false` with no
confidence score, but they mean different things and are surfaced differently on the
admin permit detail view (badge + status row) and in the PDF compliance export:
- **"Not verified"** (amber) — the check ran and found nothing above the confidence
  threshold. A genuine absence-of-PPE signal.
- **"Check failed"** (muted) — `ppe-service` was unreachable, timed out, or errored.
  An infrastructure problem, not a PPE finding — distinguished by `ppe_detection_result.error`
  being set. The backend also probes `GET /health` once at startup and logs a loud
  warning if the service is down, so this failure mode is visible before any permit is
  opened rather than only in per-request logs.
- **"Disabled in production"** (muted) — the check was never attempted at all, because
  `NODE_ENV=production` (see above) — distinguished by
  `ppe_detection_result.model === "skipped-in-production"`. Rendering this the same as
  either of the other two would be actively misleading on a compliance record: "not
  verified" would read as a finding that was never made, and "check failed" implies an
  outage an operator could go fix, when there is nothing to fix — the check is
  intentionally off.

Before this distinction existed, "check failed" and "not verified" rendered identically
too, which made a stopped `ppe-service` look like universal PPE non-compliance — the
same class of bug the production-disabled state could have silently reintroduced if it
had reused either existing label instead of getting its own.

**Running it:** see `ppe-service/README.md`. In short:
```bash
cd ppe-service
python -m venv venv
venv\Scripts\pip install -r requirements.txt
venv\Scripts\uvicorn main:app --port 8000
```
Run it once ahead of any live demo so the model weights are already cached locally —
`GET /health` should respond instantly with no download happening.

---

## 8. SMS integration

All outbound messages (entry notification, exit confirmation link, Level 1/Level 2
escalation alerts) go through `backend/src/services/smsService.js`, which builds the
message text and always logs the outcome to `SmsLog`, regardless of which provider
actually sends it. The provider itself is swappable via `SmsFactory`:

- **`mock`** — logs the message instead of sending, ~200ms simulated delay, always
  reports delivered. Used for local development without any SMS cost.
- **`fast2sms`** — real integration with [Fast2SMS](https://www.fast2sms.com)'s bulk
  REST API. Numbers are converted from the app's stored E.164 format (`+91XXXXXXXXXX`)
  to the bare 10-digit format Fast2SMS's "Quick" route expects.

Selected via `SMS_PROVIDER` in `backend/.env`.

**Worker-facing messages are in Hindi; operational messages stay English.** The two
message types a worker themself receives — `entry` (duty-of-care notice) and `exit`
(carries the confirmation link) — are written in Hindi. `escalation_supervisor` (L1),
`escalation_nodal` (L2), and `escalation_family` all stay English, since those go to
roles operating the system, not the worker being notified. Manhole IDs and the
confirmation URL are interpolated untranslated in both languages — an identifier and a
link aren't language-dependent content. `Fast2SmsProvider`'s `language` parameter is
content-detected (any non-ASCII character → `"unicode"`, otherwise → `"english"`) rather
than hardcoded to `"english"` — without this, Devanagari text would be mis-encoded or
rejected by Fast2SMS on the wire regardless of what `smsService.js` builds.

> **Gotcha: `SMS_PROVIDER` wins over `MOCK_SMS`.** `SmsFactory` reads
> `process.env.SMS_PROVIDER` first and only falls back to checking `MOCK_SMS` when
> `SMS_PROVIDER` is **unset**. So if `SMS_PROVIDER="fast2sms"` is present, setting
> `MOCK_SMS="true"` alone does nothing — real messages still go out (and fail, if the
> Fast2SMS wallet is empty). To switch to mock, set **both**:
>
> ```
> MOCK_SMS="true"
> SMS_PROVIDER="mock"
> ```
>
> and switch both back (`"false"` / `"fast2sms"`) for a real rehearsal or demo. The
> backend reads env once at boot, so restart it after changing either.

In mock mode every message body — including the worker's `/confirm/<token>` link — is
printed to the backend console as `[MOCK SMS] To: ... | Body: ...`, so the full exit →
confirm flow is still clickable end-to-end without sending a single real SMS.

The exit-confirmation link points at `FRONTEND_URL/confirm/<token>` — for local testing
with a real phone, this needs to be a publicly reachable URL (e.g. an `ngrok` tunnel to
the frontend dev server), since a phone on the mobile network can't reach
`localhost:3000` directly.

---

## 8a. PDF compliance export

`GET /api/admin/permits/:id/export-pdf` (`backend/src/services/pdfExportService.js`)
renders a single-permit audit-trail PDF and streams it directly to the response — same
streaming pattern as the QR-label ZIP export, not buffered in memory first. Covers
everything the admin dashboard shows for that permit in one downloadable document:
manhole, contractor/sub-contractor chain, supervisor, worker phone, entry/exit
timestamps and GPS (with mismatch flags), entry/exit photos embedded inline,
entry/exit PPE confidence scores, the full SMS log with delivery status, and the
resolution note + resolving admin if the permit was manually closed. A missing or
corrupt photo file degrades that one section rather than failing the whole export.
The PPE check row shows "Disabled in production deployment" (detected from
`ppe_detection_result.model === "skipped-in-production"`) rather than folding it into
"Not verified" — on a compliance record specifically, that ambiguity is worse than on
the live dashboard: "Not verified" reads as a finding on the official record, when the
true fact is that no check was ever attempted. See
[PPE detection](#7-ppe-detection-local-yolo-world-service) for the full three-state
breakdown this also applies to the admin permit detail view.

**Worker phone is shown unmasked in this export**, unlike the dashboard table (which
masks it for day-to-day viewing) — this document *is* the compliance record a
contractor or inspector would need outside the live dashboard, and a masked phone
number in an audit export would defeat the point of the export.

Reachable from the admin permit detail view via an **Export PDF** button.

> **Built and caught by actually rendering the output, not by the HTTP status code.**
> The first version returned 200 with a full-size PDF, but the content was silently
> broken: label/value pairs overlapping, sections truncated after the first few rows,
> and trailing blank pages. Root cause was two separate pdfkit misuses — writing each
> row as two separately-positioned `.text()` calls (which doesn't reliably advance
> pdfkit's internal cursor by a consistent amount across both calls) and passing
> explicit x/y coordinates to `.image()` (which excludes it from pdfkit's automatic
> layout flow, so a hand-guessed `moveDown()` afterward doesn't actually reserve the
> space the image occupies). Fixed by using one `.text()` call per row and letting
> `.image()` draw at, and advance past, the current cursor with no explicit
> coordinates. This class of bug is invisible to a `res.status === 200` check — it only
> shows up if the PDF is actually opened and read.

---

## 9. API reference

All routes are mounted under `/api`. Role column shows which `auth([...])` roles are
required; "public" means no auth header needed (still rate-limited where noted).

### Auth — `/api/auth` (rate-limited, 10 req / 15 min)
| Method & path | Role | Purpose |
|---|---|---|
| `POST /admin/login` | public | Admin login → JWT |
| `POST /supervisor/login` | public | Supervisor login (by phone) → JWT |
| `POST /contractor/login` | public | Contractor login → JWT |

### Work orders — `/api/work-orders`
| Method & path | Role | Purpose |
|---|---|---|
| `POST /` | admin | Create a work order — unclaimed; no supervisor field |
| `GET /` | admin, supervisor | List (filterable, paginated). For a supervisor: jobs they've claimed + unclaimed jobs at their own contractor — see [Work order claim model](#work-order-claim-model) |
| `GET /:id` | admin, supervisor | Get one, with relations |
| `PATCH /:id` | admin | Update (claim fields are not editable here — claiming only happens via `POST /supervisor/permit/open`) |
| `DELETE /:id` | admin | Delete |

### Permits — `/api/supervisor/permit`
| Method & path | Role | Purpose |
|---|---|---|
| `POST /open` | supervisor | Open a permit — multipart: photo, qr_token, GPS, worker phone |
| `POST /exit` | supervisor | Log exit — multipart: photo, qr_token, GPS; generates the worker confirm token |
| `GET /by-work-order/:workOrderId` | admin, supervisor | Live permit status, timers, GPS, PPE, SMS history |
| `POST /:id/resolve` | admin | Manually close a stuck (`unconfirmed`/`escalated`) permit — records the acting admin + timestamp |

### Public worker confirmation — `/api/public` (rate-limited, 10 req / 15 min)
| Method & path | Role | Purpose |
|---|---|---|
| `GET /permit/confirm/:token` | public | Read-only preview before confirming |
| `POST /permit/confirm/:token` | public | "I'm Safe" — closes the permit, unlocks payment |
| `POST /escalation/:level/ack/:token` | public | Acknowledge an L1 or L2 escalation SMS — records who/when, never changes permit status |
| `GET /sos/:token` | public | Worker SOS — flags the permit, immediately fires the L1 supervisor SMS, sets status to `escalated`. Reusable, not single-use — see [Worker SOS](#worker-sos) |

### QR scan — `/api/scan` (rate-limited, 60 req / 15 min)
| Method & path | Role | Purpose |
|---|---|---|
| `GET /:qr_token` | public | Pure identity lookup — resolves a scanned token to a manhole, authorizes nothing |

### QR label generation — `/api/admin/qr`
| Method & path | Role | Purpose |
|---|---|---|
| `GET /manhole/:manholeId` | admin | Download one printable SVG QR label |
| `GET /bulk` | admin | Download a ZIP of every manhole's QR label, or just one ward's via `?ward=` — filename reflects the scope (`manhole-qr-labels-Ward-A.zip` vs. `manhole-qr-labels.zip`) |

### Compliance export — `/api/admin/permits`
| Method & path | Role | Purpose |
|---|---|---|
| `GET /:id/export-pdf` | admin | Download a PDF audit trail for one permit — GPS, PPE, photos, SMS log, resolution |

### Contractor compliance — `/api/admin/contractors`
| Method & path | Role | Purpose |
|---|---|---|
| `GET /:id/compliance-score` | admin | Score + component counts (clean/escalated/unconfirmed/never_entered) for one contractor |
| `GET /:id/compliance-certificate` | admin | Download a one-page PDF certificate summarizing the same score |

### Contractor self-service — `/api/contractor`
| Method & path | Role | Purpose |
|---|---|---|
| `GET /me` | contractor | Own profile |
| `GET /supervisors` | contractor | List own active supervisors |
| `GET /work-orders` | contractor | Read-only list of own work orders |
| `POST /supervisors` | contractor | Add a supervisor |
| `PATCH /supervisors/:id` | contractor | Update own supervisor |
| `PATCH /supervisors/:id/deactivate` | contractor | Soft-deactivate own supervisor |

### Reference / misc
| Method & path | Role | Purpose |
|---|---|---|
| `GET /api/reference/contractors` | admin, supervisor | Dropdown data |
| `GET /api/reference/manholes` | admin, supervisor | Dropdown data, filterable by `?ward=` and/or `?city_id=` (composable) |
| `PATCH /api/admin/manholes/:id/location` | admin | Set a manhole's real GPS coordinates |
| `GET /api/reference/supervisors` | admin, supervisor | Dropdown data, filterable by `?contractor_id=` |

### Static files
| Path | Role | Purpose |
|---|---|---|
| `/uploads/*` | admin, supervisor | Entry/exit evidence photos |

---

## 10. Frontend surfaces

Four logged-in roles share one router (`App.jsx`) via a `<Protected role="...">` wrapper
that redirects to `/login` if the stored role doesn't match, plus three public,
no-login pages reached only from an SMS link or a printed QR.

### Login (`/login`)
One form, a role toggle (admin / supervisor / contractor). No public self-registration
anywhere in the app — every account is seeded or created by an admin/contractor.

### Admin (`/admin/*`, desktop-oriented)
- **Ledger** (`AdminLedger.jsx`, the index route) — the live control room:
  - 4 stat tiles (permits open, escalations now, average close time, unconfirmed count).
  - 4-chart analytics row, all hand-rolled SVG reading data already in memory (no extra
    requests): status breakdown, a GPS risk meter with drill-down into flagged permits,
    a close-time trend line, and a per-contractor risk breakdown table.
  - The permit table itself: filterable by status, ward, contractor, and manhole ID
    (all combinable), paginated, auto-refreshing every 15s, with a one-click "Reset
    filters" button that only appears once a filter is actually active. Status shows as
    a small ring-badge (icon + label + color + a filled progress ring, never color
    alone — see `StatusBadge.jsx`) with a one-line inline explainer under
    `unconfirmed`/`escalated`/`never_entered` rows so an admin doesn't have to open the
    detail view just to learn why a row is in that state. A row where the worker tapped
    the SOS link shows a distinct 🚩 icon alongside the status badge, and its explainer
    text reads "the worker tapped Get Help Now themself" rather than the generic
    timer-expired explanation — see [Worker SOS](#worker-sos). The "Claimed by" column
    shows the claiming supervisor's name, or "Unclaimed" — see
    [Work order claim model](#work-order-claim-model).
  - Clicking a row opens the **permit detail slide-over** (`PermitDetail.jsx`): full
    timeline (including a "Worker SOS" row when the worker flagged themself), GPS
    readout (entry/exit/worker-confirm coordinates and mismatch distances), PPE
    detection result with per-class confidence, embedded photos, full SMS history,
    escalation-acknowledgement status, "Claimed by: [name] at [time]" (or
    "Unclaimed — awaiting a supervisor"), the manual-resolve form for stuck permits, and
    an **Export PDF** button.
- **Create work order** (`AdminWorkOrderCreate.jsx`, `/admin/work-orders/new`) — ward →
  manhole (manholes load scoped to the selected ward, never a flat dropdown of hundreds)
  → contractor → sub-contractor (auto-filled from the contractor, editable) → scheduled
  time → estimated end time (optional). No supervisor field — see
  [Work order claim model](#work-order-claim-model).
- **QR codes** (`AdminQrCodes.jsx`, `/admin/qr-codes`) — manhole/QR-label management for
  potentially hundreds of manholes:
  - Grouped by ward with a numeric-aware sort within each group (`MH-2` before `MH-10`,
    not string order), when no filter is active.
  - A ward filter dropdown and a manhole-ID search box, either of which switches to a
    flat, sorted, filtered list instead of the grouped view.
  - Every list — grouped or flat — is **windowed**: only 30 rows render at a time, with
    a "Show N more" button, so a ward with hundreds of manholes never renders all of
    them into the DOM at once.
  - Per-manhole single-label download, and a bulk ZIP download that **respects the
    active ward filter** — "print just this ward's labels" is a first-class action, not
    all-or-nothing.
  - Per-manhole GPS calibration (lat/lng inputs, or "Use my current location") — manhole
    coordinates come from seed data and never change on their own, so this is how an
    admin points a manhole at its real physical location instead of a fictional
    seeded one.

### Supervisor (`/supervisor/*`, **mobile-only** — desktop browsers see a redirect
message, since the flow needs a real camera and GPS)
- **Today** (`SupervisorToday.jsx`, the index route) — jobs this supervisor has already
  claimed, plus unclaimed jobs available at their own contractor (see
  [Work order claim model](#work-order-claim-model)). An unclaimed pending job is
  visibly labeled ("Unclaimed — scanning to open it claims it for you") and its button
  reads "Claim & open permit" instead of just "Open permit," so the action's side effect
  is never a surprise.
- **Open/exit flow** (`SupervisorPermitFlow.jsx`, `/supervisor/open/:id` and
  `/supervisor/exit/:id`) — scan → GPS → photo → (worker phone, open only) → submit,
  with:
  - A persistent "Step X of Y" indicator so a supervisor mid-flow, one-handed and
    under time pressure, never has to guess how much is left.
  - The four primary actions (Scan / Take Photo / Open Permit / Log Exit) sized to a
    60px+ tap target — larger than the app's normal touch-target minimum, since this is
    used one-handed, often in poor light or with gloves.
  - A visible spinner (not just static "Submitting…" text) on the submit button while a
    request is in flight.
  - Technical/network error strings routed through a plain-language mapper
    (`utils/errorMessages.js`) before being shown, rather than a raw backend or fetch
    error.
  - A live countdown to the real, server-computed L1 escalation deadline (see
    [Per-work-order escalation timer](#per-work-order-escalation-timer)), rendered as a
    filled ring (`TimerRing`, same motif used for the admin ledger's status badges)
    with a big centered MM:SS and a plain-language caption — "until supervisor alert,"
    labeled "· job-specific timer" when the work order has its own `estimated_end_time`
    driving it — rather than a raw countdown number with no context.

### Contractor (`/contractor/*`, desktop)
`ContractorDashboard.jsx` — own profile, supervisor roster management (add / edit /
deactivate, with inline field-level validation on the add/edit form — a field-level
message on blur, not a rejected-submit banner with no context), and a read-only list of
the contractor's own work orders showing "Claimed by: [name]" or "Unclaimed — awaiting a
supervisor." Deliberately the calmest surface in the app — plain text status labels, no
ring motif, no urgency colors — since a contractor is checking a roster, not triaging
incidents.

### Public, no-login pages
- **Worker confirmation** (`/confirm/:token`, `WorkerConfirm.jsx`) — opened from the exit
  SMS on any device, on the app's light theme regardless of the rest of the app's
  default (a one-shot page on an unknown device reads better on a plain light
  background). The "I'm Safe" button is sized well past the app's normal button size
  (76px, larger font) so it's unmistakably the dominant thing on the page — this single
  tap is the entire reason the page exists. Distinct messages for already-confirmed,
  expired, and invalid links; GPS capture is attempted but never blocks confirmation.
- **QR scan landing** (`/scan/:qr_token`, `ScanResolve.jsx`) — reached when a phone's
  camera app opens the QR's link directly instead of going through the in-app scanner.
  Pure identity lookup: shows which manhole the code belongs to, explicitly does **not**
  open or close anything, and offers a sign-in link if the visitor isn't logged in.
- **Escalation acknowledgement** (`/escalation-ack/:level/:token`, `EscalationAck.jsx`) —
  a single-purpose page that POSTs to the ack endpoint on load and shows the result; see
  [Escalation acknowledgement](#escalation-acknowledgement) for what tapping it does and
  doesn't do.
- **Worker SOS** (`/sos/:token`, `WorkerSos.jsx`) — reached from the second link in the
  entry SMS. Same one-fact, one-big-button style as `WorkerConfirm.jsx`, but
  tap-to-act rather than fire-on-load: an accidental page open (a link preview, a
  browser prefetch) must not itself trigger an escalation, only a real tap does. Shows
  "Alert sent to your supervisor" on success, and re-tapping re-sends the alert
  (harmlessly — see [Worker SOS](#worker-sos)) rather than erroring.

---

## 11. Running the project

Three processes, each in its own terminal.

### Backend
```bash
cd backend
npm install
npx prisma migrate deploy
npx prisma db seed
npm run dev          # http://localhost:5000
```

### Frontend
```bash
cd frontend
npm install
npm run dev           # http://localhost:3000
```

### PPE service (optional — permit-opening works without it)
```bash
cd ppe-service
python -m venv venv
venv\Scripts\pip install -r requirements.txt
venv\Scripts\uvicorn main:app --port 8000
```

### Tests
```bash
cd backend
npm test              # jest + supertest, 13 suites / 46 tests — always mock SMS, regardless of .env

cd ppe-service
venv\Scripts\pip install -r requirements.txt   # adds pytest + httpx, test-only
venv\Scripts\python -m pytest tests/ -v        # 11 tests, real model + real /detect
```
No frontend test suite (out of scope for the backend-logic test pass this project has
gone through so far). Backend tests run against the real dev SQLite database and
create/clean up their own rows, so run them with the backend dev server stopped to
avoid the escalation job racing the fixtures.

`tests/jest.setup.js` (wired via `backend/jest.config.js`) forces `MOCK_SMS`/
`SMS_PROVIDER` to mock **before any test file's own `dotenv.config()` call runs** — dotenv
never overrides a variable already present in `process.env`, so this wins even against
a `.env` pointed at a live provider. `npm test` cannot send a real SMS or spend real
credits, regardless of how `.env` is currently configured.

Note that `Manhole` rows require a `qr_token` (unguessable, `NOT NULL`); test fixtures
generate one with `crypto.randomBytes(24).toString('hex')`, matching `prisma/seed.js`.
The suite silently broke once when the `qr_token` split landed and fixtures weren't
updated — if `manhole.create()` starts failing validation, that's why.

Backend suites (`backend/tests/`):
- `workOrder.test.js` — work order CRUD via the real HTTP layer (create, list, get,
  update, delete, duplicate-active-manhole rejection, and that a stray `supervisor_id`
  in the create payload is now rejected by validation).
- `permitLocationMissing.test.js` — GPS-missing flagging on permit open.
- `ppeDetectionService.test.js` — confidence-null-vs-zero contract, mocked `fetch`.
- `permitPpeIndependence.test.js` — entry/exit PPE scores never overwrite each other.
- `permitResolveAudit.test.js` — manual-resolve audit trail persists and reads back.
- `permitSafetyRules.test.js` — the four safety-rule guards: no self-number worker
  phone, no duplicate open permit per worker, exit photo optional, worker's own GPS
  recorded independently at confirmation.
- `permitStateMachine.test.js` — full lifecycle + both escalation branches (see the
  note in that file on why `timerJob.js`'s cron closure is exercised via its own DB
  writes rather than invoked directly, since it isn't exported as a separate unit).
- `perJobTimer.test.js` — `getEffectiveL1Deadline` unit tests (derived vs. global-default
  vs. nonsensical-estimate fallback) plus an end-to-end check that a real `openPermit` →
  `getPermitByWorkOrder` round trip exposes the correct deadline either way.
- `workOrderClaim.test.js` — the claim model: normal single-supervisor path, two
  *concurrent* claim attempts on the same work order (both at the
  `workOrderService.attemptClaim` level and through real concurrent `openPermit` HTTP-adjacent
  calls — exactly one wins each time), cross-contractor rejection, a same-contractor
  non-claimer locked out of every later action including exit, exiting an unclaimed
  work order not claiming it as a side effect, and a regression test that exercises
  `timerJob.js`'s exact escalation-SMS query shape end-to-end (this last one exists
  because a real bug slipped through here once — see the note in
  [Work order claim model](#work-order-claim-model)).
- `neverEntered.test.js` — `timerJob.detectNeverEntered` flags a past-scheduled,
  permit-less work order exactly once across two runs (idempotent), and leaves an
  unclaimed-but-recent job and an already-claimed one alone.
- `complianceScore.test.js` — the compliance score formula: clean/escalated/unconfirmed/
  never_entered bucket classification, including the priority rule that an escalated
  permit later manually closed still counts as escalated, not clean.
- `cityScope.test.js` — a manhole's `city_id` persists as Mumbai's id and is queryable
  via `?city_id`, including that a nonexistent city_id correctly excludes it.
- `workerSos.test.js` — tapping the SOS link immediately escalates and sends the L1
  supervisor SMS, bypassing the normal timer window entirely (asserted directly: the
  permit is only moments old, nowhere near the L1 threshold, when SOS still fires); and
  that a second tap re-flags (`worker_flagged_at` updates) without re-sending the
  supervisor SMS a second time.

PPE service suite (`ppe-service/tests/test_golden_images.py`) is new — nothing existed
there before. **Known limitation, documented in `ppe-service/tests/README.md`:** the 5
"positive" fixtures are crop/rotate/brightness/downscale variants of one verified real
photo, not 5 independently-sourced scenes, because a second confidently-PPE stock photo
wasn't reliably sourceable at the time. Each variant still exercises the real model
against genuinely different pixels, so it's a real (if correlated) regression signal —
drop additional real PPE photos into `fixtures/positive/` to strengthen it; the test
auto-discovers every file in that directory.

### For testing SMS links on a real phone
The confirmation link needs to be reachable from outside your machine:
```bash
ngrok http 3000
```
then set `FRONTEND_URL` and `CORS_ORIGIN` in `backend/.env` to the ngrok URL, and
restart the backend (`nodemon` watches `.js`/`.json` only, not `.env` — a changed env
var needs a manual restart, not just a save).

> **If `ngrok` on PATH errors with `stdin is not a tty`:** that's the npm `ngrok`
> wrapper package's shell script, not the real ngrok CLI, and it doesn't behave
> correctly outside an interactive terminal. The actual binary is bundled inside that
> same package — call it directly:
> ```bash
> "path/to/node_modules/ngrok/bin/ngrok.exe" http 3000 --url=your-reserved-domain.ngrok-free.dev
> ```
> (`--url` is the current flag; `--domain` still works but is deprecated.) A free
> reserved domain stays stable across tunnel restarts as long as you always pass it.

Since SMS defaults to mock (see [SMS integration](#8-sms-integration)), none of this is
needed for local development or for running the test suite — only for an actual
live-phone rehearsal.

---

## 12. Environment variables

All in `backend/.env`:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | SQLite file path |
| `NODE_ENV` | `development` locally (default in `.env`) — enables debug logging and PPE detection. `production` disables PPE detection entirely (see [Known limitations](#14-known-limitations--things-left-advisory-on-purpose)) and suppresses stack traces in error responses. |
| `JWT_SECRET` | Signs all session tokens — change before any real deployment |
| `JWT_EXPIRES_IN` | Session lifetime |
| `PORT` | Backend port |
| `CORS_ORIGIN` | Comma-separated list of allowed frontend origins |
| `FRONTEND_URL` | Base URL used to build QR scan links and SMS confirmation links |
| `SMS_PROVIDER` / `MOCK_SMS` | `fast2sms` for real SMS, or `mock` for local dev. **Set both** — `SMS_PROVIDER` takes precedence (see [SMS integration](#8-sms-integration)) |
| `FAST2SMS_API_KEY`, `FAST2SMS_ROUTE` | Fast2SMS credentials |
| `NODAL_PHONE` | Where Level 2 escalation SMS goes |
| `LOCATION_THRESHOLD_METERS` | Distance beyond which GPS is flagged as a mismatch |
| `DEMO_MODE` | Short timers for a live pitch vs. real operating durations |
| `CONFIRM_WINDOW_SECONDS` | Optional override of the worker confirmation window |
| `L1_BUFFER_MINUTES` | Optional override of the grace period added to a work order's own `estimated_end_time` when deriving its L1 deadline (default 15 min prod / scaled down in demo — see [Per-work-order escalation timer](#per-work-order-escalation-timer)) |
| `PPE_SERVICE_URL` | Where the local PPE detection service is running |
| `PPE_CONFIDENCE_THRESHOLD` | Optional override of the PPE detection threshold (default `0.15`) |

> `backend/.env` is gitignored and has never been committed — the live Fast2SMS key
> exists only in the local working copy, not in git history. Keep it that way.
>
> The Jest test suite ignores whatever `MOCK_SMS`/`SMS_PROVIDER` are set to here — see
> [Running the project → Tests](#11-running-the-project) for why `npm test` is always
> safe to run regardless of this file's current SMS configuration.

---

## 13. Seeded demo accounts

All passwords: `password123`. Seeded by `backend/prisma/seed.js`, re-runnable any time
with `npx prisma db seed` (upserts, safe to run repeatedly).

| Role | Login | Notes |
|---|---|---|
| Admin | `admin` | Username-based login |
| Contractor | `contractor_alpha` | Alpha Construction Ltd / Beta Services |
| Contractor | `contractor_omega` | Omega Infrastructure / Northline Contracting |
| Contractor | `contractor_metro` | Metro Safety Works / Urban Utilities Group |
| Contractor | `contractor_nova` | Nova Public Works / Civic Link Partners |
| Supervisor | `+919321814739` | John Doe, contractor_alpha — the one Fast2SMS-verified test number, so escalation SMS (which goes to the claiming supervisor's own phone) lands somewhere real if `MOCK_SMS=false` |
| Supervisor | `+919876543211` | Jane Smith, contractor_omega |
| Supervisor | `+919876543212` | Rahul Mehta, contractor_metro |
| Supervisor | `+919876543213` | Aditi Patil, contractor_alpha |
| Supervisor | `+919876543214` | Vikram Shah, contractor_omega |
| Supervisor | `+919876543215` | Nilesh Rao, contractor_nova |

Also seeded: 6 wards (Ward A–F), 17 manholes (fictional Mumbai-area coordinates — see
[Known limitations](#14-known-limitations--things-left-advisory-on-purpose)), and 4 work
orders spanning each status (`pending`/`in_progress`/`completed`, one each, plus a
second `pending`) — the `in_progress`/`completed` ones are seeded as already claimed by
their intended supervisor, consistent with the claim model's own invariant that only a
claimed work order can be in progress (see
[Work order claim model](#work-order-claim-model)); the `pending` ones are seeded
genuinely unclaimed, to demonstrate what "available to claim" looks like.

---

## 14. Known limitations / things left advisory on purpose

- **Manhole GPS coordinates are fictional by default** (seeded as approximate Mumbai
  coordinates). Any real-world scan will show a large distance until an admin
  calibrates each manhole's real coordinates from the QR Codes page.
- **GPS mismatch and PPE-not-verified never block a permit.** This is intentional (see
  [Security model](#6-security-model)) — both are recorded and surfaced to admins, not
  enforced.
- **The PPE service is optional at runtime.** If it isn't running, permits still open
  normally; `ppe_verified` is `false` and the failure is recorded in the detection JSON,
  surfaced in the admin UI as "PPE check failed" (distinct from "not verified") and
  warned about in the backend's startup log.
- **PPE detection is disabled in production deployments.** During development it runs
  locally via YOLO-World and is advisory-only. Gated on `NODE_ENV` (`ppeDetectionService.detectPpe`
  short-circuits when `NODE_ENV=production`, storing `model: "skipped-in-production"` in
  the detection JSON instead of ever calling out to a `ppe-service` process that doesn't
  exist in a production deployment); the backend's own startup log also skips probing the
  PPE service's `/health` endpoint in that case, logging "PPE detection disabled for
  production" instead of the usual reachability check.
- **PPE detection is tuned for recall, not precision.** At the current 0.15 threshold,
  non-PPE gear that vaguely resembles the prompt classes can register a weak detection
  and flip a permit to "PPE verified." The per-class confidences are shown on the permit
  detail view precisely so an admin can judge a low-confidence result rather than trust
  the boolean alone. This is a deliberate trade — see
  [PPE detection](#7-ppe-detection-local-yolo-world-service).
- **The exit PPE check shares the entry check's tuning.** Both run the same prompts and
  threshold, so the recall/precision trade above applies equally to exit results — and
  an exit photo framed on a worker climbing out may crop the very PPE it's looking for.
- **`PermitEntry.location_missing`** is a deprecated flag, superseded by the split
  `entry_location_missing`/`exit_location_missing`/`entry_location_mismatch`/
  `exit_location_mismatch` fields already in the schema — but those split columns are
  never actually written by the service layer today; `location_missing` is still the
  only one populated, at both entry *and* exit. That means exit silently overwrites
  whatever entry recorded: a permit with GPS missing at entry but present at exit will
  read back as `location_missing: false`, losing the entry-time signal. Frontend
  (`AdminLedger.jsx`, `PermitDetail.jsx`) reads only the old combined field, so UI and
  backend agree with each other — they're just both looking at a field that can't
  represent "missing at one step, present at the other." Left as-is pending a follow-up
  pass to finish that migration.
- **Unconfirmed permits do not escalate further** than the supervisor's own exit scan —
  by design, not a bug (see [Escalation state machine](#5-escalation-state-machine)).
- **Escalation acknowledgement has no login and no expiry.** Same tradeoff as the
  worker confirmation link — it's designed to be tappable straight from an SMS on any
  device, with no session required. Unlike the worker link, the ack token currently has
  no expiry window and isn't cleared/rotated, so a very old, leaked ack link would still
  work. Low-severity in practice (acknowledging changes nothing about permit status or
  payment — see [Escalation acknowledgement](#escalation-acknowledgement)), but worth
  knowing if this pattern gets reused for something with more consequence.
- **`l1_acked_by`/`l2_acked_by` record which link was tapped, not who tapped it.** The
  value is a fixed role label ("Supervisor" / "Nodal officer") assigned by which token
  was used, not an authenticated identity — anyone with the link can acknowledge as that
  role. This is the same tradeoff as the worker confirmation link (no login by design,
  tappable straight from an SMS), but it does mean the acknowledgement answers "was this
  link opened," not "did the actual supervisor/nodal officer see it." It's a visibility
  signal for admins, not an authorization or identity boundary — nothing safety-critical
  depends on it.
- **PDF export has no page-count guard.** A permit with an unusually long SMS history
  will simply flow onto more pages via pdfkit's automatic pagination — untested at
  scale, but not expected to be a real problem given how few SMS types exist per
  permit.
- **The frontend has no automated test coverage.** All 46 backend Jest tests + 11 PPE
  golden-image tests exercise backend logic and the real model; every frontend page and
  flow (including the claim-model UI, the PDF export button, and the escalation-ack
  page) is verified manually only. Every feature pass on this project so far has been
  explicitly scoped to backend logic for its automated tests.
- **The PPE golden-image suite's 11 passing tests prove less than the count implies.**
  5 of those are crop/rotate/brightness/downscale variants of one real verified photo,
  not five independently-sourced scenes (documented in `ppe-service/tests/README.md`).
  So the suite is real evidence of robustness to those specific image transforms on that
  one sample — it is not evidence the model generalizes across different people,
  lighting, or gear. "11 tests passing" should not be read as "validated to generalize."
- **The per-work-order timer only tunes L1.** L2 (nodal) escalation is still a fixed
  offset after L1 actually fires, regardless of how the work order's own
  `estimated_end_time` compares — see
  [Per-work-order escalation timer](#per-work-order-escalation-timer). This was a
  deliberate scope boundary, not an oversight: L2 exists to guarantee a hard ceiling on
  how long an unresolved L1 alert can go unescalated, and making that ceiling itself
  job-specific would blur that guarantee.
- **No re-claiming or transfer of a claimed work order.** If the supervisor who claimed
  a job becomes genuinely unavailable mid-job (sick, pulled onto something else), there
  is currently no way for a different supervisor — or an admin — to take over that
  work order's permit. This was an explicit scope boundary for the claim model (see
  [Work order claim model](#work-order-claim-model)), not an oversight: an admin-override
  transfer path is a reasonable follow-up, but it needs its own audit trail (who
  transferred it, from whom, why) rather than being bolted on as a side effect of
  something else.
- **`WorkOrder.supervisor_id` is legacy and unused, but not dropped from the schema.**
  Nullable, kept only so work orders created before the claim model don't lose their
  historical value; nothing reads or writes it anymore (`claimed_by_supervisor_id`/
  `claimed_at` are the real thing). A future cleanup pass could drop the column and its
  relation entirely once no queries reference it for backward-compat display.
- **Fast2SMS is a live, metered API once `MOCK_SMS=false`.** The Jest suite forces mock
  mode for itself regardless of `.env` (`tests/jest.setup.js`, wired via
  `jest.config.js`), so `npm test` can never hit the live provider — but the live app
  itself still will if `.env` is switched to a real provider for a demo. Set
  `MOCK_SMS=true` back in `.env` after — this is the same guidance already given for local
  development in [§8 SMS integration](#8-sms-integration).
