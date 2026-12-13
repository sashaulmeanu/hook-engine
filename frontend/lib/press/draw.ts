/**
 * Canvas drawing for the "Test pressing" design, ported verbatim from press.html:
 * the record (spiral from the song's own loudness), the catalogue waveform strip and the proof sheet.
 * Pure functions of (canvas, song data); components decide when to (re)draw.
 */
import type { TimeWindow } from "@/lib/types";

export type DrawSong = {
  duration: number;
  peaks: number[];
  candidates: { rank: number; start: number; end: number; score: number }[];
  replayPeak: TimeWindow | null;
  heatmap: { t: number; v: number }[] | null;
  /** First of the 3 proposals inside the fans' hit margin (null/absent = none or no label). */
  hitRank?: number | null;
};

// Canvas palette (same OKLCH values as the CSS tokens)
export const K = {
  ink: (a: number) => `oklch(0.22 0.025 45 / ${a})`,
  promo: (a: number) => `oklch(0.60 0.205 33 / ${a})`,
  fans: (a: number) => `oklch(0.42 0.10 252 / ${a})`,
  groove: (a: number) => `oklch(0.93 0.02 80 / ${a})`,
  vinyl: "oklch(0.17 0.012 40)",
};

export function setupCanvas(cv: HTMLCanvasElement) {
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (!w || !h) return null;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  const x = cv.getContext("2d");
  if (!x) return null;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, w, h);
  return { x, w, h };
}

export const peakMax = (peaks: number[], f0: number, f1: number) => {
  const P = peaks.length;
  if (!P) return 0;
  const a = Math.floor(f0 * P);
  const b = Math.max(a + 1, Math.ceil(f1 * P));
  let m = 0;
  for (let i = a; i < b && i < P; i++) m = Math.max(m, peaks[i] ?? 0);
  return m;
};

const first = (s: DrawSong) => [...s.candidates].sort((a, b) => a.rank - b.rank)[0];
/** The proposal drawn as "our pick": the one that hit (#2/#3) when there is one, else #1. */
export const shownPick = (s: DrawSong) => (s.hitRank ? s.candidates.find((c) => c.rank === s.hitRank) : undefined) ?? first(s);

/* ========== The deck: record drawn from the song's own waveform ========== */
// Time runs as a spiral from the rim (0:00) to the run-out (end).
// Groove brightness = loudness. Red band = our pick. Blue band = the fans' replay peak.
export const ROUT = 0.965;
export const RIN = 0.36;

export function drawRecord(cv: HTMLCanvasElement, song: DrawSong) {
  const c = setupCanvas(cv);
  if (!c) return;
  const { x, w } = c;
  const R = w / 2;
  x.translate(R, R);
  x.fillStyle = K.vinyl;
  x.beginPath();
  x.arc(0, 0, R, 0, Math.PI * 2);
  x.fill();
  const peaks = song.peaks || [];
  const P = peaks.length;
  const dur = song.duration || 1;
  const amp = (t: number) => {
    if (!P) return 0.4;
    const i = (t / dur) * (P - 1);
    const a = Math.floor(i);
    const f = i - a;
    return (peaks[a] || 0) * (1 - f) + (peaks[a + 1] || 0) * f;
  };
  const c1 = shownPick(song);
  const fp = song.replayPeak;
  const N = 4600;
  const turns = 34;
  const gw = ((ROUT - RIN) * R) / turns;
  const paths = new Map<string, Path2D>();
  let px = 0;
  let py = 0;
  for (let k = 0; k <= N; k++) {
    const f = k / N;
    const t = f * dur;
    const r = (ROUT - (ROUT - RIN) * f) * R;
    const a = -Math.PI / 2 + f * turns * Math.PI * 2;
    const X = Math.cos(a) * r;
    const Y = Math.sin(a) * r;
    if (k) {
      const kind = c1 && t >= c1.start && t <= c1.end ? "p" : fp && t >= fp.start && t <= fp.end ? "f" : "g";
      const key = kind + Math.round(amp(t) * 6);
      let p = paths.get(key);
      if (!p) paths.set(key, (p = new Path2D()));
      p.moveTo(px, py);
      p.lineTo(X, Y);
    }
    px = X;
    py = Y;
  }
  x.lineCap = "round";
  for (const [key, p] of paths) {
    const kind = key[0];
    const lv = +key.slice(1) / 6;
    if (kind === "g") {
      x.strokeStyle = K.groove(0.05 + lv * 0.3);
      x.lineWidth = gw * 0.48;
    } else if (kind === "p") {
      x.strokeStyle = `oklch(0.66 0.2 33 / ${0.5 + lv * 0.5})`;
      x.lineWidth = gw * 0.74;
    } else {
      x.strokeStyle = `oklch(0.64 0.11 252 / ${0.45 + lv * 0.5})`;
      x.lineWidth = gw * 0.74;
    }
    x.stroke(p);
  }
  // lead-in edge and run-out grooves
  x.strokeStyle = K.groove(0.1);
  x.lineWidth = 1;
  x.beginPath();
  x.arc(0, 0, R * 0.992, 0, Math.PI * 2);
  x.stroke();
  for (let i = 0; i < 3; i++) {
    x.beginPath();
    x.arc(0, 0, R * (RIN - 0.006 - i * 0.004), 0, Math.PI * 2);
    x.stroke();
  }
}

