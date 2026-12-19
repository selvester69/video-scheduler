# Low-Level Design

## 1. Repository map

| Path | Role |
|---|---|
| `src/server.js` | Express app setup, static UI serving, route mounts, `/media/:filename` and `/api/media/:filename`, `/health`, `/api/health`, `/ready`, DB init & admin seed. |
| `src/worker.js` | Worker lifecycle, `worker_heartbeats`, upload scheduler loop, folder watchers, rotation planner tick, and orphan-media cleanup loop. |
| `src/config.js` | Env-driven config and optional `secrets.json` / `/run/secrets/google_creds` loader. |
| `src/db.js` | Cross-driver SQLite/PostgreSQL adapter, schema DDL, startup additive migrations, `secureStatement` credential vault wrapper, `rawQuery`, and prepared `queries`. |
| `src/middleware/` | `auth.js` (`requireAuth`) and `stageUpload.js` (Multer disk storage under `STORAGE_ROOT`). |
| `src/routes/` | `session.js`, `auth.js`, `jobs.js`, `instagram.js`, `facebook.js`, `folders.js`, `explorer.js`, `analytics.js`, `media-library.js`, `reviews.js`, `orchestrator.js`. |
| `src/services/` | `auth.js`, `youtube-auth.js`, `youtube-upload.js`, `instagram.js`, `facebook.js`, `scheduler.js`, `task-orchestrator.js`, `token-vault.js`, `asset-integrity.js`, `media-url.js`, `scanner.js`, `watcher.js`, `rotation-planner.js`, `timezone.js`, `caption.js`, `errors.js`, `sql-readonly.js`, `sqlite-explorer-worker.js`. |
| `public/` | `index.html` (6,534-line SPA covering 15 tabs) and `login.html` (auth/SSO page). |
| `tests/` | Node built-in test runner suites (`auth`, `user-identity`, `explorer`, `folders`, `timezone`, `scheduler`). |
| `e2e/` | Playwright browser specs (`playwright.config.js`, `global-setup.js`, `app`, `auth`, `bulk-upload`, `channels`, `desk-queue`, `explorer`, `sidebar`). |
| `scripts/` | `start.sh`, `stop.sh`, `seed.js`, `reset-db.js` (plus root `start.sh` / `stop.sh`). |

## 2. HTTP route map

Authentication reflects route mounts in `src/server.js` and route-level `requireAuth` middleware. Setting `REQUIRE_AUTH=0` disables the `/` redirect, `/api/videos` mount guard, and default admin seeding, while routes that apply `requireAuth` directly remain protected.

