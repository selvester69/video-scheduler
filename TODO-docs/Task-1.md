# Phase 1 Spec Doc — "Scheduling Assistant & Analysis-Driven Posting"

**Status:** Draft for ticketing · **Owner:** _(you)_ · **Target:** Ship-gate loop = _recommend → execute → measure → learn_

**Stack assumptions (flag if wrong):** Next.js API routes (`/api/...`), Postgres, and a job runner for the sync pipeline. DDL below is portable Postgres; a Prisma sketch is included at the end if you're ORM-first. Your existing quota/backoff layer and Rotation planner are reused as-is — this spec **adds** the intelligence layer on top.

---

## 0. Product loop & non-goals

**The loop the product must close in Phase 1:**

```
Analytics sync → Heatmap → Recommend slot (+rationale) → Schedule w/ guardrails
      ↑                                                          ↓
   Baseline ← Post-publish scorecard ← Publish ← Outcome capture
```

**Explicit non-goals (Phase 1):** thumbnail generation/CTR image prediction, cross-creator benchmarks, competitor scraping, fully-autonomous publishing without approval.

**Hard constraint to design around (repeat from analysis):** YouTube Analytics API does **not** cleanly expose the Studio "When your viewers are on YouTube" heatmap. We derive an _hour-of-week activity proxy_ from hour-dimension reports and support **manual/CSV import** of the Studio heatmap. UI must label the source and a confidence level. Do not market this as a 1:1 Studio clone.

---

## 1. Domain model (entities)

| Entity | Purpose | Key relationships |
| --- | --- | --- |
| `channel` | Connected YouTube channel + OAuth | 1→N videos, analytics, schedules |
| `video` | Upload record (local + YouTube `videoId`) | N→1 channel; 1→1 scorecard; N→N tags |
| `content_type` | speedrun / tutorial / funny / review / short | 1→N videos; 1→N slot models |
| `audience_heatmap` | Derived hour-of-week activity, cached | N→1 channel; versioned by `source` |
| `schedule_slot` | A planned publish (recommended or manual) | N→1 video; carries recommendation snapshot |
| `recommendation` | Immutable record of a suggested slot + rationale + confidence | 1→1 slot (or 1→N candidates) |
| `publish_outcome` | Checkpointed metrics at 24h/48h/7d | 1→1 video |
| `baseline` | Rolling channel/type stats | N→1 channel, N→1 content_type |
| `content_event` | Game launch / patch / tournament window | 1→N slots (override scope) |
| `experiment` / `experiment_arm` / `experiment_assignment` | Time-slot A/B | N→1 channel; N→N videos |
| `analytics_hourly` / `analytics_daily` | Raw + rolled-up synced metrics | N→1 channel/video |
| `audit_log` | Every schedule/override/auto-adjust | polymorphic |
| `sync_state` | Incremental cursor per channel/report | 1→1 channel |

---

## 2. Database schema (Postgres DDL)

> All timestamps `TIMESTAMPTZ`. All IDs `UUID` (or keep your existing ID scheme). `CREATE EXTENSION IF NOT EXISTS pgcrypto;` for `gen_random_uuid()`.

### 2.1 Channels & videos

```sql
CREATE TABLE channels (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  yt_channel_id      TEXT UNIQUE NOT NULL,
  title              TEXT NOT NULL,
  oauth_ref          TEXT NOT NULL,              -- secret-manager pointer, NOT tokens inline
  audience_tz        TEXT NOT NULL DEFAULT 'UTC',-- IANA tz, derived or set
  indexing_lead_min  INT  NOT NULL DEFAULT 120,  -- A2 lead time, per-channel override
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE content_types (
  id    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug  TEXT UNIQUE NOT NULL,   -- 'speedrun','tutorial','funny','review','short'
  label TEXT NOT NULL
);

CREATE TABLE videos (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id      UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  yt_video_id     TEXT UNIQUE,                    -- null until uploaded
  title           TEXT NOT NULL,
  content_type_id UUID REFERENCES content_types(id),
  duration_sec    INT,
  privacy_status  TEXT NOT NULL DEFAULT 'private',-- private/unlisted/public
  uploaded_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_videos_channel_uploaded ON videos(channel_id, uploaded_at DESC);
CREATE INDEX idx_videos_type ON videos(content_type_id);
```

