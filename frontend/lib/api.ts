import type { ZodType } from "zod";
import { creditFor } from "@/lib/credits";
import {
  BacktestSchema,
  BaselinesSchema,
  ExplainSchema,
  type Explain,
  LyricsSchema,
  type Lyrics,
  MarketsSchema,
  type Markets,
  type Baselines,
  SongDetailSchema,
  SongListSchema,
  UgcSchema,
  type Backtest,
  type DataSource,
  type Loaded,
  type Song,
  type SongDetail,
  type Ugc,
} from "./types";

/**
 * The ONE api client. Every screen goes through here.
 *
 * Order: live backend (NEXT_PUBLIC_API_URL, 1.5 s timeout) → /public/cache/*.json.
 * After a live failure we skip the backend for BREAKER_MS so an offline demo
 * never waits 1.5 s per request.
 */

const API_URL = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/+$/, "");
const TIMEOUT_MS = 1500;
/** After a live failure, use the cache for 2 minutes: a 3-minute demo never waits on a dead backend twice. */
const BREAKER_MS = 120_000;
const AUDIO_TIMEOUT_MS = 4000;

let liveDownUntil = 0;

export function apiUrl(): string {
  return API_URL;
}

/** A backend on "localhost" is the laptop's own; a phone opening the LAN address would hit itself. */
function backendReachable(): boolean {
  if (typeof window === "undefined") return true;
  const local = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  try {
    return !local(new URL(API_URL).hostname) || local(window.location.hostname);
  } catch {
    return false;
  }
}

function liveEnabled(): boolean {
  return API_URL !== "" && Date.now() >= liveDownUntil && backendReachable();
}

/** The backend answered with an error status: it is up, so this must not switch the whole site to the cache. */
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Only unreachable / timed-out / 5xx backends trip the breaker; a 404 (e.g. no UGC for a new upload) does not. */
function markLiveDown(err?: unknown): void {
  if (err instanceof HttpError && err.status < 500) return;
  liveDownUntil = Date.now() + BREAKER_MS;
}

/** The timeout covers headers AND body: a backend that sends headers then stalls still falls back. */
async function fetchWithTimeout<T>(url: string, read: (r: Response) => Promise<T>, ms = TIMEOUT_MS): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    if (!res.ok) throw new HttpError(res.status, `${res.status} ${res.statusText} for ${url}`);
    return await read(res);
  } finally {
    clearTimeout(timer);
  }
}

// ---- sample-data flag -------------------------------------------------------

type CacheMeta = { sample: boolean; imported: Record<string, unknown> };
let metaPromise: Promise<CacheMeta> | null = null;

/** /cache/meta.json says whether the cache holds synthetic data. Missing file ⇒ assume sample. */
function cacheMeta(): Promise<CacheMeta> {
  metaPromise ??= fetch("/cache/meta.json", { cache: "no-store" })
    .then((r): Promise<Partial<CacheMeta>> | Partial<CacheMeta> => (r.ok ? r.json() : {}))
    .then((m) => ({ sample: m.sample !== false, imported: m.imported ?? {} }))
    .catch(() => {
      metaPromise = null; // try again next time instead of keeping the failure for the whole session
      return { sample: true, imported: {} };
    });
  return metaPromise;
}

// ---- JSON loader ------------------------------------------------------------

/**
 * Imported songs (scripts/ingest.ts) are real audio, so not SAMPLE, but their hooks are a LOCAL ESTIMATE.
 * `songIds` = which songs this payload is about, to decide both flags.
 */
async function load<T>(livePath: string, cacheFile: string, schema: ZodType<T>, songIds?: (data: T) => string[]): Promise<Loaded<T>> {
  if (liveEnabled()) {
    try {
      const body = await fetchWithTimeout(`${API_URL}${livePath}`, (r) => r.json() as Promise<unknown>);
      const parsed = schema.safeParse(body);
      if (parsed.success) return { data: parsed.data, source: "live", sample: false };
      // Contract violation from backend: log loudly, fall back to cache.
      console.error(`[api] ${livePath} failed validation`, parsed.error.issues);
    } catch (err) {
      console.warn(`[api] live ${livePath} failed → cache`, err);
      markLiveDown(err);
    }
  }

  return loadCached(cacheFile, schema, songIds);
}

