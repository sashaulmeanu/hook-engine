"use client";

import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { getClipIndex, getClipManifest, LANG_LABEL, TEMPLATE_LABEL, type Clip, type ClipManifest } from "@/lib/clips";
import { getSongs, getUgc } from "@/lib/api";
import type { DataSource, Ugc } from "@/lib/types";
import { useLoad } from "@/lib/useLoad";
import { fmtRange } from "@/lib/format";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";

type State = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; manifest: ClipManifest | null };

export default function ClipsPage() {
  return (
    <Suspense fallback={<Loading what="Loading clips" />}>
      <ClipsScreen />
    </Suspense>
  );
}

function ClipsScreen() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  // ?song=<id> opens that song's clips (used by /demo); otherwise the first song with footage.
  // Read through the router so client-side navigation (← from a report, ← Clips) picks up the new song.
  const wanted = useSearchParams().get("song");
  const [songId, setSongId] = useState<string | null>(wanted);
  const [rendered, setRenderedList] = useState<string[]>([]);
  useEffect(() => {
    setSongId(wanted ?? rendered[0] ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted]);
  const setRendered = setRenderedList;
  const songs = useLoad(getSongs, []);
  const titles = new Map(songs.status === "ok" ? songs.value.data.map((x) => [x.id, x.title] as const) : []);

  useEffect(() => {
    getClipIndex()
      .then((ix) => {
        // The label's own songs first and only: once Global Records songs have clips, the
        // Creative Commons and generated SAMPLE songs leave the picker.
        const gr = ix.songs.filter((id) => id.startsWith("gr-"));
        const real = ix.songs.filter((id) => !id.startsWith("sample-"));
        return gr.length > 0 ? gr : real.length > 0 ? real : ix.songs;
      })
      // Only songs whose clips are cut from real footage (manifest.footage set); gradient-only songs
      // leave the chips but still open by direct link (?song=<id>).
      .then(async (list) => {
        const withVideo = (
          await Promise.all(list.map(async (id) => ((await getClipManifest(id).catch(() => null))?.footage ? id : null)))
        ).filter((id): id is string => id !== null);
        const shown = withVideo.length > 0 ? withVideo : list;
        setRendered(shown);
        setSongId((cur) => cur ?? shown[0] ?? null);
      })
      .catch(() => setRendered([]));
  }, []);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    if (songId === null && rendered.length === 0) return; // wait for the index to pick a default
    // No song asked for: try the latest render, then every other rendered song, so the page is never
    // empty because one folder isn't served yet (files added after `next start` 404 until a restart).
    const tryIds: (string | undefined)[] = songId ? [songId] : [...rendered];
    (async () => {
      for (const id of tryIds) {
        const m = await getClipManifest(id).catch(() => null);
        if (m) return m;
      }
      return null;
    })()
      .then((manifest) => alive && setState({ status: "ok", manifest }))
      .catch((e: unknown) => alive && setState({ status: "error", error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [nonce, songId, rendered.length]);

  return (
    <main className="mx-auto max-w-[1840px] px-12 pb-2 pt-5">
      <Link href="/" className="text-body text-muted hover:text-white">
        ← All songs
      </Link>
      {state.status === "loading" && <Loading what="Loading clips" />}
      {state.status === "error" && <ErrorState message={state.error} onRetry={() => setNonce((n) => n + 1)} />}
      {state.status === "ok" && !state.manifest && <Empty message="No clips rendered for this song yet" hint={`npm run clips -- ${songId ?? "<songId>"}`} />}
      {state.status === "ok" && state.manifest && (
        <>
          <ClipGrid
            key={state.manifest.songId}
            m={state.manifest}
            onClipsChanged={async () => {
              // Silent reload (no loading screen): the lyrics panel keeps its result; new generatedAt busts the video cache.
              const id = state.manifest!.songId;
              const fresh = await getClipManifest(id).catch(() => null);
              if (fresh) setState((cur) => (cur.status === "ok" && cur.manifest?.songId === id ? { status: "ok", manifest: fresh } : cur));
            }}
            fallbackSource={songs.status === "ok" ? songs.value.source : null}
            picker={
              rendered.length > 1 ? (
                <div className="no-scrollbar flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Song">
                  {rendered.map((id) => {
                    const on = id === state.manifest?.songId;
                    return (
                      <button
                        key={id}
                        role="tab"
                        aria-selected={on}
                        onClick={() => setSongId(id)}
                        className={`shrink-0 whitespace-nowrap rounded-full px-4 py-1 text-body font-bold transition-colors ${
                          on ? "bg-white text-black" : "bg-white/5 text-white/80 ring-1 ring-line hover:ring-white"
                        }`}
                      >
                        {titles.get(id) ?? id}
                      </button>
                    );
                  })}
                </div>
              ) : null
            }
          />
        </>
      )}
    </main>
  );
}

const GROUPS = ["lyrics", "pov", "beat"] as const;
type Group = (typeof GROUPS)[number];

/** What fans make most, in plain words. Formats come from GET /songs/{id}/ugc → summary. */
const FAN_PHRASE: Record<string, string> = {
  dance: "Fans mostly dance to this",
  challenge: "Fans mostly turn this into a challenge",
  cover: "Fans mostly sing covers of this",
  "lip-sync / edit": "Fans mostly use this for lip-syncs and edits",
  "live / reaction": "Fans mostly post live clips and reactions",
};

function fanInsight(ugc: Ugc | null): { phrase: string; suggested: Group } {
  const s = ugc?.summary;
  const top = s?.formats.slice().sort((a, b) => b.views - a.views)[0];
  return {
    phrase: top ? (FAN_PHRASE[top.format] ?? `Fans mostly post ${top.format}`) : "No fan videos found yet",
    suggested: s?.suggestedTemplate === "beat" ? "beat" : "lyrics",
  };
}

function ClipGrid({
  m,
  picker,
  fallbackSource,
  onClipsChanged,
}: {
  m: ClipManifest;
  picker: React.ReactNode;
  fallbackSource: DataSource | null;
  onClipsChanged: () => void | Promise<void>;
}) {
  const ugc = useLoad(() => getUgc(m.songId), [m.songId]);
  const insight = fanInsight(ugc.status === "ok" ? ugc.value.data : null);
  // The template that matches what fans already make goes first.
  const groups: Group[] = [insight.suggested, ...GROUPS.filter((g) => g !== insight.suggested)];
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const [playing, setPlaying] = useState<string | null>(null);
  const [wall, setWall] = useState(false);

  const register = (file: string) => (el: HTMLVideoElement | null) => {
    if (el) videos.current.set(file, el);
    else videos.current.delete(file);
  };

  /** One clip with sound at a time. */
  const toggle = (file: string) => {
    setWall(false);
    videos.current.forEach((v, f) => {
      if (f !== file) {
        v.pause();
        v.muted = true;
      }
    });
    const v = videos.current.get(file);
    if (!v) return;
    if (playing === file && !v.paused) {
      v.pause();
      setPlaying(null);
    } else {
      v.muted = false;
      v.currentTime = 0;
      v.play().catch(() => {}); // AbortError when paused right after play: harmless
      setPlaying(file);
    }
  };

  /** All 12 at once, muted: the "wall" for the demo moment. */
  const toggleWall = () => {
    const next = !wall;
    setWall(next);
    setPlaying(null);
    videos.current.forEach((v) => {
      v.muted = true;
      if (next) {
        v.currentTime = 0;
        v.play().catch(() => {}); // AbortError when paused right after play: harmless
      } else v.pause();
    });
  };

  const total = m.clips.length;

  return (
    <>
      {/* The window and the fan insight come from the backend (LIVE when it answers); the clip files are rendered on this laptop. */}
      {/* Wait for the UGC call to settle: showing OFFLINE while it is still loading would be wrong. */}
      {ugc.status !== "loading" && (ugc.status === "ok" || fallbackSource) && (
        <SourceBadge source={ugc.status === "ok" ? ugc.value.source : fallbackSource!} sample={m.sampleData || m.captionSource === "sample"} />
      )}
      <header className="mt-2 flex items-end justify-between gap-8 pr-56">
        <div className="min-w-0">
          <h1 className="rise whitespace-nowrap font-display text-[54px] font-extrabold leading-tight">
            <span className="glow-white">{total} clips</span> <span className="text-muted">·</span>{" "}
            <span className="brand-gradient">one hook</span>
            <span className="ml-4 align-middle text-body font-bold text-white/80">made by Hook Engine</span>
          </h1>
          <p className="rise truncate text-body font-semibold text-muted">
            <span>
              {m.artist} · Propunerea #{m.rank ?? 1} · {fmtRange(m.window.start, m.window.end)} · {m.captionSource === "claude" ? "captions by Claude" : "SAMPLE captions"} ·{" "}
              <span className="text-white">{insight.phrase}</span>
            </span>
          </p>

        </div>
        <button
          onClick={toggleWall}
          className={`shrink-0 rounded-2xl px-7 py-3 text-lead font-extrabold ${wall ? "border-[3px] border-white" : "btn-hot bg-hook text-black hover:bg-hook/85"}`}
        >
          {wall ? "■ Stop all" : "▶ Play all (muted)"}
        </button>
      </header>

      {picker && <div className="rise mt-3" style={{ "--d": "80ms" } as React.CSSProperties}>{picker}</div>}

      {m.clips.some((c) => c.template === "lyrics") && <LyricsPanel songId={m.songId} onDone={onClipsChanged} />}

      <div className="mt-4 grid grid-cols-3 gap-6">
        {groups.map((g, gi) => {
          const clips = m.clips.filter((c) => c.template === g);
          return (
            <section key={g} className="glass rounded-3xl px-5 pb-4 pt-3">
              <h2 className="mb-2 whitespace-nowrap font-display text-3xl font-bold">
                {TEMPLATE_LABEL[g]} <span className="text-body font-semibold text-muted">× 4 languages</span>
                {g === insight.suggested && (
                  <span className="ml-3 whitespace-nowrap rounded-full bg-hook px-3 py-0.5 align-middle text-body font-bold text-black" title="Matches what fans post on YouTube">Fans' pick</span>
                )}
              </h2>
              <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                {clips.map((c, i) => (
                  <ClipCard
                    key={c.file}
                    clip={c}
                    delay={gi * 90 + i * 60}
                    active={playing === c.file}
                    onToggle={() => toggle(c.file)}
                    videoRef={register(c.file)}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}

function ClipCard({
  clip,
  delay,
  active,
  onToggle,
  videoRef,
}: {
  clip: Clip;
  delay: number;
  active: boolean;
  onToggle: () => void;
  videoRef: (el: HTMLVideoElement | null) => void;
}) {
  return (
    <figure className="pop flex min-w-0 flex-col" style={{ "--d": `${delay}ms` } as React.CSSProperties}>
      <button
        onClick={onToggle}
        className={`lift relative mx-auto aspect-[9/16] h-[306px] overflow-hidden rounded-xl bg-panel ${
          active ? "ring-4 ring-hook" : "ring-1 ring-line hover:ring-white"
        }`}
        title={`${TEMPLATE_LABEL[clip.template]} · ${LANG_LABEL[clip.lang]}`}
      >
        <video ref={videoRef} src={clip.file} poster={clip.poster} playsInline loop muted preload="auto" className="h-full w-full object-cover" />
        <span className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-0.5 text-body font-bold">{clip.country}</span>
        {active && (
          <span className="eq absolute bottom-3 right-3 text-[28px] text-hook">
            <i />
            <i />
            <i />
            <i />
          </span>
        )}
      </button>
      <figcaption className="mx-auto mt-1 line-clamp-2 h-[56px] w-full max-w-[220px] text-center text-body leading-tight text-muted" lang={clip.lang}>
        {clip.caption}
      </figcaption>
    </figure>
  );
}

type LyricsJob = {
  state: "none" | "running" | "done" | "error";
  done?: number;
  total?: number;
  secs?: number;
  mode?: "lyrics" | null;
  lyrics?: { ok: boolean; words: number; matched: number | null } | null;
  error?: string;
  log?: string[];
};

/**
 * Lyrics for the Lyrics clips: paste the song's words, then re-render only the 4 Lyrics clips (ro/pl/tr/bg) so each
 * word appears exactly when it is sung. Same proposal and background as the current clips; POV and beat stay.
 */
function LyricsPanel({ songId, onDone }: { songId: string; onDone: () => void | Promise<void> }) {
  const [text, setText] = useState("");
  const [job, setJob] = useState<LyricsJob>({ state: "none" });
  const [result, setResult] = useState<LyricsJob["lyrics"] | "unknown" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const status = (id: string) => fetch(`/api/clips?id=${encodeURIComponent(id)}`, { cache: "no-store" }).then((r) => r.json() as Promise<LyricsJob>);

  // Prefill from data/lyrics/<id>.txt; pick up a lyrics render already running (e.g. after a reload).
  useEffect(() => {
    let alive = true;
    setResult(null);
    setErr(null);
    fetch(`/api/lyrics?id=${encodeURIComponent(songId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<{ text?: string }>) : { text: "" }))
      .then((j) => alive && setText(j.text ?? ""))
      .catch(() => {});
    status(songId)
      .then((s) => alive && s.state === "running" && s.mode === "lyrics" && setJob(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [songId]);

  useEffect(() => {
    if (job.state !== "running") return;
    const t = window.setInterval(async () => {
      try {
        const s = await status(songId);
        setJob(s);
        if (s.state === "done") {
          setResult(s.lyrics ?? "unknown");
          await onDone();
        } else if (s.state === "error") setErr(s.error ?? s.log?.slice(-2).join(" · ") ?? "eroare necunoscută");
      } catch {
        /* keep polling */
      }
    }, 1500);
    return () => window.clearInterval(t);
  }, [job.state, songId, onDone]);

  const start = async () => {
    setErr(null);
    setResult(null);
    try {
      const save = await fetch("/api/lyrics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: songId, text }) });
      if (!save.ok) throw new Error(((await save.json().catch(() => ({}))) as { error?: string }).error ?? `versuri: ${save.status}`);
      setJob({ state: "running", done: 0, total: 4, secs: 0, mode: "lyrics" });
      const r = await fetch("/api/clips", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: songId, mode: "lyrics" }) });
      const s = (await r.json()) as LyricsJob;
      if (!r.ok) throw new Error(s.error ?? r.statusText);
      setJob(s);
    } catch (e) {
      setJob({ state: "none" });
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const running = job.state === "running";
  return (
    <section className="lyr-panel rise mt-4" aria-labelledby="lyr-title">
      <h2 id="lyr-title">Versuri</h2>
      <p className="lyr-hint">
        Lipește versurile piesei (măcar strofa/refrenul din jurul momentului ales). Cuvintele apar pe ecran exact când sunt cântate, în toate cele 4 limbi.
      </p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} disabled={running} spellCheck={false} aria-label="Versuri" />
      <div className="lyr-row">
        <button type="button" className="btn primary" onClick={() => void start()} disabled={running || !text.trim()}>
          Generează clipurile lyrics
        </button>
        {running && (
          <p className="mk-empty mk-running" role="status" aria-live="polite">
            Sincronizez versurile cu vocea… {job.done ?? 0}/{job.total ?? 4} gata · {job.secs ?? 0} s
          </p>
        )}
      </div>
      {!running && result && result !== "unknown" && result.ok && <p className="lyr-ok">✓ {result.words} cuvinte sincronizate</p>}
      {!running && result && (result === "unknown" || !result.ok) && (
        <p className="lyr-warn" role="alert">
          Versurile nu s-au potrivit cu vocea din fragmentul ales: verifică că ai lipit partea cântată în acest fragment. Clipurile au rămas cu textul pe măsură.
        </p>
      )}
      {err && (
        <p className="lyr-warn" role="alert">
          Nu am putut genera clipurile lyrics: {err}
        </p>
      )}
    </section>
  );
}
