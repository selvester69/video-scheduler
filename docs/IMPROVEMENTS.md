# Product Improvement Roadmap

This document outlines prioritized engineering, reliability, product, and architectural improvements for **video-scheduler** based on the current codebase (`src/`, `public/`, `tests/`, and `e2e/`).

---

## 1. Immediate Fixes & Consistency Bugs

### 1.1 Fix the failing folder/rotation unit tests
- **Issue:** Running `npm test` cancels 18 tests in `tests/folders.test.js` because `before` hooks insert channels via `queries.insertChannel.run(...)` without `TOKEN_ENCRYPTION_KEY` configured, throwing `Error: TOKEN_ENCRYPTION_KEY is required to store provider credentials` in `src/services/token-vault.js`.
- **Improvement:** Configure a deterministic 64-hex test `TOKEN_ENCRYPTION_KEY` in `tests/folders.test.js` (and any shared test harness) so all 8 unit test suites run and pass cleanly.

### 1.2 Align API-side and worker-side validation
- **Facebook `.m4v` files:** `POST /api/videos` (`src/routes/jobs.js`) allows `.mp4`, `.mov`, and `.m4v` for Facebook uploads, whereas `validateClaimedJob()` (`src/services/scheduler.js`) only permits `mp4`, `mov`, and `webm`, failing `.m4v` jobs when claimed by the worker.
- **Instagram caption length check:** `src/routes/jobs.js` stores Instagram captions in `jobs.title` and sets `jobs.description = ""`, while `validateClaimedJob()` (`src/services/scheduler.js`) checks `job.description.length > 2200` instead of `job.title`.
- **Rotation jobs & YouTube audience declaration:** `queries.insertRotationJob` (`src/db.js`, invoked by `src/services/rotation-planner.js`) omits `made_for_kids` and `asset_sha256`. When `DRY_RUN=false`, `validateClaimedJob()` rejects these rotation jobs for missing an explicit YouTube audience declaration.
- **Improvement:** Extract a single shared pre-flight/worker validator module, allow `made_for_kids` defaults on `rotation_rules`, and persist `item.sha256` into `jobs.asset_sha256` during rotation job creation.

### 1.3 Update E2E navigation assertions
- **Issue:** `e2e/sidebar.spec.js` expects 10 `a.tablink` navigation items, whereas `public/index.html` currently renders 15 sections.
- **Improvement:** Update `e2e/sidebar.spec.js` to match the current navigation structure and verify `npm run test:e2e` in CI.

### 1.4 Live folder discovery in the worker
- **Issue:** `src/services/watcher.js` calls `reconcile()` and computes `pollTimer` cadence only once at worker startup. Folders added via `POST /api/folders` in the API process are not watched by `chokidar` until the worker restarts.
- **Improvement:** Call `reconcile()` inside the periodic watcher tick so newly added or removed `source_folders` sync automatically across processes.

---

## 2. Publishing Reliability & Platform Depth

### 2.1 Stale-job recovery & idempotent provider reconciliation
- `queries.staleUploadingJobs` and `queries.recoverStaleClaim` are prepared in `src/db.js` but not invoked anywhere in `src/`. A crashed worker leaves jobs stuck in `uploading` and `job_attempts` stuck in `running`.
- Add lease-based recovery tied to `worker_heartbeats`, plus provider-state reconciliation (e.g., querying YouTube `videos.list` or Instagram container/recent media status) before retrying ambiguous failures so double-publishing cannot occur.

### 2.2 Resumable upload state & processing verification
- Persist YouTube resumable upload session URIs and byte offsets in `src/services/youtube-upload.js` (encrypted via the token vault and excluded from API responses) so large transfers survive interruptions.
- Poll `videos.list` (`part=processingDetails,status`) after upload before transitioning jobs to `done`.
- Support **YouTube-native `publishAt`** and **Facebook-native `scheduled_publish_time`** per channel/Page so scheduled publishes do not depend solely on local worker uptime.

### 2.3 Richer per-platform publishing capabilities
- Add custom YouTube **thumbnails**, **caption/SRT sidecars**, **playlist assignment**, and Instagram/Facebook **cover images**.
- Run server-side media inspection (`ffprobe`) at intake to verify codec, container, duration, and 9:16 aspect ratio for Shorts/Reels before queuing.

