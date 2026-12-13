// Makes the demo safe to run with Wi-Fi off, and proves it.
//
//   npm run warm-cache                                  check every asset on disk, pick the demo song → public/cache/demo.json
//   npm run warm-cache -- --api http://10.0.0.5:8000    first pull REAL data from the backend into public/cache
//   npm run warm-cache -- --song sample-04              choose the demo song (default: first HIT with a replay curve)
//   npm run warm-cache -- --url http://localhost:3000   also load every demo step over HTTP, twice; pass = each step < 1 s
//   npm run warm-cache -- --extras http://localhost:8000  only add what the demo additions need to the existing cache:
//                                                       "why this hook" explanations + the 0:40 "usual pick" audio
//
// Exit code 1 when something the demo needs is missing or slow.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BacktestSchema, BaselinesSchema, ExplainSchema, MarketsSchema, SongDetailSchema, SongListSchema, UgcSchema, type SongDetail } from "../lib/types.ts";
import { humanPick } from "../lib/hit.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUB = path.join(ROOT, "public");
const CACHE = path.join(PUB, "cache");
const AUDIO = path.join(CACHE, "audio");
const STEP_BUDGET_MS = 1000;

const audioKey = (id: string, s: number, e: number) => `${id}@${+s.toFixed(2)}-${+e.toFixed(2)}`; // = lib/api.ts
const readJson = <T>(file: string, fallback: T): T => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
};
const writeJson = (file: string, v: unknown) => writeFileSync(file, JSON.stringify(v, null, 2) + "\n");
const nonEmpty = (file: string) => existsSync(file) && statSync(file).size > 0;

type Meta = { sample?: boolean; imported?: Record<string, unknown>; [k: string]: unknown };

// ---------------------------------------------------------------- report

const problems: string[] = [];
const warnings: string[] = [];
function line(ok: boolean | "warn", label: string, detail = "") {
  const mark = ok === true ? "✓" : ok === "warn" ? "!" : "✗";
  console.log(`  ${mark} ${label}${detail ? `  ${detail}` : ""}`);
  if (ok === false) problems.push(`${label} ${detail}`.trim());
  if (ok === "warn") warnings.push(`${label} ${detail}`.trim());
}

// ---------------------------------------------------------------- pull from backend

async function get(url: string, ms = 10_000): Promise<Response> {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res;
}

function windowsOf(s: SongDetail): { start: number; end: number }[] {
  const w = s.candidates.map((c) => ({ start: c.start, end: c.end }));
  if (s.replayPeak) w.push({ start: s.replayPeak.start, end: s.replayPeak.end });
  const h = humanPick(s); // "the usual pick" button on the report
  if (!w.some((x) => Math.abs(x.start - h.start) < 0.01 && Math.abs(x.end - h.end) < 0.01)) w.push(h);
  return w;
}