### 2.2 Analytics sync (raw + rollup) — Pillar D1

```sql
-- Incremental cursor so re-syncs don't refetch the whole window
CREATE TABLE sync_state (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id   UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  report_type  TEXT NOT NULL,               -- 'hourly','daily','baseline'
  cursor_date  DATE NOT NULL,               -- last complete date synced
  last_run_at  TIMESTAMPTZ,
  UNIQUE (channel_id, report_type)
);

-- Hour-of-week proxy activity (Audience Activity-style)
CREATE TABLE analytics_hourly (
  id            BIGSERIAL PRIMARY KEY,
  channel_id    UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  video_id      UUID REFERENCES videos(id) ON DELETE SET NULL,
  stat_date     DATE NOT NULL,
  hour_of_day   SMALLINT NOT NULL CHECK (hour_of_day BETWEEN 0 AND 23),
  dow           SMALLINT NOT NULL CHECK (dow BETWEEN 0 AND 6), -- 0=Sun
  views         BIGINT NOT NULL DEFAULT 0,
  impressions   BIGINT NOT NULL DEFAULT 0,
  watch_minutes BIGINT NOT NULL DEFAULT 0,
  UNIQUE (channel_id, video_id, stat_date, hour_of_day)
);
CREATE INDEX idx_ah_channel_dow ON analytics_hourly(channel_id, dow, hour_of_day);

CREATE TABLE analytics_daily (
  id            BIGSERIAL PRIMARY KEY,
  channel_id    UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  video_id      UUID REFERENCES videos(id) ON DELETE SET NULL,
  stat_date     DATE NOT NULL,
  views         BIGINT NOT NULL DEFAULT 0,
  impressions   BIGINT NOT NULL DEFAULT 0,
  ctr           NUMERIC(6,4),               -- 0.0412 = 4.12%
  avg_view_sec  INT,
  likes         INT, comments INT, shares INT,
  UNIQUE (channel_id, video_id, stat_date)
);
CREATE INDEX idx_ad_video_date ON analytics_daily(video_id, stat_date);
```

### 2.3 Derived heatmap — Pillar A1

```sql
CREATE TABLE audience_heatmap (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id    UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  source        TEXT NOT NULL CHECK (source IN ('api_proxy','studio_import','manual')),
  window_start  DATE NOT NULL,
  window_end    DATE NOT NULL,
  sample_views  BIGINT NOT NULL,
  confidence    TEXT NOT NULL CHECK (confidence IN ('low','med','high')),
  cells         JSONB NOT NULL,   -- { "1-19": 0.83, "1-20": 0.91, ... } dow-hour → normalized 0..1
  computed_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_heatmap_channel ON audience_heatmap(channel_id, computed_at DESC);
-- Confidence rule (enforced in code): high if sample_views>=5000 AND window>=28d;
-- med if >=1000; else low.
```

### 2.4 Recommendations & scheduling — Pillars A2, A4, A3

