import type { SongDetail, TimeWindow } from "./types";

/**
 * Same hit rule as the backend backtest (engine/backtest.py): a pick counts as a hit when it starts
 * within 7.5 s (half a window) + 2% of the song's length + 1.5 s of where the fans' replay peak starts.
 * No imports beyond types, so scripts/warm-cache.ts can use it too.
 */
export const WINDOW_SEC = 15;

export function hitTolerance(duration: number): number {
  return WINDOW_SEC / 2 + 0.02 * duration + 1.5;
}

export function isHit(pick: TimeWindow, peak: TimeWindow | null | undefined, duration: number): boolean | null {
  if (!peak) return null;
  return Math.abs(pick.start - peak.start) <= hitTolerance(duration);
}

/**
 * What most labels post today: the first chorus, which in pop usually sits around 0:40.
 * Snapped to the beat nearest 0:40 (same idea as the backtest's "first chorus" baseline).
 */
export const HUMAN_PICK_SEC = 40;

export function humanPick(song: Pick<SongDetail, "beats" | "duration">): TimeWindow {
  const latest = Math.max(0, song.duration - WINDOW_SEC);
  let start = Math.min(HUMAN_PICK_SEC, latest);
  if (song.beats.length > 0) {
    const near = song.beats.reduce((best, b) => (Math.abs(b - start) < Math.abs(best - start) ? b : best), song.beats[0]!);
    if (near <= latest) start = near;
  }
  start = Math.round(start * 100) / 100;
  return { start, end: Math.round(Math.min(start + WINDOW_SEC, song.duration) * 100) / 100 };
}

/**
 * The site-wide verdict: a song is a HIT when ANY of the 3 proposals is inside the hit margin (hitRank 1–3).
 * null = no fan label. Older cache files without hitRank fall back to proposal #1 (`hit`).
 */
export type HitRank = 1 | 2 | 3;
export function top3Hit(s: { hit: boolean | null; hitRank?: HitRank | null }): boolean | null {
  if (s.hit === null) return null;
  if (s.hitRank === undefined) return s.hit;
  return s.hitRank !== null;
}
/** Which proposal hit (1–3), or null. */
export function hitRankOf(s: { hit: boolean | null; hitRank?: HitRank | null }): HitRank | null {
  if (s.hitRank !== undefined) return s.hitRank ?? null;
  return s.hit ? 1 : null;
}
/** Label used next to every hit count. */
export const HIT_RULE_LABEL = "hit = una din cele 3 propuneri în marjă";

/** Tag for a graded song that is NOT in the 144-song test set; null for test-set songs (and when unknown). */
export type LabelTag = "outside the test" | "abnormal spike ignored";
export function labelTag(q: string | null | undefined): LabelTag | null {
  if (!q || q === "test set") return null;
  if (q.startsWith("spike ignored") || q.startsWith("weak")) return "abnormal spike ignored";
  if (q.startsWith("usable")) return "outside the test";
  return null;
}
export const LABEL_TAG_RO: Record<LabelTag, string> = { "outside the test": "în afara testului", "abnormal spike ignored": "vârf anormal ignorat" };

/** "spike ignored: peak pinned to the end" → "peak pinned to the end". */
export const labelReason = (q: string) => q.replace(/^[^:]*:\s*/, "");

/** Sentence shown for a song whose abnormal graph spike was ignored. */
export const spikeNote = (q: string) =>
  `The YouTube graph had an abnormal spike (${labelReason(q)}); we ignored it and graded against the best normal moment. Outside the test, not counted in the headline.`;