async function pull(api: string): Promise<void> {
  const base = api.replace(/\/+$/, "");
  console.log(`\nPulling real data from ${base}`);
  const list = SongListSchema.parse(await (await get(`${base}/songs`)).json());
  const backtest = BacktestSchema.parse(await (await get(`${base}/backtest`)).json());
  mkdirSync(AUDIO, { recursive: true });
  const index = readJson<Record<string, string>>(path.join(AUDIO, "index.json"), {});

  for (const s of list) {
    const detail = SongDetailSchema.parse(await (await get(`${base}/songs/${encodeURIComponent(s.id)}`)).json());
    writeJson(path.join(CACHE, `song-${s.id}.json`), detail);
    for (const w of windowsOf(detail)) {
      const q = new URLSearchParams({ start: String(w.start), end: String(w.end) });
      const res = await get(`${base}/audio/${encodeURIComponent(s.id)}/window?${q}`, 30_000);
      const type = res.headers.get("content-type") ?? "";
      const ext = type.includes("wav") ? "wav" : type.includes("ogg") ? "ogg" : type.includes("mp4") || type.includes("aac") ? "m4a" : "mp3";
      const name = `${s.id.replace(/[^\w-]/g, "_")}_${Math.round(w.start * 100)}-${Math.round(w.end * 100)}.${ext}`;
      writeFileSync(path.join(AUDIO, name), Buffer.from(await res.arrayBuffer()));
      index[audioKey(s.id, w.start, w.end)] = name;
    }
    await pullExplain(base, s.id);
    // Fan videos (YouTube metadata only). Optional: an older backend without /ugc just leaves them out.
    let fans = "";
    try {
      const ugc = UgcSchema.parse(await (await get(`${base}/songs/${encodeURIComponent(s.id)}/ugc`)).json());
      writeJson(path.join(CACHE, `ugc-${s.id}.json`), ugc);
      fans = `, ${ugc.items.length} fan videos`;
    } catch {
      fans = ", no fan-video data";
    }
    // Fan videos per market (YouTube metadata only). Only some songs have it; others just skip.
    try {
      const mk = MarketsSchema.parse(await (await get(`${base}/songs/${encodeURIComponent(s.id)}/markets`)).json());
      writeJson(path.join(CACHE, `markets-${s.id}.json`), mk);
      fans += ", markets";
    } catch {
      /* no market data for this song */
    }
    console.log(`  ✓ ${s.id}  ${detail.title} — ${detail.artist}  (${windowsOf(detail).length} audio windows${fans})`);
  }

  const meta = readJson<Meta>(path.join(CACHE, "meta.json"), {});
  const imported = meta.imported ?? {};
  // Real backend songs + songs imported with npm run ingest. Sample songs stay on disk but leave the list.
  const prevList = readJson<{ id: string }[]>(path.join(CACHE, "songs.json"), []);
  const keep = prevList.filter((s) => imported[s.id] && !list.some((b) => b.id === s.id));
  writeJson(path.join(CACHE, "songs.json"), [...list, ...keep]);
  writeJson(path.join(CACHE, "backtest.json"), backtest);
  // Simple-rule baselines on the same songs. Optional: an older backend without it just leaves it out.
  try {
    writeJson(path.join(CACHE, "baselines.json"), BaselinesSchema.parse(await (await get(`${base}/backtest/baselines`)).json()));
  } catch {
    console.log("  ! no /backtest/baselines (the 0:40-rule comparison stays hidden)");
  }
  writeJson(path.join(AUDIO, "index.json"), index);
  writeJson(path.join(CACHE, "meta.json"), {
    ...meta,
    sample: false,
    generatedBy: "scripts/warm-cache.ts",
    pulledFrom: base,
    pulledAt: new Date().toISOString(),
  });
  console.log(`  ✓ ${list.length} songs + backtest (${backtest.n} songs) saved. Cache is now REAL data.`);
}

/** "Why this hook" for one song. Optional: an older backend without /explain just leaves it out. */
async function pullExplain(base: string, id: string): Promise<boolean> {
  try {
    const ex = ExplainSchema.parse(await (await get(`${base}/songs/${encodeURIComponent(id)}/explain`, 30_000)).json());
    writeJson(path.join(CACHE, `explain-${id}.json`), ex);
    return true;
  } catch {
    return false;
  }
}

/** --extras: top up the existing cache (no re-pull): explanations + any audio window not cut yet. */
async function pullExtras(api: string): Promise<void> {
  const base = api.replace(/\/+$/, "");
  console.log(`\nAdding explanations and the 0:40 audio from ${base}`);
  const list = SongListSchema.parse(readJson<unknown>(path.join(CACHE, "songs.json"), []));
  const meta = readJson<Meta>(path.join(CACHE, "meta.json"), {});
  const index = readJson<Record<string, string>>(path.join(AUDIO, "index.json"), {});
  let explained = 0;
  let cut = 0;
  for (const s of list) {
    if (meta.imported?.[s.id]) continue; // imported tracks are not on the backend
    const d = SongDetailSchema.safeParse(readJson<unknown>(path.join(CACHE, `song-${s.id}.json`), null));
    if (!d.success) continue;
    if (await pullExplain(base, s.id)) explained++;
    for (const w of windowsOf(d.data)) {
      const key = audioKey(s.id, w.start, w.end);
      if (index[key] && nonEmpty(path.join(AUDIO, index[key]!))) continue;
      try {
        const q = new URLSearchParams({ start: String(w.start), end: String(w.end) });
        const res = await get(`${base}/audio/${encodeURIComponent(s.id)}/window?${q}`, 30_000);
        const name = `${s.id.replace(/[^\w-]/g, "_")}_${Math.round(w.start * 100)}-${Math.round(w.end * 100)}.mp3`;
        writeFileSync(path.join(AUDIO, name), Buffer.from(await res.arrayBuffer()));
        index[key] = name;
        cut++;
      } catch (e) {
        console.log(`  ! ${s.id} ${w.start}-${w.end}: ${e instanceof Error ? e.message : e}`);
      }
    }
  }
  writeJson(path.join(AUDIO, "index.json"), index);
  console.log(`  ✓ ${explained} explanations, ${cut} new audio windows`);
}