```sql
CREATE TABLE content_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id  UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('launch','patch','tournament','dlc','season')),
  starts_at   TIMESTAMPTZ NOT NULL,
  ends_at     TIMESTAMPTZ NOT NULL,     -- content window end
  priority    SMALLINT NOT NULL DEFAULT 1,
  CHECK (ends_at > starts_at)
);
CREATE INDEX idx_events_channel_window ON content_events(channel_id, starts_at, ends_at);

-- Immutable recommendation snapshot — never mutate; re-recommend = new row
CREATE TABLE recommendations (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id       UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  heatmap_id     UUID REFERENCES audience_heatmap(id),
  rank           SMALLINT NOT NULL,        -- 1..3
  slot_start     TIMESTAMPTZ NOT NULL,
  slot_end       TIMESTAMPTZ NOT NULL,
  confidence     NUMERIC(4,3) NOT NULL,    -- 0..1
  rationale      JSONB NOT NULL,           -- {peakHour, leadMin, eventOverride, factors:[...]}
  engine_version TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_rec_video ON recommendations(video_id, rank);

CREATE TABLE schedule_slots (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id         UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  channel_id       UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  recommended_id   UUID REFERENCES recommendations(id),  -- null if manual
  slot_start       TIMESTAMPTZ NOT NULL,
  slot_end         TIMESTAMPTZ NOT NULL,
  status           TEXT NOT NULL DEFAULT 'planned'
                   CHECK (status IN ('planned','approved','uploading','published','failed','canceled')),
  event_id         UUID REFERENCES content_events(id),    -- set if override active
  guardrail_flags  JSONB NOT NULL DEFAULT '[]',           -- warnings, non-blocking
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (video_id)                                        -- one active slot per video
);
CREATE INDEX idx_slots_channel_time ON schedule_slots(channel_id, slot_start);
```

### 2.5 Outcomes & baselines — Pillars B1, D2

```sql
CREATE TABLE publish_outcomes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  video_id     UUID NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
  checkpoint   TEXT NOT NULL CHECK (checkpoint IN ('24h','48h','7d')),
  captured_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  views        BIGINT, impressions BIGINT,
  ctr          NUMERIC(6,4), avg_view_sec INT,
  z_score      NUMERIC(6,3),            -- vs baseline at capture time
  percentile   SMALLINT,                -- 0..100
  UNIQUE (video_id, checkpoint)
);

CREATE TABLE baselines (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id     UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  content_type_id UUID REFERENCES content_types(id),   -- null = channel-wide
  metric         TEXT NOT NULL CHECK (metric IN ('ctr','avg_view_sec','views_24h','views_48h')),
  window_n       SMALLINT NOT NULL,      -- rolling N videos used (default 20)
  mean           NUMERIC(12,4) NOT NULL,
  stdev          NUMERIC(12,4) NOT NULL,
  computed_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (channel_id, content_type_id, metric)
);
```

### 2.6 Experiments — Pillar B2

```sql
CREATE TABLE experiments (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id   UUID NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  metric       TEXT NOT NULL DEFAULT 'avg_view_sec'
               CHECK (metric IN ('avg_view_sec','ctr','views_24h')),
  min_per_arm  SMALLINT NOT NULL DEFAULT 8,   -- hard floor: no winner below this
  status       TEXT NOT NULL DEFAULT 'running'
               CHECK (status IN ('running','completed','abandoned')),
  result       JSONB,                          -- written on completion
  started_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at     TIMESTAMPTZ
);

CREATE TABLE experiment_arms (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id UUID NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  label         TEXT NOT NULL,               -- 'A: 14:00', 'B: 18:00'
  slot_time     TIME NOT NULL,               -- local audience time
  dow_set       SMALLINT[] NOT NULL          -- {1,2,3,4,5} for weekdays
);

CREATE TABLE experiment_assignments (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  experiment_id UUID NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
  arm_id        UUID NOT NULL REFERENCES experiment_arms(id),
  video_id      UUID NOT NULL REFERENCES videos(id),
  assigned_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (experiment_id, video_id)
);
```

### 2.7 Audit — Pillar C4

```sql
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  channel_id  UUID REFERENCES channels(id) ON DELETE SET NULL,
  actor       TEXT NOT NULL,           -- user id | 'system'
  action      TEXT NOT NULL,           -- 'slot.create','rec.override','experiment.declare_winner'
  entity_type TEXT NOT NULL,
  entity_id   UUID,
  payload     JSONB NOT NULL DEFAULT '{}',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_channel_time ON audit_log(channel_id, created_at DESC);
```

---

## 3. API endpoint sketches (REST, matches your `/api/...` convention)

### Channels / analytics

