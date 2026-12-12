// Imports real audio files into the offline cache so every screen can show real songs.
//
//   npm run ingest -- ~/Music/GR/*.mp3                 import (title/artist from ID3 tags or "Artist - Title.mp3")
//   npm run ingest -- song.mp3 --title "X" --artist "Y" override tags (single file)
//   npm run ingest -- ~/Music/GR/*.mp3 --clips         also render the 12 clips per song
//   npm run ingest -- --list=imported                  home/vote show only imported songs (--list=all to undo)
//   npm run ingest -- --remove <id>                    remove an imported song
//
// What it computes (no backend needed):
//   waveform peaks, beat grid (onset autocorrelation), and 3 hook candidates from a LOCAL HEURISTIC
//   (loudness + chorus-like repetition of the harmony + rhythmic density, snapped to bars).
//   These are NOT the model's predictions: every screen labels them "LOCAL ESTIMATE".
//   No replay heatmap → hit/replay stay null (shown as "not scored").
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "public/cache");
const AUDIO = path.join(CACHE, "audio");
const SR = 22050;
const WINDOW = 15;
const ESTIMATOR = "local-heuristic-v1";

type Meta = { sample?: boolean; generatedBy?: string; imported?: Record<string, { file: string; estimator: string; importedAt: string }>; list?: "all" | "imported" };
type SongListEntry = { id: string; title: string; artist: string; duration: number; hit: boolean | null };

// ---------------------------------------------------------------- helpers

