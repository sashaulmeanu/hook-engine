"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { getClipIndex, getClipManifest, LANG_LABEL, TEMPLATE_LABEL, type Clip, type ClipManifest } from "@/lib/clips";
import { getSongs, getUgc } from "@/lib/api";
import type { Ugc } from "@/lib/types";
import { useLoad } from "@/lib/useLoad";
import { fmtRange } from "@/lib/format";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";

type State = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; manifest: ClipManifest | null };

export default function ClipsPage() {
  const [state, setState] = useState<State>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  // ?song=<id> opens that song's clips (used by /demo); otherwise the latest render.
  const [songId, setSongId] = useState<string | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("song")
  );
  const [rendered, setRendered] = useState<string[]>([]);
  const songs = useLoad(getSongs, []);
  const titles = new Map(songs.status === "ok" ? songs.value.data.map((x) => [x.id, x.title] as const) : []);

  useEffect(() => {
    getClipIndex()
      .then((ix) => {
        // The label's own songs first and only: once Global Records songs have clips, the
        // Creative Commons and generated SAMPLE songs leave the picker.
        const gr = ix.songs.filter((id) => id.startsWith("gr-"));
        const real = ix.songs.filter((id) => !id.startsWith("sample-"));
        const list = gr.length > 0 ? gr : real.length > 0 ? real : ix.songs;
        setRendered(list);
        setSongId((cur) => cur ?? (gr.length > 0 && !(ix.latest && gr.includes(ix.latest)) ? (gr[0] ?? null) : null));
      })
      .catch(() => setRendered([]));
  }, []);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    if (songId === null && rendered.length === 0) return; // wait for the index to pick a default
    // No song asked for: try the latest render, then every other rendered song, so the page is never
    // empty because one folder isn't served yet (files added after `next start` 404 until a restart).
    const tryIds: (string | undefined)[] = songId ? [songId] : [undefined, ...rendered];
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

function ClipGrid({ m, picker }: { m: ClipManifest; picker: React.ReactNode }) {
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
      <SourceBadge source={ugc.status === "ok" ? ugc.value.source : "cache"} sample={m.sampleData || m.captionSource === "sample"} />
      <header className="mt-2 flex items-end justify-between gap-8 pr-56">
        <div className="min-w-0">
          <h1 className="rise whitespace-nowrap font-display text-[54px] font-extrabold leading-tight">
            <span className="glow-white">{total} clips</span> <span className="text-muted">·</span>{" "}
            <span className="brand-gradient">one hook</span>
            <span className="ml-4 align-middle text-body font-bold text-white/80">made by Hook Engine</span>
            <span className="ml-5 align-middle text-body font-semibold text-muted">
              {m.artist} · {fmtRange(m.window.start, m.window.end)} · {m.captionSource === "claude" ? "captions by Claude" : "SAMPLE captions"} ·{" "}
              <span className="text-white">{insight.phrase}</span>
            </span>
          </h1>

        </div>
        <button
          onClick={toggleWall}
          className={`shrink-0 rounded-2xl px-7 py-3 text-lead font-extrabold ${wall ? "border-[3px] border-white" : "btn-hot bg-hook text-black hover:bg-hook/85"}`}
        >
          {wall ? "■ Stop all" : "▶ Play all (muted)"}
        </button>
      </header>

      {picker && <div className="rise mt-3" style={{ "--d": "80ms" } as React.CSSProperties}>{picker}</div>}

      <div className="mt-4 grid grid-cols-[1fr_1fr_1fr_330px] gap-6">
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
        <FanColumn ugc={ugc.status === "ok" ? ugc.value.data : null} loading={ugc.status === "loading"} />
      </div>
    </>
  );
}

const fmtViews = (n: number | null) =>
  n === null ? "" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M views` : n >= 1e3 ? `${Math.round(n / 1e3)}K views` : `${n} views`;
const fmtDur = (s: number | null) => (s === null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`);

/** The fans' own videos: YouTube search metadata only, linked out. Never mixed up with our clips. */
function FanColumn({ ugc, loading }: { ugc: Ugc | null; loading: boolean }) {
  const items = (ugc?.items ?? []).slice().sort((a, b) => (b.views ?? 0) - (a.views ?? 0)).slice(0, 3);
  return (
    <section className="glass flex min-w-0 flex-col rounded-3xl px-5 pb-4 pt-3" aria-label="What fans post on YouTube">
      <h2 className="whitespace-nowrap font-display text-3xl font-bold">What fans post</h2>
      <p className="text-body text-muted">YouTube search, not TikTok · not made by us</p>
      {ugc && (
        <Link href={`/markets/${encodeURIComponent(ugc.songId)}`} className="mt-1 text-body font-bold text-hook hover:text-white">
          Per country (RO · PL · TR · BG) →
        </Link>
      )}
      {loading ? (
        <p className="mt-4 text-body text-muted">Loading…</p>
      ) : items.length === 0 ? (
        <p className="mt-4 text-body text-white/80">No fan videos found on YouTube for this song.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-3">
          {items.map((v) => (
            <li key={v.videoId}>
              <a href={v.url} target="_blank" rel="noreferrer" className="group block" title={`${v.title} — ${v.channel}`}>
                <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-panel ring-1 ring-line group-hover:ring-white">
                  {/* Thumbnail served by YouTube; offline it just stays empty. */}
                  <img src={`https://i.ytimg.com/vi/${encodeURIComponent(v.videoId)}/hqdefault.jpg`} alt="" loading="lazy" className="h-full w-full object-cover" />
                  <span className="absolute bottom-2 right-2 rounded-md bg-black/75 px-2 text-body font-bold text-white">↗ YouTube</span>
                </div>
                <p className="mt-1 truncate text-body font-bold">{v.title}</p>
                <p className="truncate text-body text-muted">{[v.channel, fmtViews(v.views), fmtDur(v.duration)].filter(Boolean).join(" · ")}</p>
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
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
    <figure className="pop flex flex-col" style={{ "--d": `${delay}ms` } as React.CSSProperties}>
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
      <figcaption className="mx-auto mt-1 line-clamp-2 h-[56px] w-[220px] text-center text-body leading-tight text-muted" lang={clip.lang}>
        {clip.caption}
      </figcaption>
    </figure>
  );
}