async function loadCached<T>(cacheFile: string, schema: ZodType<T>, songIds?: (data: T) => string[]): Promise<Loaded<T>> {
  const res = await fetch(`/cache/${cacheFile}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Not available offline: /cache/${cacheFile} (${res.status})`);
  const parsed = schema.safeParse(await res.json());
  if (!parsed.success) {
    console.error(`[api] cache ${cacheFile} failed validation`, parsed.error.issues);
    throw new Error(`Cached file ${cacheFile} does not match the data contract`);
  }
  const meta = await cacheMeta();
  const ids = songIds ? songIds(parsed.data) : null;
  if (!ids) return { data: parsed.data, source: "cache", sample: meta.sample };
  const imported = ids.filter((id) => id in meta.imported);
  return {
    data: parsed.data,
    source: "cache",
    // Synthetic songs always have ids starting "sample-" (scripts/make-sample-data.mjs), even after a real-data pull.
    sample: ids.some((id) => id.startsWith("sample-")),
    estimate: imported.length > 0,
  };
}

// Song data doesn't change during a session: load (and validate) each payload once, then reuse it.
// Failures are not kept, so Retry really retries. A page reload starts fresh.
const memo = new Map<string, Promise<unknown>>();
function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = memo.get(key) as Promise<T> | undefined;
  if (hit) return hit;
  const p = fn().catch((e: unknown) => {
    memo.delete(key);
    throw e;
  });
  memo.set(key, p);
  return p;
}

/** Ids of songs imported on this laptop: their hooks are a LOCAL ESTIMATE (shown per song in the catalogue). */
export async function getImportedIds(): Promise<Set<string>> {
  return new Set(Object.keys((await cacheMeta()).imported));
}

/** Songs imported on this laptop (scripts/ingest.ts): the backend doesn't know them, so they come from the cache. */
async function importedSongs(): Promise<Song[]> {
  const meta = await cacheMeta();
  if (Object.keys(meta.imported).length === 0) return [];
  try {
    const res = await fetch("/cache/songs.json", { cache: "no-store" });
    const parsed = SongListSchema.safeParse(res.ok ? await res.json() : []);
    return parsed.success ? parsed.data.filter((s) => s.id in meta.imported) : [];
  } catch {
    return [];
  }
}

/** Songs picked for the showcase, listed first in this order; then the other Global Records songs, then the rest. */
const FEATURED = ["gr-inna-x-sean-paul-up", "gr-minelli-rampampam"];
function showcaseOrder(songs: Song[]): Song[] {
  const rank = (s: Song) => {
    const f = FEATURED.indexOf(s.id);
    if (f >= 0) return f;
    return creditFor(s.artist, s.id)?.name === "Global Records" ? FEATURED.length : FEATURED.length + 1;
  };
  return songs.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i).map(({ s }) => s);
}

export function getSongs(): Promise<Loaded<Song[]>> {
  return once("songs", async () => {
    const list = await load("/songs", "songs.json", SongListSchema, (l) => l.map((s) => s.id));
    if (list.source !== "live") return { ...list, data: showcaseOrder(list.data) };
    // Live list + songs imported on this laptop (the backend doesn't know them).
    const extra = await importedSongs();
    const live = new Set(list.data.map((s) => s.id));
    const add = extra.filter((s) => !live.has(s.id));
    return { ...list, data: showcaseOrder([...add, ...list.data]), ...(add.length ? { estimate: true } : {}) };
  });
}

export function getSong(id: string): Promise<Loaded<SongDetail>> {
  return once(`song:${id}`, async () => {
    // An imported song isn't on the backend: asking for it would 404 and mark the backend down for everyone.
    if (id in (await cacheMeta()).imported) return loadCached(`song-${id}.json`, SongDetailSchema, (s) => [s.id]);
    return load(`/songs/${encodeURIComponent(id)}`, `song-${id}.json`, SongDetailSchema, (s) => [s.id]);
  });
}

/** Fan videos for a song. Imported songs aren't on the backend, so they have none. */
export function getUgc(id: string): Promise<Loaded<Ugc>> {
  return once(`ugc:${id}`, async () => {
    if (id in (await cacheMeta()).imported) throw new Error("No fan videos for imported songs");
    return load(`/songs/${encodeURIComponent(id)}/ugc`, `ugc-${id}.json`, UgcSchema);
  });
}

export function getBacktest(): Promise<Loaded<Backtest>> {
  return once("backtest", () => load("/backtest", "backtest.json", BacktestSchema));
}

export function getMarkets(id: string): Promise<Loaded<Markets>> {
  return once(`markets:${id}`, () => load(`/songs/${encodeURIComponent(id)}/markets`, `markets-${id}.json`, MarketsSchema));
}

export function getBaselines(): Promise<Loaded<Baselines>> {
  return once("baselines", () => load("/backtest/baselines", "baselines.json", BaselinesSchema));
}

// ---- audio windows ----------------------------------------------------------

/** Key used in /cache/audio/index.json. Shared with scripts/warm-cache.ts. */
export function audioKey(id: string, start: number, end: number): string {
  return `${id}@${+start.toFixed(2)}-${+end.toFixed(2)}`;
}

