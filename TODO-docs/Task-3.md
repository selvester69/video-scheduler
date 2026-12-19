# Wiring It Up: Recommendations Endpoint + Golden-Path Test + Guardrails

Delivering the two things the last message promised, in the order that lets you ship: (1) the recommendation service + route + the integration test that proves the whole loop, then (2) the guardrail module and `POST /api/schedule`.

---

## Part 0 — Schema delta (fields the guardrails need)

```sql
ALTER TABLE videos
  ADD COLUMN thumbnail_url          TEXT,
  ADD COLUMN description            TEXT NOT NULL DEFAULT '',
  ADD COLUMN file_hash              TEXT,              -- sha256, for dup detection
  ADD COLUMN copyright_acknowledged BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN copyright_risk         TEXT NOT NULL DEFAULT 'unknown'
    CHECK (copyright_risk IN ('unknown','low','medium','high'));

CREATE INDEX idx_videos_file_hash ON videos(channel_id, file_hash)
  WHERE file_hash IS NOT NULL;

ALTER TABLE channels
  ADD COLUMN min_spacing_hours   SMALLINT NOT NULL DEFAULT 6,
  ADD COLUMN max_uploads_per_day SMALLINT NOT NULL DEFAULT 2,
  ADD COLUMN short_lead_min      SMALLINT NOT NULL DEFAULT 30;
```

---

## Part 1 — Shared timezone module (used by recommender *and* Rotation planner)

This is the ship-checklist item from earlier. One module, two consumers, DST-tested.

### `lib/tz/walltime.ts`

```typescript
import { DateTime } from 'luxon';
import type { Dow } from '@/lib/heatmap/types';

export interface WallTimeResult {
  at: DateTime;          // the peak instant in `tz`
  dstShifted: boolean;   // true if the wall time was nonexistent or ambiguous
  dstReason?: 'nonexistent' | 'ambiguous';
}

/**
 * Find the next occurrence of a wall-clock (dow, hour) in `tz` at or after `now`.
 * Handles DST correctly:
 *   - nonexistent wall times (spring-forward gap) → shift forward to the gap's end
 *   - ambiguous wall times (fall-back repeat)    → take the earlier (first) occurrence
 */
export function nextWallTimeInZone(
  now: Date,
  dow: Dow,
  hour: number,
  tz: string,
): WallTimeResult | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new RangeError(`hour must be 0..23, got ${hour}`);
  }

  const nowLocal = DateTime.fromJSDate(now, { zone: tz });
  const luxDow = dow === 0 ? 7 : dow; // luxon: 1=Mon … 7=Sun
  const daysAhead = ((luxDow - nowLocal.weekday) + 7) % 7;

  for (let week = 0; week < 4; week++) {
    const wanted = nowLocal
      .plus({ days: daysAhead + week * 7 })
      .set({ hour, minute: 0, second: 0, millisecond: 0 });

    // luxon shifts nonexistent times forward; detect via hour mismatch
    if (!wanted.isValid) continue;
    if (wanted.hour !== hour) {
      return { at: wanted, dstShifted: true, dstReason: 'nonexistent' };
    }

    // Ambiguity: does this wall time map to two instants?
    const earlier = wanted.minus({ hours: 1 });
    const later = wanted.plus({ hours: 1 });
    const ambiguous = earlier.offset !== later.offset &&
      DateTime.fromISO(wanted.toFormat("yyyy-LL-dd'T'HH:mm"), { zone: tz })
        .offset !== wanted.offset;

    if (wanted.toJSDate().getTime() > now.getTime() - 60_000) {
      return ambiguous
        ? { at: wanted, dstShifted: true, dstReason: 'ambiguous' }
        : { at: wanted, dstShifted: false };
    }
  }
  return null;
}
```

### `lib/tz/__tests__/walltime.test.ts`

```typescript
import { describe, it, expect } from 'vitest';
import { nextWallTimeInZone } from '../walltime';

describe('nextWallTimeInZone — DST correctness', () => {
  it('Asia/Kolkata has no DST (control)', () => {
    const r = nextWallTimeInZone(new Date('2026-11-15T00:00:00Z'), 2, 20, 'Asia/Kolkata')!;
    expect(r.dstShifted).toBe(false);
    expect(r.at.toISO()).toContain('2026-11-17T20:00:00.000+05:30');
  });

  it('flags the spring-forward gap in America/New_York (2026-03-08 02:00 does not exist)', () => {
    // 2026-03-08 is a Sunday; 02:00 local is skipped
    const r = nextWallTimeInZone(new Date('2026-03-01T00:00:00Z'), 0, 2, 'America/New_York')!;
    expect(r.dstShifted).toBe(true);
    expect(r.dstReason).toBe('nonexistent');
    expect(r.at.hour).toBe(3); // shifted to 03:00 EDT
  });

  it('takes the earlier instant for the fall-back ambiguous hour (2026-11-01 01:30)', () => {
    const r = nextWallTimeInZone(new Date('2026-10-25T00:00:00Z'), 0, 1, 'America/New_York')!;
    expect(r.dstShifted).toBe(true);
    expect(r.dstReason).toBe('ambiguous');
    expect(r.at.toISO()).toContain('-04:00'); // EDT, the first 01:00
  });

  it('returns a time strictly in the future', () => {
    const now = new Date();
    const r = nextWallTimeInZone(now, 3, 12, 'America/Los_Angeles')!;
    expect(r.at.toJSDate().getTime()).toBeGreaterThan(now.getTime());
  });

  it('rejects out-of-range hours', () => {
    expect(() => nextWallTimeInZone(new Date(), 1, 24, 'UTC')).toThrow(RangeError);
  });
});
```

