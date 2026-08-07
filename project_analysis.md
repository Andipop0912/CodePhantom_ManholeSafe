# ManholeSafe Project Analysis & Summary

ManholeSafe is an automated, evidence-based **Permit-to-Work (PTW)** system designed to enforce safety protocols and prevent accidents during confined-space manhole entry. 

This document provides a highly structured, crystal-clear breakdown of the entire codebase and its logic to make explaining it to other AI models (e.g., ChatGPT) or developers effortless.

---

## 1. Core Architecture

The system consists of three independent local processes running side-by-side:

```
┌─────────────────────────┐               ┌─────────────────────────┐               ┌─────────────────────────┐
│     Vite React App      │   REST APIs   │  Express Backend API    │   Inference API │   Local PPE Service     │
│   (Frontend - Port 3000)│ ◄───────────► │ (Port 5000 / SQLite DB) │ ◄───────────► │  (FastAPI - Port 8000)  │
└─────────────────────────┘               └────────────┬────────────┘               └─────────────────────────┘
                                                       │
                                                       │ Polls DB every 10s
                                                       ▼
                                          ┌─────────────────────────┐
                                          │   Timer Job Scheduler   │
                                          │  (node-cron background) │
                                          └────────────┬────────────┘
                                                       │ SMS Gateway (Mock/Fast2SMS)
                                                       ▼
                                          ┌─────────────────────────┐
                                          │  Worker / Supervisor /  │
                                          │   Nodal Mobile Alerts   │
                                          └─────────────────────────┘
```

1. **Frontend (Vite + React)**: Serves three authenticated roles (**Admin**, **Supervisor**, **Contractor**) and one public unauthenticated interface (**Worker Confirmation Page**). It does not use heavy state libraries or Tailwind CSS, depending instead on vanilla CSS custom tokens.
2. **Backend (Express.js + Prisma ORM + SQLite)**: The single source of truth. Handles business logic, role-based authorization, rate limiting, and database updates.
3. **PPE Detection Service (FastAPI + YOLO-World)**: A local Python service running zero-shot object detection on uploaded entry/exit photos. It has zero cloud/internet dependencies at runtime.
4. **Background Jobs (node-cron)**: Polls the SQLite database every 10 seconds to process overdue work orders, alert expiration windows, and trigger SMS escalations.

---

## 2. Database Models & Schema ([schema.prisma](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/backend/prisma/schema.prisma))

The SQLite database schema is defined as follows:

*   **`Contractor`**: Company responsible for work orders. Has a name, optional subcontractor name, associated supervisors, and work orders.
*   **`Supervisor`**: Field manager employed by a contractor. Authenticates via unique phone number and password. Responsible for scanning QR codes and opening/exiting permits.
*   **`Manhole`**: Physical location. Has a public `qr_code_id`, an unguessable server-generated `qr_token` (encoded in the printed QR code), coordinates (`lat`, `lng`), and ward name.
*   **`Admin`**: Municipal manager. Can create work orders, generate QR labels, view live tables, and manually resolve stuck permits.
*   **`WorkOrder`**: A task scheduled at a specific manhole for a contractor.
    *   `status`: `'pending'`, `'in_progress'`, or `'completed'`.
    *   `claimed_by_supervisor_id` & `claimed_at`: Stores who claimed the work order (claim-based assignment).
    *   `never_entered`: Flagged by the background timer if scheduled time passes without any supervisor opening a permit.
*   **`PermitEntry`**: The safety lifecycle log of an active manhole entry. Stores:
    *   Worker phone & emergency contact phone.
    *   Entry & exit photo paths, timestamps, and supervisor coordinates.
    *   Worker confirmation details: confirmation token, expires at, worker confirmed time, and worker-device coordinates.
    *   GPS mismatch flags: `entry_location_mismatch`, `exit_location_mismatch`, `worker_confirm_location_mismatch` (computed if distance from manhole > 40m).
    *   PPE verification flags: `ppe_verified` (entry), `exit_ppe_verified`, predictions JSON string, and confidence scores.
    *   Escalation tokens & acknowledgments: separate L1 (Supervisor) and L2 (Nodal Officer) acknowledgement tokens, usage flags, and timestamps.
