# Functional Requirements Specification v2 — Expanded for a 3-Platform Scope

**Scope:** YouTube, Instagram Reels, Facebook Pages only. No additional platform adapters are in scope. Depth per platform replaces breadth across platforms.

**Priority:** **P0** required baseline · **P1** high value · **P2** differentiation.

**Accuracy caveat:** Platform limits, quota costs, and API shapes change frequently. Every numeric constraint below should be treated as a *default configuration value* that is versioned, user-overridable where sensible, and verified against current platform documentation at implementation time.

---

## Module A — YouTube Integration (Deep)

### FR-A1: Multi-Account Channel Connection (P0)

- **AC:** Users can connect multiple YouTube channels, each represented as a distinct "platform account" with its own OAuth refresh token, channel ID, and quota ledger.
- **AC:** Connection flow requests the minimum required scopes (`youtube.upload`, `youtube`, `youtube.force-ssl` where comments/playlists are needed) and displays the granted scopes back to the operator.
- **AC:** Disconnecting a channel surfaces a preview of affected scheduled posts and requires an explicit choice: **hold** (posts move to a Paused state) or **fail** (posts move to Failed with reason `channel_disconnected`).

### FR-A2: Resumable Upload Protocol (P0)

- **AC:** The adapter uses YouTube's resumable upload protocol: initiate session → upload in chunks → finalize → poll processing status.
- **AC:** Upload sessions are persisted with their session URI and byte offset, so a worker restart resumes from the last acknowledged offset rather than restarting the transfer.
- **AC:** Session URIs are treated as secrets and never returned in API responses.
- **AC:** Files are streamed from the asset store; the full file is never loaded into memory.

### FR-A3: Quota Cost Accounting (P0)

- **AC:** The system maintains a versioned cost table for YouTube Data API operations. Default values at minimum:

| Operation | Default cost (units) |
| --- | --- |
| `videos.insert` | 1600 |
| `thumbnails.set` | 50 |
| `captions.insert` | 400 |
| `playlistItems.insert` | 50 |
| `videos.update` | 50 |
| `commentThreads.insert` | 50 |
| `comments.insert` | 50 |
| `videos.list` / `channels.list` | 1 |

- **AC:** The quota ledger is scoped **per Google Cloud project**, not per channel, because quota is project-level. Multiple channels sharing one project share one ledger.
- **AC:** The scheduler refuses to queue a post whose estimated total cost (upload + thumbnail + caption + playlist) exceeds the remaining daily budget, unless the post is explicitly flagged as "priority" and a reservation pool exists.
- **AC:** Every API call made by the worker debits the ledger with actual operation and timestamp; the ledger is queryable per project per day.

### FR-A4: Native Scheduled Publishing vs. System Scheduling (P0)

- **AC:** The system supports **two** YouTube scheduling modes, user-selectable per channel:
  1. **System-side scheduling** — the worker holds the video and calls `videos.insert` at the target time.
  2. **YouTube-native scheduling** — the worker uploads immediately as `private` with `status.publishAt` set, and YouTube publishes at the target time.
- **AC:** When native scheduling is used, the system records that the platform now owns the publish trigger and does **not** retry publishing at the target time. It instead verifies publication status via `videos.list` shortly after the target.
- **AC:** The UI explains the trade-off: native scheduling consumes quota early but is resilient to local worker downtime; system-side scheduling preserves quota flexibility but requires the worker to be healthy at publish time.

### FR-A5: Video Metadata Completeness (P0)

The adapter shall populate and validate the full supported metadata set:

- **AC:** `title` (≤100 characters), `description` (≤5000 characters), `tags` (total ≤500 characters), `categoryId` (validated against the current category list), `defaultLanguage`, `defaultAudioLanguage`, `recordingDate`, `license` (youtube/creativeCommon), `embeddable`, `publicStatsViewable`, `privacyStatus`.
- **AC:** **Self-declared audience (`selfDeclaredMadeForKids`) is mandatory** and must be explicitly chosen by the user per post or by a channel-level default. The post cannot enter Approved state without it.
- **AC:** Localized metadata (title/description per language) is supported for a configurable set of languages; each locale is validated independently.
- **AC:** The UI performs pre-flight validation against all of the above before allowing the post to be scheduled.

### FR-A6: Shorts Detection and Handling (P1)

- **AC:** The system flags a post as Shorts-eligible based on aspect ratio and duration against the current Shorts definition, and displays the classification to the user.
- **AC:** A user override allows forcing "treat as Shorts" or "treat as regular video."
- **AC:** The classification is stored and reported, so analytics can segment Shorts vs. long-form performance later.

### FR-A7: Thumbnail Upload as Independent Sub-Status (P0)

- **AC:** Thumbnail upload is a separate job step with its own status (`pending`, `uploaded`, `failed`).
- **AC:** Thumbnail failure does **not** fail the video publish; the video remains published and the post surfaces a `thumbnail_failed` sub-status with the platform error.
- **AC:** Thumbnail is validated pre-flight (dimensions, format, file size) against current limits.