/* ========== Waveform strip (catalogue rows) ========== */
export function drawStrip(cv: HTMLCanvasElement, s: DrawSong) {
  const c = setupCanvas(cv);
  if (!c) return;
  const { x, w, h } = c;
  const dur = s.duration || 1;
  const X = (t: number) => (t / dur) * w;
  const fp = s.replayPeak;
  const c1 = shownPick(s);
  if (fp) {
    const x0 = X(fp.start);
    const x1 = X(fp.end);
    x.save();
    x.beginPath();
    x.rect(x0, 0, x1 - x0, h);
    x.clip();
    x.fillStyle = K.fans(0.1);
    x.fillRect(x0, 0, x1 - x0, h);
    x.strokeStyle = K.fans(0.55);
    x.lineWidth = 1;
    for (let i = x0 - h; i < x1; i += 4) {
      x.beginPath();
      x.moveTo(i, h);
      x.lineTo(i + h, 0);
      x.stroke();
    }
    x.restore();
  }
  const step = 3;
  const n = Math.floor(w / step);
  const peaks = s.peaks || [];
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * dur;
    const a = peakMax(peaks, i / n, (i + 1) / n);
    const bh = Math.max(1, a * h * 0.86);
    x.fillStyle = c1 && t >= c1.start && t <= c1.end ? K.promo(1) : K.ink(0.5);
    x.fillRect(i * step, (h - bh) / 2, step - 1, bh);
  }
  if (c1) {
    x.strokeStyle = K.promo(1);
    x.lineWidth = 1.5;
    x.strokeRect(X(c1.start) + 0.75, 0.75, X(c1.end) - X(c1.start) - 1.5, h - 1.5);
    // Not #1: say which proposal this is, so nobody reads it as the first pick.
    if (c1.rank > 1) {
      const fs = Math.max(8, Math.min(11, h * 0.5));
      x.font = `600 ${fs}px ui-monospace, monospace`;
      const label = `#${c1.rank}`;
      const tw = x.measureText(label).width + 4;
      const lx = Math.min(X(c1.start) + 2, w - tw - 1);
      x.fillStyle = K.promo(1);
      x.fillRect(lx, 1.5, tw, fs + 2);
      x.fillStyle = "white";
      x.fillText(label, lx + 2, fs + 0.5);
    }
  }
}

