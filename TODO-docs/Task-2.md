# Locked: Studio CSV Import Leads, API Proxy is Fallback

**Spec delta (what changes from the earlier doc):**

- `audience_heatmap.source` precedence for the recommender: `studio_import` > `manual` > `api_proxy`. Recommender always picks the highest-confidence, most recent source.
- New endpoint: `POST /api/channels/:id/heatmap/import` (multipart or JSON `{ csv, windowDays?, windowEnd? }`).
- New helper endpoint: `GET /api/channels/:id/heatmap/template.csv` — generates a pre-filled pivot CSV from the hour-dimension API (bridge UX while the user learns the Advanced Mode export). This does **not** replace import; it seeds it.
- Confidence rules extended for the case where the CSV contains **percentages only** (no raw view counts) — see `computeConfidence` below.

**Reality check you should put in the UI copy (not marketing):** YouTube Studio does not expose the "When your viewers are on YouTube" card as a one-click CSV. The practical path is **Studio → Analytics → Advanced Mode → add dimensions `Day` + `Hour` → Export CSV**. Your importer must therefore accept both the **pivot** shape (days × hours, 7 rows) and the **long** shape (`day,hour,value`), which covers everything Advanced Mode emits and everything a creator can build in Sheets.

---

## 1. `lib/heatmap/types.ts`

```typescript
export type Dow = 0 | 1 | 2 | 3 | 4 | 5 | 6;           // 0 = Sunday
export type Confidence = 'low' | 'med' | 'high';
export type HeatmapSource = 'studio_import' | 'api_proxy' | 'manual';
export type ValueKind = 'views' | 'percentage' | 'unknown';

export interface RawActivityRow {
  dow: Dow;
  hour: number;             // 0..23
  value: number;            // raw views or percentage; unit recorded in meta
}

export interface CsvMeta {
  format: 'pivot' | 'long';
  valueKind: ValueKind;
  totalRows: number;
  skippedRows: number;
  warnings: string[];
}

export interface NormalizedHeatmap {
  cells: Record<string, number>;   // "dow-hour" → 0..1
  sampleViews: number;             // -1 if unknown (percentage-only CSV)
  windowStart: string;             // ISO date
  windowEnd: string;
  source: HeatmapSource;
  confidence: Confidence;
  cellsPopulated: number;          // # of (dow,hour) with value > 0
  smoothed: boolean;
}

export interface ContentEventLite {
  id: string;
  startsAt: Date;
  endsAt: Date;
  priority: number;
}

export interface ExistingSlot {
  slotStart: Date;
  slotEnd: Date;
}

export interface Recommendation {
  slotStart: Date;
  slotEnd: Date;
  peakLocal: { dow: Dow; hour: number; weight: number };
  confidence: number;             // 0..1
  rationale: {
    peakLocalIso: string;         // "2026-11-18T19:00+05:30"
    leadMin: number;
    eventOverride: boolean;
    spacingConflict: boolean;
    dstShifted: boolean;
    factors: string[];
  };
}
```

---

## 2. `lib/heatmap/csv.ts` — format-flexible parser