### FR-A8: Captions / Subtitle Upload (P1)

- **AC:** Users can attach one or more caption files (language + format) to a post; the worker uploads them via `captions.insert` after the video reaches processed status.
- **AC:** Caption upload failure is a separate sub-status, does not fail the video, and consumes its own quota line item.
- **AC:** Duplicate caption uploads for the same language are blocked with a clear error.

### FR-A9: Playlist Assignment (P1)

- **AC:** A post may specify zero or more target playlists.
- **AC:** Each playlist insertion is its own job step with independent status and quota accounting; partial playlist success is reported per playlist.
- **AC:** Playlist ID validation happens pre-flight (existence + ownership).

### FR-A10: Processing Status Polling (P0)

- **AC:** After upload, the worker polls `videos.list` with `part=processingDetails,status` on a backoff schedule until terminal state.
- **AC:** Terminal states mapped explicitly: `processed` → Published; `failed` → Failed with `platform_processing_failed`; `rejected` → Failed with the platform's `rejectionReason`.
- **AC:** Polling respects quota cost (1 unit per call) and is debited to the ledger.

### FR-A11: YouTube-Specific Update Operations (P1)

- **AC:** For posts in Scheduled (system-side) state that have already uploaded, the system supports metadata updates via `videos.update` without re-uploading, subject to the platform's editable-field restrictions.
- **AC:** For YouTube-native-scheduled posts, editing metadata after upload updates the platform record directly and records the change in post history.
- **AC:** A user cannot change the video file itself after upload; they must cancel and reschedule with a new asset. This restriction is enforced in the UI.

### FR-A12: Per-Channel Publish Policy (P0)

- **AC:** Each YouTube channel has configurable policy: max uploads per day, max quota units per day reserved for it (if sharing a project with other channels), allowed publishing window in channel-local time, default privacy status, default category, default audience declaration, default playlist set.

---

## Module B — Instagram Reels Integration (Deep)

### FR-B1: Account Model and Prerequisites (P0)

- **AC:** The system only accepts Instagram **Business or Creator** accounts linked to a Facebook Page. The connection flow surfaces an actionable error if the account type is unsupported.
- **AC:** The Instagram account is represented as a platform account carrying: IG user ID, linked Page ID, Page access token reference, and the publishing-limit ledger.
- **AC:** Because Instagram tokens derive from the Facebook Page token chain, token refresh behavior is documented and monitored in the same subsystem as Facebook (Module F).

### FR-B2: Two-Phase Container Publish (P0)

- **AC:** The adapter implements the mandatory two-phase flow: **create media container** → **poll container status** → **publish container**.
- **AC:** The container ID and creation timestamp are persisted; the publish phase is a distinct job step with its own retry policy.
- **AC:** Container expiration is enforced: if a container is not published within the platform's container lifetime (default 24 hours), the system marks the step Failed with `container_expired` and does not attempt to publish.
- **AC:** Container status values are mapped explicitly: `IN_PROGRESS` → keep polling; `FINISHED` → proceed to publish; `ERROR` → Failed with platform error detail; `EXPIRED` → Failed; `PUBLISHED` → Published.

### FR-B3: Reels Media Constraints Validation (P0)

- **AC:** Pre-flight validation against configurable, current defaults:

| Constraint | Default to enforce |
| --- | --- |
| Container/format | MP4 or MOV, H.264 video, AAC audio |
| Aspect ratio | 9:16 (validated with a documented tolerance) |
| Duration | 3 s – platform max for Reels (configurable) |
| File size | platform max for Reels (configurable) |
| Caption length | ≤ 2,200 characters |
| Hashtags | ≤ 30 |

- **AC:** Validation failures are field-specific and actionable (e.g., "aspect ratio 1.91:1 is not valid for Reels; expected 9:16 within tolerance X").
- **AC:** A user may not bypass validation for hard platform constraints; soft constraints (e.g., recommended hashtag count) produce warnings only.

### FR-B4: Reels-Specific Metadata (P0)

- **AC:** The adapter supports: caption, `share_to_feed` boolean, cover image (either uploaded file or offset into the video), location tag (validated `location_id`), user tags (validated handles), and collaborators where supported.
- **AC:** **Original audio only** — the system explicitly documents that licensed music library audio is not accessible through the API, and the UI does not offer a music selection feature that would falsely imply otherwise.
- **AC:** Cover image is validated against current dimension and format constraints before container creation.

### FR-B5: Publishing Limit Ledger (P0)

- **AC:** The system maintains a rolling 24-hour publish counter per Instagram account, based on the platform's content publishing limit (default 50 posts / 24 h, configurable).
- **AC:** The scheduler blocks new scheduling beyond the limit and forecasts when the limit frees up ("next available slot at HH:MM").
- **AC:** The ledger counts only successful publishes; failed container attempts are logged separately but do not consume the publish allowance unless the platform counts them (behaviour configurable).

### FR-B6: No Native Scheduling — System Owns the Clock (P0)

