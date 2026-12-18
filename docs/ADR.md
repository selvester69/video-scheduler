# Architecture Decision Records

This file records the decisions that explain the current implementation. It describes the repository as it exists; it is not a wishlist or an implementation plan.

## ADR-001: Use a small Node.js and Express application

- **Status:** Accepted
- **Decision:** Use native JavaScript ES modules, Express, and a static browser UI in `public/`.
- **Context:** This application is a self-hosted scheduler with a compact operator interface and background publishing. The current UI is plain HTML, CSS, and browser JavaScript; there is no frontend build step.
- **Consequences:** The server serves the interface directly from `public/index.html` and `public/login.html`. All UI styles, 15 hash-routed views, and client logic currently live in `public/index.html`.

## ADR-002: Separate HTTP serving from background work

- **Status:** Accepted
- **Decision:** Run the Express API (`src/server.js`) and background worker (`src/worker.js`) as separate Node processes, coordinating through the database and `worker_heartbeats`.
- **Context:** Media uploads and container polling can take minutes or hours, while HTTP requests must stay responsive.
- **Consequences:** Both processes share the configured database and `STORAGE_ROOT`. The worker publishes due jobs, runs Task Orchestrator cycles, writes periodic heartbeats (checked by `/ready` and `/api/videos/operations/summary`), and hosts folder watchers, rotation planning, and orphan-media cleanup.

## ADR-003: Support SQLite locally and PostgreSQL in container deployments

- **Status:** Accepted
- **Decision:** Expose one async database interface backed by `better-sqlite3` or `pg`, selected with `DB_DRIVER`.
- **Context:** SQLite is zero-config for local use and tests; Docker defaults to PostgreSQL and avoids relying on SQLite's native module in the runtime image.
- **Consequences:** Queries are authored with `@name` parameters and translated to `$1, $2, ...` for PostgreSQL by `src/db.js`, which also coerces `INT8` to JavaScript `Number`. Schema changes are applied at startup via `CREATE TABLE IF NOT EXISTS` DDL and guarded additive `ALTER TABLE` statements.

## ADR-004: Persist scheduled uploads as database jobs

- **Status:** Accepted
- **Decision:** Store manual, bulk, and rotation-generated work in `jobs`; let the worker claim due `pending` jobs with an atomic conditional update (`UPDATE jobs SET status = 'uploading' ... WHERE id = @id AND status = 'pending' ... RETURNING *`) and record each run in `job_attempts`.
- **Context:** Jobs must survive process restarts and support editing, cancellation, manual retry, approval gating, and attempt auditing without an external message broker.
- **Consequences:** Future `scheduled_at`, unmet `next_retry_at`, unapproved `orchestrator_approval_status`, or `orchestrator_deferred_until` hold jobs in `pending` until eligible. Multiple workers can compete safely for claims without Redis.

## ADR-005: Use provider OAuth and encrypt stored credentials at rest

- **Status:** Accepted
- **Decision:** Connect YouTube channels (Google OAuth2), Instagram Business accounts (Instagram Login), and Facebook Pages (Facebook Login) via OAuth, and encrypt stored provider tokens/secrets at rest using AES-256-GCM (`src/services/token-vault.js`).
- **Context:** Publishing uses official APIs across multiple accounts/channels, and stored refresh/page tokens are high-value secrets.
- **Consequences:** `secureStatement` in `src/db.js` transparently encrypts/decrypts any query parameter or returned column matching `/token|secret/i` with `TOKEN_ENCRYPTION_KEY`, and migrates legacy plaintext rows on startup. Without a valid 64-hex `TOKEN_ENCRYPTION_KEY`, `/ready` reports `tokenVault` unavailable and storing provider credentials fails rather than writing plaintext.

## ADR-006: Use signed, expiring URLs for Meta media fetches

- **Status:** Accepted
- **Decision:** Expose staged media through `GET /media/:filename` only when accompanied by a valid HMAC-SHA256 signature and expiration timestamp ($\le 24$ hours), keeping `STORAGE_ROOT` non-public.
- **Context:** Both Instagram Reels publishing and Facebook Pages video publishing require the remote Meta platform to fetch each staged video over public HTTPS (`APP_PUBLIC_URL`).
- **Consequences:** `APP_PUBLIC_URL` must be a public HTTPS origin. URLs are signed via `src/services/media-url.js` using `MEDIA_SIGNING_SECRET` (falling back to `INSTAGRAM_APP_SECRET` or `FACEBOOK_APP_SECRET`) and verified with `timingSafeEqual`. Signed-in UI users access local media separately through authenticated `GET /api/media/:filename`.

## ADR-007: Keep folder rotation in the existing job pipeline

- **Status:** Accepted
- **Decision:** Scan watched folders (`src/services/scanner.js`), deduplicate by SHA-256, calculate timezone/DST-aware slots (`src/services/timezone.js`), and insert ordinary `jobs` rows (`source='rotation'`) within a 72-hour rolling horizon (`src/services/rotation-planner.js`).
- **Context:** Rotation should reuse upload execution, backoff/retry logic, orchestrator gating, and attempt history rather than duplicate a second publishing pipeline.
- **Consequences:** The planner copies/reuses canonical files in `STORAGE_ROOT` tracked by `media_assets`. Shared pools reuse one copy across channels; dedicated pools assign each item once. `cleanOrphanedMedia()` deletes unreferenced `media_assets` and their files.