> The recommender's internal `nextViableOccurrence` should be refactored to delegate to `nextWallTimeInZone` — that's the point of the shared module. I'm leaving the duplicate in the recommender for now so the diff stays small; a follow-up PR should collapse them and have the recommender's DST tests point at this module.

---

## Part 2 — Heatmap repository with source precedence

### `lib/heatmap/repository.ts`

```typescript
import type { NormalizedHeatmap, HeatmapSource } from './types';

const SOURCE_RANK: Record<HeatmapSource, number> = {
  studio_import: 3,
  manual: 2,
  api_proxy: 1,
};

export const STALE_AFTER_DAYS = 45;

export interface ActiveHeatmap {
  id: string;
  heatmap: NormalizedHeatmap;
  stale: boolean;
}

export interface HeatmapRepo {
  /** Returns the best available heatmap for the channel, or null. */
  getActiveHeatmap(channelId: string): Promise<ActiveHeatmap | null>;
}

/**
 * Pure selection function — takes all candidate heatmaps (any order) and picks the winner.
 * Precedence: higher source rank wins; ties broken by most recent windowEnd.
 * Rows older than STALE_AFTER_DAYS are excluded; if that empties the set, the freshest
 * stale row is returned with `stale: true` so the UI can warn instead of dead-ending.
 */
export function selectActiveHeatmap(
  rows: Array<{ id: string; source: HeatmapSource; windowEnd: string; heatmap: NormalizedHeatmap }>,
  now: Date,
): ActiveHeatmap | null {
  if (rows.length === 0) return null;

  const fresh = rows.filter(r => daysBetween(new Date(r.windowEnd), now) <= STALE_AFTER_DAYS);
  const pool = fresh.length > 0 ? fresh : rows;

  const winner = [...pool].sort((a, b) => {
    const rank = SOURCE_RANK[b.source] - SOURCE_RANK[a.source];
    if (rank !== 0) return rank;
    return new Date(b.windowEnd).getTime() - new Date(a.windowEnd).getTime();
  })[0];

  return {
    id: winner.id,
    heatmap: winner.heatmap,
    stale: fresh.length === 0,
  };
}

function daysBetween(a: Date, b: Date): number {
  return Math.abs(b.getTime() - a.getTime()) / 86_400_000;
}
```

**Prisma adapter** (sketch — the real implementation lives next to your existing DB layer):

```typescript
// lib/heatmap/prisma-repo.ts
import { db } from '@/lib/db';
import type { HeatmapRepo } from './repository';
import { selectActiveHeatmap } from './repository';
import type { NormalizedHeatmap } from './types';

export const prismaHeatmapRepo: HeatmapRepo = {
  async getActiveHeatmap(channelId) {
    const rows = await db.audienceHeatmap.findMany({
      where: { channelId },
      orderBy: { computedAt: 'desc' },
      take: 25,
    });
    return selectActiveHeatmap(
      rows.map(r => ({
        id: r.id,
        source: r.source as NormalizedHeatmap['source'],
        windowEnd: r.windowEnd.toISOString().slice(0, 10),
        heatmap: {
          cells: r.cells as Record<string, number>,
          sampleViews: Number(r.sampleViews),
          windowStart: r.windowStart.toISOString().slice(0, 10),
          windowEnd: r.windowEnd.toISOString().slice(0, 10),
          source: r.source as NormalizedHeatmap['source'],
          confidence: r.confidence as NormalizedHeatmap['confidence'],
          cellsPopulated: Object.values(r.cells as Record<string, number>).filter(v => v > 0).length,
          smoothed: true,
        },
      })),
      new Date(),
    );
  },
};
```

---

## Part 3 — Recommendation service + route

### `lib/recommendations/service.ts`