// ---------------------------------------------------------------- check files

function checkFiles(): { songs: SongDetail[]; listed: string[] } {
  console.log("\nCache");
  const listRaw = readJson<unknown>(path.join(CACHE, "songs.json"), null);
  const list = SongListSchema.safeParse(listRaw);
  line(list.success, "songs.json", list.success ? `${list.data.length} songs` : "missing or invalid");
  const bt = BacktestSchema.safeParse(readJson<unknown>(path.join(CACHE, "backtest.json"), null));
  line(bt.success, "backtest.json", bt.success ? `${bt.data.songs.length} rows, top-1 ${Math.round(bt.data.top1 * 100)}%` : "missing or invalid");

  const index = readJson<Record<string, string>>(path.join(AUDIO, "index.json"), {});
  const songs: SongDetail[] = [];
  for (const s of list.success ? list.data : []) {
    const d = SongDetailSchema.safeParse(readJson<unknown>(path.join(CACHE, `song-${s.id}.json`), null));
    if (!d.success) {
      line(false, `song-${s.id}.json`, "missing or invalid");
      continue;
    }
    songs.push(d.data);
    const missing = windowsOf(d.data).filter((w) => {
      const f = index[audioKey(s.id, w.start, w.end)];
      return !f || !nonEmpty(path.join(AUDIO, f));
    });
    line(missing.length === 0, `${s.id}`, missing.length ? `${missing.length} audio window(s) missing` : `${windowsOf(d.data).length} audio windows`);
  }

  console.log("\nFonts");
  const css = existsSync(path.join(ROOT, "app/fonts.css")) ? readFileSync(path.join(ROOT, "app/fonts.css"), "utf8") : "";
  const urls = [...css.matchAll(/url\((\/[^)]+)\)/g)].map((m) => m[1]!);
  const badFonts = urls.filter((u) => !nonEmpty(path.join(PUB, u)));
  line(urls.length > 0 && badFonts.length === 0, "local fonts", badFonts.length ? `missing: ${badFonts.join(", ")}` : `${urls.length} files (npm run fonts)`);
  return { songs, listed: list.success ? list.data.map((s) => s.id) : [] };
}

function pickDemoSong(songs: SongDetail[], wanted: string | undefined): SongDetail | null {
  if (wanted) return songs.find((s) => s.id === wanted) ?? null;
  const prev = readJson<{ song?: string }>(path.join(CACHE, "demo.json"), {}).song;
  const good = (s: SongDetail) => s.hit === true && !!s.heatmap && !!s.replayPeak && s.candidates.length >= 2;
  return songs.find((s) => s.id === prev && good(s)) ?? songs.find(good) ?? songs.find((s) => s.candidates.length >= 2) ?? null;
}