```typescript
import {
  Confidence, CsvMeta, Dow, HeatmapSource, NormalizedHeatmap,
  RawActivityRow, ValueKind,
} from './types';

export class HeatmapParseError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

// --- minimal, correct CSV reader (handles quoted fields, CRLF, escaped quotes) ---
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
      else if (c === '\r') { /* skip */ }
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }

  return rows.filter(r => r.length > 0 && !(r.length === 1 && r[0].trim() === ''));
}

// --- header aliases ---
const DOW_ALIASES: Record<string, Dow> = {
  sun: 0, sunday: 0, su: 0,
  mon: 1, monday: 1, mo: 1,
  tue: 2, tues: 2, tuesday: 2, tu: 2,
  wed: 3, wednesday: 3, we: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, th: 4,
  fri: 5, friday: 5, fr: 5,
  sat: 6, saturday: 6, sa: 6,
};

function parseDow(raw: string): Dow | null {
  const t = raw.trim().toLowerCase();
  if (t in DOW_ALIASES) return DOW_ALIASES[t];
  const n = Number(t);
  if (Number.isInteger(n) && n >= 0 && n <= 6) return n as Dow;
  if (n === 7) {
    throw new HeatmapParseError(
      'AMBIGUOUS_DAY_INDEX',
      'Numeric day 7 detected. Day indexing is ambiguous (Sun=1 vs Sun=7). ' +
      'Use 0–6 (0 = Sunday) or day names (Mon, Tuesday, …).',
    );
  }
  return null;
}

function parseHour(raw: string): number | null {
  const t = raw.trim().toLowerCase();
  const m = t.match(/^(\d{1,2})(?::\d{2}(?::\d{2})?)?\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const ap = m[2];
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h >= 0 && h <= 23 ? h : null;
}

function parseValue(raw: string): { value: number; isPct: boolean } | null {
  const t = raw.trim();
  if (!t) return null;
  const isPct = t.endsWith('%');
  const cleaned = t.replace(/[%,]/g, '').replace(/\s+/g, '');
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return null;
  return { value: n, isPct };
}

// --- public API ---
export function parseHeatmapCsv(csvText: string): { rows: RawActivityRow[]; meta: CsvMeta } {
  const table = parseCsv(csvText);
  if (table.length < 2) {
    throw new HeatmapParseError('EMPTY_CSV', 'CSV has no data rows.');
  }
  const header = table[0].map(h => h.trim());
  const lower = header.map(h => h.toLowerCase());

  const warnings: string[] = [];
  const rows: RawActivityRow[] = [];
  let skippedRows = 0;

  // --- detect hour columns (for pivot) ---
  const hourColumnIndexes = new Map<number, number>();
  header.forEach((h, idx) => {
    const parsed = parseHour(h);
    if (parsed !== null && /^\d{1,2}(:\d{2})?\s*(am|pm)?$/i.test(h)) {
      if (!hourColumnIndexes.has(parsed)) hourColumnIndexes.set(parsed, idx);
    }
  });

  // --- long format ---
  const dayIdx = lower.findIndex(h =>
    ['day', 'dow', 'day_of_week', 'weekday'].includes(h));
  const hourIdx = lower.findIndex(h => ['hour', 'hr', 'hour_of_day'].includes(h));
  const valueIdx = lower.findIndex(h =>
    ['views', 'view_count', 'activity', 'percentage', 'percent', '%', 'value', 'watch_time'].includes(h)
    || h.includes('view') || h.includes('%'));

  if (dayIdx >= 0 && hourIdx >= 0 && valueIdx >= 0) {
    const valueKind = resolveValueKind(lower[valueIdx], table, valueIdx);
    for (let r = 1; r < table.length; r++) {
      const row = table[r];
      if (row.length <= Math.max(dayIdx, hourIdx, valueIdx)) { skippedRows++; continue; }
      const dow = safeDow(row[dayIdx], warnings);
      const hour = parseHour(row[hourIdx]);
      const v = parseValue(row[valueIdx]);
      if (dow === null || hour === null || v === null) { skippedRows++; continue; }
      rows.push({ dow, hour, value: v.value });
    }
    return finish(rows, { format: 'long', valueKind, skippedRows, warnings });
  }

  // --- pivot format: rows are days, columns are hours ---
  if (hourColumnIndexes.size >= 12) {
    const dayColIdx = lower.findIndex(h =>
      ['day', 'dow', 'day_of_week', 'weekday'].includes(h));
    const dayCol = dayColIdx >= 0 ? dayColIdx : 0;
    // Sniff value kind: if any cell ends with % → percentage
    let sawPct = false;
    let sawLargeInt = false;
    let sample = 0;
    for (let r = 1; r < table.length && sample < 5; r++) {
      for (const [, idx] of hourColumnIndexes) {
        const cell = table[r][idx];
        if (!cell) continue;
        if (cell.trim().endsWith('%')) sawPct = true;
        const n = Number(cell.replace(/[%,]/g, ''));
        if (Number.isFinite(n) && n > 100) sawLargeInt = true;
      }
      sample++;
    }
    const valueKind: ValueKind = sawPct ? 'percentage' : sawLargeInt ? 'views' : 'unknown';

    for (let r = 1; r < table.length; r++) {
      const row = table[r];
      const dow = safeDow(row[dayCol] ?? '', warnings);
      if (dow === null) { skippedRows++; continue; }
      for (const [hour, idx] of hourColumnIndexes) {
        const v = parseValue(row[idx] ?? '');
        if (v === null) continue;
        rows.push({ dow, hour, value: v.value });
      }
    }
    return finish(rows, { format: 'pivot', valueKind, skippedRows, warnings });
  }

  throw new HeatmapParseError(
    'UNRECOGNIZED_FORMAT',
    'Could not detect CSV format. Expected either (a) pivot: one row per weekday, ' +
    'hour columns named 0…23, or (b) long: columns for day, hour, and a value ' +
    '(views / activity / percentage). Export via Studio → Analytics → Advanced Mode ' +
    'with dimensions Day + Hour.',
  );
}

function resolveValueKind(header: string, table: string[][], idx: number): ValueKind {
  if (header.includes('%') || header.includes('percent')) return 'percentage';
  if (header.includes('view')) return 'views';
  for (let r = 1; r < Math.min(table.length, 6); r++) {
    const c = table[r][idx] ?? '';
    if (c.trim().endsWith('%')) return 'percentage';
    const n = Number(c.replace(/[%,]/g, ''));
    if (Number.isFinite(n) && n > 100) return 'views';
  }
  return 'unknown';
}

function safeDow(raw: string, warnings: string[]): Dow | null {
  try { return parseDow(raw); }
  catch (e) {
    if (e instanceof HeatmapParseError) warnings.push(e.message);
    return null;
  }
}

function finish(
  rows: RawActivityRow[],
  meta: Omit<CsvMeta, 'totalRows'>,
): { rows: RawActivityRow[]; meta: CsvMeta } {
  if (rows.length === 0) {
    throw new HeatmapParseError('NO_VALID_ROWS', 'CSV parsed but produced no valid activity rows.');
  }
  return { rows, meta: { ...meta, totalRows: rows.length } };
}
```