*   **`SmsLog`**: Logs every SMS sent (type, timestamp, delivery status) to prevent duplicate notifications during background polls.

---

## 3. The Core Safety State Machine

An entry permit progresses through the following status cycle:

```
  [Admin Creates WO]
          │
          ▼
   Status: PENDING (Unclaimed)
          │
          │  Supervisor scans QR code and captures GPS/Photo
          ▼
  Status: IN_PROGRESS (Permit Opened) ───► L1 / L2 Escalations (if worker stays too long)
          │
          │  Supervisor scans QR again, records exit (Photo optional)
          ▼
 Status: PENDING_CONFIRMATION ───► Status: UNCONFIRMED (if worker doesn't tap link in time)
          │
          │  Worker taps SMS link & submits device GPS
          ▼
    Status: CLOSED (Completed & Paid)
```

### Step 1: Claiming & Opening a Permit
1. Admin creates a `WorkOrder` containing `manhole_id`, `contractor_id`, `scheduled_time`, and optional `estimated_end_time`. It is initially **unclaimed** (no supervisor is pre-selected).
2. Any supervisor belonging to the assigned contractor can scan the manhole QR code to open the permit.
3. **Claim Concurrency Lock**: The first supervisor to submit triggers a race-safe database update:
   ```javascript
   prisma.workOrder.updateMany({
     where: { id: workOrderId, claimed_by_supervisor_id: null },
     data: { claimed_by_supervisor_id: supervisorId, claimed_at: new Date() }
   });
   ```
   If the update count is `0`, another supervisor has already claimed it, and the request is rejected.
4. **Safety Rule Safeguards**:
   *   **Self-Entry Block**: The worker's phone number cannot match the claiming supervisor's phone number. This prevents a supervisor from verifying their own safety.
   *   **Active Permit Limit**: A worker cannot be signed into an active permit if they already have an open permit elsewhere.

### Step 2: PPE & Location Verification at Entry
1. The supervisor uploads a live worker photo, which is forwarded to the local PPE service.
2. The supervisor's current device coordinates are captured.
3. If coordinates are valid, the backend calculates the geodesic distance from the manhole using the **Haversine formula**. If the distance is > 40 meters, `entry_location_mismatch` is set to `true`.
4. If coordinates are completely missing (permission denied), `entry_location_missing` is set to `true`. Both mismatch and missing coordinates are advisory; they do not block entry but alert the admin.
5. The backend sets the work order status to `'in_progress'`, creates a `PermitEntry` with status `'in_progress'`, and sends an entry SMS in Hindi to the worker.

### Step 3: Exit Log & Confirmation Request
1. When work is finished, the supervisor scans the QR code again.
2. An optional exit photo is uploaded, and the supervisor's coordinates are recorded.
3. The permit status updates to `'pending_confirmation'`.
4. A cryptographically random `worker_confirm_token` is generated, and a confirmation link (`/confirm/<token>`) is texted in Hindi to the worker.
5. The worker has a limited window (e.g. 30 minutes in production, 3 minutes in demo mode) to tap the link.

### Step 4: Worker Confirmation & Closing
1. The worker clicks the SMS link and loads the unauthenticated confirmation page (which shows the manhole ID, entry time, and contractor name for verification).
2. The worker taps "Yes, confirm safe exit". The browser attempts to fetch the worker's device coordinates.
3. The backend updates the permit entry status to `'closed'`, sets the work order status to `'completed'`, marks the payment status as `'paid'`, and invalidates the token.
4. If the worker fails to confirm within the window, the background timer job changes the permit status to `'unconfirmed'`.

---

## 4. Background Jobs & Escalation Logic ([timerJob.js](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/backend/src/jobs/timerJob.js))

Running every 10 seconds, the background thread performs the following tasks:

### 1. Detect "Never Entered" Work Orders
If a work order's scheduled time passes the L1 duration threshold without any permit being opened, it is flagged as `never_entered: true` and excluded from future safety polls. This registers as a contractor compliance violation.

