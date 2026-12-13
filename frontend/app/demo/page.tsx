"use client";

import Link from "next/link";
import { getClipManifest } from "@/lib/clips";
import { hitRankOf, top3Hit } from "@/lib/hit";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { audioKey, getSongs } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { NEXT_KEYS, demoSteps, endDemo, isTyping, readDemo, startDemo, type DemoStep } from "@/lib/demo";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";
import type { Song } from "@/lib/types";

const BUDGET_MS = 1000;

type Check = { state: "idle" | "run" | "ok" | "slow" | "fail"; ms?: number; detail?: string };

export default function DemoPage() {
  const songs = useLoad(getSongs, []);
  return (
    <main className="mx-auto flex h-[calc(100vh-4rem)] max-w-[1800px] flex-col overflow-hidden px-16 pb-8 pt-6">
      <Link href="/" className="text-body text-muted hover:text-white">
        ← All songs
      </Link>
      {songs.status === "loading" && <Loading what="Loading songs" />}
      {songs.status === "error" && <ErrorState message={songs.error} onRetry={songs.retry} />}
      {songs.status === "ok" && (
        <>
          <SourceBadge source={songs.value.source} sample={songs.value.sample} estimate={songs.value.estimate} />
          {songs.value.data.length === 0 ? <Empty message="No songs on this laptop yet" hint="npm run sample-data · npm run ingest -- song.mp3" /> : <DemoSetup songs={songs.value.data} />}
        </>
      )}
    </main>
  );
}

