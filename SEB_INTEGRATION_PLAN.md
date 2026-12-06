# Safe Exam Browser (SEB) Integration Plan (`SEB_INTEGRATION_PLAN.md`)

**Project:** Online Answer Sheet Valuation and Evaluation Management System  
**Phase:** Phase 1 — Project Inspection, Research & Implementation Plan (No Code Modified)  
**Git Status at Inspection:** Branch `main` synchronized with `origin/main` at commit `665d747` (`0` commits ahead/behind). Local working tree has uncommitted changes in `seed.js` (preserved untouched).

---

## 1. Existing Project Overview

### Technology Stack
- **Frontend:** React `18.3.1`, Vite `5.4.10`, `react-router-dom` `6.21.1`, `axios` `1.7.2`, plain CSS with theme variables (`ThemeContext`). In development, Vite runs on port `5173` and proxies `/api` and `/uploads` to `http://127.0.0.1:3000`.
- **Backend:** Node.js (CommonJS), Express `4.21.0`, `jsonwebtoken` `9.0.1`, `bcryptjs` `2.4.3`, `multer` `1.4.1`, `xlsx` `0.18.1`, `dotenv` `16.4.1`. Runs on port `3000` (`server.js`, `src/app.js`).
- **Database:** MongoDB via Mongoose `8.11.0` (`src/config/database.js`).

### Relevant Existing Modules
- **Authentication & Security:**
  - `src/services/AuthService.js`, `src/security/jwt.js` (signs/verifies 8h JWT with `userId` and `role`).
  - `src/middleware/facultyAuthMiddleware.js` (guards `/api/faculty/*` routes, ensures `FACULTY` role).
  - `src/middleware/authMiddleware.js` (guards `/api/admin/*` routes, ensures `ADMIN` role).
  - `frontend/src/main.jsx` (global Axios `401` interceptor redirecting to role login; `403` errors are handled per-component).
- **Models & Repositories:**
  - `User` (`src/models/entities/userModel.js`), `Faculty` (`facultyModel.js`), `Exam` (`examModel.js`), `AnswerSheet` (`answerSheetModel.js`), `QuestionEvaluation` (`questionEvaluationModel.js`), `AuditLog` (`auditLogModel.js`), `Doubt` (`doubtModel.js`).
- **Faculty Portal & Paper Checking:**
  - Backend: `src/controllers/facultyController.js`, `src/services/FacultyService.js`, `src/services/FacultyEvaluationService.js`.
  - Frontend: `frontend/src/components/FacultyLayout.jsx`, `frontend/src/pages/FacultyLoginPage.jsx`, `frontend/src/pages/FacultyDashboardPage.jsx`, `frontend/src/pages/FacultyAssignmentsPage.jsx`, `frontend/src/pages/FacultyEvaluationPage.jsx`.
- **Admin Portal & Reporting:**
  - Backend: `src/controllers/adminController.js`, `src/facades/AdminFacade.js`, `src/services/DashboardService.js`, `src/services/ReportService.js`.
  - Frontend: `frontend/src/components/Layout.jsx`, `frontend/src/pages/DashboardPage.jsx`, `frontend/src/pages/ReportsPage.jsx`, `frontend/src/pages/AuditLogsPage.jsx`.

### Current Faculty Paper-Checking Workflow
1. Faculty logs in via `FacultyLoginPage.jsx` (`POST /api/faculty/login`), receiving a JWT stored in `localStorage.facultyToken`.
2. Faculty views summary on `FacultyDashboardPage.jsx` (`GET /api/faculty/dashboard`) or cohort/sheet list on `FacultyAssignmentsPage.jsx` (`GET /api/faculty/assignments`).
3. Clicking **Open Sheet** / **Evaluate** navigates to `/faculty/evaluate/:sheetId` (`FacultyEvaluationPage.jsx`), which calls `GET /api/faculty/evaluations?sheetId=...` and renders side-by-side PDF `<iframe>` viewers (Question Paper and Student Answer Sheet resolved to `http://localhost:3000/uploads/...` in dev or `/uploads/...` in prod) alongside the Question Evaluation scoring panel.
4. Faculty enters integer question marks/notes and clicks **Save Draft** (`PUT /api/faculty/evaluations/sheet/:sheetId/draft`) or **Complete Evaluation** (`PUT /api/faculty/evaluations/sheet/:sheetId/submit`), then navigates back to `/faculty/assignments`.
5. Co-evaluators hand over completed exams (`POST /api/faculty/exams/:examId/handover`); Course In-Charge publishes results (`POST /api/faculty/exams/:examId/publish`) and submits final locked marks to Admin (`POST /api/faculty/exams/:examId/final-submit`).

---

## 2. Proposed SEB Architecture