```
POST /api/channels/:id/sync
  body: { report: 'hourly'|'daily'|'baseline', backfillDays?: number }
  → 202 { jobId }                       // enqueues; idempotent per (channel,report,cursor)

GET  /api/channels/:id/heatmap?window=28d
  → 200 { source, confidence, sampleViews, cells: { "1-19": 0.83, ... }, computedAt }

POST /api/channels/:id/heatmap/import
  body: { source:'studio_import', csv: <text> }   // parse Studio export
  → 201 { heatmapId, confidence }
```

### Recommendations & scheduling

```
GET  /api/videos/:id/recommendations?limit=3
  → 200 [{ rank, slotStart, slotEnd, confidence, rationale:{...} }]

POST /api/schedule
  body: {
    videoId, slotStart?, recommendedId?,
    acknowledgeWarnings?: boolean        // must be true if guardrailFlags non-empty
  }
  → 201 { slotId, guardrailFlags:[...] }   // 409 if caps violated & not acknowledged
  → 422 { errors:[{code:'SPACING', detail:'min 6h between uploads'}], guardrailFlags }

POST /api/schedule/auto-fill
  body: { channelId, videoIds:[...], respectEvents:true }
  → 200 { assigned:[{videoId, slotStart, recommendedId}], conflicts:[...] }

PATCH /api/schedule/:slotId
  body: { slotStart, reason }              // writes audit_log
  → 200 { slotId, guardrailFlags }
```

### Outcomes & experiments

```
GET  /api/videos/:id/scorecard
  → 200 { checkpoints:{ '24h':{...}, '48h':{...}, '7d':{...} }, baseline:{...} }

POST /api/experiments
  body: { channelId, name, metric, minPerArm, arms:[{label, slotTime, dowSet}] }
  → 201 { experimentId }

GET  /api/experiments/:id
  → 200 { status, arms:[{label,n,mean,sd}], result?:{effectPct, ci95, pValue, sufficientPower} }

POST /api/experiments/:id/complete     // only allowed if min_per_arm met per arm
  → 200 { result }  | 409 { error:'INSUFFICIENT_SAMPLE', shortfall:{...} }
```

### Events & audit

```
POST /api/events        GET /api/events?channelId=&from=&to=
GET  /api/audit?channelId=&limit=100
```

---

## 4. Core algorithm — Pre-peak recommender (A2)

```
recommend(video, heatmap, channel, events):
  if video.content_type has per-type heatmap with confidence >= med:
      H = per-type heatmap else H = channel heatmap
  candidates = []

  for each (dow, hour) in H.cells sorted by weight desc:
      peak_ts   = next occurrence of (dow, hour) in channel.audience_tz after now + lead
      lead_min  = channel.indexing_lead_min            // default 120
      # Shorts use a shorter lead (default 30) — separate model
      if video.type == 'short': lead_min = 30
      pub_ts    = peak_ts - lead_min minutes
      if pub_ts < now: continue                        // can't publish in the past
      score     = H.cells[dow][hour]
                * spacing_penalty(pub_ts, channel)     // 0 if violates min spacing
                * quota_penalty(pub_ts, channel)
      confidence= normalize(score, sample_views)       // low/med/high → 0..1
      candidates.append({pub_ts, score, confidence, peak_ts, lead_min})

  # Event override: if an active content_event window is open and priority high,
  # candidate list is regenerated inside the window (soonest viable slot first)
  ev = active_high_priority_event(events, now)
  if ev: candidates = slots_within(ev.starts_at, ev.ends_at, channel)
         .map(mark eventOverride=true)

  top3 = candidates.sort(score desc).take(3)
  persist recommendations (immutable, engine_version)
  return top3 with rationale {peakHour, leadMin, eventOverride, factors}
```

**Guardrail evaluation (A4)** runs on every `POST /api/schedule`:
`min_spacing_hours`, `max_uploads_per_day`, `quota_remaining`, `privacy_not_public`, `missing_thumbnail`. Non-blocking → `guardrailFlags`; blocking (quota impossible) → 409.

