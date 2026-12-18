# High-Level Design

## 1. Purpose and scope

Video Scheduler is a self-hosted application for scheduling and publishing video content to **YouTube**, **Instagram Reels**, and **Facebook Pages**. It supports individual and batch uploads, a persistent queue, multi-channel/account management, folder-based recurring rotation, a deterministic Task Orchestrator (`monitor`, `assisted`, and `automatic` modes), upload history and audit logs, platform Insights, a remote Media Library with YouTube review notes, and an authenticated read-only Database Explorer.

This document captures the current product and architecture implemented in the repository.

## 2. System context

```mermaid
flowchart LR
  Operator[Operator browser] -->|HTML, CSS, JS| API[Express API]
  Operator -->|JSON and multipart| API
  API --> DB[(SQLite or PostgreSQL)]
  API --> Store[(Shared media storage)]
  API -->|OAuth redirects| Google[Google OAuth / YouTube]
  API -->|OAuth redirects| Meta[Instagram and Facebook OAuth]
  API -->|Analytics & library reads| Google
  API -->|Insights & library reads| Meta
  Worker[Background worker] --> DB
  Worker --> Store
  Worker -->|Upload videos| YouTube[YouTube Data API v3]
  Worker -->|Publish Reels| Instagram[Instagram Graph API]
  Worker -->|Publish Page videos| Facebook[Facebook Graph API]
  Instagram -->|Signed HTTPS media GET| API
  Facebook -->|Signed HTTPS media GET| API
```

## 3. Runtime units

| Unit | Entry point | Responsibility |
|---|---|---|
| Web/API server | `src/server.js` | Serves static pages, handles app auth/SSO, upload intake, job/channel/social APIs, folder/rule APIs, Task Orchestrator APIs, analytics, media library, review notes, health/readiness probes, signed media delivery, and DB Explorer. |
| Worker | `src/worker.js` | Runs queue scheduling and provider publishing, orchestrator cycles, worker heartbeats, folder watchers, recurring rotation planning, and orphaned media cleanup. |
| Database | `src/db.js` | Initializes schema/migrations, encrypts/decrypts stored provider credentials via the token vault, and adapts the async query interface to SQLite or PostgreSQL. |
| Browser UI | `public/index.html`, `public/login.html` | Single-page operator console (15 navigation tabs) and sign-in/registration pages. |
| Media storage | `STORAGE_ROOT` (default `./storage`) | Stores uploaded media and canonical copies staged by rotation. Shared by API and worker. |

In Docker Compose, `api` and `worker` containers share PostgreSQL and the `storage` volume. Local default configuration uses SQLite (`./data/scheduler.db`) and a local storage directory.

## 4. Main workflows

### 4.1 Manual and bulk scheduling and publishing

1. The operator selects one or more video files and supplies shared and/or per-file metadata (YouTube video/Short with explicit `selfDeclaredMadeForKids`, Instagram Reel, or Facebook Page video).
2. `POST /api/videos` validates inputs, stages files under `STORAGE_ROOT`, computes a streaming SHA-256 checksum (`asset_sha256`), and inserts one `pending` job per file. YouTube jobs missing `selfDeclaredMadeForKids` are created with `orchestrator_approval_status = 'waiting'`.
3. The worker (`src/services/scheduler.js`) runs `runTick()`: refreshes daily YouTube quota budgets, honors orchestrator state/mode (`paused`, `monitor`, `assisted`, `automatic`), queries due jobs, checks destination pause state and concurrency/quota caps, and claims jobs atomically (`claimJob`).
4. Each claimed execution inserts a `job_attempts` record and runs `validateClaimedJob()` (including SHA-256 integrity verification against `media_assets` or `jobs.asset_sha256`).
5. The provider adapter uploads/publishes the video. Success persists platform upload metadata (`uploads`, `instagram_uploads`, or `facebook_uploads`), debits YouTube quota if applicable, marks the job `done`, and finalizes the attempt. Failures are classified (`auth`, `fatal`, `rate_limit`, `transient`) and either fail, deactivate and reroute YouTube jobs, or requeue with exponential backoff + jitter.

### 4.2 Task Orchestrator

