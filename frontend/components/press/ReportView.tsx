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
import { WhyHook } from "@/components/press/WhyHook";
import { HookLyrics } from "@/components/press/HookLyrics";
import { TakeHome } from "@/components/press/TakeHome";
import { hitRankOf, humanPick, isHit, labelTag, spikeNote, top3Hit } from "@/lib/hit";

type Mode = "song" | "report";

/** The song report (press.html viewSong), rendered by both /song/[id] and /report/[id]. */
export function ReportView({ id, mode }: { id: string; mode: Mode }) {
  const song = useLoad(() => getSong(id), [id]);
  const [clips, setClips] = useState<ClipsState>({ status: "loading" });
  const [clipsRev, setClipsRev] = useState(0);

  useEffect(() => {
    let alive = true;
    if (clipsRev === 0) setClips({ status: "loading" });
    getClipManifest(id)
      .then((manifest) => alive && setClips({ status: "ok", manifest }))
      .catch((e: unknown) => alive && setClips({ status: "error", error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [id, clipsRev]);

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
  return (
    <main>
      {/* SAMPLE DATA = the song data itself; sample captions are flagged next to the clips (MarketClips). */}
      <SourceBadge source={source} sample={sample} estimate={estimate} />
      {data.candidates.length === 0 ? (
        <Empty message="No prediction for this song yet" />
      ) : (
        <Report key={data.id} song={data} estimate={!!estimate} mode={mode} clips={clips} onClipsMade={() => setClipsRev((n) => n + 1)} />
      )}
    </main>
  );
}

function Report({
  song,
  estimate,
  mode,
  clips,
  onClipsMade,
}: {
  song: SongDetail;
  estimate: boolean;
  mode: Mode;
  clips: ClipsState;
  onClipsMade: () => void;
}) {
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
    w.human = humanPick(song);
    return w;
  }, [cands, fp, song]);

  const toggle = (w: TimeWindow, key: string) => {
    if (player.activeKey === key) return player.stop();
    window.dispatchEvent(new Event(MUTE_CLIPS)); // never hook audio + a clip's sound at once
    void player.play(w, key);
  };

  // Audio errors surface as a toast.
  useEffect(() => {
    if (player.error) toast(`Audio unavailable: ${player.error}`);
  }, [player.error]);

  // Arrived from /try with a fingerprint match: say which catalogue song the upload was.
  const [recognisedScore, setRecognisedScore] = useState<string | null>(null);
  const [videoUploaded, setVideoUploaded] = useState(false);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setRecognisedScore(q.get("recognised"));
    setVideoUploaded(q.get("video") === "1");
  }, [song.id]);

  // Arrived from /try: say how long the live analysis took.
  useEffect(() => {
    const secs = new URLSearchParams(window.location.search).get("analysed");
    if (secs) toast(`Analysed live in ${secs} s, from the audio alone`);
  }, [song.id]);

  // A HIT report opens with a small celebration (once per song).
  useEffect(() => {
    if (mode !== "report" || top3Hit(song) !== true) return;
    const t = window.setTimeout(() => burstConfetti({ x: 0.78, y: 0.42, count: 110 }), 900);
    return () => window.clearTimeout(t);
  }, [mode, song.id, song.hit, song.hitRank]);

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
        } else if ((e.key === "h" || e.key === "H") && wins.human) {
          toggle(wins.human, "human");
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
  const v = verdict(song, imported, catalogue?.bt?.top3 ?? null);
  const dist = fp ? Math.abs(c1.start - fp.start) : null;
  const credit = creditFor(song.artist, song.id);
  const enc = encodeURIComponent(song.id);

  // Songs graded outside the 144-song test set say how much to trust the grade; they never count in the headline.
  const q = song.labelQuality ?? null;
  const tag = labelTag(q);
  const labelNote =
    tag === "abnormal spike ignored"
      ? spikeNote(q!)
      : tag === "outside the test"
        ? `Outside the test set${/second upload/.test(q!) ? ", labelled from a second upload" : ""}: graded by the final model, which never trained on it. Not counted in the headline numbers.`
        : null;

  let verdictText: React.ReactNode;
  if (song.labelQuality?.startsWith("estimate")) verdictText = v.d + " Not counted in any number.";
  else if (v.k === "est") verdictText = "Local estimate. This track was imported without fan data, so there’s nothing to mark it against yet.";
  else if ((dist == null || !fp) && labelNote) verdictText = labelNote;
  else if (dist == null || !fp) verdictText = "No “most replayed” data for this song, so this pick is ungraded.";
  else if (v.k === "none")
    verdictText = (
      <>
        <b>{Math.round(dist)}&nbsp;s</b> from where fans hit replay ({fmtTime(fp.start)}–{fmtTime(fp.end)}). Outside the scored test set.
      </>
    );
  else {
    // HIT means one of the 3 proposals is inside the margin: name it when it isn't #1.
    const r = hitRankOf(song);
    const cr = r && r > 1 ? cands.find((c) => c.rank === r) : undefined;
    verdictText = cr ? (
      <>
        Proposal <b>#{r}</b> lands <b>{Math.round(Math.abs(cr.start - fp.start))}&nbsp;s</b> from where fans hit replay ({fmtTime(fp.start)}–{fmtTime(fp.end)}); #1
        is {Math.round(dist)}&nbsp;s away.
        {labelNote && <> {labelNote}</>}
      </>
    ) : (
      <>
        <b>{Math.round(dist)}&nbsp;s</b> between our pick and where fans hit replay ({fmtTime(fp.start)}–{fmtTime(fp.end)}).
        {v.k === "miss" && " None of the 3 proposals is inside the margin."}
        {labelNote && <> {labelNote}</>}
      </>
    );
  }

  const idx = catalogue ? catalogue.songs.findIndex((x) => x.id === song.id) : -1;
  const prev = idx > 0 ? catalogue!.songs[idx - 1] : undefined;
  const next = idx >= 0 ? catalogue!.songs[idx + 1] : undefined;
  const bt = catalogue?.bt ?? null;
  const active = player.activeKey ? wins[player.activeKey] ?? null : null;
  // The panels follow what is playing: a candidate → its reasons and words; the fans' peak → its words.
  const activeRank = player.activeKey && /^c[123]$/.test(player.activeKey) ? Number(player.activeKey.slice(1)) : 1;
  const lyricWin =
    player.activeKey === "replay" && fp
      ? { win: fp, label: "the fans’ peak" }
      : player.activeKey === "human"
        ? { win: wins.human!, label: "the usual pick" }
        : { win: cands.find((c) => c.rank === activeRank) ?? c1, label: `pick #${activeRank}` };
  const icon = (key: string) => (player.activeKey === key && player.loading ? <span aria-hidden>…</span> : null);

  return (
    <article className="wrap report">
      {recognisedScore && (
        <p className="recognised-line" role="status">
          Recunoscut din fișierul încărcat · potrivire {recognisedScore}
        </p>
      )}
      {videoUploaded && (
        <p className="recognised-line" role="status">
          Videoclip primit · clipurile se fac din el
        </p>
      )}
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
            <Button
              className="human"
              pressed={player.activeKey === "human"}
              aria-busy={player.activeKey === "human" && player.loading}
              onClick={() => toggle(wins.human!, "human")}
              title="What most labels post today: the first chorus, around 0:40"
            >
              The usual pick <span className="t">{fmtTime(wins.human!.start)}</span>
              {mode === "song" && <kbd>H</kbd>}
              {icon("human")}
            </Button>
          </div>
          <HumanVsEngine song={song} pick={c1} human={wins.human!} />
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

      <div className="why-row">
        <WhyHook songId={song.id} rank={activeRank} />
        <HookLyrics songId={song.id} win={lyricWin.win} label={lyricWin.label} title={song.title} />
      </div>

      <ProofSheet song={song} title={song.title} playhead={player.playhead} onPlay={(w, key) => toggle(w, key)} />

      <MarketClips songId={song.id} clips={clips} market={market} onMarket={setMarket} exportRef={exportRef} onPlayClip={player.stop} onClipsMade={onClipsMade} proposals={song.candidates} defaultRank={hitRankOf(song) ?? 1} />

      <FanVideos songId={song.id} />

      {mode === "report" && <TakeHome path={`/report/${enc}`} />}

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

/** "The usual pick (first chorus, ~0:40) vs ours", graded with the backtest's hit rule when fan data exists. */
function HumanVsEngine({ song, pick, human }: { song: SongDetail; pick: TimeWindow; human: TimeWindow }) {
  const fp = song.replayPeak;
  if (!fp) return null;
  const same = Math.abs(human.start - pick.start) < 1;
  // The engine's row is graded on its 3 proposals (same verdict as the stamp); the usual pick is one window.
  const row = (label: string, w: TimeWindow, verdict?: boolean | null, rank?: number | null) => {
    const hit = verdict ?? isHit(w, fp, song.duration);
    return (
      <li>
        <span>{label}</span>
        <span className="t">{fmtTime(w.start)}</span>
        <span className="t">{Math.round(Math.abs(w.start - fp.start))} s from the fans</span>
        <b className={hit ? "ok" : "no"}>{hit ? (rank ? `would have hit · HIT #${rank}` : "would have hit") : "would have missed"}</b>
      </li>
    );
  };
  const r = hitRankOf(song);
  const engineWin = (r ? song.candidates.find((c) => c.rank === r) : undefined) ?? pick;
  return (
    <div className="hve">
      <p className="eyebrow">
        Alegerea obișnuită vs Hook Engine (3 propuneri){same ? " · here #1 is the usual pick" : ""}
      </p>
      <ul>
        {row("The usual pick (~0:40) · 1 pick", human)}
        {row("Hook Engine (3 propuneri)", engineWin, top3Hit(song), r)}
      </ul>
    </div>
  );
}
