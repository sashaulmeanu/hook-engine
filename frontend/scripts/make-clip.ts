// Renders the 12 TikTok clips (3 templates × 4 languages) of a song's predicted hook #1.
//   npm run clips -- [songId] [--refresh-captions] [--jobs=3] [--only=ro-lyrics,bg-beat]
//   npm run clips -- --export [songId…]   one post package per Global Records song → exports/
//     (template from the fan-video summary: dance/challenge/edit → beat, else lyrics; RO caption)
// Output: public/clips/<songId>/<template>-<lang>.mp4 (+ .jpg poster) and manifest.json,
//         public/clips/index.json → { latest: songId }.
// 1080×1920, 30 fps, 15 s, H.264 + AAC. Text is drawn by scripts/render-text.py (Pillow + Noto),
// because Homebrew's ffmpeg has no drawtext/libass; ffmpeg overlays and animates the PNGs.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getCaptions, LANG_INFO, LANGS, TEMPLATES, type CaptionFile, type CaptionSet, type Lang, type Template } from "./captions.ts";
import { getEditSpec, type EditSpec, type Format } from "./ai-edit.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const W = 1080;
const H = 1920;
const FPS = 30;
const C = { stage: "0x0a0a0d", panel: "0x15151b", hook: "0xff3d81", replay: "0x36d6ff" };
const FONT = {
  display: path.join(ROOT, "assets/fonts/NotoSansDisplay-ExtraBold.ttf"),
  bold: path.join(ROOT, "assets/fonts/NotoSans-Bold.ttf"),
};

// ---------------------------------------------------------------- args & env

const args = process.argv.slice(2);
const flag = (name: string) => args.find((a) => a.startsWith(`--${name}`));
const flagValue = (name: string) => flag(name)?.split("=")[1];
const songArg = args.find((a) => !a.startsWith("--"));
const JOBS = Number(flagValue("jobs") ?? Math.max(2, Math.min(4, Math.floor(os.cpus().length / 2))));
const ONLY = flagValue("only")?.split(",") ?? null;
// --ai: Claude writes the captions and picks the edit format of every clip, new for each generation (see ai-edit.ts).
const AI = args.includes("--ai");
// --sync-music (used for /clips only, not /try): the lyrics caption lines come in on bar starts of the song
const SYNC_MUSIC = args.includes("--sync-music");
// --rank=2|3: clip the engine's proposal #2 or #3 instead of #1 (the user picks which moment to post)
const RANK = Math.min(3, Math.max(1, Number(flag("rank")?.slice("--rank=".length) ?? 1) || 1));
// --footage=<video>: a concert/music video the label supplied replaces the gradient background.
const FOOTAGE = flag("footage") ? flag("footage")!.slice("--footage=".length) : null;
const BACKEND_PY = process.env.BACKEND_PY ?? path.resolve(ROOT, "../backend/.venv/bin/python");

function envLocal(key: string): string | undefined {
  if (process.env[key]) return process.env[key];
  const f = path.join(ROOT, ".env.local");
  if (!existsSync(f)) return undefined;
  const m = new RegExp(`^\\s*${key}\\s*=\\s*"?([^"\\n]*)"?\\s*$`, "m").exec(readFileSync(f, "utf8"));
  return m?.[1]?.trim() || undefined;
}
const API = (envLocal("NEXT_PUBLIC_API_URL") ?? "").replace(/\/+$/, "");

// ---------------------------------------------------------------- data (live → cache)

type SongDetail = {
  id: string;
  title: string;
  artist: string;
  duration: number;
  candidates: { rank: number; start: number; end: number; score: number }[];
  beats: number[];
};

async function fetchLive(url: string, ms = 1500): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return r;
  } finally {
    clearTimeout(t);
  }
}

const readJson = <T>(rel: string): T => JSON.parse(readFileSync(path.join(ROOT, rel), "utf8")) as T;

async function loadSong(id: string | undefined): Promise<{ song: SongDetail; live: boolean; sample: boolean }> {
  if (API) {
    try {
      const sid = id ?? ((await (await fetchLive(`${API}/songs`)).json()) as { id: string }[])[0]?.id;
      if (!sid) throw new Error("backend has no songs");
      const song = (await (await fetchLive(`${API}/songs/${encodeURIComponent(sid)}`)).json()) as SongDetail;
      return { song, live: true, sample: false };
    } catch (err) {
      console.warn(`[data] backend unavailable (${err instanceof Error ? err.message : err}) → cache`);
    }
  }
  const sid = id ?? readJson<{ id: string }[]>("public/cache/songs.json")[0]?.id;
  if (!sid) throw new Error("No songs in public/cache/songs.json");
  const song = readJson<SongDetail>(`public/cache/song-${sid}.json`);
  // Synthetic songs always have "sample-" ids; real ones come from ingest or a warm-cache pull.
  return { song, live: false, sample: sid.startsWith("sample-") };
}

/** Same key as lib/api.ts audioKey(): keep in sync. */
const audioKey = (id: string, s: number, e: number) => `${id}@${+s.toFixed(2)}-${+e.toFixed(2)}`;

async function loadAudio(song: SongDetail, start: number, end: number, tmp: string, live: boolean): Promise<string> {
  if (live) {
    try {
      const q = new URLSearchParams({ start: String(start), end: String(end) });
      const r = await fetchLive(`${API}/audio/${encodeURIComponent(song.id)}/window?${q}`, 8000);
      const f = path.join(tmp, "hook.mp3");
      writeFileSync(f, Buffer.from(await r.arrayBuffer()));
      return f;
    } catch (err) {
      console.warn(`[audio] live window failed (${err instanceof Error ? err.message : err}) → cache`);
    }
  }
  const index = readJson<Record<string, string>>("public/cache/audio/index.json");
  const file = index[audioKey(song.id, start, end)];
  if (!file) throw new Error(`No audio for ${song.id} ${start}–${end}s (live or cache). Run warm-cache first.`);
  return path.join(ROOT, "public/cache/audio", file);
}

// ---------------------------------------------------------------- text → PNG

type Png = { file: string; w: number; h: number };
type TextItem = {
  key: string;
  text: string;
  font: string;
  size: number;
  color: string;
  maxWidth: number;
  split: boolean;
  box: { color: string; pad: number; radius: number } | null;
  fx?: { stroke?: number; strokeColor?: string; shadow?: number; shadowAlpha?: number; glow?: number; glowColor?: string };
  wordColors?: string[];
  fontIndex?: number;
};