| Method | Path | Purpose | Auth |
|---|---|---|---|
| `GET` | `/` | Redirect to `/login` when `REQUIRE_AUTH=true` and no valid cookie; else serve `public/index.html`. | Conditional |
| `GET` | `/login`, `/register` | Serve `public/login.html`. | Public |
| `GET` | `/health` | Basic liveness JSON (`status`, `time`, `uptime`). | Public |
| `GET` | `/api/health` | DB connectivity, `dryRun`, `dbDriver`, channel count, `uptime`. | Public |
| `GET` | `/ready` | Readiness checks (`database`, `assetStore`, `worker` heartbeat, `tokenVault`). Returns `200` or `503`. | Public |
| `GET` | `/media/:filename` | Serve staged file from `STORAGE_ROOT` with range support if HMAC signature & expiry are valid. | Signature required |
| `GET` | `/api/media/:filename` | Serve staged file from `STORAGE_ROOT` for the UI Media tab. | Required |
| `GET` | `/api/media/library` | List published YouTube, Instagram, and Facebook media across connected accounts. | Required |
| `PATCH` | `/api/media/library/:platform/:destinationId/:mediaId` | Update published YouTube or Facebook video title/description/tags (Instagram returns `409`). | Required |
| `POST` | `/api/auth/register` | Create user account and set `scheduler_auth` cookie. | Public |
| `POST` | `/api/auth/login` | Validate email/password and set `scheduler_auth` cookie. | Public |
| `POST` | `/api/auth/logout` | Clear `scheduler_auth` cookie. | Public |
| `GET` | `/api/auth/profile` | Return current user profile. | Required |
| `PATCH` | `/api/auth/profile` | Update name, email, and/or avatar; re-issue JWT cookie. | Required |
| `GET` | `/api/auth/google`, `/api/auth/google/callback` | App-level Google SSO login flow with CSRF `sso_state` cookie. | Public OAuth |
| `GET` | `/api/auth/connect` | Start YouTube channel OAuth (sets `oauth_state` cookie). | Public |
| `GET` | `/api/auth/channels/:id/reauth` | Reauthorize a specific YouTube channel (enforces channel ID match in callback). | Required |
| `GET` | `/auth/callback` | YouTube channel OAuth callback. | Public OAuth |
| `GET` | `/api/auth/channels` | List connected YouTube channels + quota and token expiry metadata. | Required |
| `POST` | `/api/auth/channels/:id/deactivate` | Set YouTube channel `active = 0`. | Required |
| `POST` | `/api/videos` | Multipart batch upload (`video` field, `metadata` JSON or flat fields); hashes files and inserts jobs. | Conditional at mount |
| `GET` | `/api/videos` | List all jobs joined with platform publish results and destination names. | Conditional at mount |
| `GET` | `/api/videos/operations/summary` | Queue counts, oldest pending age, next 10 pending jobs, active/stale attempt counts, `queueDegraded`. | Conditional at mount |
| `GET` | `/api/videos/:id/attempts` | Return `job_attempts` history for a job. | Conditional at mount |
| `POST` | `/api/videos/history/clear` | Hide terminal jobs (`done`, `failed`, `exhausted`, `deleted`) from History via `history_hidden_at`. | Conditional at mount |
| `GET` | `/api/videos/:id` | Get a single job (strips `asset_sha256`). | Conditional at mount |
| `PATCH` | `/api/videos/:id` | Edit metadata/schedule/priority/`selfDeclaredMadeForKids` on `pending`, `failed`, or `exhausted` jobs. | Conditional at mount |
| `DELETE` | `/api/videos/:id` | Soft-delete `pending`, `queued`, `failed`, or `exhausted` jobs (`status='deleted'`). | Conditional at mount |
| `POST` | `/api/videos/:id/retry` | Reset `failed`/`exhausted` job to `pending` (`scheduled_at = now + 120`, `retry_count = 0`). | Conditional at mount |
| `GET` | `/api/instagram/connect`, `/api/instagram/callback` | Instagram Business Login initiation (`requireAuth`) and OAuth callback. | Mixed |
| `GET` | `/api/instagram/accounts`, `/api/instagram/status` | List connected Instagram accounts and app/HTTPS readiness. | Required |
| `POST` | `/api/instagram/accounts/:id/disconnect` | Deactivate an Instagram account. | Required |
| `GET` | `/api/facebook/connect`, `/api/facebook/callback` | Facebook Pages OAuth initiation (`requireAuth`) and OAuth callback. | Mixed |
| `GET` | `/api/facebook/pages`, `/api/facebook/status` | List connected Facebook Pages and app/HTTPS readiness. | Required |
| `POST` | `/api/facebook/pages/:id/disconnect` | Deactivate a Facebook Page. | Required |
| `GET` | `/api/analytics/youtube` | Query YouTube Analytics v2 (`days` in `7,28,90`, optional `channelId`). | Required |
| `GET` | `/api/analytics/facebook` | Query Facebook `total_video_views` for app-published Page videos (`days` in `7,28,90`, optional `pageId`). | Required |
| `GET/POST/DELETE` | `/api/reviews/youtube/:videoId/notes` (`/:noteId`) | Read, create (validates video ownership on channel), and delete timestamped YouTube review notes. | Required |
| `GET/POST` | `/api/folders` | List watched folders with counts/status, or add an absolute folder and run initial scan. | Required |
| `DELETE` | `/api/folders/:id` | Delete a watched folder (cascades items/rules/assignments; leaves existing `jobs`). | Required |
| `POST` | `/api/folders/:id/rescan` | Manually rescan a watched folder. | Required |
| `GET` | `/api/folders/:id/items` | List `source_items` in a folder. | Required |
| `GET/POST` | `/api/folders/:id/rules` | List or create rotation rules for a folder. | Required |
| `PATCH/DELETE` | `/api/rules/:id` | Update or delete a rotation rule. | Required |
| `GET` | `/api/rules/:id/assignments`, `/api/rules/:id/slots` | List rule assignments or preview upcoming open/assigned slots. | Required |
| `POST` | `/api/rotation/plan`, `/api/rotation/cleanup` | Manually trigger a rotation planning tick or orphan-media cleanup. | Required |
| `GET` | `/api/orchestrator/state`, `/metrics`, `/channels`, `/tasks`, `/actions` | Task Orchestrator runtime state, 24h metrics, destination pause controls, scored task list (cursor-paginated), and action log. | Required |
| `PATCH` | `/api/orchestrator/config` | Update orchestrator `mode` (`monitor`/`assisted`/`automatic`), weights, fairness, and interval. | Required |
| `POST` | `/api/orchestrator/pause`, `/resume`, `/cycle` | Pause/resume orchestrator execution or run a selection cycle/preview. | Required |
| `POST` | `/api/orchestrator/channels/:platform/:id/:action` | `pause` or `resume` a YouTube/Instagram/Facebook destination. | Required |
| `GET/POST/PATCH/DELETE` | `/api/orchestrator/workflows` (`/:id`) | Manage workflow definitions (up to 20 steps). | Required |
| `PATCH` | `/api/orchestrator/tasks/:id/priority`, `/workflow` | Override task base priority (`0..100`) or assign/unassign a workflow. | Required |
| `POST` | `/api/orchestrator/tasks/:id/approve`, `/reject`, `/defer`, `/force`, `/skip` | Operator task controls (`approve` enforces YouTube `made_for_kids` declaration). | Required |
| `GET` | `/api/explorer/tables`, `/api/explorer/table/:name` | List tables with row counts, or inspect up to 100 rows (sensitive columns masked). | Required |
| `POST` | `/api/explorer/query` | Execute a single read-only SQL query with timeout, row cap, masking, and audit logging. | Required |

