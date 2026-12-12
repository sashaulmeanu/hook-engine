/** 42 → "0:42", 125.7 → "2:05". Negative/NaN → "0:00". */
export function fmtTime(sec: number): string {
  const s = Number.isFinite(sec) && sec > 0 ? Math.floor(sec) : 0;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${r.toString().padStart(2, "0")}`;
}

/** (42, 57) → "0:42–0:57" */
export function fmtRange(start: number, end: number): string {
  return `${fmtTime(start)}–${fmtTime(end)}`;
}

/** 0.725 → "73%" */
export function fmtPct(x: number, digits = 0): string {
  return `${(x * 100).toFixed(digits)}%`;
}

/** 1.4 → "1 s", 102 → "102 s" (never m:ss, so it can't be misread as a timestamp) */
export function fmtDistance(sec: number | null): string {
  if (sec === null) return "—";
  return `${Math.round(Math.abs(sec))} s`;
}

/** Seconds of overlap between two windows (0 if disjoint). */
export function overlapSec(a: { start: number; end: number }, b: { start: number; end: number }): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}