---

## 5. Experiment statistics (B2) — be honest, not hype

- **Unit:** one video = one observation. Metric default `avg_view_sec`; `views_24h`/`ctr` allowed.
- **Test:** Welch's t-test (unequal variance) for means; **report 95% CI and effect size**, never just a p-value. For `ctr` (proportion-like) use a two-proportion z-test.
- **Power gate:** do not declare a winner unless **each arm has ≥ `min_per_arm`** (default 8) _and_ the effect CI excludes 0. Otherwise result = `INCONCLUSIVE` and UI says "keep collecting."
- **Confounding warning (must surface in UI):** time-of-day is confounded with day-of-week and content type — **stratify assignments by content_type** where possible, and require arms to share the same `dow_set`.
- Log the winner as a `baseline`/per-type slot update only after human confirmation (write `audit_log`).

---

## 6. Sync pipeline (D1) — job contract

```
hourly: for each active channel (jittered):
   pull YouTube Analytics hour-dimension report since sync_state.cursor
   upsert analytics_hourly ; advance cursor
recompute:
   rebuild audience_heatmap (window 28d) ; recompute baselines (rolling 20 videos)
daily 03:00 channel-local:
   capture publish_outcomes at 24h/48h/7d checkpoints for due videos
   recompute z_scores/percentiles
on upload success:
   schedule outcome capture jobs at +24h/+48h/+7d
```

Idempotency: every upsert keyed by natural key; cursor advances **only** on full success (your existing backoff handles `429`/`403`).

---

## 7. Ship checklist (definition of done)

- [ ] Channel connect + first heatmap (API proxy **or** Studio import) renders with confidence label
- [ ] Recommender returns 3 ranked slots with rationale for any queued video
- [ ] Scheduling enforces spacing/day-cap/quota; warns without blocking; all overrides audited
- [ ] Auto-fill batch produces conflict-free schedule
- [ ] Event window overrides default slot, visibly labeled
- [ ] 24h/48h/7d scorecards auto-capture vs rolling baseline
- [ ] One A/B experiment runnable end-to-end, refuses to declare winner below `min_per_arm`
- [ ] All schedule mutations in `audit_log`; failed uploads alert (email/webhook)
- [ ] Timezone/DST handled by one shared module used by recommender **and** Rotation planner (unit-tested around DST boundaries)

---

## 8. Prisma sketch (if you're ORM-first)

```prisma
model Channel {
  id               String   @id @default(uuid())
  ytChannelId      String   @unique
  title            String
  audienceTz       String   @default("UTC")
  indexingLeadMin  Int      @default(120)
  videos           Video[]
  heatmaps         AudienceHeatmap[]
  slots            ScheduleSlot[]
  events           ContentEvent[]
  experiments      Experiment[]
  @@map("channels")
}

model Video {
  id            String   @id @default(uuid())
  channelId     String
  channel       Channel  @relation(fields: [channelId], references: [id])
  ytVideoId     String?  @unique
  title         String
  contentTypeId String?
  slot          ScheduleSlot?
  outcomes      PublishOutcome[]
  recs          Recommendation[]
  @@index([channelId, uploadedAt])
  @@map("videos")
}
// ...AudienceHeatmap (cells Json), Recommendation (rationale Json),
// ScheduleSlot (guardrailFlags Json), PublishOutcome, Baseline,
// Experiment, ExperimentArm, ExperimentAssignment, ContentEvent, AuditLog, SyncState
```

---

Two things worth deciding **before** ticketing: (1) whether Phase 1 derives heatmaps purely from API hour-proxy _or_ leads with Studio CSV import for accuracy (I'd lead with import + proxy fallback — cheaper and more honest); (2) your `engine_version` string and whether re-recommendations are immutable-only (recommended: yes, keeps the A/B data clean).

Want me to (a) convert this into a ticket-ready backlog with estimates and dependencies, or (b) write the actual recommender + guardrail module with unit tests against fixture heatmaps? Either is a natural next step.