function run(cmd: string, argv: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, argv, { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString()));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-2000)}`))));
    if (input !== undefined) p.stdin.end(input);
    else p.stdin.end();
  });
}

async function renderText(items: TextItem[], outDir: string): Promise<Record<string, Png[]>> {
  const out = await run("python3", [path.join(ROOT, "scripts/render-text.py")], JSON.stringify({ outDir, items }));
  return JSON.parse(out) as Record<string, Png[]>;
}

// ---------------------------------------------------------------- filtergraph helper

class Graph {
  inputs: string[] = [];
  chains: string[] = [];
  private cur = "bg";
  private n = 0;
  private nextInput = 1; // 0 = audio
  private dur: number;

  // (no parameter properties: Node's type stripping doesn't support them)
  constructor(dur: number, gradient?: [string, string, string]) {
    this.dur = dur;
    this.chains.push(
      gradient
        ? `gradients=s=${W}x${H}:r=${FPS}:d=${dur}:nb_colors=3:c0=${gradient[0]}:c1=${gradient[1]}:c2=${gradient[2]}:x0=0:y0=0:x1=${W}:y1=${H}:speed=0.012,format=yuv420p[bg]`
        : `color=c=${C.stage}:s=${W}x${H}:r=${FPS}:d=${dur}[bg]`
    );
  }

  private addImage(file: string): number {
    this.inputs.push("-loop", "1", "-framerate", String(FPS), "-t", String(this.dur), "-i", file);
    return this.nextInput++;
  }

  /** Replace the background with beat-cut shots of the footage (must run before any png()). */
  useFootage(plan: FootagePlan): void {
    if (plan.prepared) {
      // Background already cut + graded once per song (see renderFootageBg): just read it.
      this.inputs.push("-i", plan.prepared);
      const j = this.nextInput++;
      this.chains[0] = `[${j}:v]trim=duration=${this.dur},setpts=PTS-STARTPTS,format=yuv420p[bg]`;
      return;
    }
    const { inputs, chains } = footageGraph(plan, this.dur, this.nextInput);
    this.inputs.push(...inputs);
    this.nextInput += plan.segments.length;
    this.chains.push(...chains.slice(0, -1));
    this.chains[0] = chains[chains.length - 1]!;
  }

  /** Overlay a PNG at (x,y); optional alpha fade-in at `fadeIn` s; optional enable expression. */
  png(p: Png, x: number | string, y: number | string, o: { fadeIn?: number; fadeDur?: number; enable?: string; pop?: number } = {}): void {
    const i = this.addImage(p.file);
    let src = `[${i}:v]`;
    if (o.pop !== undefined) {
      // CapCut-style entrance: quick fade + 30 px slide-up over 0.18 s
      const f = `f${this.n}`;
      this.chains.push(`${src}format=rgba,fade=t=in:st=${o.pop.toFixed(3)}:d=0.12:alpha=1[${f}]`);
      src = `[${f}]`;
      y = `${y}+30*max(0\\,1-(t-${o.pop.toFixed(3)})/0.18)`;
    } else if (o.fadeIn !== undefined) {
      const f = `f${this.n}`;
      this.chains.push(`${src}format=rgba,fade=t=in:st=${o.fadeIn.toFixed(3)}:d=${o.fadeDur ?? 0.35}:alpha=1[${f}]`);
      src = `[${f}]`;
    }
    this.overlay(src, x, y, o.enable);
  }

  /** Overlay an already-labelled stream ("[wave]"). */
  overlay(src: string, x: number | string, y: number | string, enable?: string): void {
    const out = `v${++this.n}`;
    this.chains.push(`[${this.cur}]${src}overlay=x=${x}:y=${y}:eof_action=pass${enable ? `:enable='${enable}'` : ""}[${out}]`);
    this.cur = out;
  }

  /** Apply a single-input video filter to the current stream. */
  filter(f: string): void {
    const out = `v${++this.n}`;
    this.chains.push(`[${this.cur}]${f}[${out}]`);
    this.cur = out;
  }

  add(chain: string): void {
    this.chains.push(chain);
  }

  build(): { filter: string; videoOut: string } {
    return { filter: this.chains.join(";\n"), videoOut: `[${this.cur}]` };
  }
}

/** A word flashed alone on a beat: no trailing/leading punctuation ("aç," → "aç"). */
const beatWord = (w: string) => w.replace(/^[\p{P}]+|[\p{P}]+$/gu, "");

const between = (a: number, b: number) => `between(t,${a.toFixed(3)},${(b - 0.001).toFixed(3)})`;

function stack(lines: Png[], centerY: number, gap: number): number[] {
  const total = lines.reduce((s, l) => s + l.h, 0) + gap * (lines.length - 1);
  let y = Math.round(centerY - total / 2);
  return lines.map((l) => {
    const top = y;
    y += l.h + gap;
    return top;
  });
}

// ---------------------------------------------------------------- templates

const GRADE: Record<Format["grade"], string> = {
  moody: "eq=contrast=0.95:saturation=0.72:brightness=-0.06",
  natural: "eq=contrast=1.05:saturation=1.05",
  warm: "eq=contrast=1.08:saturation=1.15,colorbalance=rs=0.08:gs=0.02:bs=-0.08",
  cool: "eq=contrast=1.08:saturation=1.05,colorbalance=rs=-0.06:bs=0.10",
  mono: "hue=s=0,eq=contrast=1.2",
  punchy: "eq=contrast=1.22:saturation=1.35:brightness=-0.03",
  faded: "eq=contrast=0.9:saturation=0.75:brightness=0.03",
};

/** Inputs + filter chains that cut, crop and grade the footage shots into [bg]. */
function footageGraph(plan: FootagePlan, dur: number, first: number, f?: Format | null, flashes: number[] = []): { inputs: string[]; chains: string[] } {
  const inputs: string[] = [];
  const chains: string[] = [];
  const labels: string[] = [];
  plan.segments.forEach((s, i) => {
    inputs.push("-ss", s.src.toFixed(3), "-t", s.len.toFixed(3), "-i", plan.footage);
    const zoom = f?.punchIn && i % 2 === 1 ? 1.25 : 1.06; // 6 % so corner logos and lower thirds fall outside the frame
    chains.push(
      `[${first + i}:v]trim=duration=${s.len.toFixed(3)},setpts=PTS-STARTPTS,fps=${FPS},${plan.crop ? `crop=${plan.crop},` : ""}` +
        (f?.frame === "letterbox"
          ? `scale=${Math.round(W * zoom)}:${Math.round(((W * 9) / 16) * zoom)}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${Math.round((W * 9) / 16)},pad=${W}:${H}:0:(oh-ih)/2:black,setsar=1,`
          : `scale=${Math.round(W * zoom)}:${Math.round(H * zoom)}:force_original_aspect_ratio=increase:flags=bicubic,crop=${W}:${H},setsar=1,`) +
        (f?.mirrorAlternate && i % 2 === 1 ? "hflip," : "") +
        `${f ? GRADE[f.grade] : "eq=contrast=1.08:saturation=1.15:brightness=-0.02"},format=yuv420p[s${i}]`
    );
    labels.push(`[s${i}]`);
  });
  const flash = f?.flashOnBeat && flashes.length
    ? `,drawbox=x=0:y=0:w=iw:h=ih:color=white@0.28:t=fill:enable='${flashes.map((b) => `between(t,${b.toFixed(3)},${(b + 0.08).toFixed(3)})`).join("+")}'`
    : "";
  chains.push(
    `${labels.join("")}concat=n=${labels.length}:v=1:a=0,trim=duration=${dur},setpts=PTS-STARTPTS,` +
      (f?.pushIn ? `scale=w='${W}*(1+0.10*t/${dur})':h='${H}*(1+0.10*t/${dur})':eval=frame:flags=bicubic,crop=${W}:${H},setsar=1,` : "") +
      `vignette=PI/4.5,drawbox=x=0:y=0:w=iw:h=ih:color=black@0.18:t=fill${flash},format=yuv420p[bg]`
  );
  return { inputs, chains };
}

/** Shots for one AI format: cut every N beats; synced = same musical moment from another take, anywhere = b-roll. */
function segmentsFor(plan: FootagePlan, beats: number[], dur: number, f: Format): FootagePlan["segments"] {
  const every = Number(f.cutEveryBeats);
  const minLen = every === 1 ? 0.35 : 0.8;
  const cuts = [0];
  if (every === 0) { /* one continuous shot */ } else if (beats.length >= every * 2) {
    for (let k = every; k < beats.length; k += every) {
      const b = beats[k]!;
      if (b - cuts[cuts.length - 1]! >= minLen && dur - b >= minLen) cuts.push(b);
    }
  } else for (let t = 2; dur - t >= 1.2; t += 2) cuts.push(t);
  cuts.push(dur);
  const takes = (plan.performances ?? []).filter((p) => p.z >= 5).map((p) => p.t);
  const show = plan.showDuration ?? 180;
  const segs: FootagePlan["segments"] = [];
  for (let k = 0; k < cuts.length - 1; k++) {
    const t0 = cuts[k]!, len = cuts[k + 1]! - t0;
    const synced = takes.length > 0 && (f.shots === "synced" || (f.shots === "mixed" && k % 2 === 0));
    let src = synced ? takes[k % takes.length]! + t0 : show * (0.08 + 0.84 * Math.random());
    src = Math.min(Math.max(0, src), Math.max(0, show - len - 0.1));
    segs.push({ at: +t0.toFixed(3), len: +len.toFixed(3), src: +src.toFixed(3) });
  }
  return segs;
}

/** Render the graded footage background once (near-lossless), so the clips only overlay text. */
async function renderFootageBg(plan: FootagePlan, dur: number, out: string, f?: Format | null, flashes: number[] = []): Promise<void> {
  const { inputs, chains } = footageGraph(plan, dur, 0, f, flashes);
  await run("ffmpeg", [
    "-y", "-hide_banner", "-loglevel", "error", ...inputs,
    "-filter_complex", chains.join(";"), "-map", "[bg]", "-t", String(dur), "-r", String(FPS),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p", "-an", out,
  ]);
}

type FootagePlan = { footage: string; prepared?: string; crop?: string | null; matched: boolean; showDuration?: number; performances?: { t: number; z: number }[]; segments: { at: number; len: number; src: number }[] };
type Ctx = { dur: number; beatsLocal: number[]; caption: string; credit: Png; sample: Png | null; key: string; footage?: FootagePlan | null; fmt?: Format | null; opener?: string | null; lyricLines?: LyricLine[] | null; downbeats?: number[] | null };
type LyricLine = { w: string; start: number; end: number }[];

const SIZE = { small: 0.8, medium: 1, large: 1.2 } as const;
const ACCENT: Record<Format["accent"], string> = { yellow: "#FFE14D", pink: "#FF4FA3", cyan: "#3DE7FF", lime: "#B6FF3B" };
const SERIF = "/System/Library/Fonts/Supplemental/Georgia Bold Italic.ttf";
// The references use TikTok's classic in-app font (a geometric sans, semibold): Avenir Next Demi Bold is the closest on macOS.
const TIKTOK_FONT = existsSync("/System/Library/Fonts/Avenir Next.ttc") ? "/System/Library/Fonts/Avenir Next.ttc" : FONT.display;
/** /clips lyric-video look (user's reference, 13 Dec): the sung words appear one by one exactly when sung, white,
 *  lowercase, Avenir Next Condensed Medium, soft shadow, no outline, 0.1 s fade, 1–2 words per row, stacked
 *  centred; the screen clears when the next lyric line starts. */
const LYRIC_FONT = existsSync("/System/Library/Fonts/Avenir Next Condensed.ttc") ? "/System/Library/Fonts/Avenir Next Condensed.ttc" : FONT.display;
const LYRIC_FONT_INDEX = LYRIC_FONT === FONT.display ? 0 : 5;
const LYRIC_SIZE = 122;

/** Rows of one lyric line: short neighbours share a row ("but my", "all the"), the rest one word per row. */
function lyricRows(line: LyricLine): number[][] {
  const rows: number[][] = [];
  line.forEach((w, j) => {
    const r = rows[rows.length - 1];
    const len = r ? r.reduce((n, k) => n + line[k]!.w.length, 0) : 99;
    if (r && r.length < 2 && len + w.w.length <= 6) r.push(j);
    else rows.push([j]);
  });
  return rows;
}

/** Reference sizes: lyrics = tiny "every word.", pov = medium two-liner, beat = big narrow block. */
const TT = { small: { size: 46, maxWidth: 900 }, medium: { size: 70, maxWidth: 720 }, large: { size: 100, maxWidth: 620 } } as const;

/** Text look for an AI format: no boxes, CapCut-style outline/shadow/glow, accent-coloured keywords. */
function lookOf(f: Format): { font: string; fontIndex?: number; fx: NonNullable<TextItem["fx"]>; accent: string; colors: (text: string) => string[] } {
  const accent = ACCENT[f.accent] ?? ACCENT.yellow;
  const white = (t: string) => t.split(/\s+/).map(() => "#ffffff");
  const outline = { stroke: 7, strokeColor: "#000000", shadow: 12, shadowAlpha: 0.55 };
  switch (f.textStyle) {
    case "tiktok": return { font: TIKTOK_FONT, fontIndex: TIKTOK_FONT === FONT.display ? 0 : 2, fx: { shadow: 6, shadowAlpha: 0.5 }, accent: "#ffffff", colors: white };
    case "highlight": {
      return { font: FONT.display, fx: outline, accent, colors: (t) => {
        const w = t.split(/\s+/); const k = w.reduce((bi, x, i) => (x.replace(/[^\p{L}]/gu, "").length > w[bi]!.replace(/[^\p{L}]/gu, "").length ? i : bi), 0);
        return w.map((_, i) => (i === k ? accent : "#ffffff"));
      } };
    }
    case "clean-shadow": return { font: FONT.display, fx: { shadow: 20, shadowAlpha: 0.85 }, accent, colors: white };
    case "serif-glow": return { font: existsSync(SERIF) ? SERIF : FONT.display, fx: { glow: 18, glowColor: accent, shadow: 10, shadowAlpha: 0.6 }, accent, colors: white };
    case "two-tone": return { font: FONT.display, fx: { ...outline, stroke: 6 }, accent, colors: (t) => t.split(/\s+/).map((_, i) => (i % 2 ? accent : "#ffffff")) };
    default: return { font: FONT.display, fx: outline, accent, colors: white };
  }
}

/** "Dă-i play și dansează acum" → ["Dă-i play", "și dansează", "acum"]: 1–3 word blocks for beat-synced captions. */
function chunks(caption: string): string[] {
  const w = caption.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < w.length; ) {
    const n = w.length - i <= 3 ? w.length - i : w[i]!.length + (w[i + 1]?.length ?? 0) > 14 ? 1 : 2;
    out.push(w.slice(i, i + n).join(" "));
    i += n;
  }
  return out;
}

function textItemsFor(ctx: { template: Template; caption: string; key: string; fmt?: Format | null; opener?: string | null; lyricLines?: LyricLine[] | null }): TextItem[] {
  const { template, caption, key, fmt: f } = ctx;
  if (f?.textStyle === "tiktok") {
    const L = lookOf(f);
    const tt = TT[f.textSize];
    const base = { font: L.font, fontIndex: L.fontIndex, color: "#ffffff", split: true, box: null, fx: L.fx };
    if (ctx.lyricLines?.length) // pasted lyrics: the sung line, plain, one line at a time
      return ctx.lyricLines.map((line, i) => ({ ...base, key: `${key}-L${i}-h0`, text: line.map((x) => x.w).join(" "), size: TT.medium.size, maxWidth: TT.medium.maxWidth }));
    return [{ ...base, key: `${key}-lines`, text: caption, size: tt.size, maxWidth: tt.maxWidth }];
  }
  if (!f && template === "lyrics" && ctx.lyricLines?.length)
    return ctx.lyricLines.flatMap((line, i) =>
      line.map((w, j) => ({
        key: `${key}-W${i}-${j}`, text: w.w.toLocaleLowerCase("ro"), font: LYRIC_FONT, fontIndex: LYRIC_FONT_INDEX, size: LYRIC_SIZE,
        color: "#ffffff", maxWidth: 1000, split: false, box: null, fx: { shadow: 6, shadowAlpha: 0.45 },
      }))
    );
  if (f && ctx.lyricLines?.length) {
    // karaoke lyric clip: every line once per sung word, the current word in the accent colour, words still to come dimmed
    const L = lookOf(f);
    const m = SIZE[f.textSize];
    return ctx.lyricLines.flatMap((line, i) =>
      line.map((_, h) => ({
        key: `${key}-L${i}-h${h}`, text: line.map((x) => x.w).join(" "), font: L.font, size: Math.round(104 * m), color: "#ffffff",
        maxWidth: 940, split: true, box: null, fx: L.fx,
        wordColors: line.map((_, j) => (j === h ? L.accent : j < h ? "#ffffff" : "#ffffffa6")),
      }))
    );
  }
  if (f) {
    const L = lookOf(f);
    const m = SIZE[f.textSize];
    const item = (k: string, text: string, size: number, colors?: string[]): TextItem =>
      ({ key: k, text, font: L.font, size: Math.round(size * m), color: "#ffffff", maxWidth: 940, split: true, box: null, fx: L.fx, wordColors: colors ?? L.colors(text) });
    const out: TextItem[] = [];
    if (ctx.opener) out.push(item(`${key}-opener`, ctx.opener, 112, ctx.opener.split(/\s+/).map((_, i, a) => (i === a.length - 1 ? L.accent : "#ffffff"))));
    out.push(item(`${key}-lines`, caption, 96));
    if (f.textReveal === "chunks-on-beat" || f.textReveal === "karaoke")
      chunks(caption).forEach((c, i) => {
        if (f.textReveal === "chunks-on-beat") out.push(item(`${key}-c${i}`, c, 140));
        else c.split(/\s+/).forEach((_, h) => out.push(item(`${key}-c${i}-h${h}`, c, 140, c.split(/\s+/).map((_, j) => (j === h ? L.accent : "#ffffff")))));
      });
    if (f.textReveal === "word-per-beat") {
      const words = [...new Set(caption.split(/\s+/).map(beatWord).filter(Boolean))];
      words.forEach((w, i) => {
        out.push({ ...item(`${key}-w${i}-light`, w, 190, [i % 2 ? L.accent : "#ffffff"]), split: false });
        out.push({ ...item(`${key}-w${i}-dark`, w, 190, [i % 2 ? L.accent : "#ffffff"]), split: false });
      });
    }
    return out;
  }
  if (template === "lyrics")
    return [{ key: `${key}-lines`, text: caption, font: FONT.display, size: 108, color: "#ffffff", maxWidth: 940, split: true, box: null }];
  if (template === "pov")
    return [
      FOOTAGE
        ? { key: `${key}-lines`, text: caption, font: FONT.display, size: 96, color: "#ffffff", maxWidth: 940, split: true, box: null }
        : { key: `${key}-lines`, text: caption, font: FONT.display, size: 78, color: "#0a0a0d", maxWidth: 900, split: true, box: { color: "#ffffff", pad: 22, radius: 18 } },
    ];
  // beat: each word in white and black, plus the full caption for the ending
  const words = [...new Set(caption.split(/\s+/).map(beatWord).filter(Boolean))];
  return [
    ...words.flatMap((w, i) => [
      { key: `${key}-w${i}-light`, text: w, font: FONT.display, size: 210, color: "#ffffff", maxWidth: 960, split: false, box: null },
      { key: `${key}-w${i}-dark`, text: w, font: FONT.display, size: 210, color: "#0a0a0d", maxWidth: 960, split: false, box: null },
    ]),
    { key: `${key}-lines`, text: caption, font: FONT.display, size: 104, color: "#ffffff", maxWidth: 940, split: true, box: null },
  ];
}

/** Old timing: 0.3 s + 0.9 s per line. With --sync-music: each line lands on a bar start (downbeat), the lines spread
 *  over the bars of the first ~70% of the clip, so the text moves with the music and is all on screen for the ending. */
function lineStart(ctx: Ctx, i: number, n: number): number {
  const d = (ctx.downbeats ?? []).filter((t) => t >= 0.15 && t < ctx.dur * 0.7);
  if (!d.length) return 0.3 + i * 0.9;
  const step = Math.max(1, Math.floor(d.length / n));
  return Math.max(0, d[Math.min(i * step, d.length - 1)]! - 0.04);
}

function buildLyricWords(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>): void {
  const ls = ctx.lyricLines!;
  const CY = 900; // centre of the text block
  ls.forEach((line, i) => {
    const end = i + 1 < ls.length ? Math.max(0, ls[i + 1]![0]!.start - 0.05) : ctx.dur;
    const rows = lyricRows(line);
    const img = (j: number) => pngs[`${ctx.key}-W${i}-${j}`]?.[0];
    const rowH = Math.round(LYRIC_SIZE * 0.98);
    const top = CY - (rows.length * rowH) / 2;
    rows.forEach((row, r) => {
      const space = Math.round(LYRIC_SIZE * 0.02); // the PNGs already carry shadow padding on both sides
      const parts = row.map(img);
      if (parts.some((p) => !p)) return;
      const width = parts.reduce((n, p) => n + p!.w, 0) + space * (row.length - 1);
      let x = Math.round((W - width) / 2);
      row.forEach((j, k) => {
        const p = parts[k]!;
        const a = Math.max(0, line[j]!.start - 0.03);
        if (a < end) g.png(p, x, Math.round(top + r * rowH + (rowH - p.h) / 2), { fadeIn: a, fadeDur: 0.1, enable: between(a, end) });
        x += p.w + space;
      });
    });
  });
}

function buildLyrics(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>): void {
  if (ctx.lyricLines?.length && !ctx.fmt) {
    buildLyricWords(g, ctx, pngs);
    if (ctx.footage) g.add(`[avis]anullsink`);
    return;
  }
  const lines = pngs[`${ctx.key}-lines`] ?? [];
  const ys = stack(lines, 800, 18);
  lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { fadeIn: lineStart(ctx, i, lines.length) }));
  if (ctx.footage) g.add(`[avis]anullsink`);
  else g.add(`[avis]lowpass=f=160,lowpass=f=160,volume=0.95,showwaves=s=${W}x260:mode=cline:colors=${C.hook}:rate=${FPS}:scale=sqrt:draw=full,format=rgba[wave]`);
  if (!ctx.footage) g.overlay("[wave]", 0, 1330);
  g.add(`color=c=${C.hook}:s=${W}x14:r=${FPS}:d=${ctx.dur}[bar]`);
  g.overlay("[bar]", `-w+w*t/${ctx.dur}`, 0);
}

function buildPov(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>): void {
  const lines = pngs[`${ctx.key}-lines`] ?? [];
  let y = 300;
  lines.forEach((l, i) => {
    g.png(l, `(W-w)/2`, y, { fadeIn: 0.05 + i * 0.15 });
    y += l.h + 10;
  });
  if (ctx.footage) {
    g.add(`[avis]anullsink`);
    return;
  }
  g.add(`[avis]showfreqs=s=${W}x620:mode=bar:ascale=cbrt:fscale=log:win_size=2048:averaging=2:rate=${FPS}:colors=${C.replay},format=rgba[freqs]`);
  g.overlay("[freqs]", 0, 960);
}

function buildBeat(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>, from = 0): void {
  const words = [...new Set(ctx.caption.split(/\s+/).map(beatWord).filter(Boolean))];
  const sequence = ctx.caption.split(/\s+/).map(beatWord).filter(Boolean);
  const finalAt = Math.max(2, ctx.dur - 2.5);
  const beats = ctx.beatsLocal.filter((t) => t >= from && t < finalAt);
  if (beats.length < 2) for (let t = from; t < finalAt; t += 0.5) beats.push(t);
  beats.sort((a, b) => a - b);

  const bgCycle = [null, C.hook, C.panel, C.replay] as const; // null = stage (base colour)
  const bgIntervals = new Map<string, string[]>();
  const wordIntervals = new Map<string, string[]>(); // pngKey → enable terms

  beats.forEach((t0, k) => {
    const t1 = Math.min(beats[k + 1] ?? finalAt, finalAt);
    if (t1 <= t0) return;
    const bg = ctx.footage || ctx.fmt ? null : (bgCycle[k % bgCycle.length] ?? null); // AI looks: text only, no colour blocks
    if (bg) bgIntervals.set(bg, [...(bgIntervals.get(bg) ?? []), between(t0, t1)]);
    const word = sequence[k % sequence.length] ?? "";
    const wi = words.indexOf(word);
    const variant = bg === C.hook || bg === C.replay ? "dark" : "light";
    const key = `${ctx.key}-w${wi}-${variant}`;
    wordIntervals.set(key, [...(wordIntervals.get(key) ?? []), between(t0, t1)]);
  });

  for (const [color, terms] of bgIntervals) g.filter(`drawbox=x=0:y=0:w=iw:h=ih:color=${color}@1:t=fill:enable='${terms.join("+")}'`);
  for (const [key, terms] of wordIntervals) {
    const p = pngs[key]?.[0];
    if (p) g.png(p, `(W-w)/2`, Math.round((ctx.fmt ? anchorY(ctx.fmt) : H / 2 - 60) - p.h / 2), { enable: terms.join("+") });
  }
  const lines = pngs[`${ctx.key}-lines`] ?? [];
  const ys = stack(lines, ctx.fmt ? anchorY(ctx.fmt) : 860, 16);
  lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { fadeIn: finalAt + i * 0.25, enable: `gte(t,${finalAt})` }));
}

/** Vertical centre of the text block for an AI format. */
function anchorY(f: Format): number {
  if (f.textStyle === "tiktok") return f.frame === "letterbox" ? 960 : f.textPosition === "bottom" ? 1150 : 880;
  return f.textPosition === "top" ? 430 : f.textPosition === "bottom" ? 1380 : 900;
}

const OPENER_S = 1.8; // the hook headline owns the first 1.8 s

/** AI edit: opener → beat-synced text (karaoke / chunks / lines / words) → full caption at the end, so it loops into the opener. */
function buildAi(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>): void {
  const f = ctx.fmt!;
  const GAP = -36; // fx padding (outline + shadow) makes PNGs taller than the glyphs: pull lines together
  g.add(`[avis]anullsink`);
  if (f.textStyle === "tiktok") {
    // reference look: the text is simply there, the whole clip, no entrance animation
    const TGAP = -Math.round(TT[f.textSize].size * 0.42);
    if (ctx.lyricLines?.length) {
      const ls = ctx.lyricLines;
      ls.forEach((line, i) => {
        const a = i === 0 ? 0 : Math.max(0, line[0]!.start - 0.1);
        const b = i + 1 < ls.length ? Math.max(0, ls[i + 1]![0]!.start - 0.1) : ctx.dur;
        const img = pngs[`${ctx.key}-L${i}-h0`] ?? [];
        const cy = stack(img, anchorY(f), TGAP);
        img.forEach((l, j) => g.png(l, `(W-w)/2`, cy[j] ?? 0, { enable: between(a, b) }));
      });
    } else {
      const lines = pngs[`${ctx.key}-lines`] ?? [];
      const ys = stack(lines, anchorY(f), TGAP);
      lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0));
    }
    return;
  }
  if (ctx.lyricLines?.length) {
    const ls = ctx.lyricLines;
    ls.forEach((line, i) => {
      const lineEnd = i + 1 < ls.length ? ls[i + 1]![0]!.start - 0.05 : ctx.dur;
      line.forEach((wd, h) => {
        const a = h === 0 ? Math.max(0, wd.start - 0.15) : wd.start;
        const b = h + 1 < line.length ? line[h + 1]!.start : lineEnd;
        const img = pngs[`${ctx.key}-L${i}-h${h}`] ?? [];
        const cy = stack(img, anchorY(f), GAP);
        img.forEach((l, j) => g.png(l, `(W-w)/2`, cy[j] ?? 0, h === 0 ? { pop: a, enable: between(a, b) } : { enable: between(a, b) }));
      });
    });
    if (f.progressBar) {
      g.add(`color=c=${C.hook}:s=${W}x10:r=${FPS}:d=${ctx.dur}[bar]`);
      g.overlay("[bar]", `-w+w*t/${ctx.dur}`, 0);
    }
    return;
  }
  const opener = pngs[`${ctx.key}-opener`] ?? [];
  const from = opener.length ? OPENER_S : 0;
  if (opener.length) {
    const ys = stack(opener, 900, GAP);
    opener.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { pop: 0.05 + i * 0.12, enable: `lt(t,${OPENER_S})` }));
  }
  const lines = pngs[`${ctx.key}-lines`] ?? [];
  const ys = stack(lines, anchorY(f), GAP);
  const finalAt = Math.max(from + 2, ctx.dur - 2.5);
  const beatsIn = (a: number, b: number) => ctx.beatsLocal.filter((t) => t >= a && t < b);
  if (f.textReveal === "word-per-beat") buildBeat(g, ctx, pngs, from);
  else if (f.textReveal === "chunks-on-beat" || f.textReveal === "karaoke") {
    const cs = chunks(ctx.caption);
    const words = cs.reduce((n, c) => n + c.split(/\s+/).length, 0);
    // one word per beat (karaoke) or one block per beat group; fall back to even spacing on slow/absent beats
    let beats = beatsIn(from, finalAt);
    const need = f.textReveal === "karaoke" ? words : cs.length;
    if (beats.length < need) beats = Array.from({ length: need }, (_, i) => from + ((finalAt - from) * i) / need);
    const step = beats.length / need;
    let w = 0;
    cs.forEach((c, i) => {
      const n = c.split(/\s+/).length;
      const t0 = beats[Math.floor((f.textReveal === "karaoke" ? w : i) * step)]!;
      const t1 = i + 1 < cs.length ? beats[Math.floor((f.textReveal === "karaoke" ? w + n : i + 1) * step)] ?? finalAt : finalAt;
      if (f.textReveal === "chunks-on-beat") {
        const img = pngs[`${ctx.key}-c${i}`] ?? [];
        const cy = stack(img, anchorY(f), GAP);
        img.forEach((l, j) => g.png(l, `(W-w)/2`, cy[j] ?? 0, { pop: t0, enable: between(t0, t1) }));
      } else {
        for (let h = 0; h < n; h++) {
          const a = h === 0 ? t0 : beats[Math.floor((w + h) * step)] ?? t0;
          const b = h + 1 < n ? beats[Math.floor((w + h + 1) * step)] ?? t1 : t1;
          const img = pngs[`${ctx.key}-c${i}-h${h}`] ?? [];
          const cy = stack(img, anchorY(f), GAP);
          img.forEach((l, j) => g.png(l, `(W-w)/2`, cy[j] ?? 0, h === 0 ? { pop: a, enable: between(a, b) } : { enable: between(a, b) }));
        }
      }
      w += n;
    });
    lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { pop: finalAt + i * 0.12, enable: `gte(t,${finalAt})` }));
  } else lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { pop: from + 0.2 + i * 0.6 }));
  if (f.progressBar) {
    g.add(`color=c=${C.hook}:s=${W}x10:r=${FPS}:d=${ctx.dur}[bar]`);
    g.overlay("[bar]", `-w+w*t/${ctx.dur}`, 0);
  }
}

function ffmpegArgs(template: Template, ctx: Ctx, pngs: Record<string, Png[]>, audio: string, out: string): string[] {
  // Slowly rotating gradients keep the frame alive; beat-cut has its own colour flashes.
  const GRADIENT: Partial<Record<Template, [string, string, string]>> = {
    lyrics: ["0x5c1236", "0x0a0a0d", "0x10303b"],
    pov: ["0x0f3644", "0x0a0a0d", "0x3a0f2c"],
  };
  const g = new Graph(ctx.dur, GRADIENT[template] ?? (ctx.fmt ? GRADIENT.lyrics : undefined));
  if (ctx.footage) g.useFootage(ctx.footage);
  const d = ctx.dur;
  g.add(`[0:a]atrim=0:${d},asetpts=PTS-STARTPTS,afade=t=in:d=0.05,afade=t=out:st=${(d - 0.4).toFixed(2)}:d=0.4,asplit=2[aout][avis]`);
  if (ctx.fmt) buildAi(g, ctx, pngs);
  else if (template === "lyrics") buildLyrics(g, ctx, pngs);
  else if (template === "pov") buildPov(g, ctx, pngs);
  else {
    g.add(`[avis]anullsink`);
    buildBeat(g, ctx, pngs);
  }
  // No song/artist label burned in: the credit goes in the post text (caption.txt), not on the video.
  if (ctx.sample) g.png(ctx.sample, `W-w-40`, 60);
  const { filter, videoOut } = g.build();
  return [
    "-y", "-hide_banner", "-loglevel", "error",
    "-i", audio,
    ...g.inputs,
    "-filter_complex", filter,
    "-map", videoOut, "-map", "[aout]",
    "-t", String(d), "-r", String(FPS),
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-maxrate", "1800k", "-bufsize", "3600k", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "160k",
    "-movflags", "+faststart",
    out,
  ];
}

// ---------------------------------------------------------------- main

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(n, queue.length) }, async () => {
      for (let it = queue.shift(); it !== undefined; it = queue.shift()) await fn(it);
    })
  );
}

async function main(): Promise<void> {
  const t0 = Date.now();
  const { song, live, sample: sampleData } = await loadSong(songArg);
  const hook = song.candidates.find((c) => c.rank === RANK);
  if (!hook) throw new Error(`${song.id} has no rank-${RANK} candidate`);
  const dur = +(hook.end - hook.start).toFixed(3);
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  console.log(`[clips] ${song.title} — ${song.artist} · proposal #${RANK} ${fmt(hook.start)}–${fmt(hook.end)} · ${live ? "LIVE" : "cache"}${sampleData ? " (SAMPLE DATA)" : ""}`);

  const captions: CaptionFile = await getCaptions(ROOT, song, `${fmt(hook.start)}–${fmt(hook.end)}`, { refresh: !!flag("refresh-captions") });
  const sample = sampleData || captions.source === "sample";
  console.log(`[clips] captions: ${captions.source}${captions.model ? ` (${captions.model})` : ""}`);

  const outDir = path.join(ROOT, "public/clips", song.id);
  const tmp = path.join(ROOT, ".clip-tmp", song.id);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const audio = await loadAudio(song, hook.start, hook.end, tmp, live);
  const beatsLocal = song.beats.filter((b) => b >= hook.start && b < hook.end).map((b) => +(b - hook.start).toFixed(3));

  let edit: EditSpec | null = null;
  if (AI) {
    const gaps = beatsLocal.slice(1).map((b, i) => b - beatsLocal[i]!).sort((a, b) => a - b);
    const bpm = gaps.length ? 60 / gaps[Math.floor(gaps.length / 2)]! : null;
    edit = await getEditSpec(ROOT, song, `${fmt(hook.start)}–${fmt(hook.end)}`, bpm, captions);
    console.log(`[clips] edit: ${edit.source}${edit.model ? ` (${edit.model})` : ""} · ${TEMPLATES.map((t) => `${t}: ${edit!.formats[t].concept}`).join(" | ")}`);
  }
  const words: CaptionSet = edit ? edit.captions : captions.captions;

  // Lyric clip: when the label's lyrics are in data/lyrics/<id>.txt, the lyrics template shows the real sung words,
  // timed to the hook (scripts/lyrics-sync.py). Never Whisper's own words: it mishears sung Romanian.
  const jobs0 = () => LANGS.flatMap((l) => TEMPLATES.map((t) => `${l}-${t}`)).filter((j) => !ONLY || ONLY.includes(j));
  let lyricLines: LyricLine[] | null = null;
  const lyricsFile = path.join(ROOT, "data/lyrics", `${song.id}.txt`);
  // LYRICS_TEST_JSON (local visual test only, never for real renders): skip the sync and use these timed words
  if (process.env.LYRICS_TEST_JSON) {
    const ws = JSON.parse(readFileSync(process.env.LYRICS_TEST_JSON, "utf8")) as { words: (LyricLine[number] & { line: number })[] };
    const byLine = new Map<number, LyricLine>();
    for (const w of ws.words) byLine.set(w.line, [...(byLine.get(w.line) ?? []), w]);
    lyricLines = [...byLine.values()].flatMap((l) => (l.length > 5 ? [l.slice(0, Math.ceil(l.length / 2)), l.slice(Math.ceil(l.length / 2))] : [l]));
  } else if ((edit || SYNC_MUSIC) && existsSync(lyricsFile) && jobs0().some((j) => j.endsWith("-lyrics"))) {
    const outFile = path.join(tmp, "lyrics-sync.json");
    const res = await run(BACKEND_PY, [path.join(ROOT, "scripts/lyrics-sync.py"), "--audio", audio, "--lyrics", lyricsFile, "--dur", String(dur), "--out", outFile]).catch((e: unknown) => `failed: ${e}`);
    console.log(`[clips] lyrics sync: ${String(res).trim()}`);
    const ws = existsSync(outFile) ? (JSON.parse(readFileSync(outFile, "utf8")) as { words: LyricLine; matched: number }) : null;
    if (ws && ws.words.length >= 4 && ws.matched >= 0.5) {
      // one screen per lyric line; long lines (> 5 words) split in two halves
      const byLine = new Map<number, LyricLine>();
      for (const w of ws.words as (LyricLine[number] & { line: number })[]) byLine.set(w.line, [...(byLine.get(w.line) ?? []), w]);
      lyricLines = [...byLine.values()].flatMap((l) => (l.length > 5 ? [l.slice(0, Math.ceil(l.length / 2)), l.slice(Math.ceil(l.length / 2))] : [l]));
    }
    // one machine-readable line for the UI (app/api/clips): did the pasted lyrics land on the singing?
    console.log(`[clips] lyrics result: ${JSON.stringify(lyricLines
      ? { ok: true, words: lyricLines.flat().length, matched: ws?.matched ?? null }
      : { ok: false, words: ws?.words.length ?? 0, matched: ws?.matched ?? null })}`);
  }
  let downbeats: number[] | null = null;
  if (SYNC_MUSIC && !edit && jobs0().some((j) => j.endsWith("-lyrics"))) {
    const outFile = path.join(tmp, "downbeats.json");
    const res = await run(BACKEND_PY, [path.join(ROOT, "scripts/caption-downbeats.py"), "--audio", audio, "--beats", beatsLocal.join(","), "--out", outFile]).catch((e: unknown) => `failed: ${e}`);
    console.log(`[clips] downbeats: ${String(res).trim()}`);
    if (existsSync(outFile)) downbeats = (JSON.parse(readFileSync(outFile, "utf8")) as { downbeats: number[] }).downbeats;
  }
  const bgByTemplate: Partial<Record<Template, string>> = {};

  let footage: FootagePlan | null = null;
  if (FOOTAGE) {
    if (!existsSync(FOOTAGE)) throw new Error(`footage not found: ${FOOTAGE}`);
    const planFile = path.join(tmp, "footage-plan.json");
    const res = await run(BACKEND_PY, [
      path.join(ROOT, "scripts/footage-plan.py"),
      "--footage", FOOTAGE, "--audio", audio, "--dur", String(dur), "--beats", beatsLocal.join(","), "--out", planFile,
    ]);
    footage = JSON.parse(readFileSync(planFile, "utf8")) as FootagePlan;
    console.log(`[clips] footage plan: ${res.trim()}`);
    if (edit) {
      const wanted = [...new Set((ONLY ?? TEMPLATES.map((t) => `x-${t}`)).map((j) => j.split("-")[1] as Template))];
      await Promise.all(wanted.map(async (t) => {
        const f = edit!.formats[t];
        const out = path.join(tmp, `footage-bg-${t}.mp4`);
        await renderFootageBg({ ...footage!, segments: segmentsFor(footage!, beatsLocal, dur, f) }, dur, out, f, beatsLocal);
        bgByTemplate[t] = out;
      }));
    } else {
      const bgFile = path.join(tmp, "footage-bg.mp4");
      await renderFootageBg(footage, dur, bgFile);
      footage = { ...footage, prepared: bgFile };
    }
  }

  const jobs = LANGS.flatMap((lang) => TEMPLATES.map((template) => ({ lang, template })))
    .filter((j) => !ONLY || ONLY.includes(`${j.lang}-${j.template}`));

  // 1) all text → PNG in one Python call
  const items: TextItem[] = [
    { key: "credit", text: `${song.title} — ${song.artist}`, font: FONT.bold, size: 42, color: "#ffffff", maxWidth: 960, split: false, box: { color: "#0a0a0dcc", pad: 16, radius: 14 } },
    { key: "sample", text: "SAMPLE", font: FONT.bold, size: 34, color: "#0a0a0d", maxWidth: 400, split: false, box: { color: "#fbbf24", pad: 12, radius: 8 } },
    ...jobs.flatMap(({ lang, template }) => textItemsFor({ template, caption: words[lang][template], key: `${lang}-${template}`, fmt: edit?.formats[template] ?? null, opener: template === "lyrics" && lyricLines ? null : edit?.openers?.[template][lang] ?? null, lyricLines: template === "lyrics" && (lang === "ro" || !edit) ? lyricLines : null })),
  ];
  const pngs = await renderText(items, path.join(tmp, "text"));
  const credit = pngs.credit?.[0];
  if (!credit) throw new Error("credit text failed to render");
  const samplePng = sample ? (pngs.sample?.[0] ?? null) : null;

  // 2) render videos in parallel
  const clips: { template: Template; lang: Lang; country: string; file: string; poster: string; caption: string; ms: number }[] = [];
  await pool(jobs, JOBS, async ({ lang, template }) => {
    const started = Date.now();
    const name = `${template}-${lang}`;
    const out = path.join(outDir, `${name}.mp4`);
    const ctx: Ctx = {
      dur, beatsLocal, caption: words[lang][template], credit, sample: samplePng, key: `${lang}-${template}`,
      footage: footage && bgByTemplate[template] ? { ...footage, prepared: bgByTemplate[template] } : footage,
      fmt: edit?.formats[template] ?? null,
      opener: template === "lyrics" && lyricLines ? null : edit?.openers?.[template][lang] ?? null,
      lyricLines: template === "lyrics" && (lang === "ro" || !edit) ? lyricLines : null,
      downbeats: template === "lyrics" ? downbeats : null,
    };
    if (ctx.lyricLines) ctx.caption = ctx.lyricLines.map((l) => l.map((x) => x.w).join(" ")).join(" / ");
    await run("ffmpeg", ffmpegArgs(template, ctx, pngs, audio, out));
    const posterAt = template === "beat" ? dur - 1 : template === "lyrics" ? 4.5 : 2;
    await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(posterAt), "-i", out, "-frames:v", "1", "-q:v", "4", path.join(outDir, `${name}.jpg`)]);
    const ms = Date.now() - started;
    clips.push({ template, lang, country: LANG_INFO[lang].country, file: `/clips/${song.id}/${name}.mp4`, poster: `/clips/${song.id}/${name}.jpg`, caption: ctx.caption, ms });
    console.log(`[clips] ✓ ${name}  ${(ms / 1000).toFixed(1)} s`);
  });

  // 3) manifest (merge with an existing one when --only re-renders a subset)
  const manifestPath = path.join(outDir, "manifest.json");
  type Manifest = { clips: typeof clips } & Record<string, unknown>;
  const prev0: Manifest | null = ONLY && existsSync(manifestPath) ? (JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest) : null;
  // a different proposal = a different 15 s: clips cut from the old window are dropped, not mixed in
  const prevWin = (prev0?.window as { start?: number } | undefined)?.start;
  const prev = prev0 && prevWin !== undefined && Math.abs(prevWin - hook.start) < 0.01 ? prev0 : null;
  const merged = [...(prev?.clips ?? []).filter((c) => !clips.some((n) => n.file === c.file)), ...clips];
  const order = (c: (typeof clips)[number]) => TEMPLATES.indexOf(c.template) * 10 + LANGS.indexOf(c.lang);
  merged.sort((a, b) => order(a) - order(b));
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        songId: song.id,
        title: song.title,
        artist: song.artist,
        window: { start: hook.start, end: hook.end },
        rank: RANK,   // which of the engine's 3 proposals these clips are cut from
        sampleData,
        captionSource: edit?.source === "claude" ? "claude" : captions.source,
        captionModel: edit?.source === "claude" ? edit.model : captions.model,
        generatedAt: new Date().toISOString(),
        // AI edit of this generation (null = fixed templates): who chose the format and what it is.
        edit: edit ? { source: edit.source, model: edit.model, formats: edit.formats, openers: edit.openers } : ONLY ? ((prev as { edit?: unknown } | null)?.edit ?? null) : null,
        // Background video of the latest render (null = gradient).
        footage: FOOTAGE ? path.resolve(FOOTAGE) : null,
        clips: merged.map(({ ms: _ms, ...c }) => c),
      },
      null,
      2
    ) + "\n"
  );
  const indexPath = path.join(ROOT, "public/clips/index.json");
  const prevIndex = existsSync(indexPath) ? (JSON.parse(readFileSync(indexPath, "utf8")) as { songs?: string[] }) : {};
  const songs = [...new Set([...(prevIndex.songs ?? []), song.id])].sort();
  writeFileSync(indexPath, JSON.stringify({ latest: song.id, songs }, null, 2) + "\n");
  rmSync(tmp, { recursive: true, force: true }); // only ours: other renders may run in parallel
  console.log(`[clips] ${clips.length} clips in ${((Date.now() - t0) / 1000).toFixed(1)} s → public/clips/${song.id}/`);
}