## 3. Job lifecycle, orchestrator & scheduling

### Job creation (`POST /api/videos`)

`stageUpload` (`src/middleware/stageUpload.js`) writes up to `MAX_UPLOAD_FILES` files (each up to `UPLOAD_MAX_FILE_SIZE`) to `STORAGE_ROOT` with `<uuid><ext>` filenames. `src/routes/jobs.js` validates per-platform constraints:
- **YouTube (`video` / `short`)**: title $\le 100$ chars, description + hashtags $\le 5000$ chars, tags $\le 500$ chars. If `selfDeclaredMadeForKids` is omitted, `orchestrator_approval_status` starts as `'waiting'`; otherwise `'approved'`.
- **Instagram (`reel`)**: active `instagramAccountId`, `APP_PUBLIC_URL` uses `https:`, `.mp4`/`.mov` filename, caption (stored in `title`) $\le 2200$ chars.
- **Facebook (`video`)**: active `facebookPageId`, `APP_PUBLIC_URL` uses `https:`, `.mp4`/`.mov`/`.m4v` filename.

Each file is hashed via `sha256File` (`src/services/asset-integrity.js`) and persisted in `jobs.asset_sha256`.

### Worker dispatch (`src/services/scheduler.js`)

1. `runTick()` calls `refreshBudgets()` (`tickAllBudgets`) to reset expired YouTube `quota_used` counters.
2. It reads `orchestrator_runtime`:
   - If `state === 'paused'`, `runTick()` exits immediately.
   - If `mode === 'assisted'`, pending jobs with `orchestrator_selected_at IS NULL` are moved to `orchestrator_approval_status = 'waiting'`.
   - If `mode` is `'assisted'` or `'automatic'`, `runOrchestratorCycle()` runs (subject to `selectionIntervalSeconds`).
