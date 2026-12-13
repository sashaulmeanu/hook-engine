import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// UGC clips on demand: POST {id} renders all 12 clips (beat, POV, lyrics × RO/PL/TR/BG) for one song;
// GET ?id= reports progress. One job per song; jobs live in this server process only.
type FootageKind = "upload" | "catalogue";
type LyricsResult = { ok: boolean; words: number; matched: number | null };
type Job = { state: "running" | "done" | "error"; done: number; total: number; t0: number; log: string[]; footage: FootageKind | null; mode?: "lyrics"; lyrics?: LyricsResult | null };
const g = globalThis as typeof globalThis & { __clipJobs?: Map<string, Job> };
const jobs = (g.__clipJobs ??= new Map());

const ROOT = process.cwd();
// every template in all 4 languages (RO, PL, TR, BG): "new clips" replace the whole set, so none may go missing
const ONLY = ["ro", "pl", "tr", "bg"].flatMap((l) => ["beat", "pov", "lyrics"].map((t) => `${l}-${t}`));
const okId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,80}$/.test(id);

// Videos kept by the backend's POST /analyze (a juror's MP4): <backend>/data/cache/footage/<id>.<ext>.
const BACKEND = path.resolve(path.dirname(process.env.BACKEND_PY ?? path.resolve(ROOT, "../backend/.venv/bin/python")), "../..");
const VIDEO_EXT = [".mp4", ".mov", ".m4v", ".webm", ".mkv"];

/** Background video for this song: an uploaded video first, then the label's official one (data/footage-map.json). */
function footageFor(id: string): { file: string; kind: FootageKind } | null {
  for (const ext of VIDEO_EXT) {
    const f = path.join(BACKEND, "data/cache/footage", id + ext);
    if (existsSync(f)) return { file: f, kind: "upload" };
  }
  try {
    const map = JSON.parse(readFileSync(path.join(ROOT, "data/footage-map.json"), "utf8")) as { dir: string; files: Record<string, string> };
    const name = map.files[id];
    if (!name) return null;
    const file = path.join(map.dir.replace(/^~(?=\/|$)/, os.homedir()), name);
    return existsSync(file) ? { file, kind: "catalogue" } : null;
  } catch {
    return null;
  }
}

/**
 * Should the report offer to re-render existing clips from a video? Yes when an uploaded video exists that the
 * clips were not cut from, or when the clips are gradient-only and the label's video exists.
 */
function redoFor(id: string): FootageKind | null {
  const f = footageFor(id);
  if (!f) return null;
  let used: string | null = null;
  try {
    const m = JSON.parse(readFileSync(path.join(ROOT, "public/clips", id, "manifest.json"), "utf8")) as { footage?: string | null };
    used = m.footage ?? null;
  } catch {
    return null; // no clips yet: the "make clips" button covers it
  }
  if (f.kind === "upload") return used === path.resolve(f.file) ? null : "upload";
  return used ? null : "catalogue";
}

/** Material the user uploaded for this song (POST /songs/{id}/footage on the backend), if any. */
function materialFor(id: string): { bytes: number; ext: string } | null {
  const f = footageFor(id);
  if (f?.kind !== "upload") return null;
  try {
    return { bytes: statSync(f.file).size, ext: path.extname(f.file).slice(1) };
  } catch {
    return null;
  }
}

/** Same check as scripts/ai-edit.ts: without a key the edit format is random, and the UI must say so. */
const hasAiKey = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