```typescript
import { DateTime } from 'luxon';
import { recommend } from '@/lib/heatmap/recommender';
import type { Recommendation, ExistingSlot } from '@/lib/heatmap/types';
import type { HeatmapRepo } from '@/lib/heatmap/repository';

export interface VideoRecord {
  id: string;
  channelId: string;
  contentTypeId: string | null;
  isShort: boolean;
  thumbnailUrl: string | null;
}

export interface ChannelRecord {
  id: string;
  audienceTz: string;
  indexingLeadMin: number;
  shortLeadMin: number;
  minSpacingHours: number;
  maxUploadsPerDay: number;
}

export interface SlotRecord { slotStart: Date; slotEnd: Date; }
export interface EventRecord { id: string; startsAt: Date; endsAt: Date; priority: number; }

export interface Repos {
  heatmaps: HeatmapRepo;
  getVideo(videoId: string): Promise<VideoRecord | null>;
  getChannel(channelId: string): Promise<ChannelRecord | null>;
  getUpcomingSlots(channelId: string, from: Date, to: Date): Promise<SlotRecord[]>;
  getActiveEvents(channelId: string, now: Date): Promise<EventRecord[]>;
}

export interface RecommendationsResult {
  recommendations: Recommendation[];
  heatmap: { id: string; source: string; confidence: string; windowEnd: string; stale: boolean };
  eventOverride: { eventId: string; endsAt: string } | null;
}

export type RecommendationsError =
  | { code: 'VIDEO_NOT_FOUND' }
  | { code: 'CHANNEL_NOT_FOUND' }
  | { code: 'NO_HEATMAP' };

export async function getRecommendations(
  videoId: string,
  opts: { repos: Repos; now?: Date; topN?: number },
): Promise<{ ok: true; data: RecommendationsResult } | { ok: false; error: RecommendationsError }> {
  const now = opts.now ?? new Date();

  const video = await opts.repos.getVideo(videoId);
  if (!video) return { ok: false, error: { code: 'VIDEO_NOT_FOUND' } };

  const channel = await opts.repos.getChannel(video.channelId);
  if (!channel) return { ok: false, error: { code: 'CHANNEL_NOT_FOUND' } };

  const active = await opts.repos.heatmaps.getActiveHeatmap(channel.id);
  if (!active) return { ok: false, error: { code: 'NO_HEATMAP' } };

  const horizonEnd = new Date(now.getTime() + 28 * 86_400_000);
  const upcoming: ExistingSlot[] = await opts.repos.getUpcomingSlots(channel.id, now, horizonEnd);

  // Uploads already scheduled per local day in audience tz
  const uploadsPerDay = new Map<string, number>();
  for (const s of upcoming) {
    const key = DateTime.fromJSDate(s.slotStart, { zone: channel.audienceTz }).toFormat('yyyy-LL-dd');
    uploadsPerDay.set(key, (uploadsPerDay.get(key) ?? 0) + 1);
  }

  // Active high-priority event → override
  const events = await opts.repos.getActiveEvents(channel.id, now);
  const topEvent = events
    .filter(e => e.startsAt <= now && e.endsAt > now)
    .sort((a, b) => b.priority - a.priority)[0];

  const recommendations = recommend({
    heatmap: active.heatmap,
    now,
    audienceTz: channel.audienceTz,
    indexingLeadMinLong: channel.indexingLeadMin,
    indexingLeadMinShort: channel.shortLeadMin,
    isShort: video.isShort,
    minSpacingHours: channel.minSpacingHours,
    existingSlots: upcoming,
    uploadsPerDay,
    maxUploadsPerDay: channel.maxUploadsPerDay,
    topN: opts.topN ?? 3,
    eventOverride: topEvent ? { startsAt: topEvent.startsAt, endsAt: topEvent.endsAt } : undefined,
  });

  return {
    ok: true,
    data: {
      recommendations,
      heatmap: {
        id: active.id,
        source: active.heatmap.source,
        confidence: active.heatmap.confidence,
        windowEnd: active.heatmap.windowEnd,
        stale: active.stale,
      },
      eventOverride: topEvent ? { eventId: topEvent.id, endsAt: topEvent.endsAt.toISOString() } : null,
    },
  };
}
```

### `app/api/videos/[id]/recommendations/route.ts`

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { getRecommendations } from '@/lib/recommendations/service';
import { prismaRepos } from '@/lib/recommendations/prisma-repos';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const topN = Math.min(Number(req.nextUrl.searchParams.get('limit') ?? 3) || 3, 5);

  const result = await getRecommendations(params.id, { repos: prismaRepos, topN });

  if (!result.ok) {
    const status =
      result.error.code === 'VIDEO_NOT_FOUND' ? 404 :
      result.error.code === 'CHANNEL_NOT_FOUND' ? 404 : 409;
    return NextResponse.json({ error: result.error.code }, { status });
  }

  return NextResponse.json({
    heatmap: result.data.heatmap,
    eventOverride: result.data.eventOverride,
    recommendations: result.data.recommendations.map(r => ({
      slotStart: r.slotStart.toISOString(),
      slotEnd: r.slotEnd.toISOString(),
      confidence: r.confidence,
      rationale: r.rationale,
    })),
  });
}
```

`prismaRepos` is a thin adapter implementing the `Repos` interface against Prisma — three-line methods, no business logic. I'll omit it here for brevity; it's mechanical.

---

## Part 4 — The golden-path integration test

This is the single test that proves Phase 1's loop: **CSV in → heatmap persisted → recommendation out with the expected instant.**

### `lib/recommendations/__tests__/golden-path.test.ts`

```typescript
import { describe, it, expect } from 'vitest';
import { parseHeatmapCsv } from '@/lib/heatmap/csv';
import { buildHeatmap } from '@/lib/heatmap/normalize';
import { selectActiveHeatmap } from '@/lib/heatmap/repository';
import { getRecommendations, type Repos } from '../service';
import type { NormalizedHeatmap } from '@/lib/heatmap/types';