Because the frontend is a React SPA communicating over XHR (`axios`) with an Express REST API (proxied via Vite in development), relying solely on a spoofable `User-Agent` substring is insecure. Modern SEB (3.x on Windows/macOS/iOS) supports **two complementary cryptographic verification channels**:
1. **HTTP Request Headers:** `X-SafeExamBrowser-ConfigKeyHash` and `X-SafeExamBrowser-RequestHash` computed as `SHA256(absoluteRequestedUrl + hexKey)`.
2. **SEB JavaScript API (`window.SafeExamBrowser.security`):** Injects `.configKey`, `.browserExamKey`, and `.updateKeys(callback)` directly into the page context, hashed against the exact browser page URL (`window.location.href`).

### Architecture & Request Flow

```text
+-------------------------------------------------------------------------+
| 1. Normal Browser (Chrome/Edge)                                         |
|    Faculty visits /faculty/assignments -> clicks "Check Paper in SEB"   |
|    - Downloads generated .seb config OR triggers seb:// / sebs:// link  |
|    - Direct access to /faculty/evaluate/:sheetId is BLOCKED (SEB Gate)  |
+-----------------------------------+-------------------------------------+
                                    | Launches Windows SEB (Isolated Desktop)
                                    v
+-------------------------------------------------------------------------+
| 2. Safe Exam Browser (SEB Windows Client)                               |
|    - Loads signed/configured .seb XML plist (startURL -> /faculty/...)  |
|    - Enforces createNewDesktop, URLFilterRules, prohibitedProcesses,    |
|      disabled Alt+Tab/task switching, hashedQuitPassword                |
|    - Injects window.SafeExamBrowser.security & X-SafeExamBrowser-* hdrs |
+-----------------------------------+-------------------------------------+
                                    |
        +---------------------------+---------------------------+
        v                                                       v
+-----------------------------------+   +---------------------------------+
| 3. SEB Verification & 2nd Gate    |   | 4. Authoritative Session Engine |
| POST /api/faculty/seb/verify      |   | POST .../seb/session/start      |
| - Checks Config Key Hash (CK) or  |   | POST .../seb/session/:id/       |
|   Browser Exam Key Hash (BEK)     |   |   heartbeat (every 20s)         |
| - Verifies Secondary Eval Password|   | POST .../seb/session/:id/event  |
| - Issues signed sebSessionToken   |   |   (focus-loss, blur, offline)   |
+-----------------+-----------------+   | POST .../seb/session/:id/end    |
                  |                     +----------------+----------------+
                  v                                      |
+-----------------------------------+                    |
| Protected Paper-Checking APIs     |                    |
| facultyAuthMiddleware             |                    |
|  -> sebMiddleware (verifies SEB   |                    |
|     proof + sebSessionToken)      |                    v
|  -> /api/faculty/evaluations*     |   +---------------------------------+
+-----------------------------------+   | MongoDB: EvaluationSession      |
                                        | + AuditLog                      |
                                        +----------------+----------------+
                                                         |
                                                         v
                                        +---------------------------------+
                                        | 5. Admin SEB Monitoring Page    |
                                        | GET /api/admin/seb/sessions     |
                                        | GET /api/admin/seb/summary      |
                                        +---------------------------------+
```

### Multi-Tasking Prevention vs. Detection Boundaries
- **Prevented by SEB (Windows Desktop Isolation & Kiosk Mode):** Switching windows (`Alt+Tab`, `Win` key, Taskbar switching via `createNewDesktop: true` and `allowSwitchToApplications: false`), opening unauthorized tabs/websites (blocked by `URLFilterEnable: true` + whitelist rules denying YouTube/streaming/social sites), running prohibited media/chat/browser apps (Spotify, VLC, Chrome, Edge, Discord, Teams, OBS via `prohibitedProcesses`), unauthorized browser exit (`hashedQuitPassword`), and tampering with SEB settings (`hashedAdminPassword`, `allowPreferencesWindow: false`).
- **Detected via Telemetry (Backend + Frontend):** Focus loss (`window.blur`, `document.visibilitychange`), network/browser disconnections (`offline`/`online` and backend heartbeat gap > `45s`), abrupt session termination before sheet submission (`INTERRUPTED` status).
- **Outside Software Control (OS/Hardware):** Physical secondary devices (phones, tablets, external speakers) and hard hardware power/reset cannot be blocked by SEB or web code.

---

## 3. Files to be Created

1. **`src/models/entities/evaluationSessionModel.js`**  
   - *Purpose:* Mongoose schema for paper-wise faculty SEB evaluation sessions (`EvaluationSession`).  
   - *Functionality:* Stores `facultyId`, `sheetId`, `examId`, `status`, `startedAt`, `lastHeartbeatAt`, `endedAt`, `submissionTime`, `totalActiveSeconds`, `totalDurationSeconds`, `sebVerified`, `verificationMethod`, `sebVersion`, `interruptionEvents[]`, `focusLossEvents[]`, and aggregated counts.