- **AC:** The system documents and enforces that Instagram publication happens at the moment the publish call succeeds; there is no platform-side scheduled publish via this API path.
- **AC:** Therefore Instagram posts in Scheduled state require a healthy worker at publish time. The UI surfaces this dependency on the post detail view.
- **AC:** Missed publish (worker down past the target time) results in a configurable policy per channel: **publish-late within N minutes**, or **mark Failed and require rescheduling**.

### FR-B7: Container Failure Recovery (P1)

- **AC:** When container creation succeeds but the media never reaches `FINISHED` (stuck `IN_PROGRESS` beyond a configurable timeout), the system marks the attempt Failed with a distinct `container_stuck` class and offers a one-click "recreate container and retry."
- **AC:** Recreating a container never re-publishes an already-published container; a published container ID is recorded and blocks duplicate publish attempts.

### FR-B8: Idempotency for Publish (P0)

- **AC:** Because the publish call is not naturally idempotent, the system records the container ID and a publish-attempt idempotency key before calling publish.
- **AC:** If the publish call times out ambiguously, the worker reconciles via the account's recent media before retrying, to prevent double-posting.
- **AC:** Reconciliation outcome is logged and visible in the job detail.

### FR-B9: Reels vs. Feed Post Selection (P1)

- **AC:** The post author explicitly selects Reels or (where supported by the API path in use) a feed video post; the selection drives which validation rules apply.
- **AC:** The classification is stored and used for analytics segmentation.

---

## Module C — Facebook Pages Integration (Deep)

### FR-C1: Page Connection and Token Model (P0)

- **AC:** Users connect one or more Facebook Pages; each Page is a platform account carrying a Page ID and a Page access token reference.
- **AC:** The connection flow uses a long-lived user token to derive Page tokens, and stores the derivation timestamp so the system can reason about token longevity.
- **AC:** Page roles are read and displayed (Admin / Editor / etc.), and only Pages where the connecting user has publishing rights are offered.

### FR-C2: Video Upload with Resumable Support (P0)

- **AC:** The adapter supports chunked/resumable upload for large files, persisting upload session state so restarts resume rather than restart.
- **AC:** Non-resumable upload is used only below a configurable file-size threshold, and the choice is logged.
- **AC:** Upload completion is confirmed by polling the video object's status until processing completes; terminal states are mapped explicitly.

### FR-C3: Native Scheduled Publishing (P0)

- **AC:** Facebook supports platform-side scheduling; the system uses it when the channel policy enables it.
- **AC:** The adapter sets `published=false` and `scheduled_publish_time` (Unix timestamp) subject to the platform's allowed window (default: minimum ~10 minutes in the future, maximum ~6 months).
- **AC:** Requests outside the allowed window are rejected pre-flight with a clear message stating the valid range.
- **AC:** When native scheduling is used, the system treats the platform as the publish trigger and verifies publication shortly after the target time rather than re-publishing.

### FR-C4: Facebook Video Metadata (P0)

- **AC:** The adapter supports and validates: `title`, `description`, thumbnail (uploaded or auto-generated), captions (SRT sidecar), and audience/targeting fields where the API path supports them.
- **AC:** Thumbnail upload is a separate job step with independent sub-status, same principle as YouTube (Module A, FR-A7).
- **AC:** Caption (SRT) upload is a separate job step with independent sub-status.

### FR-C5: Facebook Reels (if in scope for the page) (P1)

- **AC:** If the connected Page supports Reels publishing, the post author can select "Facebook Reel" as the post type, which applies Reels-specific validation and the Reels publish path.
- **AC:** Reels-specific constraints (aspect ratio, duration, size) are validated against a separately maintained constraint set.

### FR-C6: Rate-Limit Accounting (P0)

- **AC:** The system tracks Facebook's Business Use Case (BUC) rate-limit consumption per Page and per app, using the platform-reported headers/limits where available and a conservative internal model where not.
- **AC:** When the remaining budget for a Page is below a configurable threshold, the scheduler deprioritizes non-priority posts for that Page and raises an alert.
- **AC:** Rate-limit exhaustion is a distinct error class with automatic retry-after handling.

### FR-C7: Page-Level Publish Policy (P0)

- **AC:** Per Page, configurable: default privacy/audience, default targeting (if used), native-scheduling on/off, max publishes per day, and whether video posts require approval (interacts with Module J).

### FR-C8: Crossposting Awareness (P2)

- **AC:** Where the platform exposes crossposting relationships, the system surfaces them read-only to the operator so they understand downstream distribution, and records that awareness in the post detail.
- **AC:** The system does not attempt to configure crossposting relationships; that remains a platform-native admin action, and the UI states this explicitly.

---

## Module D — Cross-Platform Publishing Orchestration

### FR-D1: Logical Post with Platform Variants (P0)

- **AC:** A **logical post** contains one asset reference plus one or more **platform variants** (YouTube variant, Instagram variant, Facebook variant).
- **AC:** Each variant carries its own caption, title, description, tags/hashtags, thumbnail, cover, and platform-specific fields, validated independently against its platform's constraints.
- **AC:** A variant can be excluded without deleting the logical post; exclusion is recorded in history with actor and reason.