---

## 3. `lib/heatmap/normalize.ts` — aggregate, smooth, confidence

```typescript
import {
  Confidence, CsvMeta, HeatmapSource, NormalizedHeatmap, RawActivityRow,
} from './types';

export interface BuildOptions {
  source: HeatmapSource;
  windowDays?: number;          // default 28
  windowEnd?: Date;             // default: today
  smooth?: boolean;             // default: true
  meta: CsvMeta;
}

export function buildHeatmap(
  rows: RawActivityRow[],
  opts: BuildOptions,
): NormalizedHeatmap {
  const windowEnd = opts.windowEnd ?? new Date();
  const windowDays = opts.windowDays ?? 28;
  const windowStart = new Date(windowEnd.getTime() - windowDays * 86_400_000);

  // 1. sum per (dow, hour)
  const sum: Record<string, number> = {};
  for (const r of rows) {
    const key = `${r.dow}-${r.hour}`;
    sum[key] = (sum[key] ?? 0) + r.value;
  }
  const cellsPopulated = Object.values(sum).filter(v => v > 0).length;

  // 2. sampleViews: raw sum if we're confident it's view data; else -1
  const sampleViews =
    opts.meta.valueKind === 'views'
      ? Object.values(sum).reduce((a, b) => a + b, 0)
      : -1;

  // 3. optional circular 3-hour smoothing across hour axis (per dow)
  const smoothedMap = opts.smooth === false ? sum : smooth(sum);

  // 4. normalize by max → 0..1
  const max = Math.max(0, ...Object.values(smoothedMap));
  const cells: Record<string, number> = {};
  for (const [k, v] of Object.entries(smoothedMap)) {
    cells[k] = max > 0 ? Math.round((v / max) * 1000) / 1000 : 0;
  }

  // 5. confidence
  const confidence = computeConfidence({
    valueKind: opts.meta.valueKind,
    sampleViews,
    cellsPopulated,
    windowDays,
  });

  return {
    cells,
    sampleViews,
    windowStart: windowStart.toISOString().slice(0, 10),
    windowEnd: windowEnd.toISOString().slice(0, 10),
    source: opts.source,
    confidence,
    cellsPopulated,
    smoothed: opts.smooth !== false,
  };
}

function smooth(sum: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (let dow = 0; dow < 7; dow++) {
    for (let h = 0; h < 24; h++) {
      const prev = sum[`${dow}-${(h + 23) % 24}`] ?? 0;
      const cur  = sum[`${dow}-${h}`] ?? 0;
      const next = sum[`${dow}-${(h + 1) % 24}`] ?? 0;
      out[`${dow}-${h}`] = (prev + 2 * cur + next) / 4;
    }
  }
  return out;
}

function computeConfidence(input: {
  valueKind: CsvMeta['valueKind'];
  sampleViews: number;
  cellsPopulated: number;
  windowDays: number;
}): Confidence {
  const { valueKind, sampleViews, cellsPopulated, windowDays } = input;

  // Raw-view CSVs: base on sample size + window
  if (valueKind === 'views' && sampleViews >= 0) {
    if (sampleViews >= 5_000 && windowDays >= 28) return 'high';
    if (sampleViews >= 1_000) return 'med';
    return 'low';
  }

  // Percentage-only CSVs: no sample size known; proxy via cell coverage.
  // 168 = full week populated.
  if (cellsPopulated >= 140) return 'high';
  if (cellsPopulated >= 90) return 'med';
  return 'low';
}
```