function DemoSetup({ songs }: { songs: Song[] }) {
  const router = useRouter();
  const [song, setSong] = useState<string | null>(null);
  const [checks, setChecks] = useState<Check[]>([]);
  const [voteLan, setVoteLan] = useState<boolean | null>(null);
  const [active, setActive] = useState(false);

  // Default song: the one warm-cache picked, else an active run's song, else the first HIT.
  useEffect(() => {
    if (song) return;
    const listed = (id: string | undefined | null) => (id && songs.some((s) => s.id === id) ? id : null);
    fetch("/cache/demo.json", { cache: "no-store" })
      .then((r): Promise<{ song?: string }> | { song?: string } => (r.ok ? r.json() : {}))
      .catch((): { song?: string } => ({}))
      // Functional update: a chip clicked while this was loading wins.
      .then((j) => setSong((cur) => cur ?? listed(readDemo()?.song) ?? listed(j.song) ?? songs.find((s) => top3Hit(s) === true)?.id ?? songs[0]!.id));
  }, [song, songs]);

  useEffect(() => {
    const sync = () => setActive(readDemo() !== null);
    sync();
    window.addEventListener("hookdemo", sync);
    return () => window.removeEventListener("hookdemo", sync);
  }, []);

  const steps = useMemo(() => (song ? demoSteps(song) : []), [song]);


  // Each run gets an id; results of an older run (other song, or R pressed again) are dropped.
  const runId = useRef(0);
  const runChecks = useCallback(async () => {
    if (!song) return;
    const id = ++runId.current;
    setChecks(steps.map(() => ({ state: "run" })));
    let urls: string[][];
    try {
      urls = await stepUrls(song);
    } catch (e) {
      if (id !== runId.current) return;
      setChecks(steps.map(() => ({ state: "fail", detail: e instanceof Error ? e.message : String(e) })));
      return;
    }
    fetch("/api/vote/join", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ lan?: boolean }>)
      .then((j) => setVoteLan(j.lan !== false))
      .catch(() => setVoteLan(false));
    for (let k = 0; k < steps.length; k++) {
      const res = await timeUrls(urls[k] ?? []);
      if (id !== runId.current) return;
      setChecks((prev) => prev.map((c, j) => (j === k ? res : c)));
    }
  }, [song, steps]);

  useEffect(() => {
    void runChecks();
  }, [runChecks]);

  const start = useCallback(() => {
    if (!song || steps.length === 0) return;
    startDemo(song);
    router.push(steps[0]!.href);
  }, [song, steps, router]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (NEXT_KEYS.includes(e.key)) {
        e.preventDefault();
        start();
      } else if (e.key === "r" || e.key === "R") {
        void runChecks();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [start, runChecks]);

  const done = checks.length > 0 && checks.every((c) => c.state !== "run" && c.state !== "idle");
  const allOk = done && checks.every((c) => c.state === "ok");
  const slowest = Math.max(0, ...checks.map((c) => c.ms ?? 0));

  return (
    <>
      <header className="rise mt-2 flex items-end justify-between gap-10 pr-64">
        <div>
          <p className="text-lead font-semibold text-muted">Stage run · 3 minutes</p>
          <h1 className="mt-1 font-display text-[80px] font-extrabold leading-[1.05]">
            <span className="glow-white">Live </span>
            <span className="brand-gradient">demo</span>
          </h1>
        </div>
      </header>

      <section className="rise mt-6" style={{ "--d": "80ms" } as React.CSSProperties}>
        <p className="text-body font-semibold text-muted">Song for the run</p>
        {/* Every song as a chip, as before; the box scrolls so the 6 step cards always stay on screen. */}
        <div className="mt-3 flex max-h-[148px] flex-wrap items-center gap-3 overflow-y-auto pr-2">
          {songs.map((s) => {
            const on = s.id === song;
            return (
              <button
                key={s.id}
                onClick={() => setSong(s.id)}
                className={`rounded-full px-6 py-2 text-lead font-semibold transition-colors ${on ? "bg-hook text-black" : "bg-black text-white/80 ring-1 ring-line hover:ring-white/30"}`}
              >
                {s.title}
                {top3Hit(s) === true && <span className={`ml-3 text-body ${on ? "text-black/80" : "text-hook"}`}>HIT #{hitRankOf(s)}</span>}
                {top3Hit(s) === false && <span className={`ml-3 text-body ${on ? "text-black/80" : "text-white/60"}`}>MISS</span>}
              </button>
            );
          })}
        </div>
      </section>

      <ol className="mt-6 grid min-h-0 flex-1 grid-cols-6 gap-4">
        {steps.map((st, k) => (
          <StepCard key={st.n} step={st} check={checks[k] ?? { state: "idle" }} index={k} />
        ))}
      </ol>

      <footer className="mt-6 flex items-center gap-6">
        <button onClick={start} disabled={!song} className="btn-hot border-beam shrink-0 whitespace-nowrap rounded-2xl bg-hook px-10 py-4 font-display text-[36px] font-extrabold text-black disabled:opacity-50">
          Start <span className="ml-2 rounded-lg bg-black/25 px-3 text-[28px]">→</span>
        </button>
        <button onClick={() => void runChecks()} className="lift shrink-0 whitespace-nowrap rounded-2xl border-2 border-line px-7 py-4 text-lead font-bold hover:border-white">
          Check again <kbd className="ml-2 rounded bg-white/10 px-2 text-body">R</kbd>
        </button>
        {active && (
          <button onClick={endDemo} className="shrink-0 whitespace-nowrap rounded-2xl px-5 py-4 text-lead text-muted hover:text-white">
            End run
          </button>
        )}
        <div className="ml-auto text-right">
          {!done && <p className="text-lead text-muted">Checking every step…</p>}
          {done && allOk && (
            <p className="text-lead font-bold">
              <span className="text-emerald-600">✓ All {steps.length} steps load from this laptop</span>{" "}
              <span className="text-muted">· slowest {slowest} ms · safe with Wi-Fi off</span>
            </p>
          )}
          {done && !allOk && (
            <p className="text-lead font-bold text-hook">
              Not ready · fix the red step{" "}
              <span className="font-normal text-muted">(npm run warm-cache -- --url http://localhost:3000)</span>
            </p>
          )}
          {voteLan === false && (
            <p className="mt-1 text-body text-hook">No network for phones: start a hotspot (or set NEXT_PUBLIC_VOTE_URL) before step 4 (the vote).</p>
          )}
        </div>
      </footer>
    </>
  );
}

function StepCard({ step, check, index }: { step: DemoStep; check: Check; index: number }) {
  const tone =
    check.state === "ok"
      ? "ring-transparent"
      : check.state === "fail" || check.state === "slow"
        ? "ring-hook"
        : "ring-line";
  return (
    <li className={`pop glass flex min-w-0 flex-col rounded-3xl p-6 ring-2 ${tone}`} style={{ "--d": `${160 + index * 80}ms` } as React.CSSProperties}>
      <span className="grid h-16 w-16 place-items-center rounded-2xl bg-hook/10 font-display text-[32px] font-extrabold text-hook">{step.n}</span>
      <h2 className="mt-6 font-display text-[28px] font-extrabold leading-tight">{step.title}</h2>
      <p className="mt-3 text-body leading-snug text-white/60">{step.say}</p>
      <div className="mt-auto border-t border-white/10 pt-5 text-lead font-bold tabular-nums">
        {check.state === "idle" && <span className="text-muted">—</span>}
        {check.state === "run" && <span className="animate-pulse text-muted">checking…</span>}
        {check.state === "ok" && <span className="text-emerald-600">✓ {check.ms} ms</span>}
        {check.state === "slow" && <span className="text-hook">✗ {check.ms} ms (over 1 s)</span>}
        {check.state === "fail" && (
          <span className="block truncate text-hook" title={check.detail}>
            ✗ {check.detail}
          </span>
        )}
      </div>
    </li>
  );
}

// ---------------------------------------------------------------------------

/** Everything each step needs from this laptop: the page itself, its data, first audio and clip files. */
async function stepUrls(songId: string): Promise<string[][]> {
  const id = encodeURIComponent(songId);
  const get = async <T,>(u: string): Promise<T | null> => {
    const r = await fetch(u, { cache: "no-store" });
    return r.ok ? ((await r.json()) as T) : null;
  };
  const [detail, index, manifest] = await Promise.all([
    get<{ candidates: { rank: number; start: number; end: number }[] }>(`/cache/song-${songId}.json`),
    get<Record<string, string>>("/cache/audio/index.json"),
    // Same loader the pages use: clip files are served through /api/clips/file/… (lib/clips.ts).
    getClipManifest(songId).catch(() => null),
  ]);
  const top = detail?.candidates.find((c) => c.rank === 1);
  const audioFile = top && index ? index[audioKey(songId, top.start, top.end)] : undefined;
  const audio = audioFile ? [`/cache/audio/${audioFile}`] : [`/missing-audio-for-${id}`];
  const clipFiles = manifest ? manifest.clips.flatMap((c) => [c.poster, c.file]) : [`/api/clips/file/${id}/manifest.json`];
  return [
    [`/song/${id}`, `/cache/song-${songId}.json`, ...audio],
    ["/backtest", "/cache/backtest.json", "/cache/songs.json"],
    ["/impact", "/cache/backtest.json", "/cache/baselines.json"],
    [`/vote/present?song=${id}`, `/cache/song-${songId}.json`, "/api/vote/join"],
    [`/clips?song=${id}`, "/clips/index.json", ...clipFiles],
    [`/report/${id}`, ...clipFiles.slice(0, 6)],
  ];
}

async function timeUrls(urls: string[]): Promise<Check> {
  const t0 = performance.now();
  const errs = await Promise.all(
    urls.map(async (u) => {
      try {
        const r = await fetch(u, { cache: "no-store" });
        await r.arrayBuffer();
        return r.ok ? null : `${u.startsWith("/missing-audio") ? "audio missing" : u.split("/").pop()} ${r.status}`;
      } catch {
        return `${u.split("/").pop()} unreachable`;
      }
    })
  );
  const ms = Math.round(performance.now() - t0);
  const err = errs.find((e) => e);
  if (err) return { state: "fail", ms, detail: err };
  return { state: ms < BUDGET_MS ? "ok" : "slow", ms };
}