const view = (id: string, j: Job) => ({
  id,
  mode: j.mode ?? null,
  lyrics: j.lyrics ?? null,
  ai: hasAiKey(),
  material: materialFor(id),
  available: footageFor(id)?.kind ?? null,
  redo: j.state === "running" ? null : redoFor(id),
  state: j.state,
  done: j.done,
  total: j.total,
  secs: Math.round((Date.now() - j.t0) / 1000),
  footage: j.footage,
  log: j.log.slice(-6),
});

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!okId(id)) return Response.json({ error: "bad song id" }, { status: 400 });
  const j = jobs.get(id);
  return j ? Response.json(view(id, j)) : Response.json({ id, state: "none", ai: hasAiKey(), material: materialFor(id), redo: redoFor(id), available: footageFor(id)?.kind ?? null });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; rank?: unknown; mode?: unknown } | null;
  const rank = body?.rank === 2 || body?.rank === 3 ? body.rank : 1;   // which of the 3 proposals to clip
  const id = body?.id;
  if (!okId(id)) return Response.json({ error: "bad song id" }, { status: 400 });
  const running = jobs.get(id);
  if (running?.state === "running") return Response.json(view(id, running));

  if (body?.mode === "lyrics") return lyricsJob(id);
  const footage = footageFor(id);
  // --ai: every generation gets new captions + a new edit format (scripts/ai-edit.ts); random format without a key.
  const args = ["--experimental-strip-types", "--no-warnings", "scripts/make-clip.ts", id, "--ai", `--only=${ONLY.join(",")}`, "--jobs=4", `--rank=${rank}`];
  if (footage) args.push(`--footage=${footage.file}`);
  const job: Job = { state: "running", done: 0, total: ONLY.length, t0: Date.now(), log: [], footage: footage?.kind ?? null };
  jobs.set(id, job);

  const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  const onData = (buf: Buffer) => {
    for (const line of buf.toString().split("\n")) {
      if (!line.trim()) continue;
      job.log.push(line.slice(0, 300));
      if (job.log.length > 50) job.log.shift();
      if (/^\[clips\] ✓ /.test(line)) job.done = Math.min(job.total, job.done + 1);
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (e) => {
    job.state = "error";
    job.log.push(String(e));
  });
  child.on("close", (code) => {
    if (job.state === "running") job.state = code === 0 ? "done" : "error";
  });
  return Response.json(view(id, job), { status: 202 });
}

const LYRIC_JOBS = ["ro-lyrics", "pl-lyrics", "tr-lyrics", "bg-lyrics"];

/**
 * /clips "Versuri": re-render only the 4 Lyrics clips of a song in the lyric-video look (the sung words appear one
 * by one when sung, scripts/make-clip.ts --sync-music), from the lyrics pasted in data/lyrics/<id>.txt.
 * Same window (proposal) and background video as the song's current clips, so its POV / beat clips stay as they are.
 */
function lyricsJob(id: string): Response {
  let m: { rank?: number | null; footage?: string | null } = {};
  try {
    m = JSON.parse(readFileSync(path.join(ROOT, "public/clips", id, "manifest.json"), "utf8"));
  } catch {
    return Response.json({ error: "this song has no clips yet" }, { status: 404 });
  }
  if (!existsSync(path.join(ROOT, "data/lyrics", `${id}.txt`))) return Response.json({ error: "paste the lyrics first" }, { status: 400 });
  const args = ["--experimental-strip-types", "--no-warnings", "scripts/make-clip.ts", id, `--only=${LYRIC_JOBS.join(",")}`, "--jobs=4", "--sync-music", `--rank=${m.rank ?? 1}`];
  if (m.footage && existsSync(m.footage)) args.push(`--footage=${m.footage}`);
  const job: Job = { state: "running", done: 0, total: LYRIC_JOBS.length, t0: Date.now(), log: [], footage: m.footage ? "catalogue" : null, mode: "lyrics", lyrics: null };
  jobs.set(id, job);
  const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  const onData = (buf: Buffer) => {
    for (const line of buf.toString().split("\n")) {
      if (!line.trim()) continue;
      job.log.push(line.slice(0, 300));
      if (job.log.length > 50) job.log.shift();
      if (/^\[clips\] ✓ /.test(line)) job.done = Math.min(job.total, job.done + 1);
      const lr = /^\[clips\] lyrics result: (.*)$/.exec(line);
      if (lr) {
        try { job.lyrics = JSON.parse(lr[1]!) as LyricsResult; } catch { /* malformed line: ignore */ }
      }
    }
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", (e) => { job.state = "error"; job.log.push(String(e)); });
  child.on("close", (code) => { if (job.state === "running") job.state = code === 0 ? "done" : "error"; });
  return Response.json(view(id, job), { status: 202 });
}