3. Due jobs are fetched via `queries.dueJobsSelected` (in `automatic` mode) or `queries.dueJobs` (otherwise), filtering `status = 'pending'`, `orchestrator_approval_status = 'approved'`, and `(orchestrator_deferred_until IS NULL OR orchestrator_deferred_until <= now)`.
4. `resolveChannel(job)` checks `channelIsPaused()`, active status, per-channel concurrency (`PER_CHANNEL_MAX_CONCURRENT`), and YouTube daily quota budget (`defaultDaily * burnFraction`).
5. `claimJob` atomically updates `status = 'uploading'` where `status = 'pending'`, approved, and undeferred.
6. `dispatch()` inserts a `job_attempts` row (`status = 'running'`, `attempt_number`, `worker_id`).
7. `validateClaimedJob()` verifies filename safety, extension (`mp4`, `mov`, `webm`), non-empty title, YouTube `made_for_kids` (when not `DRY_RUN`), file readability/size, and SHA-256 integrity against `media_assets.sha256` or `jobs.asset_sha256` (backfilling `asset_sha256` on legacy jobs that lack one). Failures set `status = 'failed'` (with `asset_unavailable:` prefix when file/checksum fails) without calling providers.
8. On completion, provider upload tables (`uploads`, `instagram_uploads`, `facebook_uploads`) are inserted, YouTube `quota_used` is incremented, the job is marked `done`, and `job_attempts` + `orchestrator_actions` are finalized.

### States & failure policy

- **Job statuses**: `pending`, `uploading`, `done`, `failed`, `exhausted`, `deleted` (plus legacy `queued` in delete predicates; UI Task Viewer also surfaces `waiting_approval` and `deferred`).
- **Auth errors (`AuthError`)**: Deactivate the failing YouTube channel, Instagram account, or Facebook Page. YouTube jobs are requeued with `channel_id = NULL` while retries remain; Instagram and Facebook jobs are marked `failed`.
- **Fatal errors (`FatalUploadError`)**: Marked `failed`.
- **Rate-limit / transient errors**: Exponential backoff (`backoffBase * 2^retry + jitter`, capped at `backoffMax`, honoring `Retry-After`) up to `MAX_RETRIES`, then marked `exhausted`.

## 4. Rotation internals

- **Scanner (`src/services/scanner.js`)**: Walks direct children (`depth: 0`) matching `VIDEO_EXTS`, hashes files with SHA-256, deduplicates globally via `source_items.sha256`, and updates `source_folders.status` (`reachable` / `unreachable`).
- **Watcher (`src/services/watcher.js`)**: Uses `chokidar` (`WATCHER_SETTLE_MS` debounce) plus a periodic polling safety net based on `scan_interval`.
- **Slot generation (`src/services/timezone.js`)**: Uses `Intl.DateTimeFormat` for DST-aware local wall-clock → UTC epoch mapping for `daily`, `every_n_days`, and `weekdays` (`0=Mon..6=Sun`) rules.
- **Planner (`src/services/rotation-planner.js`)**: Considers up to 8 candidate slots per active rule; creates `planned` assignments beyond 72 hours (`HORIZON_HOURS`) and `scheduled` jobs (`source='rotation'`, `media_asset_id`) within 72 hours, copying/reusing deduplicated `media_assets` under `STORAGE_ROOT`. `cleanOrphanedMedia()` removes `media_assets` rows and files unreferenced by any `jobs` row.

## 5. Database model

All IDs are text UUIDs (or provider IDs for channels/accounts/pages). Epoch timestamps are `BIGINT`.