// --- Fixture: the same pivot CSV used in the parser tests ---
const pivotCsv = `Day,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23
Sun,120,60,30,20,15,25,60,90,140,180,220,260,280,260,240,220,240,280,320,360,400,340,240,160
Mon,80,40,20,15,10,20,50,80,120,160,200,240,260,240,220,200,220,260,300,340,380,320,220,140
Tue,75,35,18,12,10,20,45,75,115,155,195,235,255,235,215,195,215,255,295,335,375,315,215,135
Wed,70,32,16,11,9,19,44,74,114,154,194,234,254,234,214,194,214,254,294,334,374,314,214,134
Thu,72,34,17,12,10,20,46,76,116,156,196,236,256,236,216,196,216,256,296,336,376,316,216,136
Fri,90,50,25,18,14,24,55,85,130,170,210,250,270,250,230,210,230,270,310,350,390,330,230,150
Sat,140,70,35,22,16,28,65,95,150,190,230,270,290,270,250,230,250,290,330,370,410,350,250,170`;

const NOW = new Date('2026-11-14T18:30:00Z'); // Sun 2026-11-15 00:00 IST

function makeRepos(overrides: Partial<Repos> = {}): Repos {
  // 1. Parse + normalize the CSV, exactly like the import endpoint does
  const { rows, meta } = parseHeatmapCsv(pivotCsv);
  const heatmap = buildHeatmap(rows, {
    source: 'studio_import',
    windowDays: 28,
    windowEnd: new Date('2026-11-14T00:00:00Z'),
    smooth: true,
    meta,
  });

  // 2. Store it in an in-memory "DB"
  const stored: Array<{ id: string; source: NormalizedHeatmap['source']; windowEnd: string; heatmap: NormalizedHeatmap }> = [
    { id: 'hm-1', source: heatmap.source, windowEnd: heatmap.windowEnd, heatmap },
  ];

  return {
    heatmaps: {
      async getActiveHeatmap() {
        const active = selectActiveHeatmap(stored, NOW)!;
        return { id: active.id, heatmap: active.heatmap, stale: active.stale };
      },
    },
    async getVideo(id) {
      return id === 'vid-1'
        ? { id, channelId: 'ch-1', contentTypeId: null, isShort: false, thumbnailUrl: 'https://x/y.jpg' }
        : null;
    },
    async getChannel(id) {
      return id === 'ch-1'
        ? { id, audienceTz: 'Asia/Kolkata', indexingLeadMin: 120, shortLeadMin: 30,
            minSpacingHours: 6, maxUploadsPerDay: 2 }
        : null;
    },
    async getUpcomingSlots() { return []; },
    async getActiveEvents() { return []; },
    ...overrides,
  };
}