### FR-D2: Publish Group with Per-Platform Stagger (P1)

- **AC:** Variants may be scheduled as a coordinated group with per-platform offsets (e.g., YouTube at T+0, Facebook at T+0, Instagram at T+2h to respect its publish ledger).
- **AC:** Group status is an aggregate with defined semantics: `Fully Published`, `Partially Published`, `Fully Failed`, `In Progress`, `Mixed` (some cancelled).
- **AC:** Per-variant status is always visible; the aggregate never hides a variant failure.

### FR-D3: Dependency-Aware Execution (P1)

- **AC:** Platform steps within a variant execute in a declared order with declared dependencies (e.g., YouTube: upload → processed → thumbnail → captions → playlists).
- **AC:** A failure in a step marked `blocking` halts dependent steps for that variant only; a failure in a step marked `non-blocking` (thumbnail, captions, playlists) records a sub-status and continues.
- **AC:** The step dependency graph is data-driven and configurable per platform, not hard-coded in worker logic.

### FR-D4: Partial Failure Semantics (P0)

- **AC:** Every publish attempt records a per-step outcome table (step, status, attempt count, error class, platform error payload reference, timestamps).
- **AC:** The operator can retry individual failed non-blocking steps without re-running the whole variant.
- **AC:** "Mark as published manually" is available for cases where the platform state is known to be published but the system disagrees; it requires a reason and a platform post ID/URL.

### FR-D5: Asset Readiness Check (P0)

- **AC:** Immediately before starting any variant, the system verifies the asset exists, matches its recorded checksum, and meets the variant's platform constraints.
- **AC:** A missing or mismatched asset blocks the variant with `asset_unavailable` and does **not** consume quota or count against platform publish limits.

---

## Module E — Unified Quota & Rate-Limit Management

### FR-E1: Heterogeneous Budget Models (P0)

- **AC:** The system models three distinct budget types and does not pretend they are interchangeable:

| Platform | Budget type | Default dimensions |
| --- | --- | --- |
| YouTube | Quota units per project per day | Project-scoped, resets daily |
| Instagram | Publishes per account per rolling 24 h | Account-scoped, rolling |
| Facebook | BUC rate-limit consumption per Page/app | Page- and app-scoped |

- **AC:** The scheduler consumes each budget through a platform-specific "budget provider" interface; the rest of the system reasons only in terms of `can_schedule(platform_account, post) → yes/no/reason`.

### FR-E2: Reservation and Priority Pool (P0)

- **AC:** A configurable portion of each budget is reserved for priority posts and manual interventions.
- **AC:** Priority posts draw from the reservation first; normal posts draw only from the unreserved remainder.
- **AC:** A user with the appropriate permission can promote a post to priority, with the promotion recorded in the audit log.

### FR-E3: Forecasting and Alerts (P0)

- **AC:** For each account, the system projects consumption for the remainder of the budget window based on the scheduled queue and raises alerts at configurable thresholds (e.g., 70%, 90%, projected exhaustion before window end).
- **AC:** The dashboard shows, per account: consumed, remaining, reserved, projected end-of-window consumption, and time-to-exhaustion.

### FR-E4: Cross-Account Load Balancing (P1)

- **AC:** When multiple YouTube accounts share a project and the project quota is the constraint, the scheduler distributes uploads across channels according to configured weights rather than first-come-first-served.
- **AC:** When accounts are on separate projects, the scheduler may move eligible posts to another account's channel only if the post explicitly allows channel substitution; otherwise it alerts rather than silently reassigning.

---

## Module F — Token & Auth Lifecycle

### FR-F1: Unified Token Vault (P0)

- **AC:** All platform credentials (YouTube refresh tokens, Facebook long-lived user tokens, Page access tokens, Instagram derived tokens) are encrypted at rest with a key from environment/secret store.
- **AC:** No API response ever returns a raw token; the API returns only connection status, granted scopes, issuance date, and expiry/refresh metadata where applicable.
- **AC:** Token decryption events are logged with actor (system or user) and purpose.

### FR-F2: Pre-Expiry Refresh and Validation (P0)

- **AC:** Each platform account has a token-health record updated by a periodic validation job: `valid`, `refresh_succeeded`, `refresh_failed`, `revoked`, `unknown`.
- **AC:** Refresh is attempted before expiry with a configurable lead time; refresh failure moves the account to `auth_failed`, halts new scheduling for it, and pauses (not fails) its queued jobs.
- **AC:** A channel in `auth_failed` state is prominent on the status dashboard and triggers notification per Module N.

### FR-F3: Reauthorization Flow (P0)

- **AC:** The operator can reauthorize an account in place without losing its post associations, schedules, or history.
- **AC:** Reauthorization that returns a different underlying platform account ID than the stored one is rejected with a clear error rather than silently rebinding.

### FR-F4: Scope Drift Detection (P1)