| Table | Purpose and key relationships |
|---|---|
| `users` | Email/password (`password_hash`) and Google SSO (`google_sub`) identities; no ownership FK to channels/jobs. |
| `channels` | YouTube channel credentials (AES-256-GCM encrypted client secret/tokens), `quota_used`, `quota_reset_at`, `active`. |
| `instagram_accounts` | Instagram Business user ID, `username`, encrypted `access_token`, `token_expires_at`, `active`. |
| `facebook_pages` | Facebook Page ID, `name`, encrypted Page `access_token`, `token_expires_at`, `active`. |
| `jobs` | Scheduled/queued work across `youtube`, `instagram`, and `facebook`, including `asset_sha256`, `made_for_kids`, `campaign_id`, `history_hidden_at`, `source`, `media_asset_id`, and `orchestrator_*` columns. |
| `uploads` | Published YouTube video ID, URL, `etag`, and `quota_cost` linked to `jobs.id` and `channels.id`. |
| `instagram_uploads` | Published Instagram media ID and permalink (`UNIQUE(job_id)`). |
| `facebook_uploads` | Published Facebook video ID and permalink (`UNIQUE(job_id)`). |
| `source_folders` | Watched directory paths, `scan_interval`, `status` (`reachable`/`unreachable`), `last_scan_at`. |
| `source_items` | Indexed folder video files with globally unique `sha256` and status (`new`/`used`/`skipped`/`failed`). |
| `rotation_rules` | Per-folder, per-channel schedule recurrence, timezone, `pool_mode`, and `caption_template`. |
| `rotation_assignments` | `UNIQUE(rule_id, item_id)` slot assignments (`planned`/`scheduled`/`published`/`failed`/`skipped`) linked to `jobs.id`. |
| `media_assets` | Canonical copied media under `STORAGE_ROOT`, keyed by unique `sha256`. |
| `youtube_review_notes` | Timestamped, categorized review notes per `(channel_id, youtube_video_id)`. |
| `orchestrator_runtime` | Singleton (`workspace_id='default'`) storing `mode`, `state`, `last_cycle_at`, and JSON `config`. |
| `orchestrator_actions` | Append-only decision/operator/worker action audit log. |
| `orchestrator_channel_controls` | Per-destination `(platform, channel_id)` pause toggle and reason. |
| `orchestrator_workflows` | Named JSON workflow step definitions. |
| `job_workflow_state` | Per-job assigned `workflow_id`, `current_step`, and `status`. |
| `worker_heartbeats` | Live `worker_id`, `last_seen_at`, and `status` (`running`/`stopping`). |
| `job_attempts` | Per-execution attempt ledger (`UNIQUE(job_id, attempt_number)`), worker ID, outcome, `error_class`, `budget_consumed`, timestamps. |
| `explorer_audit` | Audit trail for DB Explorer actions (`actor_id`, `action`, SHA-256 `query_hash`, `source_ip`, `outcome`, `row_count`). |

## 6. Authentication, Token Vault & Explorer security

- **Sessions**: `bcryptjs` (cost 10) passwords and `jsonwebtoken` signed with `JWT_SECRET` in `scheduler_auth` HTTP-only `SameSite=Lax` cookies; Google SSO uses OAuth2 `id_token` verification (`email_verified`, `aud`).
- **Token Vault (`src/services/token-vault.js`)**: `secureStatement` in `src/db.js` intercepts prepared statement params/rows and encrypts/decrypts any field matching `/token|secret/i` with AES-256-GCM (`vault:v1:<nonce>:<tag>:<cipher>`) using 32-byte hex `TOKEN_ENCRYPTION_KEY`. Startup migrates plaintext credentials in `channels`, `instagram_accounts`, and `facebook_pages` when configured.
- **Signed media URLs (`src/services/media-url.js`)**: `/media/:filename` enforces path basename safety, `<= 24h` expiration, and `timingSafeEqual` HMAC-SHA256 verification using `MEDIA_SIGNING_SECRET` (falling back to Meta app secrets).
- **DB Explorer isolation (`src/services/sql-readonly.js`, `src/services/sqlite-explorer-worker.js`)**: Rejects non-read leading keywords, blocked write/transaction keywords, stacked statements, and queries referencing sensitive column names (`password_hash`, `access_token`, `refresh_token`, `client_secret`, `session_uri`, etc.); masks sensitive columns in output; runs SQLite queries in a forked read-only child process (`SIGKILL` after `EXPLORER_QUERY_TIMEOUT_MS`) and PostgreSQL queries inside `BEGIN READ ONLY` with `SET LOCAL statement_timeout`; logs SHA-256 query fingerprints in `explorer_audit`.

## 7. Configuration reference