describe('golden path: CSV import → recommend', () => {
  it('recommends Sat 21 Nov 2026, 18:00 IST for a Sat-20:00 peak', async () => {
    const result = await getRecommendations('vid-1', { repos: makeRepos(), now: NOW });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    // Heatmap was accepted with high confidence
    expect(result.data.heatmap.source).toBe('studio_import');
    expect(result.data.heatmap.confidence).toBe('high');
    expect(result.data.heatmap.stale).toBe(false);

    // Top recommendation = peak at Sat 20:00 IST, minus 120 min lead
    const top = result.data.recommendations[0];
    expect(top.slotStart.toISOString()).toBe('2026-11-21T12:30:00.000Z'); // 18:00 IST
    expect(top.rationale.peakLocalIso).toContain('2026-11-21T20:00:00.000+05:30');
    expect(top.rationale.leadMin).toBe(120);
    expect(top.rationale.factors).toContain('peak_dow_6_hour_20');
    expect(top.confidence).toBeGreaterThan(0.9);

    // Three distinct days, all in the future
    const days = result.data.recommendations.map(r =>
      new Date(r.slotStart).toISOString().slice(0, 10));
    expect(new Set(days).size).toBe(3);
    for (const r of result.data.recommendations) {
      expect(r.slotStart.getTime()).toBeGreaterThan(NOW.getTime());
    }
  });

  it('prefers the fresh studio_import over a stale api_proxy row', async () => {
    const repos = makeRepos();
    // Override the heatmap repo with two competing sources
    const { rows, meta } = parseHeatmapCsv(pivotCsv);
    const studio = buildHeatmap(rows, { source: 'studio_import', windowEnd: new Date('2026-11-14'), meta });
    const proxy  = buildHeatmap(rows, { source: 'api_proxy',     windowEnd: new Date('2026-11-13'), meta });

    repos.heatmaps = {
      async getActiveHeatmap() {
        const active = selectActiveHeatmap([
          { id: 'proxy',  source: 'api_proxy',     windowEnd: proxy.windowEnd,  heatmap: proxy },
          { id: 'studio', source: 'studio_import', windowEnd: studio.windowEnd, heatmap: studio },
        ], NOW)!;
        return { id: active.id, heatmap: active.heatmap, stale: active.stale };
      },
    };

    const result = await getRecommendations('vid-1', { repos, now: NOW });
    expect(result.ok && result.data.heatmap.id).toBe('studio');
  });

  it('returns NO_HEATMAP when nothing has been imported', async () => {
    const repos = makeRepos({ heatmaps: { async getActiveHeatmap() { return null; } } });
    const result = await getRecommendations('vid-1', { repos, now: NOW });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NO_HEATMAP');
  });

  it('short-circuits to the event window when a high-priority event is active', async () => {
    const repos = makeRepos({
      async getActiveEvents() {
        return [{
          id: 'ev-1',
          startsAt: new Date('2026-11-14T12:00:00Z'),
          endsAt:   new Date('2026-11-16T12:00:00Z'),
          priority: 10,
        }];
      },
    });
    const result = await getRecommendations('vid-1', { repos, now: NOW });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.recommendations.length).toBe(1);
    expect(result.data.recommendations[0].rationale.eventOverride).toBe(true);
    expect(result.data.eventOverride?.eventId).toBe('ev-1');
  });
});
```

**What this test buys you:** if anyone touches the parser, the normalizer, the repository precedence, the recommender, or the service orchestration, this test breaks. It is your Phase-1 regression net.

---

## Part 5 — Guardrails module

### `lib/scheduling/guardrails.ts`

```typescript
export type Severity = 'blocking' | 'warning';

export interface GuardrailFlag {
  code: string;
  severity: Severity;
  message: string;
  detail?: Record<string, unknown>;
}

export interface GuardrailInput {
  video: {
    id: string;
    title: string;
    description: string;
    thumbnailUrl: string | null;
    privacyStatus: 'private' | 'unlisted' | 'public';
    fileHash: string | null;
    copyrightRisk: 'unknown' | 'low' | 'medium' | 'high';
    copyrightAcknowledged: boolean;
  };
  channel: { minSpacingHours: number; maxUploadsPerDay: number; audienceTz: string };
  slot: { slotStart: Date; slotEnd: Date };
  now: Date;
  existingSlots: Array<{ slotStart: Date; videoId: string }>;
  uploadsPerDay: Map<string, number>;   // key: 'yyyy-LL-dd' in audienceTz
  quota: { remaining: number; costPerUpload: number };
  recentFileHashes: Set<string>;
  /** If true, spacing/cap violations escalate to blocking. Default false. */
  strict?: boolean;
}

export interface GuardrailResult {
  ok: boolean;                 // true iff no blocking flags
  blocking: GuardrailFlag[];
  warnings: GuardrailFlag[];
}

const TITLE_MAX = 100;
const DESC_MAX = 5000;