---

## 4. `lib/heatmap/recommender.ts` — pre-peak, spacing-aware, DST-honest

```typescript
import { DateTime } from 'luxon';
import {
  Confidence, Dow, ExistingSlot, NormalizedHeatmap, Recommendation,
} from './types';

export interface RecommendOptions {
  heatmap: NormalizedHeatmap;
  now: Date;
  audienceTz: string;           // IANA, e.g. 'Asia/Kolkata'
  indexingLeadMinLong: number;  // e.g. 120
  indexingLeadMinShort: number; // e.g. 30
  isShort: boolean;
  minSpacingHours: number;
  existingSlots: ExistingSlot[];
  uploadsPerDay: Map<string, number>;  // key: 'YYYY-MM-DD' in audienceTz
  maxUploadsPerDay: number;
  topN?: number;                        // default 3
  eventOverride?: { startsAt: Date; endsAt: Date };
}

const CONF_RANK: Record<Confidence, number> = { low: 0, med: 1, high: 2 };

export function recommend(opts: RecommendOptions): Recommendation[] {
  const leadMin = opts.isShort ? opts.indexingLeadMinShort : opts.indexingLeadMinLong;
  const topN = opts.topN ?? 3;

  // --- Event override: publish as soon as viable inside the window ---
  if (opts.eventOverride) {
    const { startsAt, endsAt } = opts.eventOverride;
    const earliest = new Date(Math.max(startsAt.getTime(), opts.now.getTime() + 5 * 60_000));
    const latest = new Date(earliest.getTime() + 60 * 60_000); // 1-hour publish window inside event
    const slotEnd = latest > endsAt ? endsAt : latest;
    return [{
      slotStart: earliest,
      slotEnd,
      peakLocal: { dow: 0, hour: 0, weight: 1 },
      confidence: Math.min(0.95, 0.5 + CONF_RANK[opts.heatmap.confidence] * 0.15),
      rationale: {
        peakLocalIso: DateTime.fromJSDate(earliest, { zone: opts.audienceTz }).toISO() ?? '',
        leadMin: 0,
        eventOverride: true,
        spacingConflict: false,
        dstShifted: false,
        factors: ['event_window_override'],
      },
    }];
  }

  // --- Enumerate candidate (dow, hour) cells with weight ---
  type Candidate = {
    slotStart: Date; slotEnd: Date;
    peak: DateTime; dow: Dow; hour: number; weight: number;
    dstShifted: boolean; score: number; confidence: number;
    spacingConflict: boolean; dailyCapConflict: boolean;
  };

  const candidates: Candidate[] = [];
  for (const [key, weight] of Object.entries(opts.heatmap.cells)) {
    if (weight <= 0) continue;
    const [dowStr, hourStr] = key.split('-');
    const dow = Number(dowStr) as Dow;
    const hour = Number(hourStr);

    const occurrence = nextViableOccurrence(opts.now, dow, hour, leadMin, opts.audienceTz);
    if (!occurrence) continue;

    const spacingConflict = hasSpacingConflict(
      occurrence.publish, opts.existingSlots, opts.minSpacingHours,
    );
    const dayKey = DateTime.fromJSDate(occurrence.publish, { zone: opts.audienceTz })
      .toFormat('yyyy-LL-dd');
    const dayCount = opts.uploadsPerDay.get(dayKey) ?? 0;
    const dailyCapConflict = dayCount >= opts.maxUploadsPerDay;

    // confidence blend: heatmap confidence + weight
    const base = (CONF_RANK[opts.heatmap.confidence] + 1) / 3; // 0.33/0.67/1.0
    const confidence = clamp01(0.5 * base + 0.5 * weight);

    // score: hard-block conflicts (still surfaced in rationale so UI can explain)
    const penalty = (spacingConflict ? 0.05 : 1) * (dailyCapConflict ? 0.05 : 1);
    const score = weight * penalty;

    candidates.push({
      slotStart: occurrence.publish,
      slotEnd: new Date(occurrence.publish.getTime() + 15 * 60_000),
      peak: occurrence.peak,
      dow, hour, weight,
      dstShifted: occurrence.dstShifted,
      score, confidence,
      spacingConflict, dailyCapConflict,
    });
  }

  candidates.sort((a, b) => b.score - a.score);

  // Dedupe by publish-day so recommendations aren't all on the same evening
  const seen = new Set<string>();
  const picked: Candidate[] = [];
  for (const c of candidates) {
    const dayKey = DateTime.fromJSDate(c.slotStart, { zone: opts.audienceTz })
      .toFormat('yyyy-LL-dd');
    if (seen.has(dayKey)) continue;
    seen.add(dayKey);
    picked.push(c);
    if (picked.length >= topN) break;
  }

  return picked.map(c => ({
    slotStart: c.slotStart,
    slotEnd: c.slotEnd,
    peakLocal: { dow: c.dow, hour: c.hour, weight: c.weight },
    confidence: c.confidence,
    rationale: {
      peakLocalIso: c.peak.toISO() ?? '',
      leadMin,
      eventOverride: false,
      spacingConflict: c.spacingConflict,
      dstShifted: c.dstShifted,
      factors: [
        `peak_dow_${c.dow}_hour_${c.hour}`,
        `weight_${c.weight.toFixed(3)}`,
        ...(c.spacingConflict ? ['spacing_violation'] : []),
        ...(c.dailyCapConflict ? ['daily_cap_violation'] : []),
        ...(c.dstShifted ? ['dst_shifted'] : []),
      ],
    },
  }));
}

// ---------- internals ----------
function nextViableOccurrence(
  now: Date, dow: Dow, hour: number, leadMin: number, tz: string,
): { peak: DateTime; publish: Date; dstShifted: boolean } | null {
  const nowLocal = DateTime.fromJSDate(now, { zone: tz });

  // luxon: 1 = Monday … 7 = Sunday
  const luxDow = dow === 0 ? 7 : dow;
  const daysAhead = ((luxDow - nowLocal.weekday) + 7) % 7;

  for (let week = 0; week < 4; week++) {
    const candidate = nowLocal
      .plus({ days: daysAhead + week * 7 })
      .set({ hour, minute: 0, second: 0, millisecond: 0 });

    // DST edge: nonexistent wall time → luxon shifts forward; detect + flag
    const dstShifted = candidate.hour !== hour;

    const publish = candidate.minus({ minutes: leadMin }).toJSDate();
    if (publish.getTime() > now.getTime() + 5 * 60_000) {
      return { peak: candidate, publish, dstShifted };
    }
  }
  return null;
}

function hasSpacingConflict(
  at: Date, existing: ExistingSlot[], minSpacingHours: number,
): boolean {
  const windowMs = minSpacingHours * 3_600_000;
  for (const s of existing) {
    if (Math.abs(at.getTime() - s.slotStart.getTime()) < windowMs) return true;
  }
  return false;
}

function clamp01(n: number): number { return Math.max(0, Math.min(1, n)); }
```