- **AC:** The system records the scopes granted at connection time and re-reads them on refresh.
- **AC:** If a required scope is missing (e.g., a user revoked comment access but publishing remains), the system degrades capabilities explicitly and reports which features are disabled, rather than failing opaquely at publish time.

---

## Module G — Content & Metadata Management

### FR-G1: Per-Platform Variant Editor (P0)

- **AC:** A single editor surface allows authoring the logical post and switching between platform variants without losing state.
- **AC:** Live character/limit counters are shown per platform field; hard limits block save, soft limits warn.
- **AC:** Fields not supported by a platform are hidden, not merely disabled, to avoid implying support.

### FR-G2: Templates with Variable Substitution (P0)

- **AC:** Templates support variables: `{title}`, `{series}`, `{episode}`, `{publish_date}`, `{channel}`, `{default_hashtags}`, and user-defined custom fields.
- **AC:** Resolution order: variant-specific → channel default → platform default → global default.
- **AC:** Template application is previewable before commit, showing the rendered result per platform.

### FR-G3: Hashtag & Tag Sets (P1)

- **AC:** Named sets with fixed or rotating modes (fixed, round-robin, random-N, weighted).
- **AC:** Per-platform application enforces that platform's hashtag/tag limits; a set that would overflow a platform is rejected pre-flight with the specific overflow count.

### FR-G4: Pre-Flight Validation Engine (P0)

- **AC:** A single validation service, backed by the platform constraint registry, runs at: save, submit-for-review, schedule, and immediately before each variant's first step.
- **AC:** Validation output is a structured list of `{field, severity (error|warning), code, message, platform}` — never a generic "validation failed."
- **AC:** Platform constraint values are versioned records with effective dates, so validation behaviour can be updated without a code deploy where the constraint is data-driven.

### FR-G5: Version History (P1)

- **AC:** Every variant edit records actor, timestamp, field, before, after.
- **AC:** Diff view between any two versions of a variant.
- **AC:** Published variants are read-only in the system except for fields the platform still permits editing (Module A, FR-A11), and all such edits are recorded.

### FR-G6: Asset Management and Deduplication (P0)

- **AC:** Content-addressed storage; identical uploads stored once and referenced by multiple posts.
- **AC:** Assets carry: original filename, checksum, duration, resolution, codec, size, uploader, upload time, retention policy, reference count.
- **AC:** Retention policy per channel: purge after N days post-successful-publish, or retain; the system refuses to purge an asset still referenced by a non-terminal post.
- **AC:** Orphan and missing-asset detection runs periodically; missing assets on scheduled posts block the variant at pre-flight with `asset_unavailable`.

### FR-G7: Thumbnail and Cover Management (P1)

- **AC:** YouTube thumbnails and Instagram/Facebook covers are managed as first-class variant fields with their own validation and their own sub-status at publish time.
- **AC:** Optional auto-selection: first frame, frame at timestamp T, or a sidecar-file convention in the source folder.
- **AC:** Platform-specific dimension and size constraints are enforced from the constraint registry.

---

## Module H — Scheduling & Calendar

### FR-H1: Calendar Views (P0)

- **AC:** Month, week, day, and agenda views; filters by channel, platform, status, owner, campaign tag.
- **AC:** Drag-and-drop reschedule with immediate re-validation; invalid drops are rejected with the specific reason and the item returns to its prior position.
- **AC:** Timezone selector with per-user default; all storage in UTC, all display in viewer timezone.

### FR-H2: Recurrence and Slot Rules (P1)

- **AC:** Recurrence: daily, weekly on selected weekdays, every N days, monthly by day-of-month or nth-weekday.
- **AC:** Slot rules: "N per week on selected weekdays at HH:MM channel-local," with a queue of videos filling slots in order.
- **AC:** Slot-skip policy configurable: skip, push to next slot, or hold for review. DST transitions have documented, tested behaviour (skipped or duplicated local hour is handled explicitly, not silently).

### FR-H3: Publish Windows and Blackouts (P2)

- **AC:** Per-channel publish windows in channel-local time; global and per-channel blackout dates (embargoes, holidays).
- **AC:** A post scheduled outside a window or inside a blackout is rejected at schedule time, not silently published late.

### FR-H4: Conflict and Cap Detection (P1)

- **AC:** Warn when two posts to the same channel are within a configurable minimum gap.
- **AC:** Warn and block when a post would exceed the channel's daily cap or the account's budget (Module E) at the scheduled time, with the conflicting constraint named.

### FR-H5: Schedule-Once, Publish-Many (P2)

- **AC:** A logical post may have multiple independent publish occurrences (re-shares), each tracked as a separate attempt with its own status and platform post ID.
- **AC:** Editing the base post prompts: update future occurrences only, or all.

---

## Module I — Users, Roles, Permissions

### FR-I1: RBAC (P0)

- **AC:** Roles: Owner, Admin, Editor, Reviewer, Viewer. Permission matrix enforced **server-side on every mutating endpoint**.
- **AC:** Matrix covers: create/edit/delete post, submit for review, approve, schedule, publish-now, manual job intervention, manage channels, manage users, view analytics, access DB explorer, manage settings.