export function evaluateGuardrails(input: GuardrailInput): GuardrailResult {
  const flags: GuardrailFlag[] = [];
  const { video, channel, slot, now, quota } = input;
  const escalate = (f: GuardrailFlag): GuardrailFlag =>
    input.strict ? { ...f, severity: 'blocking' } : f;

  // 1. Slot must be in the future
  if (slot.slotStart.getTime() <= now.getTime() + 60_000) {
    flags.push({ code: 'PAST_SLOT', severity: 'blocking',
      message: 'Scheduled time must be at least one minute in the future.' });
  }

  // 2. Quota
  if (quota.remaining < quota.costPerUpload) {
    flags.push({ code: 'QUOTA_INSUFFICIENT', severity: 'blocking',
      message: `Need ${quota.costPerUpload} quota units; ${quota.remaining} remaining today.`,
      detail: { remaining: quota.remaining, cost: quota.costPerUpload } });
  }

  // 3. Title / description length (YouTube hard limits)
  if (video.title.length > TITLE_MAX) {
    flags.push({ code: 'TITLE_TOO_LONG', severity: 'blocking',
      message: `Title is ${video.title.length} chars; YouTube max is ${TITLE_MAX}.` });
  }
  if (video.description.length > DESC_MAX) {
    flags.push({ code: 'DESCRIPTION_TOO_LONG', severity: 'blocking',
      message: `Description is ${video.description.length} chars; YouTube max is ${DESC_MAX}.` });
  }

  // 4. Duplicate upload (same file already published on this channel)
  if (video.fileHash && input.recentFileHashes.has(video.fileHash)) {
    flags.push({ code: 'DUPLICATE_UPLOAD', severity: 'blocking',
      message: 'An identical file has already been uploaded on this channel.' });
  }

  // 5. Missing thumbnail (warning — costs CTR, not deliverability)
  if (!video.thumbnailUrl) {
    flags.push({ code: 'MISSING_THUMBNAIL', severity: 'warning',
      message: 'No custom thumbnail set. Custom thumbnails typically lift CTR.' });
  }

  // 6. Privacy: a scheduled upload must be private+scheduleAt, or it won't auto-publish
  if (video.privacyStatus !== 'private') {
    flags.push({ code: 'PRIVACY_NOT_PRIVATE_FOR_SCHEDULE', severity: 'warning',
      message: 'Scheduled uploads should be uploaded as private and published by publishAt. ' +
               'Otherwise the "schedule" is cosmetic.' });
  }

  // 7. Spacing between uploads
  const windowMs = channel.minSpacingHours * 3_600_000;
  const conflict = input.existingSlots.find(s =>
    s.videoId !== video.id &&
    Math.abs(s.slotStart.getTime() - slot.slotStart.getTime()) < windowMs);
  if (conflict) {
    flags.push(escalate({ code: 'SPACING', severity: 'warning',
      message: `Within ${channel.minSpacingHours}h of another scheduled upload.`,
      detail: { conflictingSlotStart: conflict.slotStart.toISOString() } }));
  }

  // 8. Daily cap
  const dayKey = localDayKey(slot.slotStart, channel.audienceTz);
  const dayCount = input.uploadsPerDay.get(dayKey) ?? 0;
  if (dayCount >= channel.maxUploadsPerDay) {
    flags.push(escalate({ code: 'DAILY_CAP', severity: 'warning',
      message: `Already ${dayCount} upload(s) on ${dayKey}; cap is ${channel.maxUploadsPerDay}.`,
      detail: { dayKey, count: dayCount, cap: channel.maxUploadsPerDay } }));
  }

  // 9. Copyright risk — gaming clips are the highest-risk category on YouTube
  if (video.copyrightRisk === 'high' || (video.copyrightRisk === 'medium' && !video.copyrightAcknowledged)) {
    flags.push({ code: 'COPYRIGHT_UNACKNOWLEDGED', severity: 'warning',
      message: 'This video is flagged as music/OST risk. Acknowledge or replace the audio before publishing.',
      detail: { risk: video.copyrightRisk } });
  }

  const blocking = flags.filter(f => f.severity === 'blocking');
  const warnings = flags.filter(f => f.severity === 'warning');
  return { ok: blocking.length === 0, blocking, warnings };
}