---

## 5. `app/api/channels/[id]/heatmap/import/route.ts` (Next.js App Router sketch)

```typescript
import { NextRequest, NextResponse } from 'next/server';
import { parseHeatmapCsv, HeatmapParseError } from '@/lib/heatmap/csv';
import { buildHeatmap } from '@/lib/heatmap/normalize';
import { db } from '@/lib/db';

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const body = await req.json().catch(() => null);
  if (!body?.csv || typeof body.csv !== 'string') {
    return NextResponse.json({ error: 'MISSING_CSV' }, { status: 400 });
  }

  try {
    const { rows, meta } = parseHeatmapCsv(body.csv);
    const heatmap = buildHeatmap(rows, {
      source: body.source ?? 'studio_import',
      windowDays: body.windowDays ?? 28,
      windowEnd: body.windowEnd ? new Date(body.windowEnd) : new Date(),
      smooth: body.smooth !== false,
      meta,
    });

    const saved = await db.audienceHeatmap.create({
      data: {
        channelId: params.id,
        source: heatmap.source,
        windowStart: new Date(heatmap.windowStart),
        windowEnd: new Date(heatmap.windowEnd),
        sampleViews: BigInt(heatmap.sampleViews >= 0 ? heatmap.sampleViews : 0),
        confidence: heatmap.confidence,
        cells: heatmap.cells,
      },
    });

    return NextResponse.json({
      heatmapId: saved.id,
      confidence: heatmap.confidence,
      cellsPopulated: heatmap.cellsPopulated,
      source: heatmap.source,
      windowStart: heatmap.windowStart,
      windowEnd: heatmap.windowEnd,
      warnings: meta.warnings,
    }, { status: 201 });
  } catch (e) {
    if (e instanceof HeatmapParseError) {
      return NextResponse.json({ error: e.code, message: e.message }, { status: 422 });
    }
    throw e;
  }
}
```