1. `orchestrator_runtime` stores the operating mode (`monitor`, `assisted`, or `automatic`), runtime state (`monitoring` or `paused`), and deterministic scoring/fairness rules.
2. In `monitor` mode, the orchestrator only scores and logs preview recommendations when triggered manually (`POST /api/orchestrator/cycle`); the worker processes due jobs normally.
3. In `assisted` mode, pending jobs are held in `waiting` approval state until an operator approves them in the **Task viewer** tab (blocked for YouTube jobs missing `made_for_kids`).
4. In `automatic` mode, `runOrchestratorCycle()` scores eligible jobs (using deadline, quota fit, channel health, retry penalty, priority, quota risk, platform order, campaign continuity, and optional round-robin channel fairness) and marks up to `maxTasksPerCycle` jobs as selected for the worker.
5. Operators can also pause/resume individual destinations (`orchestrator_channel_controls`), reprioritize/defer/force/cancel jobs, define/assign workflow templates (`orchestrator_workflows`, `job_workflow_state`), and inspect `orchestrator_actions`.

### 4.3 Folder rotation

1. The operator registers an absolute folder path; `src/services/scanner.js` indexes supported video files and hashes them with SHA-256 (`source_items`).
2. A rotation rule binds a folder to a YouTube channel, frequency (`daily`, `every_n_days`, `weekdays`), local wall-clock time, IANA timezone, start date, pool mode (`shared` or `dedicated`), and caption template.
3. `chokidar` change events schedule debounced scans (`src/services/watcher.js`), paired with a periodic polling fallback and reachability tracking (`reachable` / `unreachable`).
4. The planner (`src/services/rotation-planner.js`) calculates up to 8 DST-aware candidate slots per active rule (`src/services/timezone.js`), creates `rotation_assignments`, and for slots within 72 hours copies/reuses a canonical `media_assets` file in `STORAGE_ROOT` and inserts a `pending` `jobs` row (`source='rotation'`).
5. Orphaned `media_assets` with no referencing `jobs` rows are periodically removed by `cleanOrphanedMedia()`.

### 4.4 Instagram Reel and Facebook Page publishing

1. Operators connect Instagram accounts (Instagram Login) and Facebook Pages (Facebook Login, storing Page access tokens in `facebook_pages`).
2. Both integrations require `APP_PUBLIC_URL` to be a public HTTPS origin and sign staged files via HMAC-SHA256 `/media/:filename` URLs (`src/services/media-url.js`) valid for 24 hours.
3. Instagram publishing (`src/services/instagram.js`) creates a Reels container, polls container status until `FINISHED`/`PUBLISHED`, calls `media_publish`, and fetches the permalink.
4. Facebook publishing (`src/services/facebook.js`) posts `file_url` to `/{page-id}/videos` and records the video ID and permalink.

### 4.5 Insights, Media Library, and Review Notes

1. **Insights** (`src/routes/analytics.js`) fetches daily YouTube Analytics v2 metrics and Facebook lifetime video views (`total_video_views` for app-published videos in range).
2. **Media Library** (`src/routes/media-library.js`) lists locally staged media as well as published YouTube, Instagram, and Facebook videos, and supports editing metadata on published YouTube and Facebook videos.
3. **Review Notes** (`src/routes/reviews.js`) lets operators attach timestamped, categorized notes to YouTube videos on connected channels (`youtube_review_notes`).

## 5. Data stores and ownership

- **Relational database:** `users`, `channels`, `instagram_accounts`, `facebook_pages`, `jobs`, `uploads`, `instagram_uploads`, `facebook_uploads`, `source_folders`, `source_items`, `rotation_rules`, `rotation_assignments`, `media_assets`, `youtube_review_notes`, `orchestrator_runtime`, `orchestrator_actions`, `job_workflow_state`, `orchestrator_channel_controls`, `orchestrator_workflows`, `worker_heartbeats`, `job_attempts`, and `explorer_audit`.
- **Filesystem:** staged uploaded videos and rotation-managed copies under `STORAGE_ROOT`. Database job filenames are relative names under `STORAGE_ROOT`.
- **Browser local storage:** selected light/dark theme (`theme`) and UI convenience state; not authoritative application data.

There is no Redis, external message broker, frontend build step, or multi-tenant user ownership model in the current implementation.

## 6. Quality attributes

- **Durability:** queue, orchestrator, attempt history, and rotation state live in SQLite or PostgreSQL; media files live on persistent disk/volume and require backups coordinated with the database.
- **Responsiveness:** uploads, folder watching, and rotation planning run in `src/worker.js`, separate from HTTP request handling in `src/server.js`.
- **Concurrency & integrity:** global and per-channel concurrency limits are configurable; atomic conditional `UPDATE ... RETURNING *` job claims prevent duplicate dispatch across workers, and SHA-256 pre-flight checks detect missing or tampered media before provider calls or quota spend.
- **Quota awareness:** YouTube dispatch checks estimated upload costs against per-channel daily budgets and `QUOTA_BURN_FRACTION`; rate limits and transient errors receive exponential backoff with jitter.
- **Portability:** one async DB abstraction supports SQLite and PostgreSQL; timezone/DST slot calculation uses Node's built-in `Intl.DateTimeFormat`.
- **Security:** HTTP-only JWT session cookies, OAuth CSRF `state` cookies, AES-256-GCM encryption at rest for provider tokens/secrets via `TOKEN_ENCRYPTION_KEY`, HMAC-signed expiring `/media/:filename` URLs, and bounded read-only DB Explorer execution (isolated child process for SQLite; `BEGIN READ ONLY` + `statement_timeout` for PostgreSQL) with sensitive column redaction and audit hashing.