### 2. Handle Entry-Timeout Escalations
For permits stuck in the `'in_progress'` status (worker inside the manhole):
*   **L1 Escalation**: Triggers when elapsed time exceeds the deadline. 
    *   *Deadline formula*: If `estimated_end_time` is set on the work order, `deadline = estimated_end_time + buffer` (15 mins in prod / 20 secs in demo). Otherwise, falls back to a global timer (45 mins in prod / 2 mins in demo).
    *   *Action*: Generates a unique `l1_ack_token` and texts the supervisor: *"ALERT: Manhole X has exceeded the time limit. Tap link to acknowledge: ..."*
*   **L2 Escalation**: Triggers if L1 was sent and a further period (10 mins in prod / 1 min in demo) passes without the permit being closed or resolved.
    *   *Action 1 (Nodal Officer)*: Generates `l2_ack_token` and texts the municipal Nodal Officer: *"CRITICAL ESCALATION: Manhole X is severely overdue..."*
    *   *Action 2 (Family Alert)*: Texts the worker's emergency contact in plain English: *"URGENT — [worker_phone] is overdue. Location: Manhole X (maps_link). Supervisor: [name] ([phone]). safety gear detected: [yes/no]..."*
    *   *Status Update*: The permit status changes to `'escalated'`.

### 3. Acknowledgment Links
The L1 and L2 alerts contain links that allow the recipient to acknowledge the warning without logging in. Tapping the link sets `lX_ack_used: true`, `lX_acked_by`, and `lX_acked_at` but **does not** change the permit status (an acknowledged emergency is still an emergency).

### 4. Admin Manual Resolution
If a permit becomes stuck in `'unconfirmed'` (worker safe but SMS link expired/unclicked) or `'escalated'` (emergency state), an admin can manually override it from the dashboard. The admin must type a resolution note. The backend records the admin's ID (from their JWT) and timestamp, updates the permit to `'closed'`, and marks the work order `'completed'`.

---

## 5. Specialized Service Implementations

### Local AI PPE Inference Service ([main.py](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/ppe-service/main.py))
*   Written in **FastAPI** + **Utralytics YOLO-World**.
*   Loads the `yolov8s-worldv2.pt` model weights (cached locally in `~/.cache` after first download).
*   Configured to detect seven plain classes: `"hard hat"`, `"helmet"`, `"vest"`, `"reflective vest"`, `"orange vest"`, `"gloves"`, `"boots"`.
*   Uses a low confidence threshold of `0.15` to prioritize high recall (safety-first detection) over precision.
*   Returns `ppe_verified: true` if predictions are found, along with confidence percentages.
*   *Fail-Safe Integration*: If this service is down or slow, the Node backend catches the timeout error, records `ppe_verified: false` and `ppe_max_confidence: null` in the database, and proceeds. Safety checks never block a permit from opening or closing.

### Geodesic Distance Check ([gps.js](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/backend/src/utils/gps.js))
Uses the **Haversine formula** to compute distance (in meters) between the target manhole coordinates and the supervisor's/worker's device-captured coordinates. If the calculated distance exceeds `LOCATION_THRESHOLD_METERS` (default: 40m), it sets a flag indicating a GPS mismatch.

### Phone Number Normalization ([phone.js](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/backend/src/utils/phone.js))
To safeguard against different phone string inputs (e.g. `+919876543210`, `09876543210`, `9876543210`), it strips non-digits and slices the last **10 digits** (stable Indian subscriber format) for all logical matches.

### SMS Provider Routing ([Fast2SmsProvider.js](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/backend/src/services/sms/providers/Fast2SmsProvider.js))
*   Supports an offline `MockProvider` (default in dev, which logs to console) and a live `Fast2SmsProvider`.
*   Indian country code prefix `+91` is stripped to match Fast2SMS Bulk API requirements.
*   **Encoding Detector**: Scans SMS content. If any character falls outside the ASCII GSM-7 range (i.e. Hindi text), it dynamically switches the Fast2SMS API parameter `language` from `'english'` to `'unicode'` to prevent characters from scrambling.