function run(cmd: string, args: string[], binary = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (d: Buffer) => out.push(d));
    p.stderr.on("data", (d: Buffer) => (err += d.toString()));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${cmd} exited ${code}: ${err.slice(-800)}`))));
    void binary;
  });
}

const readJson = <T>(file: string, fallback: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : fallback);
const writeJson = (file: string, v: unknown) => writeFileSync(file, JSON.stringify(v, null, 2) + "\n");
const round = (x: number, d = 3) => +x.toFixed(d);
const audioKey = (id: string, s: number, e: number) => `${id}@${+s.toFixed(2)}-${+e.toFixed(2)}`; // = lib/api.ts

const TRANSLIT: Record<string, string> = {
  ł: "l", Ł: "l", ı: "i", İ: "i", ø: "o", ß: "ss",
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n",
  о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya",
};
function slug(s: string): string {
  return [...s.toLowerCase()]
    .map((c) => TRANSLIT[c] ?? c)
    .join("")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50);
}

// ---------------------------------------------------------------- decode + tags

async function decode(file: string): Promise<Float32Array> {
  const buf = await run("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(SR), "-f", "f32le", "-"], true);
  const n = Math.floor(buf.byteLength / 4);
  // copy: Buffer.concat may hand back a pooled slice that is not 4-byte aligned
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + n * 4));
}

async function tags(file: string): Promise<{ title?: string; artist?: string }> {
  try {
    const j = JSON.parse((await run("ffprobe", ["-v", "error", "-show_entries", "format_tags=title,artist", "-of", "json", file])).toString()) as {
      format?: { tags?: Record<string, string> };
    };
    const t = Object.fromEntries(Object.entries(j.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()]));
    return { title: t.title || undefined, artist: t.artist || undefined };
  } catch {
    return {};
  }
}

function fromFilename(file: string): { title: string; artist: string } {
  const base = path.basename(file, path.extname(file)).replace(/[_]+/g, " ").trim();
  const m = /^(.+?)\s+-\s+(.+)$/.exec(base);
  if (m?.[1] && m[2]) return { artist: m[1].trim(), title: m[2].trim() };
  const title = base.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { artist: "Unknown artist", title };
}

// ---------------------------------------------------------------- DSP

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function peaks(x: Float32Array, n = 2000): number[] {
  const per = Math.max(1, Math.floor(x.length / n));
  const raw: number[] = [];
  for (let b = 0; b < n; b++) {
    let s = 0;
    for (let i = b * per; i < Math.min(x.length, (b + 1) * per); i++) s += x[i]! * x[i]!;
    raw.push(Math.sqrt(s / per));
  }
  const max = Math.max(...raw, 1e-9);
  return raw.map((v) => round(v / max));
}

/** Onset strength at hop 256 (11.6 ms): rectified rise of log energy, full band + high band. */
function onsetEnvelope(x: Float32Array): { env: Float64Array; hop: number } {
  const hop = 256;
  const win = 1024;
  const n = Math.max(1, Math.floor((x.length - win) / hop));
  const env = new Float64Array(n);
  let prevFull = 0;
  let prevHigh = 0;
  for (let f = 0; f < n; f++) {
    let full = 0;
    let high = 0;
    const o = f * hop;
    for (let i = 1; i < win; i++) {
      const v = x[o + i]!;
      const d = v - x[o + i - 1]!;
      full += v * v;
      high += d * d;
    }
    const lf = Math.log(1e-6 + full);
    const lh = Math.log(1e-6 + high);
    env[f] = f ? Math.max(0, lf - prevFull) + Math.max(0, lh - prevHigh) : 0;
    prevFull = lf;
    prevHigh = lh;
  }
  return { env, hop };
}

/** Constant-tempo beat grid: autocorrelation picks the period (85–170 BPM), comb search the phase. */
function beatGrid(x: Float32Array, duration: number): { beats: number[]; bpm: number } {
  const { env, hop } = onsetEnvelope(x);
  const mean = env.reduce((a, b) => a + b, 0) / env.length;
  const e = env.map((v) => v - mean);
  const fps = SR / hop;
  let best = { lag: fps / 2, score: -Infinity };
  const lagMin = Math.floor((60 / 170) * fps);
  const lagMax = Math.ceil((60 / 85) * fps);
  const ac: number[] = [];
  for (let lag = lagMin; lag <= lagMax; lag++) {
    let s = 0;
    for (let i = 0; i + lag < e.length; i++) s += e[i]! * e[i + lag]!;
    const bpm = (60 * fps) / lag;
    const w = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.7) ** 2); // mild prior around 120
    ac[lag] = s;
    if (s * w > best.score) best = { lag, score: s * w };
  }
  // parabolic refinement of the peak
  const l = best.lag;
  const y0 = ac[l - 1] ?? ac[l]!;
  const y1 = ac[l]!;
  const y2 = ac[l + 1] ?? ac[l]!;
  const denom = y0 - 2 * y1 + y2;
  const lag = denom !== 0 ? l + (0.5 * (y0 - y2)) / denom : l;

  let bestPhase = 0;
  let bestSum = -Infinity;
  for (let p = 0; p < Math.ceil(lag); p++) {
    let s = 0;
    for (let k = 0; ; k++) {
      const i = Math.round(p + k * lag);
      if (i >= env.length) break;
      s += Math.max(env[i - 1] ?? 0, env[i]!, env[i + 1] ?? 0);
    }
    if (s > bestSum) {
      bestSum = s;
      bestPhase = p;
    }
  }
  const beats: number[] = [];
  const period = (lag * hop) / SR;
  for (let t = (bestPhase * hop) / SR; t < duration; t += period) beats.push(round(t, 3));
  return { beats, bpm: round(60 / period, 1) };
}

/** 12-bin chroma per STFT frame (4096 / hop 2048), 80 Hz–4 kHz. */
function chromaFrames(x: Float32Array): { frames: Float64Array[]; hopSec: number } {
  const N = 4096;
  const hop = 2048;
  const hann = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const pcOf = new Int8Array(N / 2).fill(-1);
  for (let k = 1; k < N / 2; k++) {
    const f = (k * SR) / N;
    if (f < 80 || f > 4000) continue;
    pcOf[k] = (((Math.round(12 * Math.log2(f / 440) + 69) % 12) + 12) % 12) as number;
  }
  const frames: Float64Array[] = [];
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let o = 0; o + N <= x.length; o += hop) {
    for (let i = 0; i < N; i++) {
      re[i] = x[o + i]! * hann[i]!;
      im[i] = 0;
    }
    fft(re, im);
    const c = new Float64Array(12);
    for (let k = 1; k < N / 2; k++) {
      const pc = pcOf[k]!;
      if (pc >= 0) c[pc] = c[pc]! + Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!);
    }
    frames.push(c);
  }
  return { frames, hopSec: hop / SR };
}

type Cand = { start: number; end: number; score: number };

/**
 * LOCAL ESTIMATE of the hook: 15 s windows starting on bar lines, scored by
 *   0.45 loudness + 0.35 repetition (does this harmony come back elsewhere? choruses do) + 0.20 rhythmic density,
 * with a penalty for the intro. Returns the 3 best non-overlapping windows.
 */
function estimateHooks(x: Float32Array, duration: number, beats: number[]): Cand[] {
  const barStarts = beats.filter((_, i) => i % 4 === 0);
  const barDur = barStarts.length > 1 ? (barStarts[barStarts.length - 1]! - barStarts[0]!) / (barStarts.length - 1) : 2;
  const L = Math.max(2, Math.round(WINDOW / barDur));
  const { frames, hopSec } = chromaFrames(x);
  const { env, hop } = onsetEnvelope(x);

  const bars = barStarts.map((t0) => {
    const t1 = t0 + barDur;
    // chroma
    const c = new Float64Array(12);
    for (let f = Math.floor(t0 / hopSec); f < Math.min(frames.length, Math.ceil(t1 / hopSec)); f++) for (let k = 0; k < 12; k++) c[k] = c[k]! + frames[f]![k]!;
    // loudness (dB RMS)
    let s = 0;
    const a = Math.floor(t0 * SR);
    const b = Math.min(x.length, Math.floor(t1 * SR));
    for (let i = a; i < b; i++) s += x[i]! * x[i]!;
    const db = 10 * Math.log10(1e-9 + s / Math.max(1, b - a));
    // onset density
    let o = 0;
    const fa = Math.floor((t0 * SR) / hop);
    const fb = Math.min(env.length, Math.floor((t1 * SR) / hop));
    for (let i = fa; i < fb; i++) o += env[i]!;
    return { t0, c, db, onset: o / Math.max(1, fb - fa) };
  });

  // centre + normalize chroma so "same key" isn't "same part"
  const avg = new Float64Array(12);
  for (const b of bars) {
    const n = Math.hypot(...b.c) || 1;
    for (let k = 0; k < 12; k++) {
      b.c[k] = b.c[k]! / n;
      avg[k] = avg[k]! + b.c[k]! / bars.length;
    }
  }
  for (const b of bars) {
    for (let k = 0; k < 12; k++) b.c[k] = b.c[k]! - avg[k]!;
    const n = Math.hypot(...b.c) || 1;
    for (let k = 0; k < 12; k++) b.c[k] = b.c[k]! / n;
  }
  const sim = (i: number, j: number) => {
    let s = 0;
    for (let k = 0; k < 12; k++) s += bars[i]!.c[k]! * bars[j]!.c[k]!;
    return Math.max(0, s);
  };

  const pct = (arr: number[], p: number) => [...arr].sort((u, v) => u - v)[Math.min(arr.length - 1, Math.floor(p * arr.length))]!;
  const dbs = bars.map((b) => b.db);
  const ons = bars.map((b) => b.onset);
  const [dbLo, dbHi] = [pct(dbs, 0.1), pct(dbs, 0.95)];
  const [onLo, onHi] = [pct(ons, 0.1), pct(ons, 0.95)];
  const norm = (v: number, lo: number, hi: number) => Math.max(0, Math.min(1, (v - lo) / (hi - lo || 1)));

  const raw: { i: number; start: number; loud: number; rep: number; dens: number }[] = [];
  for (let i = 0; i + L <= bars.length; i++) {
    const start = bars[i]!.t0;
    if (start + WINDOW > duration) break;
    let loud = 0;
    let dens = 0;
    for (let k = 0; k < L; k++) {
      loud += norm(bars[i + k]!.db, dbLo, dbHi);
      dens += norm(bars[i + k]!.onset, onLo, onHi);
    }
    let rep = 0;
    for (let j = 0; j + L <= bars.length; j++) {
      if (Math.abs(j - i) < L) continue;
      let s = 0;
      for (let k = 0; k < L; k++) s += sim(i + k, j + k);
      rep = Math.max(rep, s / L);
    }
    raw.push({ i, start, loud: loud / L, rep, dens: dens / L });
  }
  if (raw.length === 0) return [{ start: 0, end: Math.min(WINDOW, duration), score: 0.5 }];
  const repMax = Math.max(...raw.map((r) => r.rep), 1e-9);
  const scored = raw
    .map((r) => {
      let score = 0.45 * r.loud + 0.35 * (r.rep / repMax) + 0.2 * r.dens;
      if (r.start < 10) score *= 0.6; // intros are rarely the sound
      return { start: round(r.start, 2), end: round(r.start + WINDOW, 2), score: round(Math.min(0.99, score), 2) };
    })
    .sort((a, b) => b.score - a.score);

  const picked: Cand[] = [];
  for (const c of scored) {
    if (picked.every((p) => Math.abs(p.start - c.start) >= WINDOW)) picked.push(c);
    if (picked.length === 3) break;
  }
  return picked;
}

// ---------------------------------------------------------------- cache writes

function loadMeta(): Meta {
  return readJson<Meta>(path.join(CACHE, "meta.json"), { sample: true });
}

function writeSongList(meta: Meta): void {
  // All song files on disk, imported first. With list=imported, samples are hidden from the list (files stay).
  const all: SongListEntry[] = readdirSync(CACHE)
    .filter((f) => /^song-.+\.json$/.test(f))
    .map((f) => readJson<SongListEntry & Record<string, unknown>>(path.join(CACHE, f), null as never))
    .map(({ id, title, artist, duration, hit }) => ({ id, title, artist, duration, hit }));
  const imported = meta.imported ?? {};
  const list = all
    .filter((s) => meta.list !== "imported" || imported[s.id])
    .sort((a, b) => Number(!!imported[b.id]) - Number(!!imported[a.id]) || a.id.localeCompare(b.id));
  writeJson(path.join(CACHE, "songs.json"), list);
}

async function importFile(file: string, override: { title?: string; artist?: string }): Promise<string> {
  const t0 = Date.now();
  const tagged = await tags(file);
  const named = fromFilename(file);
  const title = override.title ?? tagged.title ?? named.title;
  const artist = override.artist ?? tagged.artist ?? named.artist;
  const id = slug(`${artist === "Unknown artist" ? "" : artist} ${title}`) || `track-${Date.now().toString(36)}`;

  const x = await decode(file);
  const duration = round(x.length / SR, 2);
  if (duration < WINDOW + 5) throw new Error(`${path.basename(file)} is only ${duration} s; need at least ${WINDOW + 5} s`);
  const { beats, bpm } = beatGrid(x, duration);
  const cands = estimateHooks(x, duration, beats);

  const detail = {
    id,
    title,
    artist,
    duration,
    hit: null,
    peaks: peaks(x),
    heatmap: null,
    replayPeak: null,
    candidates: cands.map((c, i) => ({ rank: i + 1, start: c.start, end: c.end, score: c.score })),
    beats,
  };
  writeJson(path.join(CACHE, `song-${id}.json`), detail);

  // 15 s MP3 slices for each candidate (what the screens and the clip renderer play offline)
  mkdirSync(AUDIO, { recursive: true });
  const index = readJson<Record<string, string>>(path.join(AUDIO, "index.json"), {});
  for (const key of Object.keys(index)) if (key.startsWith(`${id}@`)) delete index[key];
  for (const c of cands) {
    const name = `${id}_${Math.round(c.start * 100)}.mp3`;
    await run("ffmpeg", ["-v", "error", "-y", "-ss", String(c.start), "-t", String(WINDOW), "-i", file, "-af", `afade=t=in:d=0.03,afade=t=out:st=${WINDOW - 0.3}:d=0.3`, "-ac", "2", "-ar", "44100", "-b:a", "192k", path.join(AUDIO, name)]);
    index[audioKey(id, c.start, c.end)] = name;
  }
  writeJson(path.join(AUDIO, "index.json"), index);

  const meta = loadMeta();
  meta.imported = { ...(meta.imported ?? {}), [id]: { file: path.basename(file), estimator: ESTIMATOR, importedAt: new Date().toISOString() } };
  writeJson(path.join(CACHE, "meta.json"), meta);
  writeSongList(meta);

  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  console.log(
    `✓ ${id}  "${title}" — ${artist}  ${fmt(duration)}  ${bpm} BPM  hooks: ${cands.map((c) => `${fmt(c.start)} (${c.score})`).join(", ")}  [${((Date.now() - t0) / 1000).toFixed(1)} s]`
  );
  return id;
}

function remove(id: string): void {
  const meta = loadMeta();
  if (!meta.imported?.[id]) throw new Error(`${id} is not an imported song (samples are managed by npm run sample-data)`);
  const index = readJson<Record<string, string>>(path.join(AUDIO, "index.json"), {});
  for (const [key, file] of Object.entries(index)) {
    if (!key.startsWith(`${id}@`)) continue;
    const f = path.join(AUDIO, file);
    if (existsSync(f)) unlinkSync(f);
    delete index[key];
  }
  writeJson(path.join(AUDIO, "index.json"), index);
  const songFile = path.join(CACHE, `song-${id}.json`);
  if (existsSync(songFile)) unlinkSync(songFile);
  delete meta.imported[id];
  writeJson(path.join(CACHE, "meta.json"), meta);
  writeSongList(meta);
  console.log(`✓ removed ${id} (rendered clips, if any, stay in public/clips/${id}/)`);
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const val = (name: string) => {
    const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (i < 0) return undefined;
    const a = args[i]!;
    if (a.includes("=")) return a.slice(a.indexOf("=") + 1);
    const v = args[i + 1];
    args.splice(i + 1, 1);
    return v;
  };
  const title = val("title");
  const artist = val("artist");
  const removeId = val("remove");
  const list = val("list");
  const withClips = args.includes("--clips");
  const files = args.filter((a) => !a.startsWith("--"));

  if (removeId) return remove(removeId);
  if (list) {
    if (list !== "all" && list !== "imported") throw new Error("--list must be all or imported");
    const meta = loadMeta();
    meta.list = list;
    writeJson(path.join(CACHE, "meta.json"), meta);
    writeSongList(meta);
    console.log(`✓ song list shows ${list === "all" ? "all songs" : "imported songs only"}`);
    if (files.length === 0) return;
  }
  if (files.length === 0) {
    console.log("Usage: npm run ingest -- <audio files…> [--title X --artist Y] [--clips] | --list=imported|all | --remove <id>");
    process.exit(1);
  }
  if (files.length > 1 && (title || artist)) throw new Error("--title/--artist only work with a single file");

  const ids: string[] = [];
  for (const f of files) {
    if (!existsSync(f)) {
      console.error(`✗ not found: ${f}`);
      continue;
    }
    try {
      ids.push(await importFile(f, { title, artist }));
    } catch (e) {
      console.error(`✗ ${path.basename(f)}: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (withClips) {
    for (const id of ids) {
      await new Promise<void>((resolve) => {
        const p = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", path.join(ROOT, "scripts/make-clip.ts"), id], { stdio: "inherit" });
        p.on("close", () => resolve());
      });
    }
  }
  console.log(`\n${ids.length}/${files.length} imported. Hooks are a LOCAL ESTIMATE until the backend's predictions are live.`);
  if (!withClips && ids.length) console.log(`Clips: npm run clips -- ${ids[0]}`);
}

main().catch((err: unknown) => {
  console.error("[ingest] FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