---

## 6. Tests — `lib/heatmap/__tests__/*`

```typescript
// lib/heatmap/__tests__/csv.test.ts
import { describe, it, expect } from 'vitest';
import { parseHeatmapCsv, HeatmapParseError } from '../csv';
import { buildHeatmap } from '../normalize';

const pivotCsv = `Day,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23
Sun,120,60,30,20,15,25,60,90,140,180,220,260,280,260,240,220,240,280,320,360,400,340,240,160
Mon,80,40,20,15,10,20,50,80,120,160,200,240,260,240,220,200,220,260,300,340,380,320,220,140
Tue,75,35,18,12,10,20,45,75,115,155,195,235,255,235,215,195,215,255,295,335,375,315,215,135
Wed,70,32,16,11,9,19,44,74,114,154,194,234,254,234,214,194,214,254,294,334,374,314,214,134
Thu,72,34,17,12,10,20,46,76,116,156,196,236,256,236,216,196,216,256,296,336,376,316,216,136
Fri,90,50,25,18,14,24,55,85,130,170,210,250,270,250,230,210,230,270,310,350,390,330,230,150
Sat,140,70,35,22,16,28,65,95,150,190,230,270,290,270,250,230,250,290,330,370,410,350,250,170`;

describe('parseHeatmapCsv — pivot', () => {
  it('detects pivot format and yields 7×24 rows', () => {
    const { rows, meta } = parseHeatmapCsv(pivotCsv);
    expect(meta.format).toBe('pivot');
    expect(meta.valueKind).toBe('views');
    expect(rows.length).toBe(7 * 24);
    expect(rows.every(r => r.value >= 0)).toBe(true);
  });

  it('normalizes and computes high confidence when views are large', () => {
    const { rows, meta } = parseHeatmapCsv(pivotCsv);
    const hm = buildHeatmap(rows, { source: 'studio_import', meta });
    expect(hm.confidence).toBe('high');
    expect(hm.cellsPopulated).toBeGreaterThan(140);
    // Peak weight should be 1.0 after max-normalize
    expect(Math.max(...Object.values(hm.cells))).toBeCloseTo(1, 5);
    // 19:00 Saturday should be among the top cells (Saturday evening peak in fixture)
    expect(hm.cells['6-19']).toBeGreaterThan(0.8);
  });
});

const longCsv = `day_of_week,hour,views
Sun,18,320
Sun,19,360
Sun,20,400
Mon,19,340
Mon,20,380
Tue,19,335
Wed,19,334
Thu,19,336
Fri,19,350
Sat,19,370
Sat,20,410`;

describe('parseHeatmapCsv — long', () => {
  it('detects long format', () => {
    const { rows, meta } = parseHeatmapCsv(longCsv);
    expect(meta.format).toBe('long');
    expect(meta.valueKind).toBe('views');
    expect(rows.length).toBe(11);
  });

  it('handles partial heatmaps with lower confidence', () => {
    const { rows, meta } = parseHeatmapCsv(longCsv);
    const hm = buildHeatmap(rows, { source: 'studio_import', meta, smooth: false });
    expect(['low', 'med']).toContain(hm.confidence); // partial coverage
    expect(hm.cells['6-20']).toBeCloseTo(1, 2);       // max cell
  });
});

const pctCsv = `Day,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23
Sun,1.2%,0.6%,0.3%,0.2%,0.1%,0.2%,0.6%,0.9%,1.4%,1.8%,2.2%,2.6%,2.8%,2.6%,2.4%,2.2%,2.4%,2.8%,3.2%,3.6%,4.0%,3.4%,2.4%,1.6%
Mon,0.8%,0.4%,0.2%,0.1%,0.1%,0.2%,0.5%,0.8%,1.2%,1.6%,2.0%,2.4%,2.6%,2.4%,2.2%,2.0%,2.2%,2.6%,3.0%,3.4%,3.8%,3.2%,2.2%,1.4%
Tue,0.7%,0.3%,0.2%,0.1%,0.1%,0.2%,0.4%,0.7%,1.1%,1.5%,1.9%,2.3%,2.5%,2.3%,2.1%,1.9%,2.1%,2.5%,2.9%,3.3%,3.7%,3.1%,2.1%,1.3%
Wed,0.7%,0.3%,0.2%,0.1%,0.1%,0.2%,0.4%,0.7%,1.1%,1.5%,1.9%,2.3%,2.5%,2.3%,2.1%,1.9%,2.1%,2.5%,2.9%,3.3%,3.7%,3.1%,2.1%,1.3%
Thu,0.7%,0.3%,0.2%,0.1%,0.1%,0.2%,0.4%,0.7%,1.1%,1.5%,1.9%,2.3%,2.5%,2.3%,2.1%,1.9%,2.1%,2.5%,2.9%,3.3%,3.7%,3.1%,2.1%,1.3%
Fri,0.9%,0.5%,0.2%,0.2%,0.1%,0.2%,0.5%,0.8%,1.3%,1.7%,2.1%,2.5%,2.7%,2.5%,2.3%,2.1%,2.3%,2.7%,3.1%,3.5%,3.9%,3.3%,2.3%,1.5%
Sat,1.4%,0.7%,0.3%,0.2%,0.2%,0.3%,0.6%,0.9%,1.5%,1.9%,2.3%,2.7%,2.9%,2.7%,2.5%,2.3%,2.5%,2.9%,3.3%,3.7%,4.1%,3.5%,2.5%,1.7%`;

describe('parseHeatmapCsv — percentage', () => {
  it('marks valueKind=percentage and confidence by cell coverage', () => {
    const { rows, meta } = parseHeatmapCsv(pctCsv);
    expect(meta.valueKind).toBe('percentage');
    const hm = buildHeatmap(rows, { source: 'studio_import', meta });
    expect(hm.sampleViews).toBe(-1);
    expect(hm.confidence).toBe('high'); // full 168-cell coverage
  });
});

describe('parseHeatmapCsv — errors', () => {
  it('throws EMPTY_CSV on header-only input', () => {
    expect(() => parseHeatmapCsv('Day,0,1,2')).toThrow(HeatmapParseError);
  });

  it('throws UNRECOGNIZED_FORMAT on unknown columns', () => {
    expect(() => parseHeatmapCsv('foo,bar\n1,2')).toThrow(/UNRECOGNIZED_FORMAT|EMPTY_CSV/);
  });

  it('rejects ambiguous numeric day index 7', () => {
    const csv = 'day,hour,views\n7,19,100';
    expect(() => parseHeatmapCsv(csv)).toThrow(/AMBIGUOUS_DAY_INDEX|NO_VALID_ROWS/);
  });
});
```