### PDFKit Exporters ([pdfExportService.js](file:///c:/Users/ADNAN/OneDrive/Desktop/CodePhantom_ManholeSafe/backend/src/services/pdfExportService.js))
*   Streams printable PDF records directly to the HTTP response using **PDFKit**.
*   **Permit Audit Trail**: Generates a page including manhole and contractor details, supervisor/worker phone numbers, entry/exit timestamps, Haversine distance computations, SMS logs, and inline worker photos (using `doc.image(path)` with automatic y-coordinate scaling to prevent text overlap).
*   **Contractor Certificate**: Renders a compliance sheet showing the contractor's overall score, clean runs, escalations, and unentered counts.
*   **Contractor Score Formula**:
    $$\text{Compliance Score} = \left( \frac{\text{Clean Runs}}{\text{Clean} + \text{Escalated} + \text{Unconfirmed} + \text{Never Entered}} \right) \times 100$$
    *   *Note*: A permit counts as "escalated" if an alert SMS was *ever* generated for it, even if the admin subsequently resolved it. In-progress permits are excluded.

---

## 6. Directory Structure & Key Files

```
CodePhantom_ManholeSafe/
├── backend/
│   ├── prisma/
│   │   ├── schema.prisma          # Database models (SQLite config)
│   │   └── seed.js                 # Seeds 4 contractors, 6 supervisors, 17 manholes, 4 WOs
│   ├── src/
│   │   ├── app.js                  # Express middleware, secure headers, upload route restrictions
│   │   ├── server.js               # Starts server, checks local FastAPI status, boots Cron scheduler
│   │   ├── config/
│   │   │   ├── db.js               # Prisma database client instance
│   │   │   ├── logger.js           # Winston logger
│   │   │   └── timers.js           # Demo vs. production timer thresholds
│   │   ├── controllers/
│   │   │   ├── authController.js   # Admin, supervisor, contractor login controller
│   │   │   ├── permitController.js # Handles open/exit/resolve permit actions & PDF streaming
│   │   │   └── workOrderController.js # CRUD for work orders (supports supervisor claim limits)
│   │   ├── jobs/
│   │   │   └── timerJob.js         # cron thread: L1/L2 escalations, family alerts, and WOs
│   │   ├── services/
│   │   │   ├── permitService.js    # Permit authorization, claims, self-entry rules, photo checks
│   │   │   ├── ppeDetectionService.js # Connects to FastAPI endpoint for YOLO checks
│   │   │   ├── pdfExportService.js # Renders PDF Kit files for permit audit logs
│   │   │   ├── complianceScoreService.js # Scores contractor compliance records
│   │   │   ├── smsService.js       # SMS templates for workers, supervisors, nodal, and family
│   │   │   └── sms/                # Factory pattern SMS providers (Fast2SMS & Mock)
│   │   └── utils/
│   │       ├── gps.js              # Haversine distance calculator
│   │       ├── phone.js            # Indian 10-digit subscriber number normalizer
│   │       └── upload.js           # Multer file storage config for worker photos
│   └── tests/                      # Jest API test suite (state machine, rules, concurrency tests)
├── ppe-service/
│   ├── main.py                     # FastAPI YOLO-World server (Port 8000)
│   └── requirements.txt            # ultralytics, fastapi, pillow dependencies
└── frontend/
    ├── src/
    │   ├── App.jsx                 # Page routes and role-based redirect guards
    │   ├── api.js                  # Frontend API requests wrapper
    │   ├── components/
    │   │   ├── CameraCapture.jsx   # In-browser HTML5 worker photo capture
    │   │   ├── QrScanStep.jsx      # In-browser QR reader component
    │   │   └── charts/             #Hand-rolled SVG dashboard charts
    │   └── pages/
    │       ├── AdminLedger.jsx     # Admin live permit audit ledger & detail side panel
    │       ├── AdminQrCodes.jsx    # QR generation list with Ward filters
    │       ├── ContractorDashboard.jsx # Contractor analytics, compliance score, supervisor manager
    │       ├── SupervisorToday.jsx # List of supervisor's unclaimed & claimed work orders
    │       ├── SupervisorPermitFlow.jsx # Supervisor step-by-step QR, GPS, Photo capture flows
    │       ├── WorkerConfirm.jsx   # Worker SMS confirmation link page
    │       └── EscalationAck.jsx   # Public page for supervisor/nodal acknowledgement
    └── package.json
```