Defaults are defined in `src/config.js`:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | Express server port (note `docker-compose.yml` / callback defaults reference `3001`). |
| `NODE_ENV` | `development` | Runtime mode (`development` / `production` / `test`). |
| `DB_DRIVER` | `sqlite` | `sqlite` or `pg`. |
| `DB_PATH` | `./data/scheduler.db` | SQLite file path. |
| `DATABASE_URL` | `""` | PostgreSQL connection URL (when `DB_DRIVER=pg`). |
| `STORAGE_ROOT` | `./storage` | Staged uploads and rotation media root. |
| `DRY_RUN` | `false` | Simulates YouTube and Facebook publishes without network calls. |
| `TOKEN_ENCRYPTION_KEY` | `""` | 64-hex-char AES-256-GCM key for credential encryption at rest. |
| `REQUIRE_AUTH` | `true` | Gates `/` and `/api/videos`; enables default admin seeding. |
| `JWT_SECRET` | `"dev-change-me-in-prod"` | Signing key for session JWTs. |
| `JWT_EXPIRES_IN` | `7d` | Session JWT lifetime. |
| `AUTH_COOKIE_NAME` | `scheduler_auth` | Auth cookie name. |
| `AUTH_COOKIE_SECURE` | `false` | Sets `Secure` attribute on auth cookies. |
| `LOGIN_EMAIL`, `LOGIN_PASSWORD` | `admin@scheduler.local` / `scheduler` | Default admin seeded into an empty `users` table. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `""` | OAuth client (env overrides `secrets.json` / `/run/secrets/google_creds`). |
| `GOOGLE_CALLBACK_URL`, `GOOGLE_SSO_CALLBACK_URL` | `http://localhost:${PORT\|\|3001}/...` | YouTube connect and Google SSO callback URLs. |
| `YOUTUBE_SCOPES` | `youtube.upload,youtube.readonly,youtube.force-ssl` (+ `yt-analytics.readonly`) | Granted YouTube/Analytics scopes. |
| `GOOGLE_SSO_SCOPES` | `openid,email,profile` | App SSO scopes. |
| `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_CALLBACK_URL` | `""` / localhost callback | Instagram Login credentials & callback. |
| `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_CALLBACK_URL`, `FACEBOOK_GRAPH_VERSION` | `""` / localhost callback / `v22.0` | Facebook Login / Graph API settings. |
| `APP_PUBLIC_URL` | `""` | Public HTTPS origin for Instagram & Facebook media fetches. |
| `MEDIA_SIGNING_SECRET` | fallback to Instagram/Facebook secret | HMAC key for `/media/:filename` URLs. |
| `WORKER_TICK_MS` | `2000` | Scheduler loop interval (ms). |
| `MAX_CONCURRENT_UPLOADS`, `PER_CHANNEL_MAX_CONCURRENT` | `2`, `1` | Global and per-destination concurrency limits. |
| `PLAN_INTERVAL_MS` | `300000` | Rotation planner & cleanup interval (ms). |
| `WORKER_HEARTBEAT_MS`, `WORKER_HEARTBEAT_STALE_MS` | `5000`, `15000` | Worker heartbeat write and staleness threshold (ms). |
| `WATCHER_SETTLE_MS` | `2000` | Folder watcher debounce window (ms). |
| `DEFAULT_DAILY_QUOTA`, `UPLOAD_QUOTA_COST`, `QUOTA_BURN_FRACTION` | `10000`, `1600`, `0.85` | YouTube quota budgeting controls. |
| `BACKOFF_BASE`, `BACKOFF_MAX`, `MAX_RETRIES` | `15`, `3600`, `8` | Retry backoff bounds (seconds) and retry cap. |
| `EXPLORER_QUERY_TIMEOUT_MS`, `EXPLORER_MAX_ROWS` | `2000`, `1000` | DB Explorer execution timeout and row cap. |
| `MAX_UPLOAD_FILES`, `UPLOAD_MAX_FILE_SIZE` | `20`, `5 GiB` | Multipart upload limits. |

## 8. Test coverage map

- **Unit/integration tests (`npm test` -> `node --test tests/*.test.js`)**:
  - `tests/auth.test.js` — OAuth state validation, password/JWT primitives, register/login/profile/logout.
  - `tests/user-identity.test.js` — User identity resolution and email updates.
  - `tests/explorer.test.js` — Read-only SQL guardrails and Explorer endpoint behavior.
  - `tests/folders.test.js` — Folder/rule CRUD, rotation planner, slot preview, media reuse/cleanup, watcher status (*currently fails setup without `TOKEN_ENCRYPTION_KEY`*).
  - `tests/timezone.test.js` — Wall-clock/DST slot calculation and caption rendering.
  - `tests/scheduler.test.js` — Dry-run job dispatch, quota rotation, and rate-limit backoff.
- **Playwright E2E tests (`npm run test:e2e`, configured in `playwright.config.js`)**:
  - `e2e/auth.spec.js`, `e2e/app.spec.js`, `e2e/sidebar.spec.js` (*currently asserts 10 tabs vs. 15 in `public/index.html`*), `e2e/desk-queue.spec.js`, `e2e/channels.spec.js`, `e2e/bulk-upload.spec.js`, `e2e/explorer.spec.js`.