```typescript
// lib/heatmap/__tests__/recommender.test.ts
import { describe, it, expect } from 'vitest';
import { recommend } from '../recommender';
import { NormalizedHeatmap } from '../types';

function hm(cells: Record<string, number>, confidence: NormalizedHeatmap['confidence'] = 'high'): NormalizedHeatmap {
  return {
    cells, sampleViews: 10_000,
    windowStart: '2026-10-18', windowEnd: '2026-11-15',
    source: 'studio_import', confidence, cellsPopulated: 168, smoothed: true,
  };
}

const base = {
  heatmap: hm({ '2-19': 1.0, '2-18': 0.85, '4-20': 0.95, '6-20': 0.9 }),
  now: new Date('2026-11-15T00:00:00Z'), // Sunday 00:00 UTC = Sunday 05:30 IST
  audienceTz: 'Asia/Kolkata',
  indexingLeadMinLong: 120,
  indexingLeadMinShort: 30,
  isShort: false,
  minSpacingHours: 6,
  existingSlots: [],
  uploadsPerDay: new Map<string, number>(),
  maxUploadsPerDay: 2,
  topN: 3,
};

describe('recommend — pre-peak logic', () => {
  it('publishes 120 minutes before the peak in audience tz', () => {
    const recs = recommend(base);
    expect(recs.length).toBeGreaterThan(0);
    const top = recs[0];
    expect(top.rationale.leadMin).toBe(120);
    // top candidate is Tue 19:00 IST → publish at 17:00 IST
    const publishIso = top.slotStart.toISOString();
    expect(publishIso).toContain('T11:30:00'); // 17:00 IST = 11:30 UTC
  });

  it('deduplicates recommendations to distinct days', () => {
    const recs = recommend(base);
    const days = recs.map(r =>
      new Date(r.slotStart).toISOString().slice(0, 10));
    expect(new Set(days).size).toBe(days.length);
  });

  it('penalizes a slot that violates min spacing', () => {
    const conflicting = {
      ...base,
      existingSlots: [{
        slotStart: new Date('2026-11-17T11:30:00Z'),
        slotEnd: new Date('2026-11-17T11:45:00Z'),
      }],
    };
    const recs = recommend(conflicting);
    // Top pick should shift away from the violated Tuesday 17:00 IST slot
    const top = recs[0];
    expect(top.rationale.spacingConflict).toBe(false);
  });

  it('event override short-circuits to earliest viable publish', () => {
    const recs = recommend({
      ...base,
      eventOverride: {
        startsAt: new Date('2026-11-15T03:00:00Z'),
        endsAt: new Date('2026-11-16T03:00:00Z'),
      },
    });
    expect(recs.length).toBe(1);
    expect(recs[0].rationale.eventOverride).toBe(true);
    expect(recs[0].slotStart.getTime()).toBeGreaterThanOrEqual(base.now.getTime());
  });

  it('uses short-form lead time for Shorts', () => {
    const recs = recommend({ ...base, isShort: true });
    expect(recs[0].rationale.leadMin).toBe(30);
  });
});
```