let audioIndexPromise: Promise<Record<string, string>> | null = null;
function audioIndex(): Promise<Record<string, string>> {
  audioIndexPromise ??= fetch("/cache/audio/index.json", { cache: "no-store" })
    .then((r) => {
      if (!r.ok) audioIndexPromise = null; // retry next time
      return r.ok ? (r.json() as Promise<Record<string, string>>) : {};
    })
    .catch(() => {
      audioIndexPromise = null;
      return {};
    });
  return audioIndexPromise;
}

export type AudioWindow = { url: string; source: DataSource; revoke: () => void };

/**
 * Returns a playable URL for exactly [start, end] of a song.
 * Live: GET /audio/{id}/window → blob URL. Fallback: a pre-cut slice listed in /cache/audio/index.json.
 * The slice starts at t=0, so playback position = start + audio.currentTime.
 */
export async function getAudioWindow(id: string, start: number, end: number): Promise<AudioWindow> {
  if (liveEnabled() && !(id in (await cacheMeta()).imported)) {
    try {
      const q = new URLSearchParams({ start: String(start), end: String(end) });
      const blob = await fetchWithTimeout(`${API_URL}/audio/${encodeURIComponent(id)}/window?${q}`, (r) => r.blob(), AUDIO_TIMEOUT_MS);
      const url = URL.createObjectURL(blob);
      return { url, source: "live", revoke: () => URL.revokeObjectURL(url) };
    } catch (err) {
      console.warn("[api] live audio failed → cache", err);
      markLiveDown(err);
    }
  }
  const file = (await audioIndex())[audioKey(id, start, end)];
  if (!file) throw new Error(`No cached audio for ${fmtKey(id, start, end)}`);
  return { url: `/cache/audio/${file}`, source: "cache", revoke: () => {} };
}

function fmtKey(id: string, start: number, end: number): string {
  return `${id} ${start}s–${end}s`;
}

// ---- explanations ----------------------------------------------------------

/** What the engine heard in each candidate window. Imported songs have no backend features, so none. */
export function getExplain(id: string): Promise<Loaded<Explain>> {
  return once(`explain:${id}`, async () => {
    if (id in (await cacheMeta()).imported) throw new Error("No explanation for imported songs");
    // Not load(): a missing explanation (404) must not mark the whole backend as down.
    if (liveEnabled()) {
      try {
        const body = await fetchWithTimeout(`${API_URL}/songs/${encodeURIComponent(id)}/explain`, (r) => r.json() as Promise<unknown>, 4000);
        const parsed = ExplainSchema.safeParse(body);
        if (parsed.success) return { data: parsed.data, source: "live" as const, sample: false };
      } catch {
        /* fall through to the cache */
      }
    }
    return loadCached(`explain-${id}.json`, ExplainSchema);
  });
}

// ---- live upload -----------------------------------------------------------

const ANALYZE_TIMEOUT_MS = 180_000; // a 300 MB video upload + audio extraction

/** Can this browser reach the backend for a live upload? (Phones on the LAN can't reach "localhost".) */
export function canAnalyze(): boolean {
  return API_URL !== "" && backendReachable();
}

/**
 * POST the file to the backend's /analyze. Uploads are cached by content hash on the backend, so the
 * report page can then load /songs/<id> and its audio like any catalogue song.
 */
export async function analyzeUpload(file: File): Promise<SongDetail> {
  if (!canAnalyze()) throw new Error("Live analysis needs the backend (NEXT_PUBLIC_API_URL) on this laptop");
  const form = new FormData();
  form.append("audio", file, file.name);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ANALYZE_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_URL}/analyze`, { method: "POST", body: form, signal: ctrl.signal, cache: "no-store" });
    const body = (await res.json().catch(() => null)) as unknown;
    if (!res.ok) {
      const detail = body && typeof body === "object" && "detail" in body ? String((body as { detail: unknown }).detail) : res.statusText;
      throw new Error(detail);
    }
    const parsed = SongDetailSchema.safeParse(body);
    if (!parsed.success) throw new Error("The backend's answer does not match the data contract");
    liveDownUntil = 0; // it answered: make sure the report page asks it too
    memo.set(`song:${parsed.data.id}`, Promise.resolve({ data: parsed.data, source: "live" as const, sample: false }));
    return parsed.data;
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw new Error("Analysis took longer than 3 min");
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/** Lyrics with timestamps for the demo songs: local cache only (scripts/transcribe.py). */
export function getLyrics(id: string): Promise<Loaded<Lyrics>> {
  return once(`lyrics:${id}`, () => loadCached(`lyrics-${id}.json`, LyricsSchema));
}
