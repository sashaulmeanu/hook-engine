"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { getSong, getUgc } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { useWindowPlayer } from "@/lib/useWindowPlayer";
import { getClipManifest, TEMPLATE_LABEL } from "@/lib/clips";
import { MARKETS, type Market } from "@/lib/smartplus";
import { creditFor } from "@/lib/credits";
import { isTyping } from "@/lib/demo";
import { fmtPct, fmtTime } from "@/lib/format";
import { useCatalogue, verdict, type Catalogue } from "@/lib/press/catalogue";
import type { SongDetail, TimeWindow } from "@/lib/types";
import { RecordDeck } from "@/components/press/RecordDeck";
import { ProofSheet } from "@/components/press/ProofSheet";
import { Stamp } from "@/components/press/Stamp";
import { Button } from "@/components/press/Button";
import { toast } from "@/components/press/Toast";
import { MarketClips, MUTE_CLIPS, type ClipsState } from "@/components/press/MarketClips";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";
import { burstConfetti } from "@/components/Confetti";

type Mode = "song" | "report";

/** The song report (press.html viewSong), rendered by both /song/[id] and /report/[id]. */
export function ReportView({ id, mode }: { id: string; mode: Mode }) {
  const song = useLoad(() => getSong(id), [id]);
  const [clips, setClips] = useState<ClipsState>({ status: "loading" });

  useEffect(() => {
    let alive = true;
    setClips({ status: "loading" });
    getClipManifest(id)
      .then((manifest) => alive && setClips({ status: "ok", manifest }))
      .catch((e: unknown) => alive && setClips({ status: "error", error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [id]);

  const title = song.status === "ok" ? song.value.data.title : null;
  useEffect(() => {
    if (title) document.title = `${title} — Hook Engine`;
  }, [title]);

  if (song.status === "loading")
    return (
      <main>
        <Loading what="Cueing the record" />
      </main>
    );
  if (song.status === "error")
    return (
      <main>
        <ErrorState message={song.error} onRetry={song.retry} />
      </main>
    );

  const { data, source, sample, estimate } = song.value;
  const clipSample = clips.status === "ok" && !!clips.manifest && clips.manifest.captionSource === "sample";
  return (
    <main>
      <SourceBadge source={source} sample={sample || clipSample} estimate={estimate} />
      {data.candidates.length === 0 ? (
        <Empty message="No prediction for this song yet" />
      ) : (
        <Report key={data.id} song={data} estimate={!!estimate} mode={mode} clips={clips} />
      )}
    </main>
  );
}

function Report({ song, estimate, mode, clips }: { song: SongDetail; estimate: boolean; mode: Mode; clips: ClipsState }) {
  const player = useWindowPlayer(song.id);
  const cat = useCatalogue();
  const catalogue: Catalogue | null = cat.status === "ok" ? cat.value : null;
  const [market, setMarket] = useState<Market>("ro");
  const exportRef = useRef<HTMLAnchorElement>(null);

  const cands = useMemo(() => [...song.candidates].sort((a, b) => a.rank - b.rank).slice(0, 3), [song.candidates]);
  const c1 = cands[0]!;
  const fp = song.replayPeak;
  const wins = useMemo(() => {
    const w: Record<string, TimeWindow> = {};
    cands.forEach((c) => (w[`c${c.rank}`] = c));
    if (fp) w.replay = fp;
    return w;
  }, [cands, fp]);

  const toggle = (w: TimeWindow, key: string) => {
    if (player.activeKey === key) return player.stop();
    window.dispatchEvent(new Event(MUTE_CLIPS)); // never hook audio + a clip's sound at once
    void player.play(w, key);
  };

  // Audio errors surface as a toast.
  useEffect(() => {
    if (player.error) toast(`Audio unavailable: ${player.error}`);
  }, [player.error]);

  // A HIT report opens with a small celebration (once per song).
  useEffect(() => {
    if (mode !== "report" || song.hit !== true) return;
    const t = window.setTimeout(() => burstConfetti({ x: 0.78, y: 0.42, count: 110 }), 900);
    return () => window.clearTimeout(t);
  }, [mode, song.id, song.hit]);

  // Keyboard, registered once.
  // song:   Space = #1, 1/2/3 = candidates, R = replay peak, Esc = stop.
  // report: Space = hook (#1), 1–4 = market, E = export, Esc = stop + mute clips. (Arrows are reserved for /demo.)
  const keyRef = useRef({ toggle, stop: player.stop });
  keyRef.current = { toggle, stop: player.stop };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      const { toggle, stop } = keyRef.current;
      if (e.key === " ") {
        e.preventDefault();
        if (wins.c1) toggle(wins.c1, "c1");
        return;
      }
      if (mode === "song") {
        if (["1", "2", "3"].includes(e.key)) {
          const w = wins[`c${e.key}`];
          if (w) toggle(w, `c${e.key}`);
        } else if ((e.key === "r" || e.key === "R") && wins.replay) {
          toggle(wins.replay, "replay");
        } else if (e.key === "Escape") {
          stop();
        }
      } else {
        if (["1", "2", "3", "4"].includes(e.key)) {
          setMarket(MARKETS[Number(e.key) - 1]!);
        } else if (e.key === "e" || e.key === "E") {
          exportRef.current?.click();
        } else if (e.key === "Escape") {
          stop();
          window.dispatchEvent(new Event(MUTE_CLIPS));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, wins]);

  const meta = catalogue?.byId.get(song.id) ?? null;
  const no = meta?.no;
  const imported = useMemo(() => {
    const s = new Set(catalogue?.imported ?? []);
    if (estimate) s.add(song.id); // local-estimate hooks = an imported track
    return s;
  }, [catalogue, estimate, song.id]);
  const v = verdict(song, imported);
  const dist = fp ? Math.abs(c1.start - fp.start) : null;
  const credit = creditFor(song.artist, song.id);
  const enc = encodeURIComponent(song.id);

  let verdictText: React.ReactNode;
  if (v.k === "est") verdictText = "Local estimate. This track was imported without fan data, so there’s nothing to mark it against yet.";
  else if (dist == null || !fp) verdictText = "No “most replayed” data for this song, so this pick is ungraded.";
  else if (v.k === "none")
    verdictText = (
      <>
        <b>{Math.round(dist)}&nbsp;s</b> from where fans hit replay ({fmtTime(fp.start)}–{fmtTime(fp.end)}). Outside the scored test set.
      </>
    );
  else
    verdictText = (
      <>
        <b>{Math.round(dist)}&nbsp;s</b> between our pick and where fans hit replay ({fmtTime(fp.start)}–{fmtTime(fp.end)}).
      </>
    );

  const idx = catalogue ? catalogue.songs.findIndex((x) => x.id === song.id) : -1;
  const prev = idx > 0 ? catalogue!.songs[idx - 1] : undefined;
  const next = idx >= 0 ? catalogue!.songs[idx + 1] : undefined;
  const bt = catalogue?.bt ?? null;
  const active = player.activeKey ? wins[player.activeKey] ?? null : null;
  const icon = (key: string) => (player.activeKey === key && player.loading ? <span aria-hidden>…</span> : null);

  return (
    <article className="wrap report">
      <div className="crumbs">
        <Link className="link" href="/">
          ← Catalogue
        </Link>
        <span>
          <span className="eyebrow">
            {no ? `${no} · ` : ""}
            {estimate ? "Local estimate, not the model" : "Predicted from audio only"}
          </span>
          {credit && (
            <Link className="link" href="/credits">
              {credit.licence} · credits
            </Link>
          )}
          {mode === "song" ? (
            <Link className="link" href={`/report/${enc}`}>
              Hook report →
            </Link>
          ) : (
            <Link className="link" href={`/song/${enc}`}>
              ← Song view
            </Link>
          )}
          <Link className="link" href={`/markets/${enc}`}>
            Where fans post →
          </Link>
        </span>
      </div>

      <div className="rep-grid">
        <div className="rep-deck">
          <RecordDeck song={song} title={song.title} no={no} active={active} playhead={player.playhead} />
        </div>
        <div className="rep-copy">
          <div>
            <h1>{song.title}</h1>
            <p className="artist">
              {song.artist} · {fmtTime(song.duration)}
            </p>
          </div>
          <div className="window-block">
            <p className="eyebrow">Post these 15 seconds</p>
            <p className="window">
              {fmtTime(c1.start)}
              <span className="dash">–</span>
              {fmtTime(c1.end)}
            </p>
          </div>
          <div className="verdict-row">
            <Stamp v={v} big />
            <p>{verdictText}</p>
          </div>
          <div className="controls">
            {cands.map((c, i) => {
              const key = `c${c.rank}`;
              return (
                <Button
                  key={key}
                  variant={i === 0 ? "primary" : "default"}
                  pressed={player.activeKey === key}
                  aria-busy={player.activeKey === key && player.loading}
                  onClick={() => toggle(c, key)}
                >
                  {i === 0 ? "Drop the needle" : `#${c.rank}`} <span className="t">{fmtTime(c.start)}</span>
                  {i === 0 && <kbd>Space</kbd>}
                  {icon(key)}
                </Button>
              );
            })}
            {fp && (
              <Button
                variant="fans"
                pressed={player.activeKey === "replay"}
                aria-busy={player.activeKey === "replay" && player.loading}
                onClick={() => toggle(fp, "replay")}
              >
                Fans’ peak <span className="t">{fmtTime(fp.start)}</span>
                {icon("replay")}
              </Button>
            )}
          </div>
          <p className="scoreline">
            {estimate ? "Local estimate score" : "Engine confidence"} · {cands.map((c) => `#${c.rank} ${Math.round(c.score * 100)}`).join(" · ")}
          </p>
          {mode === "report" && bt && (
            <p className="scoreline">
              Backtest · right first try {fmtPct(bt.top1)} on {bt.n} songs · random pick {fmtPct(bt.baselineRandom)}
            </p>
          )}
        </div>
      </div>

      <ProofSheet song={song} title={song.title} playhead={player.playhead} onPlay={(w, key) => toggle(w, key)} />

      <MarketClips songId={song.id} clips={clips} market={market} onMarket={setMarket} exportRef={exportRef} onPlayClip={player.stop} />

      <FanVideos songId={song.id} />

      <nav className="next-track" aria-label="More songs">
        {prev ? (
          <Link href={`/${mode}/${encodeURIComponent(prev.id)}`}>
            <span className="eyebrow">← {prev.no}</span>
            <b>{prev.title}</b>
          </Link>
        ) : (
          <span />
        )}
        {next && (
          <Link href={`/${mode}/${encodeURIComponent(next.id)}`}>
            <span className="eyebrow">{next.no} →</span>
            <b>{next.title}</b>
          </Link>
        )}
      </nav>
    </article>
  );
}

/** Fan-made YouTube videos using the song: links out, nothing downloaded. Errors render the empty line (never block). */
function FanVideos({ songId }: { songId: string }) {
  const ugc = useLoad(() => getUgc(songId), [songId]);
  const data = ugc.status === "ok" ? ugc.value.data : null;
  const items = data?.items ?? [];
  const summary = data?.summary ?? null;
  const topFormat = summary ? [...summary.formats].sort((a, b) => b.views - a.views)[0] : undefined;

  return (
    <section className="ugc" aria-labelledby="u-title">
      <div>
        <h2 id="u-title">Already out there</h2>
        {summary && (topFormat || summary.suggestedTemplate) && (
          <p className="fan-note">
            {topFormat ? `Fans mostly post ${topFormat.format} clips · ` : ""}suggested template: {TEMPLATE_LABEL[summary.suggestedTemplate]}
          </p>
        )}
        {summary && summary.hashtags.length > 0 && <p className="fan-note">{summary.hashtags.map((h) => (h.startsWith("#") ? h : `#${h}`)).join(" ")}</p>}
      </div>
      {ugc.status === "loading" ? (
        <p className="proof-note" style={{ margin: 0 }}>
          Looking for fan videos…
        </p>
      ) : items.length > 0 ? (
        <ul>
          {items.map((u) => (
            <li key={u.videoId}>
              <a href={u.url} target="_blank" rel="noopener noreferrer" title={`${u.title} — ${u.channel}`}>
                <b>{u.title}</b>
                <small>{(u.views ?? 0).toLocaleString("en")} views</small>
                <small>
                  {u.channel}
                  {u.duration !== null ? ` · ${fmtTime(u.duration)}` : ""}
                </small>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="proof-note" style={{ margin: 0 }}>
          No fan videos found for this one yet.
        </p>
      )}
    </section>
  );
}