// ---------------------------------------------------------------- export: one post package per song

type UgcSummary = { formats: { format: string; views: number }[]; suggestedTemplate: "beat" | "lyrics"; hashtags: string[] };

/** "Carla's Dreams" → "#carlasdreams"; letters/digits only, diacritics dropped. */
const tag = (s: string) => "#" + s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

async function exportIds(): Promise<string[]> {
  const ids = args.filter((a) => !a.startsWith("--"));
  if (ids.length) return ids;
  // The scored Global Records songs (backtest) + Rampampam (unscored, but a showcase song).
  const bt = API ? ((await (await fetchLive(`${API}/backtest`, 5000)).json()) as { songs: { id: string }[] }) : readJson<{ songs: { id: string }[] }>("public/cache/backtest.json");
  return [...new Set([...bt.songs.map((r) => r.id).filter((id) => id.startsWith("gr-")), "gr-minelli-rampampam"])];
}

async function exportOne(id: string, hitById: Map<string, boolean | null>): Promise<Record<string, unknown>[]> {
  const { song, live } = await loadSong(id);
  const hook = song.candidates.find((c) => c.rank === 1);
  if (!hook) throw new Error(`${id} has no rank-1 candidate`);
  const dur = +(hook.end - hook.start).toFixed(3);
  const fmt = (x: number) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, "0")}`;

  // Fan-video summary: metadata only (titles/views/hashtags), nothing is downloaded from YouTube.
  let summary: UgcSummary | null = null;
  try {
    summary = ((await (await fetchLive(`${API}/songs/${encodeURIComponent(id)}/ugc`, 5000)).json()) as { summary?: UgcSummary }).summary ?? null;
  } catch {
    summary = null;
  }
  const template: Template = summary?.suggestedTemplate === "beat" ? "beat" : "lyrics";

  const captions = await getCaptions(ROOT, song, `${fmt(hook.start)}–${fmt(hook.end)}`, { refresh: false });
  const sample = captions.source === "sample";
  const hookLine = captions.captions.ro[template];

  const outDir = path.join(ROOT, "exports", id);
  const tmp = path.join(ROOT, ".clip-tmp", `export-${id}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const mp4 = path.join(outDir, `${id}.mp4`);
  // Fast path: the 12 clips are already rendered from this window with these captions → copy the RO one.
  const rendered = path.join(ROOT, "public/clips", id);
  const rm = existsSync(path.join(rendered, "manifest.json"))
    ? (JSON.parse(readFileSync(path.join(rendered, "manifest.json"), "utf8")) as { captionSource?: string; window?: { start: number } })
    : null;
  if (rm && rm.captionSource === captions.source && Math.abs((rm.window?.start ?? -1) - hook.start) < 0.01 && existsSync(path.join(rendered, `${template}-ro.mp4`))) {
    copyFileSync(path.join(rendered, `${template}-ro.mp4`), mp4);
    copyFileSync(path.join(rendered, `${template}-ro.jpg`), path.join(outDir, "cover.jpg"));
  } else {
  const audio = await loadAudio(song, hook.start, hook.end, tmp, live);
  const beatsLocal = song.beats.filter((b) => b >= hook.start && b < hook.end).map((b) => +(b - hook.start).toFixed(3));
  const creditText = `${song.artist} – ${song.title} · Global Records`;
  const pngs = await renderText(
    [
      { key: "credit", text: creditText, font: FONT.bold, size: 42, color: "#ffffff", maxWidth: 960, split: false, box: { color: "#0a0a0dcc", pad: 16, radius: 14 } },
      { key: "sample", text: "SAMPLE", font: FONT.bold, size: 34, color: "#0a0a0d", maxWidth: 400, split: false, box: { color: "#fbbf24", pad: 12, radius: 8 } },
      ...textItemsFor({ template, caption: hookLine, key: `ro-${template}` }),
    ],
    path.join(tmp, "text")
  );
  const credit = pngs.credit?.[0];
  if (!credit) throw new Error("credit text failed to render");
  const ctx: Ctx = { dur, beatsLocal, caption: hookLine, credit, sample: sample ? (pngs.sample?.[0] ?? null) : null, key: `ro-${template}` };
  await run("ffmpeg", ffmpegArgs(template, ctx, pngs, audio, mp4));
  const coverAt = template === "beat" ? dur - 1 : 4.5;
  await run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-ss", String(coverAt), "-i", mp4, "-frames:v", "1", "-q:v", "3", path.join(outDir, "cover.jpg")]);
  }

  const seen = new Set<string>();
  const hashtags = [tag(song.title), tag(song.artist.split(/\s+(?:x|feat\.?|&)\s+/i)[0] ?? song.artist), ...(summary?.hashtags ?? [])]
    .filter((h) => h.length > 1 && !seen.has(h.toLowerCase()) && seen.add(h.toLowerCase()))
    .slice(0, 6);
  const captionTxt = [hookLine, "", `${song.artist} – ${song.title} · Global Records`, "", hashtags.join(" "), ""].join("\n");
  writeFileSync(path.join(outDir, "caption.txt"), captionTxt);
  rmSync(tmp, { recursive: true, force: true });

  const top = summary?.formats.slice().sort((a, b) => b.views - a.views)[0];
  console.log(`[export] ✓ ${id}  ${template}${top ? ` (fans: ${top.format})` : " (no fan videos)"}  ${fmt(hook.start)}`);
  const markets = await exportMarkets(song, hook, hitById.get(id) ?? null, captions);
  return [{
    market: "",
    songId: id,
    title: song.title,
    artist: song.artist,
    template,
    fanFormat: top?.format ?? null,
    hookStart: hook.start,
    hookEnd: hook.end,
    hit: hitById.get(id) ?? null,
    captionSource: captions.source,
    hashtags,
    files: { video: `${id}/${id}.mp4`, cover: `${id}/cover.jpg`, caption: `${id}/caption.txt` },
  }, ...markets];
}