/* ========== Proof strip (song report) ========== */
export function drawProof(cv: HTMLCanvasElement, s: DrawSong) {
  const c = setupCanvas(cv);
  if (!c) return;
  const { x, w, h } = c;
  const dur = s.duration || 1;
  const X = (t: number) => (t / dur) * w;
  const waveH = h * 0.6;
  const heatTop = h * 0.68;
  const fp = s.replayPeak;
  const cands = [...s.candidates].sort((a, b) => a.rank - b.rank);
  const c1 = shownPick(s); // solid box = the proposal that hit (or #1); the others dashed
  if (fp) {
    const x0 = X(fp.start);
    const x1 = X(fp.end);
    x.save();
    x.beginPath();
    x.rect(x0, 0, x1 - x0, h);
    x.clip();
    x.fillStyle = K.fans(0.07);
    x.fillRect(x0, 0, x1 - x0, h);
    x.strokeStyle = K.fans(0.32);
    x.lineWidth = 1;
    for (let i = x0 - h; i < x1; i += 6) {
      x.beginPath();
      x.moveTo(i, h);
      x.lineTo(i + h, 0);
      x.stroke();
    }
    x.restore();
  }
  // loudness
  const step = 3;
  const n = Math.floor(w / step);
  const peaks = s.peaks || [];
  for (let i = 0; i < n; i++) {
    const t = ((i + 0.5) / n) * dur;
    const a = peakMax(peaks, i / n, (i + 1) / n);
    const bh = Math.max(1, a * waveH * 0.92);
    x.fillStyle = c1 && t >= c1.start && t <= c1.end ? K.promo(1) : K.ink(0.6);
    x.fillRect(i * step, waveH / 2 + 6 - bh / 2, step - 1, bh);
  }
  // fans' "most replayed" curve
  x.strokeStyle = K.ink(0.15);
  x.lineWidth = 1;
  x.beginPath();
  x.moveTo(0, h - 0.5);
  x.lineTo(w, h - 0.5);
  x.stroke();
  const hm = s.heatmap;
  if (hm && hm.length) {
    const pts = hm.map((p) => [p.t, p.v] as const);
    const y = (v: number) => h - 1 - v * (h - heatTop - 2);
    x.beginPath();
    x.moveTo(0, h);
    pts.forEach(([t, v]) => x.lineTo(X(t), y(v)));
    x.lineTo(w, h);
    x.closePath();
    x.fillStyle = K.fans(0.14);
    x.fill();
    x.beginPath();
    pts.forEach(([t, v], i) => (i ? x.lineTo(X(t), y(v)) : x.moveTo(X(t), y(v))));
    x.strokeStyle = K.fans(0.95);
    x.lineWidth = 1.6;
    x.stroke();
  }
  // our three picks
  x.font = '500 11px "JetBrains Mono", ui-monospace, monospace';
  // next/font hashes the family name: read it from the variable it sets on <html>.
  const mono = getComputedStyle(cv).getPropertyValue("--font-jetbrains").trim();
  if (mono) x.font = `500 11px ${mono}, ui-monospace, monospace`;
  cands
    .slice(0, 3)
    .reverse()
    .forEach((cn) => {
      const x0 = X(cn.start);
      const x1 = X(cn.end);
      const isFirst = cn === c1;
      x.setLineDash(isFirst ? [] : [4, 4]);
      x.strokeStyle = isFirst ? K.promo(1) : K.promo(0.7);
      x.lineWidth = isFirst ? 2 : 1.25;
      if (isFirst) {
        x.fillStyle = K.promo(0.1);
        x.fillRect(x0, 0, x1 - x0, h);
      }
      x.strokeRect(x0 + 1, 1, x1 - x0 - 2, h - 2);
      x.setLineDash([]);
      x.fillStyle = isFirst ? K.promo(1) : K.promo(0.75);
      x.fillText(`#${cn.rank || cands.indexOf(cn) + 1}`, x0 + 5, 14);
    });
}

/* ========== Tonearm geometry ========== */
// In units of the record radius R. Pivot sits at (+1.02R, -0.92R) from centre.
const D = Math.hypot(1.02, 0.92);
const L = 1.2;
const BASE = (Math.atan2(0.92, -1.02) * 180) / Math.PI;
export const armAngleFor = (rr: number) =>
  BASE - (Math.acos(Math.min(1, Math.max(-1, (D * D + L * L - rr * rr) / (2 * D * L)))) * 180) / Math.PI;
export const radiusAt = (t: number, duration: number) => ROUT - (ROUT - RIN) * Math.min(1, Math.max(0, t / duration));
export const ARM_REST = armAngleFor(1.22);