### 2.4 Transactional writes, multi-worker planner locking & media retention
- Wrap `POST /api/videos` batch inserts and `rotation-planner.js` (`media_assets` + `jobs` + `rotation_assignments`) in DB transactions, cleaning up staged/copied files if a transaction fails.
- Guard `rotation-planner.js` ticks with DB locks/unique slot constraints so scaling `--scale worker=N` cannot double-book slots.
- Extend `cleanOrphanedMedia()` (or add a configurable retention policy) to prune manually uploaded media in `STORAGE_ROOT` once jobs reach terminal (`done`/`deleted`) states.

### 2.5 Accurate per-platform quota & rate ledgers
- Track YouTube's 10,000-unit/day quota **per Google Cloud project** (OAuth client ID) in addition to per channel, since channels under one GCP project share one quota pool.
- Track Instagram's rolling 24-hour publishing limit (default 50 posts/24h) and Facebook BUC rate headers before dispatching due jobs.

---

## 3. Product & User Experience Improvements

### 3.1 Execute Task Viewer orchestrator workflows
- `src/routes/orchestrator.js` supports creating `orchestrator_workflows` (`validate`, `upload`, `wait_processing`, `set_visibility`, `cross_post`, `reschedule`, `playlist`) and assigning them via `job_workflow_state`, but `src/services/scheduler.js` does not execute them.
- Implement a step-execution runner with blocking vs. non-blocking step semantics (so a failed thumbnail or playlist step does not fail an already-published video).

### 3.2 Logical cross-platform posts & Calendar view
- Group multi-platform uploads for a single video under one logical post with per-platform variant metadata, stagger offsets, and aggregate status (`Fully Published`, `Partially Published`, `In Progress`, `Failed`).
- Add a visual **Calendar view** (month/week/day) with drag-and-drop rescheduling in the user's configured timezone.

### 3.3 Slot-level rotation controls & bulk CSV import
- Build the in-queue slot control panel backed by `GET /api/rules/:id/slots` so operators can preview, skip, or publish individual upcoming rotation slots.
- Add CSV/sidecar-JSON bulk import with dry-run validation preview and row-level error export.

### 3.4 Proactive alerting & notifications
- Emit notifications (outbound signed webhooks, Slack/Discord, or email) on `AuthError` channel deactivation, `exhausted` jobs, `unreachable` watched folders, and stale worker heartbeats (`/ready` returning `503`).

### 3.5 Multi-user / Team access model (if expanding beyond single-operator)
- Currently `channels`, `instagram_accounts`, `facebook_pages`, `jobs`, and `source_folders` have no `user_id` ownership, while `/api/auth/register` is open and `/api/auth/connect` is unauthenticated (`src/routes/auth.js`).
- Either lock down registration and add `requireAuth` to all channel-connect routes for a single-operator install, or introduce workspace/user ownership, RBAC roles (`Owner`, `Admin`, `Editor`, `Reviewer`, `Viewer`), and approval audit trails for teams.

---

## 4. Security, Architecture & Maintainability

### 4.1 Modularize the frontend
- `public/index.html` is 6,534 lines combining all styles, 15 tab views, and client-side JavaScript in one file. Splitting it into modular views/scripts with shared API state and schema-driven validation will simplify maintenance and enable targeted UI testing.

### 4.2 Fail-closed production configuration & HTTP hardening
- Reject startup in `NODE_ENV=production` when `JWT_SECRET` uses the `"dev-change-me-in-prod"` fallback (`src/config.js`), `TOKEN_ENCRYPTION_KEY` is missing, or default `admin@scheduler.local` credentials remain active.
- Replace `app.use(cors())` (`src/server.js`) with an explicit allowed-origin policy, respect `AUTH_COOKIE_SECURE` on OAuth/SSO state cookies (`src/routes/auth.js`, `src/routes/session.js`), add rate limiting on auth/mutation endpoints, and disable or isolate the DB Explorer (`src/routes/explorer.js`) behind a read-only PostgreSQL role in production.

### 4.3 Versioned migrations & dual-DB CI
- Replace the startup `try/catch` `ALTER TABLE` loop in `src/db.js` with ordered, versioned migrations protected against concurrent API/worker startup races.
- Run CI tests against both SQLite and PostgreSQL (`DB_DRIVER=pg`) to catch dialect differences before release.

### 4.4 Pluggable object storage (S3-compatible)
- Abstract `STORAGE_ROOT` behind a storage interface (local filesystem + S3-compatible object store with streaming uploads and presigned URLs) so horizontal API and worker replicas do not require a shared POSIX volume.