### FR-I2: Channel Scoping (P1)

- **AC:** Users and roles can be scoped to a set of channels; scoping applies consistently to calendar, queue, post detail, API responses, and analytics.

### FR-I3: Account Lifecycle (P0)

- **AC:** Invitations with expiring tokens; self-service password reset; forced password change on first admin-created login.
- **AC:** Deactivation preserves authorship and audit history and blocks authentication; deletion is a separate, audited action that anonymizes the actor reference while preserving audit integrity.
- **AC:** Session management: list active sessions, revoke individually, configurable idle timeout.

### FR-I4: MFA (P1)

- **AC:** TOTP enrollment, recovery codes, disable-with-password.
- **AC:** Admins can enforce org-wide MFA; unenrolled users are blocked at login until enrolled.

---

## Module J — Approval Workflow

### FR-J1: Enforced Status Machine (P0)

- **AC:** States: Draft → In Review → Changes Requested → Approved → Scheduled → Publishing → Published / Partially Published / Failed / Cancelled / Paused.
- **AC:** Transitions validated server-side against a configurable state machine per channel; illegal transitions rejected.
- **AC:** Publishing is blocked unless the variant is Approved or Scheduled, per channel setting (`approval_required` on/off).

### FR-J2: Reviewer Assignment (P0)

- **AC:** One or more reviewers per logical post, assignable manually or by rule (channel, campaign tag).
- **AC:** `Changes Requested` requires a non-empty comment.

### FR-J3: Immutable Approval Trail (P0)

- **AC:** Each decision records actor, timestamp, decision, comment; trail visible on the post and exportable.

### FR-J4: External Review Links (P1)

- **AC:** Time-limited, revocable links granting read-only view plus approve/reject/comment where enabled.
- **AC:** Link access logged with IP and timestamp; expiry and revocation enforced server-side.

### FR-J5: Threaded Comments (P1)

- **AC:** Per-post threads with @mentions and mention notifications; resolvable/unresolvable state; retained after publish.

---

## Module K — Queue, Jobs, Failure Visibility

### FR-K1: Operational Queue Dashboard (P0)

- **AC:** Real-time view by state (queued, in progress, retrying, failed, succeeded) with counts, oldest-item age, next scheduled items.
- **AC:** Job detail: attempt count, last error class and message, next retry time, budget consumed, worker identity, per-step outcome table, full attempt log.
- **AC:** Filters by channel, platform, error class, date range.

### FR-K2: Manual Intervention (P0)

- **AC:** Actions: retry now, cancel, reschedule, force-skip step, mark-as-published (requires platform post ID + reason), bulk retry by filtered set.
- **AC:** Every intervention requires a reason and is audit-logged.

### FR-K3: Error Classification (P0)

- **AC:** Classes: `transient`, `budget_exhausted`, `auth_expired`, `validation_permanent`, `platform_rejected`, `asset_unavailable`, `container_expired`, `rate_limited`, `processing_failed`, `unknown`.
- **AC:** Retry policy driven by class: transient/rate-limited → exponential backoff; auth → pause channel and alert; permanent/rejected → no retry, escalate.
- **AC:** Dashboard groups failures by class.

### FR-K4: Idempotency and Reconciliation (P0)

- **AC:** Every mutating platform call carries a persisted idempotency key; retries reuse it.
- **AC:** On ambiguous timeout, the worker reconciles against platform state (video list / recent media / container status) before retrying; outcome logged.

### FR-K5: Worker Health (P0)

- **AC:** Heartbeat with configurable interval; missed heartbeats raise a `worker_stalled` alert and mark the queue as degraded on the status page.
- **AC:** On worker restart, in-flight jobs resume from persisted step state, not from the beginning.

### FR-K6: Channel Health (P1)

- **AC:** Per-channel status: `connected`, `token_expiring_soon`, `auth_failed`, `budget_limited`, `rate_limited`, `platform_suspended`. Status drives scheduler eligibility.

---

## Module L — Analytics (Deterministic Collection Only)

### FR-L1: Metric Ingestion Schedule (P1)

- **AC:** Per published post, metrics are pulled at configurable snapshots (e.g., T+1h, T+24h, T+7d, T+30d) via each platform's read API, respecting read quota (YouTube `videos.list` costs 1 unit per call and is debited to the ledger).
- **AC:** Ingestion failures are logged and retried without affecting publishing.

### FR-L2: Minimum Metric Set (P1)

- **AC:** Per platform, store and expose at minimum: views/impressions, likes, comments, shares, and engagement rate where the platform exposes it. Watch-time fields stored where available.
- **AC:** Metric availability gaps per platform are represented explicitly (null with reason), never fabricated as zero.

### FR-L3: Dashboard and Export (P1)

- **AC:** Views by channel/platform/time range; top-performing posts; volume-vs-performance table; cross-platform comparison for a selected period.
- **AC:** CSV/JSON export of raw snapshot data; all figures computed directly from stored data with no inference.

### FR-L4: Scheduled Reports (P2)