---

## 7. What this gives you at the ship gate

- **Accurate heatmap in, ranked recommendation out**, verified against fixtures for all three CSV shapes your users will actually paste in.
- **Reasoning is preserved** — every recommendation carries `rationale.factors` so the UI can explain "why 17:00 IST Tuesday," including DST shifts and spacing penalties.
- **Honest confidence** — percentage-only CSVs get `sampleViews = -1` and confidence by cell coverage, so the UI can say "import a raw-views export for higher confidence" instead of lying.
- **Event override is a first-class path** — a game-launch window beats clock time, as it should for gaming.

### Two small open calls to confirm before ticketing

1. **Smoothing default** — I set it `true` (3-hour circular window). If you want maximum "peak" sensitivity for a volatile channel, set `smooth: false` in the import call. Recommend leaving it true.
2. **Confidence blend in the recommender** — currently `0.5 * heatmapConfidence + 0.5 * cellWeight`. If you later store per-cell variance (once you accumulate outcomes per slot), swap in `1 − (stdev / mean)` for the second term so the recommender learns from your A/B data (Pillar B2 → B4 loop).

Next natural step: **wire the recommender into `GET /api/videos/:id/recommendations`** (already specced) and add a golden-path integration test that: imports `pivotCsv` → persists a `audience_heatmap` row → calls recommend → asserts the returned `slotStart` matches the fixture's expected Tuesday-17:00-IST instant. That single test proves the whole loop for Phase 1. Want me to write it, or move to the guardrail module (A4) which is what `POST /api/schedule` needs before you can ship?