type MarketsPayload = {
  markets: { code: string; recommendation?: { template: "beat" | "lyrics"; hashtags: string[]; why: string } | null }[];
};

/**
 * One package per market that has a recommendation: the already-rendered clip in that market's
 * language and recommended template (public/clips/<id>/<template>-<lang>.mp4), plus a caption in
 * that language. Needs the 12 clips rendered with the same captions; skips the market otherwise.
 */
async function exportMarkets(
  song: SongDetail,
  hook: { start: number; end: number },
  hit: boolean | null,
  captions: CaptionFile
): Promise<Record<string, unknown>[]> {
  let data: MarketsPayload;
  try {
    data = (await (await fetchLive(`${API}/songs/${encodeURIComponent(song.id)}/markets`, 5000)).json()) as MarketsPayload;
  } catch {
    return [];
  }
  const manifestFile = path.join(ROOT, "public/clips", song.id, "manifest.json");
  const manifest = existsSync(manifestFile) ? (JSON.parse(readFileSync(manifestFile, "utf8")) as { captionSource?: string; window?: { start: number } }) : null;
  if (!manifest || manifest.captionSource !== captions.source || Math.abs((manifest.window?.start ?? -1) - hook.start) > 0.01) {
    console.warn(`[export] ${song.id}: rendered clips don't match the current window/captions, market packages skipped`);
    return [];
  }
  const rows: Record<string, unknown>[] = [];
  for (const mk of data.markets) {
    const rec = mk.recommendation;
    const lang = mk.code.toLowerCase() as Lang;
    if (!rec || !LANGS.includes(lang)) continue;
    const src = path.join(ROOT, "public/clips", song.id, `${rec.template}-${lang}`);
    if (!existsSync(`${src}.mp4`)) continue;
    const dir = path.join(ROOT, "exports", song.id, mk.code);
    mkdirSync(dir, { recursive: true });
    copyFileSync(`${src}.mp4`, path.join(dir, `${song.id}-${mk.code}.mp4`));
    copyFileSync(`${src}.jpg`, path.join(dir, "cover.jpg"));
    const line = captions.captions[lang][rec.template];
    const tags = [...new Set(rec.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`)))].slice(0, 6);
    writeFileSync(path.join(dir, "caption.txt"), [line, "", `${song.artist} – ${song.title} · Global Records`, "", tags.join(" "), ""].join("\n"));
    rows.push({
      market: mk.code,
      songId: song.id,
      title: song.title,
      artist: song.artist,
      template: rec.template,
      fanFormat: null,
      hookStart: hook.start,
      hookEnd: hook.end,
      hit,
      captionSource: captions.source,
      hashtags: tags,
      why: rec.why,
      files: {
        video: `${song.id}/${mk.code}/${song.id}-${mk.code}.mp4`,
        cover: `${song.id}/${mk.code}/cover.jpg`,
        caption: `${song.id}/${mk.code}/caption.txt`,
      },
    });
  }
  if (rows.length) console.log(`[export]   ${song.id}: markets ${rows.map((r) => r.market).join(", ")}`);
  return rows;
}

async function exportMain(): Promise<void> {
  const t0 = Date.now();
  if (!API) throw new Error("--export needs NEXT_PUBLIC_API_URL (fan-video summary + licensed audio)");
  const ids = await exportIds();
  const bt = (await (await fetchLive(`${API}/backtest`, 5000)).json()) as { songs: { id: string; hit: boolean }[] };
  const hitById = new Map<string, boolean | null>(bt.songs.map((r) => [r.id, r.hit]));
  const rows: Record<string, unknown>[] = [];
  const failed: string[] = [];
  await pool(ids, JOBS, async (id) => {
    try {
      rows.push(...(await exportOne(id, hitById)));
    } catch (err) {
      failed.push(id);
      console.error(`[export] ✗ ${id}: ${err instanceof Error ? err.message : err}`);
    }
  });
  rows.sort((a, b) => String(a.songId).localeCompare(String(b.songId)) || String(a.market).localeCompare(String(b.market)));
  const dir = path.join(ROOT, "exports");
  writeFileSync(path.join(dir, "index.json"), JSON.stringify({ generatedAt: new Date().toISOString(), count: rows.length, songs_n: new Set(rows.map((r) => r.songId)).size, failed, songs: rows }, null, 2) + "\n");
  const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = ["songId", "market", "title", "artist", "template", "fanFormat", "hookStart", "hookEnd", "hit", "captionSource", "video", "cover", "caption"];
  const csv = [head.join(","), ...rows.map((r) => {
    const f = r.files as Record<string, string>;
    return [r.songId, r.market || "all", r.title, r.artist, r.template, r.fanFormat, r.hookStart, r.hookEnd, r.hit === null ? "unscored" : r.hit ? "HIT" : "MISS", r.captionSource, f.video, f.cover, f.caption].map(csvCell).join(",");
  })].join("\n") + "\n";
  writeFileSync(path.join(dir, "index.csv"), csv);
  rmSync(path.join(ROOT, ".clip-tmp"), { recursive: true, force: true });
  console.log(`[export] ${rows.length} packages${failed.length ? `, ${failed.length} failed (${failed.join(", ")})` : ""} in ${((Date.now() - t0) / 1000).toFixed(1)} s → exports/`);
  if (failed.length) process.exit(1);
}

(flag("export") ? exportMain() : main()).catch((err: unknown) => {
  console.error("[clips] FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