function checkDemoSong(s: SongDetail): void {
  console.log(`\nDemo song: ${s.id}  "${s.title}" — ${s.artist}`);
  line(s.hit === true ? true : "warn", "1 · hit + replay curve", s.hit === true ? "HIT" : `result is ${s.hit === false ? "MISS" : "not scored"}`);
  line(s.heatmap && s.replayPeak ? true : "warn", "  replay curve", s.heatmap ? "" : "no YouTube replay data for this song");
  line(s.candidates.length >= 2, "3 · vote", `${s.candidates.length} candidates`);
  const manifest = readJson<{ clips?: { file: string; poster: string }[] } | null>(path.join(PUB, "clips", s.id, "manifest.json"), null);
  const clips = manifest?.clips ?? [];
  const missing = clips.flatMap((c) => [c.file, c.poster]).filter((f) => !nonEmpty(path.join(PUB, f.replace(/^\//, ""))));
  line(
    clips.length === 12 && missing.length === 0,
    "4 · clips / 5 · report",
    clips.length === 0 ? `none rendered → npm run clips -- ${s.id}` : missing.length ? `${missing.length} files missing → npm run clips -- ${s.id}` : "12 clips + posters"
  );
}

// ---------------------------------------------------------------- HTTP timing

type StepCheck = { name: string; urls: string[] };

function stepsFor(s: SongDetail, clipFiles: string[]): StepCheck[] {
  const id = encodeURIComponent(s.id);
  const firstAudio = (() => {
    const index = readJson<Record<string, string>>(path.join(AUDIO, "index.json"), {});
    const top = s.candidates[0];
    const f = top ? index[audioKey(s.id, top.start, top.end)] : undefined;
    return f ? [`/cache/audio/${f}`] : [];
  })();
  return [
    { name: "1 hit + replay", urls: [`/song/${id}`, `/cache/song-${s.id}.json`, "/cache/meta.json", "/cache/audio/index.json", ...firstAudio] },
    { name: "2 backtest", urls: ["/backtest", "/cache/backtest.json", "/cache/baselines.json", "/cache/songs.json"] },
    { name: "3 vote", urls: [`/vote/present?song=${id}`, `/cache/song-${s.id}.json`, "/api/vote/join"] },
    { name: "4 clips", urls: [`/clips?song=${id}`, "/clips/index.json", `/clips/${id}/manifest.json`, ...clipFiles] },
    { name: "5 report", urls: [`/report/${id}`, `/clips/${id}/manifest.json`, ...clipFiles.slice(0, 3)] },
  ];
}

async function timeSteps(base: string, steps: StepCheck[]): Promise<void> {
  for (const pass of [1, 2]) {
    console.log(`\nHTTP ${base}, pass ${pass}${pass === 1 ? " (first load compiles routes in dev)" : ""}`);
    for (const st of steps) {
      const t0 = performance.now();
      const results = await Promise.all(
        st.urls.map(async (u) => {
          try {
            const r = await fetch(base + u, { signal: AbortSignal.timeout(60_000) });
            await r.arrayBuffer();
            return r.ok ? null : `${u} → ${r.status}`;
          } catch (e) {
            return `${u} → ${e instanceof Error ? e.message : e}`;
          }
        })
      );
      const ms = Math.round(performance.now() - t0);
      const errs = results.filter((x): x is string => !!x);
      if (pass === 1) {
        console.log(`  · ${st.name}  ${ms} ms${errs.length ? `  ${errs.join(", ")}` : ""}`);
        continue;
      }
      line(errs.length === 0 && ms < STEP_BUDGET_MS, st.name, errs.length ? errs.join(", ") : `${ms} ms (${st.urls.length} requests)`);
    }
  }
}

// ---------------------------------------------------------------- main

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const val = (name: string) => {
    const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (i < 0) return undefined;
    const a = args[i]!;
    return a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[i + 1];
  };
  const api = val("api");
  const url = val("url")?.replace(/\/+$/, "");
  const wanted = val("song");

  if (api) await pull(api);
  const extras = val("extras");
  if (extras) await pullExtras(extras);
  const { songs } = checkFiles();
  const demo = pickDemoSong(songs, wanted);
  if (!demo) {
    line(false, "demo song", wanted ? `${wanted} is not in songs.json` : "no song with 2+ candidates");
  } else {
    checkDemoSong(demo);
    writeJson(path.join(CACHE, "demo.json"), { song: demo.id, checkedAt: new Date().toISOString() });
    if (url) {
      const manifest = readJson<{ clips?: { file: string; poster: string }[] } | null>(path.join(PUB, "clips", demo.id, "manifest.json"), null);
      const clipFiles = (manifest?.clips ?? []).flatMap((c) => [c.poster, c.file]);
      await timeSteps(url, stepsFor(demo, clipFiles));
    }
  }

  const meta = readJson<Meta>(path.join(CACHE, "meta.json"), {});
  console.log(`\nData: ${meta.sample === false ? "REAL (from backend)" : "SAMPLE — screens show the SAMPLE DATA label"}`);
  if (warnings.length) console.log(`${warnings.length} warning(s).`);
  if (problems.length) {
    console.log(`✗ ${problems.length} problem(s). Fix them before going offline.`);
    process.exit(1);
  }
  console.log(url ? "✓ Ready: every demo step loads from this laptop in under 1 s." : "✓ Files OK. Add --url http://localhost:3000 (server running) to time each step.");
}

main().catch((err: unknown) => {
  console.error("[warm-cache] FAILED:", err instanceof Error ? err.message : err);
  process.exit(1);
});