- **AC:** Configurable daily/weekly/monthly reports delivered by email or written to a configured destination, scoped by role.

---

## Module M — Comment Ingestion and Inbox (Basic)

### FR-M1: Comment Polling (P2)

- **AC:** Poll comments for published YouTube, Instagram, and Facebook posts at configurable intervals; respect read quota and rate limits.
- **AC:** Store author, text, timestamp, parent comment ID, platform comment ID, and post linkage.

### FR-M2: Unified Inbox (P2)

- **AC:** Filters: platform, channel, post, unread, replied/unreplied. Reply from the inbox via platform API; replies logged.
- **AC:** Moderation actions available only where the platform supports them, with capabilities read from the platform constraint registry.

### FR-M3: Comment-to-Draft (P2)

- **AC:** One-click create a draft "idea" record linked to the source comment; no automated processing of the comment content.

---

## Module N — Notifications

### FR-N1: Channels and Preferences (P0)

- **AC:** In-app, email (SMTP), generic webhook; per-user preferences by event type and channel.

### FR-N2: Event Coverage (P0)

- **AC:** Publish succeeded/failed (with class), submitted/approved/changes-requested, token expiring/failed, budget threshold and projected exhaustion, worker stalled, queue stalled, asset missing on scheduled post, manual intervention performed.

### FR-N3: Digests and Suppression (P1)

- **AC:** Digest mode for high-frequency events; deduplication window per event type/entity; per-user quiet hours.

---

## Module O — Audit, Compliance, Security Administration

### FR-O1: Audit Log (P0)

- **AC:** Records at minimum: auth success/failure, permission changes, post create/edit/delete, status transitions, approval decisions, manual interventions, channel connect/disconnect/reauthorize, settings changes, DB explorer queries, exports, token decryption access.
- **AC:** Each entry: actor, action, target, timestamp, source IP, outcome. Append-only; not editable via the application.

### FR-O2: Log Access and Retention (P0)

- **AC:** Filter by actor/action/target/date; export restricted to Admin; configurable retention with an enforced minimum floor.

### FR-O3: Database Explorer Hardening (P0)

- **AC:** Only allowlisted read statements accepted; statements containing write/DDL/transaction keywords rejected outright.
- **AC:** Sensitive columns (password hashes, tokens) masked by default and never returned.
- **AC:** Row limit, query timeout, mandatory query logging with executing user, dedicated permission required, and MFA-fresh session where org-wide MFA is enforced.

### FR-O4: Secret Handling (P0)

- **AC:** Tokens encrypted at rest, never returned by any API, decryption logged.
- **AC:** Upload session URIs (YouTube resumable) and container IDs treated as sensitive and handled per the same policy.

### FR-O5: Retention and Deletion (P1)

- **AC:** Admin-configurable purge of published records and assets; user anonymization preserves audit integrity.

---

## Module P — API, Webhooks, Integrations

### FR-P1: Authenticated REST API (P1)

- **AC:** Resources: logical posts, variants, schedules, channels, assets, job status, budget status, analytics snapshots.
- **AC:** Scoped tokens (read-only / read-write), per-user, expirable, revocable; rate limiting with `429` + `Retry-After`.

### FR-P2: Outbound Webhooks (P1)

- **AC:** Events: `post.published`, `variant.published`, `variant.failed`, `post.approved`, `post.scheduled`, `channel.auth_failed`, `job.retry_exhausted`, `budget.threshold_breached`.
- **AC:** HMAC-signed payloads, per-endpoint secrets, retries with backoff, dead-letter view, test-fire action.

### FR-P3: Inbound Intake (P1)

- **AC:** Upload endpoint accepting file + structured metadata, creating Draft or Scheduled per policy.
- **AC:** Drop-folder convention (per-channel directory with sidecar JSON metadata) processed by the folder watcher; rejected files written to `rejected/` with a machine-readable reason file.

### FR-P4: Calendar Feed (P2)

- **AC:** Per-channel ICS feed protected by an unguessable token URL.

---

## Module Q — Bulk Operations and Folder Automation

### FR-Q1: CSV Import/Export (P0)

- **AC:** Import with per-row validation and a dry-run preview showing created/updated/rejected before commit; downloadable row-level error report.
- **AC:** Export in the same schema for round-trip.

### FR-Q2: Bulk Edit (P1)

- **AC:** Multi-select then bulk change status/owner/reviewer/tag, bulk schedule shift, and channel reassignment where the platform permits; results report partial failures explicitly without aborting successes.

### FR-Q3: Folder Rotation Rule Engine (P1)

- **AC:** Rules define source directory, target channel(s), recurrence, template, hashtag set, timezone, conflict policy.
- **AC:** Per-rule consumed-file tracking by checksum prevents duplicate processing across restarts.
- **AC:** Dry-run mode reports the next N would-be publishes without creating posts.

### FR-Q4: Intake Validation (P0)

- **AC:** Files failing codec/container/duration/aspect constraints are quarantined with a machine-readable reason and the operator is notified; partial/corrupt uploads detected by checksum are rejected before scheduling.