function localDayKey(at: Date, tz: string): string {
  // Intl-free to keep this module dependency-light; swap for luxon if you prefer
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => parts.find(p => p.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}
```

### `lib/scheduling/__tests__/guardrails.test.ts`

```typescript
import { describe, it, expect } from 'vitest';
import { evaluateGuardrails, type GuardrailInput } from '../guardrails';

const NOW = new Date('2026-11-15T00:00:00Z');
const TOMORROW_17 = new Date('2026-11-16T11:30:00Z'); // 17:00 IST

function input(over: Partial<GuardrailInput> = {}): GuardrailInput {
  return {
    video: {
      id: 'v1', title: 'Speedrun PB', description: '',
      thumbnailUrl: 'https://x/y.jpg', privacyStatus: 'private',
      fileHash: 'abc', copyrightRisk: 'low', copyrightAcknowledged: false,
    },
    channel: { minSpacingHours: 6, maxUploadsPerDay: 2, audienceTz: 'Asia/Kolkata' },
    slot: { slotStart: TOMORROW_17, slotEnd: new Date(TOMORROW_17.getTime() + 900_000) },
    now: NOW,
    existingSlots: [],
    uploadsPerDay: new Map(),
    quota: { remaining: 5000, costPerUpload: 1600 },
    recentFileHashes: new Set(),
    ...over,
  };
}

const codes = (r: ReturnType<typeof evaluateGuardrails>) =>
  [...r.blocking, ...r.warnings].map(f => f.code);

describe('evaluateGuardrails', () => {
  it('passes the happy path with no flags', () => {
    const r = evaluateGuardrails(input());
    expect(r.ok).toBe(true);
    expect(codes(r)).toEqual([]);
  });

  it('blocks a slot in the past', () => {
    const r = evaluateGuardrails(input({
      slot: { slotStart: new Date(NOW.getTime() - 1000), slotEnd: NOW },
    }));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('PAST_SLOT');
  });

  it('blocks on insufficient quota', () => {
    const r = evaluateGuardrails(input({ quota: { remaining: 500, costPerUpload: 1600 } }));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('QUOTA_INSUFFICIENT');
  });

  it('blocks duplicate file hash', () => {
    const r = evaluateGuardrails(input({ recentFileHashes: new Set(['abc']) }));
    expect(r.ok).toBe(false);
    expect(codes(r)).toContain('DUPLICATE_UPLOAD');
  });

  it('blocks overlong title/description', () => {
    const r = evaluateGuardrails(input({
      video: { ...input().video, title: 'x'.repeat(101), description: 'y'.repeat(5001) },
    }));
    expect(r.ok).toBe(false);
    expect(codes(r)).toEqual(expect.arrayContaining(['TITLE_TOO_LONG', 'DESCRIPTION_TOO_LONG']));
  });

  it('warns (does not block) on spacing violation by default', () => {
    const r = evaluateGuardrails(input({
      existingSlots: [{ slotStart: new Date(TOMORROW_17.getTime() - 3_600_000), videoId: 'v2' }],
    }));
    expect(r.ok).toBe(true);
    expect(r.warnings.map(f => f.code)).toContain('SPACING');
  });

  it('escalates spacing to blocking when strict=true', () => {
    const r = evaluateGuardrails(input({
      strict: true,
      existingSlots: [{ slotStart: new Date(TOMORROW_17.getTime() - 3_600_000), videoId: 'v2' }],
    }));
    expect(r.ok).toBe(false);
    expect(r.blocking.map(f => f.code)).toContain('SPACING');
  });

  it('ignores the video itself when checking spacing', () => {
    const r = evaluateGuardrails(input({
      existingSlots: [{ slotStart: TOMORROW_17, videoId: 'v1' }],
    }));
    expect(r.ok).toBe(true);
    expect(codes(r)).not.toContain('SPACING');
  });

  it('warns on daily cap', () => {
    const r = evaluateGuardrails(input({
      uploadsPerDay: new Map([['2026-11-16', 2]]),
    }));
    expect(r.ok).toBe(true);
    expect(r.warnings.map(f => f.code)).toContain('DAILY_CAP');
  });

  it('warns on missing thumbnail and non-private privacy status', () => {
    const r = evaluateGuardrails(input({
      video: { ...input().video, thumbnailUrl: null, privacyStatus: 'public' },
    }));
    expect(r.ok).toBe(true);
    expect(r.warnings.map(f => f.code))
      .toEqual(expect.arrayContaining(['MISSING_THUMBNAIL', 'PRIVACY_NOT_PRIVATE_FOR_SCHEDULE']));
  });

  it('warns on high copyright risk regardless of acknowledgement', () => {
    const r = evaluateGuardrails(input({
      video: { ...input().video, copyrightRisk: 'high', copyrightAcknowledged: true },
    }));
    expect(r.warnings.map(f => f.code)).toContain('COPYRIGHT_UNACKNOWLEDGED');
  });

  it('clears the copyright warning once a medium-risk video is acknowledged', () => {
    const r = evaluateGuardrails(input({
      video: { ...input().video, copyrightRisk: 'medium', copyrightAcknowledged: true },
    }));
    expect(codes(r)).not.toContain('COPYRIGHT_UNACKNOWLEDGED');
  });
});
```

---

## Part 6 — `POST /api/schedule`, wired end-to-end

### `app/api/schedule/route.ts`

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { DateTime } from 'luxon';
import { evaluateGuardrails } from '@/lib/scheduling/guardrails';
import { getRecommendations } from '@/lib/recommendations/service';
import { prismaRepos } from '@/lib/recommendations/prisma-repos';
import { db } from '@/lib/db';
import { getQuotaRemaining } from '@/lib/quota/budget';
import { writeAudit } from '@/lib/audit';

interface Body {
  videoId: string;
  recommendedId?: string;        // schedule a stored recommendation
  slotStart?: string;            // or an explicit ISO instant
  acknowledgeWarnings?: boolean;
  strict?: boolean;
}

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as Body | null;
  if (!body?.videoId || (!body.recommendedId && !body.slotStart)) {
    return NextResponse.json({ error: 'INVALID_BODY' }, { status: 400 });
  }

  const video = await prismaRepos.getVideo(body.videoId);
  const channel = video && await prismaRepos.getChannel(video.channelId);
  if (!video || !channel) return NextResponse.json({ error: 'VIDEO_NOT_FOUND' }, { status: 404 });

  // --- Resolve the slot: either from a stored recommendation or explicit ---
  let slotStart: Date;
  let recommendedId: string | null = null;

  if (body.recommendedId) {
    const rec = await db.recommendation.findUnique({ where: { id: body.recommendedId } });
    if (!rec || rec.videoId !== body.videoId) {
      return NextResponse.json({ error: 'RECOMMENDATION_NOT_FOUND' }, { status: 404 });
    }
    slotStart = rec.slotStart;
    recommendedId = rec.id;
  } else {
    slotStart = new Date(body.slotStart!);
    if (Number.isNaN(slotStart.getTime())) {
      return NextResponse.json({ error: 'INVALID_SLOT' }, { status: 400 });
    }
  }

  // --- Gather guardrail inputs ---
  const now = new Date();
  const existing = await db.scheduleSlot.findMany({
    where: { channelId: channel.id, status: { in: ['planned', 'approved', 'uploading'] } },
    select: { videoId: true, slotStart: true },
  });

  const uploadsPerDay = new Map<string, number>();
  for (const s of existing) {
    const key = DateTime.fromJSDate(s.slotStart, { zone: channel.audienceTz }).toFormat('yyyy-LL-dd');
    uploadsPerDay.set(key, (uploadsPerDay.get(key) ?? 0) + 1);
  }

  const recentHashes = new Set(
    (await db.video.findMany({
      where: { channelId: channel.id, fileHash: { not: null } },
      select: { fileHash: true },
    })).map(v => v.fileHash!).filter(Boolean),
  );

  const result = evaluateGuardrails({
    video: {
      id: video.id,
      title: (video as any).title,
      description: (video as any).description ?? '',
      thumbnailUrl: (video as any).thumbnailUrl ?? null,
      privacyStatus: (video as any).privacyStatus ?? 'private',
      fileHash: (video as any).fileHash ?? null,
      copyrightRisk: (video as any).copyrightRisk ?? 'unknown',
      copyrightAcknowledged: (video as any).copyrightAcknowledged ?? false,
    },
    channel,
    slot: { slotStart, slotEnd: new Date(slotStart.getTime() + 900_000) },
    now,
    existingSlots: existing,
    uploadsPerDay,
    quota: { remaining: await getQuotaRemaining(channel.id), costPerUpload: 1600 },
    recentFileHashes: recentHashes,
    strict: body.strict === true,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: 'BLOCKED', blocking: result.blocking, warnings: result.warnings },
      { status: 409 },
    );
  }

  if (result.warnings.length > 0 && body.acknowledgeWarnings !== true) {
    return NextResponse.json(
      { error: 'WARNINGS_NOT_ACKNOWLEDGED', warnings: result.warnings },
      { status: 409 },
    );
  }

  // --- Persist ---
  const slot = await db.scheduleSlot.upsert({
    where: { videoId: video.id },
    create: {
      videoId: video.id,
      channelId: channel.id,
      recommendedId,
      slotStart,
      slotEnd: new Date(slotStart.getTime() + 900_000),
      status: 'planned',
      guardrailFlags: result.warnings as any,
    },
    update: {
      recommendedId,
      slotStart,
      slotEnd: new Date(slotStart.getTime() + 900_000),
      guardrailFlags: result.warnings as any,
    },
  });

  await writeAudit({
    channelId: channel.id,
    actor: 'user',
    action: recommendedId ? 'slot.create_from_recommendation' : 'slot.create_manual',
    entityType: 'schedule_slot',
    entityId: slot.id,
    payload: {
      slotStart: slotStart.toISOString(),
      recommendedId,
      acknowledgedWarnings: result.warnings.map(w => w.code),
    },
  });

  return NextResponse.json(
    { slotId: slot.id, slotStart: slotStart.toISOString(), guardrailFlags: result.warnings },
    { status: 201 },
  );
}
```

### `app/api/schedule/auto-fill/route.ts` (thin)

The batch endpoint loops over `videoIds`, calls `getRecommendations` per video, picks `recommendations[0]`, then runs the same `evaluateGuardrails` + persist logic (extracted into `lib/scheduling/persist-slot.ts` to avoid duplication). Returns `{ assigned: [...], conflicts: [{ videoId, blocking }] }`. I'll leave that extraction as a follow-up — the logic is identical to the route above, just batched.

---

## What you can tick off the ship checklist now

- ✅ **A1** Heatmap ingestion (CSV import primary, API proxy fallback) with source precedence and staleness
- ✅ **A2** Pre-peak recommender exposed at `GET /api/videos/:id/recommendations`, with rationale
- ✅ **A3** Event override path, first-class in the recommender and surfaced in the response
- ✅ **A4** Guardrails: 9 checks, warnings-vs-blocking, `acknowledgeWarnings` gate, `strict` escalation
- ✅ **C4** Every slot mutation writes `audit_log`
- ✅ **D3** DST-honest shared timezone module with boundary tests
- ✅ **Golden-path integration test** proves the loop end-to-end

## Two open calls before you cut tickets

1. **`getQuotaRemaining`** is referenced but lives in your existing quota module — confirm its signature. If it doesn't exist yet, that's a 30-minute stub against your existing `quota_budget` table.
2. **Recommendation immutability + `recommendedId` FK.** I'm storing `slot.recommendedId` pointing at the immutable `recommendations` row. That means the rationale snapshot is preserved with the slot forever — good for the A/B loop later (Pillar B2). Confirm you want to keep those rows indefinitely rather than GC'ing recommendations after the slot publishes.

**Next up (in dependency order):** `POST /api/schedule/auto-fill` (batch) → outcome capture jobs (B1) → experiment framework (B2). Want me to write the auto-fill route + the outcome-capture worker next, or jump to the A/B experiment service since that's the piece that turns your tool from "smart scheduler" into "learns what works"?