## 7. Deployment and configuration

`npm run dev` starts the API and `npm run dev:worker` starts the worker separately (`npm start` / `./scripts/start.sh` boots both locally or via Docker Compose). `docker-compose.yml` defines `api`, `worker`, `postgres` (`DB_DRIVER=pg`), shared `storage` volume, and read-only `google_creds` secret mount. Settings are centralized in `src/config.js`:

- **Server & storage:** `PORT`, `NODE_ENV`, `DB_DRIVER`, `DB_PATH`, `DATABASE_URL`, `STORAGE_ROOT`, `DRY_RUN`
- **Security & auth:** `TOKEN_ENCRYPTION_KEY`, `MEDIA_SIGNING_SECRET`, `REQUIRE_AUTH`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `AUTH_COOKIE_NAME`, `AUTH_COOKIE_SECURE`, `LOGIN_EMAIL`, `LOGIN_PASSWORD`
- **Providers:** `GOOGLE_*` / `YOUTUBE_SCOPES`, `INSTAGRAM_*`, `FACEBOOK_*`, `APP_PUBLIC_URL`
- **Worker & watcher:** `WORKER_TICK_MS`, `MAX_CONCURRENT_UPLOADS`, `PER_CHANNEL_MAX_CONCURRENT`, `PLAN_INTERVAL_MS`, `WORKER_HEARTBEAT_MS`, `WORKER_HEARTBEAT_STALE_MS`, `WATCHER_SETTLE_MS`
- **Quota, uploads & explorer:** `DEFAULT_DAILY_QUOTA`, `UPLOAD_QUOTA_COST`, `QUOTA_BURN_FRACTION`, `BACKOFF_BASE`, `BACKOFF_MAX`, `MAX_RETRIES`, `MAX_UPLOAD_FILES`, `UPLOAD_MAX_FILE_SIZE`, `EXPLORER_QUERY_TIMEOUT_MS`, `EXPLORER_MAX_ROWS`

## 8. Observability

- `GET /health` returns basic process liveness and uptime.
- `GET /api/health` checks database reachability and returns driver, `dryRun`, channel count, and uptime.
- `GET /ready` verifies database connectivity, read/write access to `STORAGE_ROOT`, a fresh worker heartbeat (`worker_heartbeats`), and `TOKEN_ENCRYPTION_KEY` readiness (`tokenVaultStatus()`), returning `503` if any check is unavailable.
- `GET /api/videos/operations/summary` and `GET /api/videos/:id/attempts` expose queue counts, oldest pending age, active/stale attempts (`queueDegraded`), and per-attempt execution history.
- `orchestrator_actions` and `explorer_audit` persist immutable audit trails; stdout logs capture dispatch, upload progress, retries, planning, and watcher events.

## 9. Boundaries and known limitations

- **Single-operator model:** users do not own jobs, channels, folders, or rules via foreign keys; `GET /api/auth/connect` is unauthenticated, and public `/api/auth/register` is enabled unless restricted.
- **Partial features:**
  - `orchestrator_workflows` and `job_workflow_state` are persisted and assignable via the Task viewer, but `src/services/scheduler.js` does not yet execute multi-step workflows.
  - `queries.staleUploadingJobs` and `queries.recoverStaleClaim` are defined in `src/db.js` but not wired into a periodic recovery pass; crashed workers leave claims in `uploading`.
  - Folder watchers reconcile active folders at worker startup rather than dynamically picking up newly registered folders added through the API process.
- **Media cleanup & validation gaps:** `cleanOrphanedMedia()` only cleans rotation-managed `media_assets`, not manually uploaded files; Facebook `.m4v` files are allowed at upload intake but rejected by `validateClaimedJob()`; rotation jobs do not populate `made_for_kids` or `asset_sha256` at creation time.
- **Folder scanning:** non-recursive (`depth: 0`) with a fixed extension allowlist.
- **YouTube quota tracking:** tracked per channel row rather than aggregated per Google Cloud project.