2. **`src/repositories/EvaluationSessionRepository.js`**  
   - *Purpose:* Data-access layer extending `BaseRepository`.  
   - *Functionality:* Queries active sessions by faculty/sheet, orphaned/stale active sessions, and populated session records for admin reporting.
3. **`src/utils/sebConfigBuilder.js`**  
   - *Purpose:* Pure Node.js (`crypto`) utility for SEB `.seb` generation and cryptographic verification.  
   - *Functionality:* Generates SEB XML Property List (`plist`) configuration with URL filtering, kiosk flags, prohibited processes, and uppercase SHA-256 `hashedQuitPassword`/`hashedAdminPassword`; computes canonical SEB-JSON representation (sorted keys, stripped defaults/originator keys, no whitespace) and Base16 SHA-256 **Config Key (CK)**; verifies `SHA256(url + keyHex)` for both HTTP headers and JS API hashes.
4. **`src/services/SebService.js`**  
   - *Purpose:* Business logic for SEB verification, secondary password validation, session tracking, and admin reporting.  
   - *Functionality:* Verifies SEB client keys (`CK`/`BEK`), validates secondary evaluation access password (`SEB_SECONDARY_PASSWORD_TEMP` / hash), issues short-lived `sebSessionToken` JWTs, handles server-authoritative `startSession`, `recordHeartbeat` (detecting disconnect/reconnect gaps), `recordEvent` (`WINDOW_BLUR`, `TAB_HIDDEN`, `DISCONNECTED`, `RECONNECTED`), `endSession`, and builds faculty-wise & paper-wise monitoring summaries.
5. **`src/middleware/sebMiddleware.js`**  
   - *Purpose:* Express route guard for protected paper-checking APIs.  
   - *Functionality:* When `SEB_ENFORCE=true`, requires BOTH a valid `X-SEB-Session-Token` (issued after SEB cryptographic check + secondary password verification for the logged-in faculty user) AND matching SEB client context; rejects ordinary browsers with HTTP `403` (`code: 'SEB_REQUIRED'` or `'SEB_PASSWORD_REQUIRED'`).
6. **`src/controllers/sebController.js`**  
   - *Purpose:* REST endpoints for SEB config delivery, verification, session telemetry, and admin monitoring.  
   - *Functionality:* Serves `.seb` file download (`GET /api/seb/config.seb`), SEB client capabilities/status check (`GET /api/seb/status`), verification + secondary password unlock (`POST /api/seb/verify`), session lifecycle (`POST /api/seb/session/start`, `/:sessionId/heartbeat`, `/:sessionId/event`, `/:sessionId/end`), and admin analytics (`GET /api/seb/admin/sessions`, `GET /api/seb/admin/summary`).
7. **`frontend/src/components/SebGuardModal.jsx`**  
   - *Purpose:* Frontend SEB detection & secondary authentication gate UI.  
   - *Functionality:* Reads `window.SafeExamBrowser` (calling `security.updateKeys` when present), detects ordinary browsers vs. SEB, shows one-click **Download `.seb` Config** / **Launch SEB (`seb://`)** + installation guide for non-SEB browsers, and renders the **Secondary Evaluation Password** prompt inside SEB before unlocking paper access.
8. **`frontend/src/pages/SebMonitoringPage.jsx`**  
   - *Purpose:* Admin monitoring dashboard for SEB paper-checking analytics.  
   - *Functionality:* Displays faculty-wise total checking time, papers checked, paper-wise duration table, session start/end/submission times, completed vs. incomplete/interrupted session filters, and expandable timelines of focus-loss and interruption events.
9. **`test/sebService.test.js`**  
   - *Purpose:* Automated unit tests (`node --test`) for SEB cryptography and session tracking.  
   - *Functionality:* Validates canonical SEB-JSON Config Key hashing, URL + key SHA-256 verification, secondary password validation, server-side duration computation, and heartbeat gap/interruption detection.

---

## 4. Files to be Modified

1. **`src/app.js`**  
   - *Current Responsibility:* Configures Express middleware, static `/uploads`, and mounts `/api/notifications`, `/api/admin`, `/api/faculty`, `/api/student`.  
   - *Proposed Change:* Mount `/api/seb` router (`sebController`) and set `app.set('trust proxy', true)` so reverse-proxied protocols/hosts are resolved accurately for URL hash verification.  
   - *Reason:* Expose SEB config download, verification, session tracking, and admin endpoints cleanly.
