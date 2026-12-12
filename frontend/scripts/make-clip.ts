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
import { getCaptions, LANG_INFO, LANGS, TEMPLATES, type CaptionFile, type Lang, type Template } from "./captions.ts";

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

  /** Overlay a PNG at (x,y); optional alpha fade-in at `fadeIn` s; optional enable expression. */
  png(p: Png, x: number | string, y: number | string, o: { fadeIn?: number; enable?: string } = {}): void {
    const i = this.addImage(p.file);
    let src = `[${i}:v]`;
    if (o.fadeIn !== undefined) {
      const f = `f${this.n}`;
      this.chains.push(`${src}format=rgba,fade=t=in:st=${o.fadeIn.toFixed(3)}:d=0.35:alpha=1[${f}]`);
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

type Ctx = { dur: number; beatsLocal: number[]; caption: string; credit: Png; sample: Png | null; key: string };

function textItemsFor(ctx: { template: Template; caption: string; key: string }): TextItem[] {
  const { template, caption, key } = ctx;
  if (template === "lyrics")
    return [{ key: `${key}-lines`, text: caption, font: FONT.display, size: 108, color: "#ffffff", maxWidth: 940, split: true, box: null }];
  if (template === "pov")
    return [
      { key: `${key}-lines`, text: caption, font: FONT.display, size: 78, color: "#0a0a0d", maxWidth: 900, split: true, box: { color: "#ffffff", pad: 22, radius: 18 } },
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

function buildLyrics(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>): void {
  const lines = pngs[`${ctx.key}-lines`] ?? [];
  const ys = stack(lines, 800, 18);
  lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { fadeIn: 0.3 + i * 0.9 }));
  g.add(`[avis]lowpass=f=160,lowpass=f=160,volume=0.95,showwaves=s=${W}x260:mode=cline:colors=${C.hook}:rate=${FPS}:scale=sqrt:draw=full,format=rgba[wave]`);
  g.overlay("[wave]", 0, 1330);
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
  g.add(`[avis]showfreqs=s=${W}x620:mode=bar:ascale=cbrt:fscale=log:win_size=2048:averaging=2:rate=${FPS}:colors=${C.replay},format=rgba[freqs]`);
  g.overlay("[freqs]", 0, 960);
}

function buildBeat(g: Graph, ctx: Ctx, pngs: Record<string, Png[]>): void {
  const words = [...new Set(ctx.caption.split(/\s+/).map(beatWord).filter(Boolean))];
  const sequence = ctx.caption.split(/\s+/).map(beatWord).filter(Boolean);
  const finalAt = Math.max(2, ctx.dur - 2.5);
  const beats = ctx.beatsLocal.filter((t) => t < finalAt);
  if (beats.length < 2) for (let t = 0; t < finalAt; t += 0.5) beats.push(t);
  beats.sort((a, b) => a - b);

  const bgCycle = [null, C.hook, C.panel, C.replay] as const; // null = stage (base colour)
  const bgIntervals = new Map<string, string[]>();
  const wordIntervals = new Map<string, string[]>(); // pngKey → enable terms

  beats.forEach((t0, k) => {
    const t1 = Math.min(beats[k + 1] ?? finalAt, finalAt);
    if (t1 <= t0) return;
    const bg = bgCycle[k % bgCycle.length] ?? null;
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
    if (p) g.png(p, `(W-w)/2`, Math.round((H - p.h) / 2 - 60), { enable: terms.join("+") });
  }
  const lines = pngs[`${ctx.key}-lines`] ?? [];
  const ys = stack(lines, 860, 16);
  lines.forEach((l, i) => g.png(l, `(W-w)/2`, ys[i] ?? 0, { fadeIn: finalAt + i * 0.25, enable: `gte(t,${finalAt})` }));
}

function ffmpegArgs(template: Template, ctx: Ctx, pngs: Record<string, Png[]>, audio: string, out: string): string[] {
  // Slowly rotating gradients keep the frame alive; beat-cut has its own colour flashes.
  const GRADIENT: Partial<Record<Template, [string, string, string]>> = {
    lyrics: ["0x5c1236", "0x0a0a0d", "0x10303b"],
    pov: ["0x0f3644", "0x0a0a0d", "0x3a0f2c"],
  };
  const g = new Graph(ctx.dur, GRADIENT[template]);
  const d = ctx.dur;
  g.add(`[0:a]atrim=0:${d},asetpts=PTS-STARTPTS,afade=t=in:d=0.05,afade=t=out:st=${(d - 0.4).toFixed(2)}:d=0.4,asplit=2[aout][avis]`);
  if (template === "lyrics") buildLyrics(g, ctx, pngs);
  else if (template === "pov") buildPov(g, ctx, pngs);
  else {
    g.add(`[avis]anullsink`);
    buildBeat(g, ctx, pngs);
  }
  g.png(ctx.credit, `(W-w)/2`, 1720);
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
  const hook = song.candidates.find((c) => c.rank === 1);
  if (!hook) throw new Error(`${song.id} has no rank-1 candidate`);
  const dur = +(hook.end - hook.start).toFixed(3);
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  console.log(`[clips] ${song.title} — ${song.artist} · hook ${fmt(hook.start)}–${fmt(hook.end)} · ${live ? "LIVE" : "cache"}${sampleData ? " (SAMPLE DATA)" : ""}`);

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

  const jobs = LANGS.flatMap((lang) => TEMPLATES.map((template) => ({ lang, template })))
    .filter((j) => !ONLY || ONLY.includes(`${j.lang}-${j.template}`));

  // 1) all text → PNG in one Python call
  const items: TextItem[] = [
    { key: "credit", text: `${song.title} — ${song.artist}`, font: FONT.bold, size: 42, color: "#ffffff", maxWidth: 960, split: false, box: { color: "#0a0a0dcc", pad: 16, radius: 14 } },
    { key: "sample", text: "SAMPLE", font: FONT.bold, size: 34, color: "#0a0a0d", maxWidth: 400, split: false, box: { color: "#fbbf24", pad: 12, radius: 8 } },
    ...jobs.flatMap(({ lang, template }) => textItemsFor({ template, caption: captions.captions[lang][template], key: `${lang}-${template}` })),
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
    const ctx: Ctx = { dur, beatsLocal, caption: captions.captions[lang][template], credit, sample: samplePng, key: `${lang}-${template}` };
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
  const prev: Manifest | null = ONLY && existsSync(manifestPath) ? (JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest) : null;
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
        sampleData,
        captionSource: captions.source,
        captionModel: captions.model,
        generatedAt: new Date().toISOString(),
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