## ADR-008: Gate the operator application with an HTTP-only JWT cookie

- **Status:** Accepted
- **Decision:** Email/password auth (`bcryptjs`) and Google SSO (`openid,email,profile`) issue a signed JWT in an HTTP-only `SameSite=Lax` cookie (`scheduler_auth`). `REQUIRE_AUTH` defaults to `true`.
- **Context:** Scheduling, channel management, orchestrator controls, insights, and DB inspection are operator functions.
- **Consequences:** Unauthenticated visits to `/` redirect to `/login`; API calls return `401`. An initial admin is seeded from `LOGIN_EMAIL`/`LOGIN_PASSWORD` when `users` is empty. `REQUIRE_AUTH=0` disables `/` and `/api/videos` gating and admin seeding, though routes that explicitly mount `requireAuth` remain gated.

## ADR-009: Keep the admin UI dependency-light and themeable

- **Status:** Accepted
- **Decision:** Implement the interface as static HTML, CSS variables (light/dark themes persisted in `localStorage`), and vanilla browser JavaScript.
- **Context:** Express serves the UI directly without Node frontend bundling.
- **Consequences:** Hash navigation (`#desk`, `#compose`, `#bulk-upload`, `#queue`, `#history`, `#audit-log`, `#insights`, `#orchestrator`, `#review`, `#rotation`, `#media`, `#channels`, `#settings`, `#system-status`, `#explorer`) switches sections inside `public/index.html`; `public/login.html` shares the theme preference.

## ADR-010: Harden the read-only Database Explorer with isolation, redaction, and audit logging

- **Status:** Accepted
- **Decision:** Gate `/api/explorer/*` behind `requireAuth`, validate single read-only SQL statements via `src/services/sql-readonly.js`, isolate execution with strict timeouts/row caps, redact sensitive columns, and log every request to `explorer_audit`.
- **Context:** The Explorer is an operational debugging tool and must prevent writes, stacked queries, long-running query DoS, and credential leakage.
- **Consequences:** SQLite queries execute in a forked read-only child process (`src/services/sqlite-explorer-worker.js`) terminated with `SIGKILL` after `EXPLORER_QUERY_TIMEOUT_MS`; PostgreSQL queries run in `BEGIN READ ONLY` with `SET LOCAL statement_timeout`. Sensitive identifiers (`password_hash`, `access_token`, `refresh_token`, `client_secret`, etc.) are rejected in queries and masked in table views. Requests log actor, IP, outcome, row count, and SHA-256 query hash (never raw SQL).

## ADR-011: Add a deterministic Task Orchestrator above the worker queue

- **Status:** Accepted
- **Decision:** Store orchestrator mode/state/scoring rules in `orchestrator_runtime`, destination pauses in `orchestrator_channel_controls`, and decisions/interventions in `orchestrator_actions`, while keeping the existing worker (`src/services/scheduler.js`) as the sole upload executor.
- **Context:** Operators need visibility into priority scoring, risk factors, per-channel pauses, and optional approval gates (`assisted` mode) or top-N selection (`automatic` mode) without replacing the queue worker.
- **Consequences:** `monitor` mode is passive/advisory; `assisted` holds new pending jobs for operator approval (enforcing YouTube `made_for_kids`); `automatic` selects up to `maxTasksPerCycle` jobs with optional round-robin channel fairness. Workflow definitions (`orchestrator_workflows`, `job_workflow_state`) are stored and assignable, though multi-step workflow execution is not yet wired into the worker.

## ADR-012: Enforce SHA-256 asset integrity before upload

- **Status:** Accepted
- **Decision:** Compute and persist `jobs.asset_sha256` at upload intake (`src/routes/jobs.js`) and verify file existence, readability, size, and SHA-256 checksum inside `validateClaimedJob()` (`src/services/scheduler.js`) immediately before calling any provider API.
- **Context:** Staged files can be deleted, corrupted, or modified between scheduling and execution; failing early prevents wasted provider calls and quota debits.
- **Consequences:** Missing files or checksum mismatches fail jobs with `asset_unavailable:` before quota consumption. Rotation jobs compare against `media_assets.sha256`; legacy jobs without a stored hash establish one on their first successful pre-flight check.

## Known gaps and operating cautions

- App users have no ownership foreign keys to channels, accounts, jobs, or folders; authentication is an application gate rather than multi-tenant isolation, and `/api/auth/connect` + `/api/auth/register` remain open without app-admin restriction.
- `TOKEN_ENCRYPTION_KEY` is required for storing/reading provider credentials, while `JWT_SECRET` and `LOGIN_PASSWORD` still have development fallbacks in `src/config.js` that must be replaced in production.
- `secure: false` is hardcoded on some OAuth/SSO state cookies (`src/routes/auth.js`, `src/routes/session.js`), and `app.use(cors())` is permissive.
- `queries.staleUploadingJobs` and `queries.recoverStaleClaim` exist in `src/db.js` but are not yet wired into automatic crash recovery, and `orchestrator_workflows` steps are not yet executed by `src/services/scheduler.js`.
- PostgreSQL Explorer queries still use the application DB pool rather than a dedicated read-only PostgreSQL role, and `docker-compose.yml` ships example Postgres credentials.