2. **`src/controllers/facultyController.js`**  
   - *Current Responsibility:* Handles faculty login, dashboard, assignments, sheet evaluations, draft save, submit, handover, publish, export, and doubts.  
   - *Proposed Change:* Attach `sebMiddleware` to protected paper-checking routes: `GET /evaluations`, `PUT /evaluations/sheet/:sheetId/draft`, `PUT /evaluations/sheet/:sheetId/submit`, `PUT /evaluations/:evaluationId`, and `POST /evaluations/:evaluationId/submit`.  
   - *Reason:* Enforce backend-level protection so ordinary browsers or unverified tools cannot read answer-sheet PDFs/marks payload or modify marks directly via API.
3. **`src/services/FacultyEvaluationService.js`**  
   - *Current Responsibility:* Loads sheet evaluation payloads, validates/saves drafts, locks/submits sheets, and records audit logs.  
   - *Proposed Change:* In `saveDraft` and `submitSheet`, invoke `sebService.completeActiveSessionForSheet(faculty._id, sheetId, status)` inside a non-blocking try/catch block, recording `submissionTime` on `submitSheet`.  
   - *Reason:* Ensure authoritative server-side recording of submission timestamps and clean closure of checking sessions without ever breaking marks saving.
4. **`frontend/src/pages/FacultyAssignmentsPage.jsx`**  
   - *Current Responsibility:* Lists assigned cohorts/papers and navigates to `/faculty/evaluate/:sheetId`.  
   - *Proposed Change:* Add an **SEB Status Banner & Launch Bar** (shows whether currently running inside SEB, provides **Download `.seb` Config** and **Open Portal in SEB** buttons, and intercepts clicks on **Open Sheet** from ordinary browsers with instructions to launch via SEB).  
   - *Reason:* Seamless transition for faculty who have SEB installed and clear guidance for those who have not installed it yet.
5. **`frontend/src/pages/FacultyEvaluationPage.jsx`**  
   - *Current Responsibility:* Renders Question Paper / Answer Sheet PDF panels, Question Evaluation form, fullscreen controls, and doubt resolution modal.  
   - *Proposed Change:* Gate evaluation loading behind `SebGuardModal` until SEB verification + secondary password unlock succeeds; manage `EvaluationSession` lifecycle (`start` on entry, `20s` heartbeat interval, `end` on save/submit/navigation); listen to `visibilitychange`, `blur`, `focus`, `offline`, `online` to emit telemetry events; add subtle SEB session timer & Safe Quit instructions in the header.  
   - *Reason:* Provide restricted evaluation UX, server-backed paper-wise timing, and interruption/focus-loss logging while preserving 100% of existing PDF/marks/doubts UI.
6. **`frontend/src/App.jsx` & `frontend/src/components/Layout.jsx`**  
   - *Current Responsibility:* Defines client routes and Admin sidebar navigation (`NAV_SECTIONS`, `PAGE_TITLES`).  
   - *Proposed Change:* Register `/seb-monitoring` route pointing to `SebMonitoringPage` under `ProtectedRoute` in `App.jsx` and add **SEB Monitoring** link under *Evaluation Control* in `Layout.jsx`.  
   - *Reason:* Allow Admins to inspect faculty/paper checking times and SEB compliance logs.