---

## Module R — Administration and Settings

### FR-R1: Channel Management (P0)

- **AC:** Connect/disconnect with an explicit preview of affected posts and the hold-vs-fail choice.
- **AC:** Per-channel defaults: timezone, templates, hashtag set, daily cap, publish window, approval-required flag, native-vs-system scheduling preference (where the platform supports native scheduling).

### FR-R2: System Settings (P0)

- **AC:** Configurable: retention, notification defaults, budget reservation policy, retry parameters, rate limits, session timeouts, MFA enforcement, platform constraint registry versions.
- **AC:** Settings changes audited with effective-vs-default display.

### FR-R3: Health Endpoints (P0)

- **AC:** `/health` (liveness) and `/ready` (DB, asset store, worker heartbeat, token vault reachable).
- **AC:** Admin status page: worker heartbeat, queue depth, oldest pending age, budget snapshot per account, last successful publish per channel.

### FR-R4: Backup and Restore (P1)

- **AC:** Scriptable backup of database and asset store with integrity verification; restore includes a consistency check that reconciles non-terminal jobs against platform state.

---

## Module S — UX, Accessibility, Localization

### FR-S1: Responsive Core Workflows (P1)

- **AC:** Calendar, queue, and variant editor usable at 1024px and graceful to 768px; admin/ops views may require desktop.

### FR-S2: Accessibility Baseline (P1)

- **AC:** WCAG 2.1 AA for core workflows: keyboard alternatives to drag-and-drop, focus management in modals, labelled forms, sufficient contrast.

### FR-S3: Timezone and DST Correctness (P0)

- **AC:** UTC storage, per-user display timezone, correct DST handling for recurring schedules with documented behaviour for skipped/duplicated local times.

### FR-S4: State Coverage (P1)

- **AC:** Every list/dashboard has defined empty, error, and loading states; no blank screens on API failure.

---

## Delivery Phases (3-Platform Scope)

| Phase | Theme | Requirements |
| --- | --- | --- |
| **Phase 1 — Safe to operate as a team** | Trust, safety, and operability | A1, A2, A3, A5, A7, A10, A12 · B1, B2, B3, B5, B6, B8 · C1, C2, C3, C6, C7 · D1, D4, D5 · E1, E2, E3 · F1, F2, F3 · G1, G4, G6 · I1, I3 · J1, J2, J3 · K1, K2, K3, K4, K5 · N1, N2 · O1, O2, O3, O4 · Q1, Q4 · R1, R2, R3 · S3 |
| **Phase 2 — Depth and workflow** | Platform-specific depth, approvals, planning | A4, A6, A8, A9, A11 · B4, B7, B9 · C4, C5 · D2, D3 · E4 · F4 · G2, G3, G5, G7 · H1, H2, H4 · I2, I4 · J4, J5 · K6 · L1, L2, L3 · N3 · P1, P2, P3 · Q2, Q3 · S1, S2, S4 |
| **Phase 3 — Ecosystem** | Engagement, reporting, integration polish | H3, H5 · L4 · M1, M2, M3 · P4 · R4 |

---

## What Changed From v1

- **Removed** all additional platform adapters (TikTok, LinkedIn) and the general "Platform Capability Registry" as a breadth-enabler. The registry remains as a **constraint store** internal to the three platforms (FR-G4), not as an extension mechanism for new platforms.
- **Added** three deep platform modules (A, B, C) covering the distinct realities of each: YouTube quota units and native `publishAt`; Instagram's two-phase container flow, 24-hour container expiry, and rolling publish limit; Facebook's native `scheduled_publish_time` and BUC rate limits.
- **Replaced** the generic quota module with a heterogeneous budget model (Module E) that refuses to pretend YouTube units, Instagram publish counts, and Facebook BUC consumption are the same thing.
- **Added** token lifecycle (Module F) as its own module, because the Facebook → Page → Instagram token chain is a distinct operational hazard.
- **Added** step-level dependency and partial-failure semantics (Module D) so non-blocking steps (thumbnail, captions, playlists) don't take down a published video.
- **Added** idempotency and reconciliation requirements per platform (FR-B8, FR-K4), because none of the three publish paths is naturally idempotent.

## Traceability to the Buffer Gap Analysis

| Original gap | Now covered by |
| --- | --- |
| Platform breadth | Deliberately out of scope; depth instead |
| Team collaboration / approvals | Modules I, J |
| Content workflow (templates, validation, versioning) | Module G |
| Operational reliability (quota, retries, visibility) | Modules D, E, K |
| Analytics feedback loop | Module L |
| Engagement | Module M |
| Governance / audit / security | Module O |
| Automation at scale | Module Q |

The highest-leverage cluster remains **Phase 1**. Within it, the single most important addition compared to the current platform is the combination of **step-level partial-failure semantics (D4) + idempotency/reconciliation (K4, B8) + per-account budget forecasting (E3)**: without those three, the platform cannot safely run unattended across three platforms with different failure modes, regardless of how good the UI becomes.