7. **`.env.example`**  
   - *Current Responsibility:* Lists template environment variables (`PORT`, `MONGO_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `NODE_ENV`).  
   - *Proposed Change:* Add documented placeholder variables for SEB enforcement, URLs, temporary development credentials, and optional BEK/CK overrides.  
   - *Reason:* Keep all configuration externalized and prevent committing any real credentials.

---

## 5. Files to be Deleted

**No existing files need to be deleted.** All changes are additive or targeted extensions of existing files.

---

## 6. Database Changes

### New Collection: `EvaluationSession` (`src/models/entities/evaluationSessionModel.js`)
| Field | Type | Description |
| :--- | :--- | :--- |
| `facultyId` | `ObjectId` (ref `Faculty`, required) | Evaluating faculty member |
| `sheetId` | `ObjectId` (ref `AnswerSheet`, required) | Specific answer sheet being evaluated |
| `examId` | `ObjectId` (ref `Exam`, required) | Parent exam cohort |
| `status` | `String` enum (`ACTIVE`, `DRAFT_SAVED`, `COMPLETED`, `INTERRUPTED`, `EXPIRED`) | Current/final session state |
| `startedAt` | `Date` (required, default `Date.now`) | Server timestamp when evaluation unlocked & started |
| `lastHeartbeatAt` | `Date` (required, default `Date.now`) | Last backend heartbeat timestamp |
| `endedAt` | `Date` (`null` while active) | Server timestamp when session closed/submitted |
| `submissionTime` | `Date` (`null` unless submitted) | Authoritative mark submission timestamp |
| `totalActiveSeconds` | `Number` (default `0`) | Accumulated verified heartbeat duration (excludes disconnect gaps) |
| `totalDurationSeconds` | `Number` (default `0`) | Wall-clock duration (`endedAt - startedAt`) |
| `sebVerified` | `Boolean` (default `false`) | Whether cryptographic SEB check passed |
| `verificationMethod` | `String` (`HEADER_CK`, `HEADER_BEK`, `JS_API_CK`, `JS_API_BEK`, `DEV_BYPASS`) | How SEB was verified |
| `sebVersion` | `String` | `SafeExamBrowser.version` / User-Agent string |
| `interruptionEvents` | `[{ type, timestamp, durationGapSeconds, details }]` | Disconnects, reconnects, heartbeat timeouts, blocked exit attempts |
| `focusLossEvents` | `[{ type, timestamp, details }]` | `WINDOW_BLUR`, `TAB_HIDDEN`, `WINDOW_FOCUS`, `TAB_VISIBLE` |
| `interruptionCount` | `Number` (default `0`) | Denormalized count for fast admin queries |
| `focusLossCount` | `Number` (default `0`) | Denormalized count for fast admin queries |

### Indexes
- `{ facultyId: 1, sheetId: 1, startedAt: -1 }` — Fast lookup of per-faculty/per-paper checking history and active session resume.
- `{ examId: 1, status: 1 }` — Fast admin aggregation by exam/cohort.
- `{ status: 1, lastHeartbeatAt: 1 }` — Fast detection of stale/interrupted active sessions.

### Migration Requirements
- **None.** Existing collections (`User`, `Faculty`, `Exam`, `AnswerSheet`, `QuestionEvaluation`, `Doubt`, `AuditLog`) remain completely unaltered.

---

## 7. Configuration Changes

### Environment Variables (`.env` local only — never committed; templates in `.env.example`)
```env
SEB_ENFORCE=true
SEB_PORTAL_BASE_URL=http://localhost:5173
SEB_API_BASE_URL=http://localhost:3000
SEB_START_URL=http://localhost:5173/faculty/assignments
SEB_SESSION_SECRET=replace-with-random-secret
SEB_SECONDARY_PASSWORD=EvalDev@2026
SEB_QUIT_PASSWORD=SebQuit@2026
SEB_ADMIN_PASSWORD=SebAdmin@2026
SEB_HEARTBEAT_INTERVAL_SEC=20
SEB_DISCONNECT_THRESHOLD_SEC=45
# Optional manual overrides from SEB Config Tool (leave blank to use auto-computed Config Key)
SEB_CONFIG_KEY_OVERRIDE=
SEB_BROWSER_EXAM_KEY=
```

### SEB Configuration (`.seb` XML Plist generated dynamically by `sebConfigBuilder.js`)
- `startURL`: `${SEB_START_URL}`
- `sendBrowserExamKey`: `true` (enables both `X-SafeExamBrowser-ConfigKeyHash` and `X-SafeExamBrowser-RequestHash` headers + `SafeExamBrowser.security` JS API)
- `allowQuit`: `true` combined with `hashedQuitPassword` (uppercase SHA-256 hex of `SEB_QUIT_PASSWORD`) so faculty must enter the quit password to close SEB
- `hashedAdminPassword`: uppercase SHA-256 hex of `SEB_ADMIN_PASSWORD`; `allowPreferencesWindow`: `false`
- **Windows Lockdown & Anti-Multitasking:**
  - `createNewDesktop`: `true` (Windows isolated session desktop blocking `Alt+Tab`, `Win` key, Taskbar)
  - `allowSwitchToApplications`: `false`, `allowTaskSwitching`: `false` (via SEB desktop isolation)
  - `allowVirtualMachine`: `false`, `allowScreenSharing`: `false`, `allowDeveloperTools`: `false`, `allowPrint`: `false`
  - `browserViewMode`: `1` (Fullscreen kiosk), `enableBrowserWindowToolbar`: `false`, `newBrowserWindowByLinkPolicy`: `0` (block new tabs/windows)
  - **URL Filtering:** `URLFilterEnable`: `true`, `URLFilterRules` allowing `${SEB_PORTAL_BASE_URL}/*` and `${SEB_API_BASE_URL}/uploads/*` (so PDF iframes load) while denying `*` (blocks YouTube, OTT, music streaming, search engines, social media).
  - **Prohibited Processes (`prohibitedProcesses`):** Blocks `chrome`, `msedge`, `firefox`, `brave`, `opera`, `vlc`, `spotify`, `discord`, `ms-teams`, `zoom`, `obs64`, `anydesk`, `teamviewer`, `winamp`, alongside SEB's built-in prohibited list.
- **BEK / CK Verification:**
  - **Config Key (CK)** is computed deterministically in `sebConfigBuilder.js` from the generated plist XML using SEB's canonical JSON serialization + SHA-256.
  - **Browser Exam Key (BEK)** depends on the exact SEB binary installed on Windows; therefore BEK checking is optional via `SEB_BROWSER_EXAM_KEY` (can be pasted into `.env` once SEB is manually installed and opened with SEB Config Tool).
- **Dependencies:** Zero new npm packages required (uses Node built-in `crypto`).
- **Manual Configurations Needed After Installing SEB:**
  1. Download and install **SEB for Windows (3.x)** from `https://safeexambrowser.org/download_en.html`.
  2. (Recommended for production) Configure HTTPS (`https://`) and update `SEB_PORTAL_BASE_URL`, `SEB_API_BASE_URL`, `SEB_START_URL` in `.env`.
  3. Change the temporary passwords in `.env` and re-download the `.seb` file from the portal so passwords/URLs sync.
  4. (Optional) Open `.seb` in **SEB Configuration Tool** if you wish to encrypt the `.seb` file with a Settings Password and copy the resulting CK/BEK into `.env`.

---

## 8. Temporary Credentials

For development & testing (configured strictly in `.env`, **never hardcoded** in source files or committed to Git):
- **Primary Faculty Login:** Existing database faculty credentials (e.g., created via Admin Portal or seeded user such as `dr.a01@gmail.com` / `faculty123`).
- **Temporary Secondary Evaluation Password (Example):** `EvalDev@2026` (via `SEB_SECONDARY_PASSWORD` in `.env`) — required after faculty login before paper evaluation opens.
- **Temporary SEB Quit Password (Example):** `SebQuit@2026` (via `SEB_QUIT_PASSWORD` in `.env`) — prompted by SEB when clicking Quit or pressing exit keys.
- **Temporary SEB Config Admin Password (Example):** `SebAdmin@2026` (via `SEB_ADMIN_PASSWORD` in `.env`) — protects `.seb` configuration changes.

**How to Change Later:**
1. Open the local `.env` file in the project root (ignored by `.gitignore`).
2. Update `SEB_SECONDARY_PASSWORD`, `SEB_QUIT_PASSWORD`, `SEB_ADMIN_PASSWORD`, and `SEB_SESSION_SECRET` to strong values.
3. Restart the backend (`npm run dev` or `npm start`).
4. Re-download the `.seb` configuration file from the Faculty Assignments page so SEB receives the updated password hashes and Config Key.

---

## 9. Implementation Sequence

1. Update `.env.example` and add development SEB environment variables to local `.env`.
2. Create `src/models/entities/evaluationSessionModel.js` and `src/repositories/EvaluationSessionRepository.js`.
3. Create `src/utils/sebConfigBuilder.js` (plist XML generator, SHA-256 password hashing, canonical SEB-JSON Config Key calculation, and URL+Key hash verifier).
4. Create `src/services/SebService.js` (verification, secondary password check, `sebSessionToken` JWT issuance, server-side session timing, heartbeat gap/interruption handling, focus-loss logging, and admin aggregation).
5. Create `src/middleware/sebMiddleware.js` and `src/controllers/sebController.js`; register routes in `src/app.js`.
6. Protect evaluation routes in `src/controllers/facultyController.js` with `sebMiddleware` and hook draft/submit session completion in `src/services/FacultyEvaluationService.js`.
7. Build `frontend/src/components/SebGuardModal.jsx` and integrate SEB gating, `.seb` launch/download guidance, heartbeats, and focus/disconnect telemetry into `frontend/src/pages/FacultyAssignmentsPage.jsx` and `frontend/src/pages/FacultyEvaluationPage.jsx`.
8. Build `frontend/src/pages/SebMonitoringPage.jsx` and register route/menu item in `frontend/src/App.jsx` and `frontend/src/components/Layout.jsx`.
9. Create `test/sebService.test.js`, run all unit tests + frontend production build (`npm run build`), and update documentation with SEB Windows install/testing steps.

---

## 10. Testing Plan

- **SEB Launch (Requires Manual SEB Installation):** Click **Download `.seb` Config** or `seb://` launch link on `/faculty/assignments` from Chrome/Edge; confirm Windows opens SEB directly into the portal login/assignments view.
- **Password Verification:** Attempt to unlock an evaluation sheet with an incorrect secondary password (verify `401/403` rejection without granting access); enter valid `SEB_SECONDARY_PASSWORD` and verify `sebSessionToken` is issued and workspace unlocks.
- **Unauthorized Browser Access:** Directly visit `/faculty/evaluate/:sheetId` or invoke `GET /api/faculty/evaluations?sheetId=...` in normal Chrome/Edge; verify `sebMiddleware` returns `403 SEB_REQUIRED` and `SebGuardModal` blocks PDFs/marks UI while offering SEB launch instructions.
- **Application Switching (Requires SEB Windows):** Inside active SEB with `createNewDesktop: true`, test `Alt+Tab`, `Win`, Task Manager, and background Chrome/Spotify/VLC processes; confirm SEB blocks switching/terminates prohibited processes. Trigger `blur`/`visibilitychange` in dev test to verify `focusLossEvents` persistence.
- **Browser Exit Restrictions (Requires SEB Windows):** Attempt to quit SEB mid-evaluation; verify SEB prompts for `SEB_QUIT_PASSWORD` and blocks unauthorized exit.
- **Paper-Wise Time Tracking:** Unlock Sheet A for 30s -> save draft -> switch to Sheet B for 45s -> submit; verify MongoDB `EvaluationSession` records separate accurate `startedAt`, `endedAt`, `totalActiveSeconds`, and `submissionTime`.
- **Session Interruptions:** Simulate disconnect by pausing heartbeats > `45s` or closing network; verify heartbeat recovery logs `HEARTBEAT_GAP` / `INTERRUPTED` and `RECONNECTED` in `interruptionEvents`.
- **Database & Admin Monitoring:** Verify `/seb-monitoring` displays accurate per-faculty totals, per-paper durations, checked count, interruption/focus-loss counts, and incomplete vs. completed sessions.
- **Regression Verification:** Execute `node --test test/*.js` and manually test existing workflows inside SEB (PDF zoom/rotate/swap, draft save, complete evaluation, handover, publish, final submit, student doubt resolution, Admin dashboard/exports).

---

## 11. Limitations and Dependencies

- **Manual SEB Installation Required:** Safe Exam Browser for Windows (v3.x) must be downloaded and installed on faculty machines (`https://safeexambrowser.org`). Until installed, `.seb` files and `seb://` links will not launch SEB, and `SEB_ENFORCE=true` will block paper checking in normal browsers.
- **What SEB Cannot Guarantee Alone:**
  - **External Devices:** Cannot detect or block secondary devices (phones, tablets, second laptops, external Bluetooth speakers playing music).
  - **Admin-Level / Hardware Interrupts:** `Ctrl+Alt+Del` -> Sign Out / Shut Down or physical power buttons cannot be intercepted by user-space software.
  - **Web-Only Limitations Without SEB:** An ordinary browser cannot prevent `Alt+Tab`, background audio/video apps, or new tabs—JavaScript `blur`/`visibilitychange` only *detects* focus loss; true prevention depends on SEB Windows `createNewDesktop` + `prohibitedProcesses` + `URLFilterRules`.
  - **Browser Exam Key (BEK) Portability:** BEK changes with every SEB client update/build. Using **Config Key (CK)** as the primary cryptographic validator ensures compatibility across SEB versions, while BEK remains optional.
  - **Enterprise Device Control:** For strict campus-wide enforcement (blocking OS audio players outside SEB desktop or enforcing single-monitor hardware policies across all users), OS-level MDM / Windows Group Policy is required alongside SEB.
- **HTTPS Requirement for Production:** Production deployments should serve frontend and backend over HTTPS (`sebs://`) because modern WebViews restrict insecure HTTP mixed content and `sebs://` ensures encrypted transport of `.seb` configurations.

---

## 12. Risk Assessment

- **PDF Iframe Loading inside SEB (`FacultyEvaluationPage.jsx`):** Currently, dev mode resolves PDF URLs to `http://localhost:3000/uploads/...` while the app runs on `http://localhost:5173`. If `.seb` `URLFilterRules` only allow `:5173`, SEB will block PDF rendering. *Mitigation:* Whitelist both frontend and backend origins (or route `/uploads` through Vite's proxy) and verify PDF viewer rendering inside SEB.
- **Vite Proxy URL Mismatch on Hash Verification:** SEB computes `X-SafeExamBrowser-ConfigKeyHash` using the browser-requested URL (`http://localhost:5173/api/...`), whereas Express receives `http://127.0.0.1:3000/api/...` behind Vite proxy. *Mitigation:* Validate **both** `window.SafeExamBrowser.security.configKey` (JS API hashed against `window.location.href`) and HTTP headers, and reconstruct original host/protocol via `X-Forwarded-*` headers.
- **Axios 401 Global Redirect Interference (`frontend/src/main.jsx`):** Existing interceptor logs faculty out on `401`, leaving `403` to components. *Mitigation:* `sebMiddleware` strictly returns `403` (never `401`) for SEB/secondary-password blocks so faculty are never unexpectedly logged out to `/faculty/login`.
- **Marks Submission Disruption:** Errors in time-tracking must never block marks saving. *Mitigation:* Wrap session-closure calls inside `FacultyEvaluationService` in non-fatal `try/catch` blocks.
- **Existing Portals & Tests:** Admin and Student portals remain unguarded by `sebMiddleware`, ensuring zero regression to Admin exam management, Excel import/export, or Student doubt raising.


---

## 13. Phase 2 Implementation Notes & Windows SEB Setup Guide

### Status: Implemented
All components planned above have been implemented, unit-tested (`test/sebService.test.js` + existing test suites), and built for production (`frontend/dist`). Note one slight consolidation from the original list: Admin monitoring endpoints (`GET /api/seb/admin/monitoring`) were exposed cleanly on `src/controllers/sebController.js` under `authMiddleware` (Admin) rather than duplicating routes in `adminController.js`.

### Step-by-Step Instructions to Download, Install & Test Safe Exam Browser (Windows)
1. **Download SEB for Windows:**
   - Visit `https://safeexambrowser.org/download_en.html` and download **Safe Exam Browser 3.x for Windows**.
   - Run the installer (`SEB_SetupBundle.exe`) and complete installation.
2. **Start Your Local Backend & Frontend:**
   - Backend (`port 3000`): `npm run dev` (from repository root).
   - Frontend (`port 5173`): `cd frontend && npm run dev`.
3. **Download & Launch `.seb` Configuration (Once Only):**
   - Open Chrome/Edge and log in to the Faculty Portal (`/faculty/login`), go to **Assigned Papers** (`/faculty/assignments`).
   - Click **Download .seb Config** (downloads `Amrita_Evaluation_Portal.seb` — keep this file; you do **not** need to re-download it for each paper) or click **Launch SEB** (`seb://...`).
   - Double-click `Amrita_Evaluation_Portal.seb` to open the locked SEB environment.
4. **Authenticate & Evaluate Multiple Papers in One Session:**
   - Sign in as faculty inside SEB.
   - Click **Open Sheet** on Paper 1 -> enter the **Secondary Evaluation Access Password** (`SEB_SECONDARY_PASSWORD` from `.env`, dev default `EvalDev@2026`).
   - Once unlocked, you can check Paper 1 -> Save Draft / Complete Evaluation -> return to **Assigned Papers** -> open Paper 2, 3, 4, 5 seamlessly inside the same SEB session. Each paper records its own `EvaluationSession` start/end/active time in MongoDB.
5. **Exiting SEB:**
   - Click the SEB quit button or press `Ctrl+Q` -> SEB prompts for the **Quit Password** (`SEB_QUIT_PASSWORD` from `.env`, dev default `SebQuit@2026`).
6. **Optional — Encrypting `.seb` & Using Browser Exam Key (BEK):**
   - Open `Amrita_Evaluation_Portal.seb` with **SEB Configuration Tool** (installed with SEB on Windows) -> *Exam* tab -> copy **Browser Exam Key** and **Config Key** if you re-save/encrypt `.seb`, paste them into `SEB_BROWSER_EXAM_KEY` and `SEB_CONFIG_KEY_OVERRIDE` in `.env`, and restart the backend.
7. **Changing Temporary Development Passwords Later:**
   - Open local `.env` (never committed to Git).
   - Update `SEB_SECONDARY_PASSWORD`, `SEB_QUIT_PASSWORD`, `SEB_ADMIN_PASSWORD`, and `SEB_SESSION_SECRET`.
   - Restart the backend (`npm run dev` / `npm start`) and re-download `Amrita_Evaluation_Portal.seb`.

### Master Password & Troubleshooting Background Services
- **Unified Master Password (`SEB_MASTER_PASSWORD`):** Set in `.env` (dev default: `SebMaster@2026`). When `SEB_QUIT_PASSWORD` and `SEB_ADMIN_PASSWORD` are left blank in `.env`, `.seb` uses `SEB_MASTER_PASSWORD` for both SEB Quit/Lock-Screen Unlock (`hashedQuitPassword`) and SEB Config Settings (`hashedAdminPassword`), and `SebService.validateSecondaryPassword` accepts **both** `SEB_SECONDARY_PASSWORD` (`EvalDev@2026`) and `SEB_MASTER_PASSWORD` (`SebMaster@2026`). This means **`SebMaster@2026` works on every SEB prompt and web gate** (re-download `.seb` after changing `.env`).
- **Background Remote Desktop Services & Dev Browser (`remoting_host.exe` / `chrome.exe`):** SEB's built-in prohibited process list blocks remote desktop Windows Services by default (`Access is denied` triggers the SEB Lock Screen). For temporary dev convenience, `SEB_ALLOW_REMOTING_HOST=true` and `SEB_ALLOW_CHROME=true` in `.env` deactivate `remoting_host.exe` and `chrome.exe` in `.seb` so Chrome and Chrome Remote Desktop can stay running in the background; set both to `false` in `.env` when ready for strict exam lockdown.
