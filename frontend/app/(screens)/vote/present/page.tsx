"use client";

import Link from "next/link";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { isTyping } from "@/lib/demo";
import { getSong, getSongs } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { useWindowPlayer } from "@/lib/useWindowPlayer";
import { useVoteHub } from "@/lib/useVoteHub";
import { optionsFor, type Option, type VoteState } from "@/lib/vote";
import { fmtRange } from "@/lib/format";
import type { SongDetail } from "@/lib/types";
import { SourceBadge } from "@/components/SourceBadge";
import { BigNumber } from "@/components/BigNumber";
import { VoteBars, type VoteRow } from "@/components/VoteBars";
import { Empty, ErrorState, Loading } from "@/components/States";
import { burstConfetti } from "@/components/Confetti";
import { hitRankOf, isHit, top3Hit } from "@/lib/hit";
import { fmtTime } from "@/lib/format";

export default function PresentPage() {
  return (
    <Suspense fallback={<Loading what="Loading vote" />}>
      <Present />
    </Suspense>
  );
}

function Present() {
  const wanted = useSearchParams().get("song");
  const songs = useLoad(getSongs, []);
  const songId = wanted ?? (songs.status === "ok" ? songs.value.data[0]?.id : undefined) ?? null;
  const song = useLoad(
    () => (songId ? getSong(songId) : Promise.reject(new Error("No songs available"))),
    [songId]
  );

  return (
    <main className="mx-auto flex h-screen max-w-[1800px] flex-col overflow-hidden px-16 pb-14 pt-8">
      <Link href="/" className="text-body text-muted hover:text-white">
        ← All songs
      </Link>
      {(songs.status === "loading" || (songId && song.status === "loading")) && <Loading what="Loading vote" />}
      {songs.status === "ok" && !songId && <Empty message="No songs to vote on" />}
      {songs.status === "error" && !wanted && <ErrorState message={songs.error} onRetry={songs.retry} />}
      {song.status === "error" && songId && <ErrorState message={song.error} onRetry={song.retry} />}
      {song.status === "ok" && (
        <>
          <SourceBadge source={song.value.source} sample={song.value.sample} estimate={song.value.estimate} />
          {song.value.data.candidates.length < 2 ? (
            <Empty message="This song needs at least 2 candidates to vote on" />
          ) : (
            <VoteStage song={song.value.data} />
          )}
        </>
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Room vs Engine: a running score across rounds, kept on the presenter laptop (localStorage).

const SCORE_KEY = "hookEngine.scoreboard";
type RoundResult = { title: string; room: boolean; engine: boolean; engine1?: boolean };
type Score = Record<string, RoundResult>;

function readScore(): Score {
  try {
    return (JSON.parse(localStorage.getItem(SCORE_KEY) ?? "{}") as Score) ?? {};
  } catch {
    return {};
  }
}

/** Rounds are keyed `${boot}:${song}#${round}`; only the current server boot counts (rounds restart at 1 on boot). */
function useScoreboard(boot: string | undefined) {
  const [all, setScore] = useState<Score>({});
  useEffect(() => setScore(readScore()), []);
  const score = Object.fromEntries(Object.entries(all).filter(([k]) => boot !== undefined && k.startsWith(`${boot}:`)));
  const record = (key: string, r: RoundResult) => {
    const next = { ...readScore(), [key]: r };
    localStorage.setItem(SCORE_KEY, JSON.stringify(next));
    setScore(next);
  };
  const clear = () => {
    localStorage.removeItem(SCORE_KEY);
    setScore({});
  };
  const rounds = Object.values(score);
  return {
    rounds: rounds.length,
    room: rounds.filter((r) => r.room).length,
    engine: rounds.filter((r) => r.engine).length,
    engine1: rounds.filter((r) => r.engine1).length,
    record,
    clear,
  };
}

/** Who matched the fans this round? null when the song has no replay data (nothing to grade against). */
function grade(song: SongDetail, rows: VoteRow[], options: { option: Option; candidate: { start: number; end: number } }[]) {
  const fp = song.replayPeak;
  if (!fp) return null;
  const total = rows.reduce((n, r) => n + r.count, 0);
  const hitOf = (o: Option) => {
    const c = options.find((x) => x.option === o)?.candidate;
    return !!c && isHit(c, fp, song.duration) === true;
  };
  const winners = rows.filter((r) => r.crowdWinner);
  // The engine side is graded on its 3 proposals (the site-wide rule); the room still makes one pick. Labelled on screen.
  const engineRank = hitRankOf(song) ?? ([...song.candidates].sort((a, b) => a.rank - b.rank).find((c) => isHit(c, fp, song.duration) === true)?.rank ?? null);
  return {
    fp,
    // A tie only counts for the room if every tied option matches the fans.
    room: total > 0 && winners.length > 0 && winners.every((w) => hitOf(w.option)),
    engine: top3Hit(song) ?? engineRank !== null,
    engineRank,
    // Kept next to the 3-pick result so nobody can say we hid it: was the engine's #1 alone inside the margin?
    engine1: (() => {
      const c1 = song.candidates.find((c) => c.rank === 1);
      return !!c1 && isHit(c1, fp, song.duration) === true;
    })(),
    fansOption: options.find((o) => hitOf(o.option))?.option ?? null,
    total,
  };
}

/** lan=false: this laptop has no network address phones can reach (Wi-Fi off, no hotspot). */
function useJoinUrl(): { url: string | null; lan: boolean } {
  const [v, setV] = useState<{ url: string | null; lan: boolean }>({ url: null, lan: true });
  useEffect(() => {
    fetch("/api/vote/join", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ url: string; lan?: boolean }>)
      .then((j) => setV({ url: j.url, lan: j.lan !== false }))
      .catch(() => setV({ url: `${window.location.origin}/vote`, lan: false }));
  }, []);
  return v;
}

function buildRows(song: SongDetail, state: VoteState | null): { rows: VoteRow[]; options: ReturnType<typeof optionsFor<SongDetail["candidates"][number]>> } {
  const options = optionsFor(song.candidates);
  const counts = state?.counts ?? { A: 0, B: 0, C: 0 };
  const total = options.reduce((n, o) => n + counts[o.option], 0);
  const max = Math.max(0, ...options.map((o) => counts[o.option]));
  const rows = options.map(({ option, candidate }) => ({
    option,
    count: counts[option],
    share: total ? counts[option] / total : 0,
    engineRank: candidate.rank,
    crowdWinner: total > 0 && counts[option] === max,
  }));
  return { rows, options };
}

function verdict(rows: VoteRow[]): string {
  const total = rows.reduce((n, r) => n + r.count, 0);
  if (total === 0) return "No votes yet";
  const winners = rows.filter((r) => r.crowdWinner);
  const engine = rows.find((r) => r.engineRank === 1);
  if (!engine) return "";
  if (winners.length > 1) {
    return winners.includes(engine)
      ? `Tie at the top, and the engine’s pick ${engine.option} is in it`
      : `Tie between ${winners.map((w) => w.option).join(" and ")}; the engine picked ${engine.option}`;
  }
  const w = winners[0];
  if (!w) return "";
  return w.option === engine.option
    ? `The crowd agrees with the engine: ${engine.option}`
    : `The crowd picked ${w.option}, the engine picked ${engine.option}`;
}

function VoteStage({ song }: { song: SongDetail }) {
  const { state, mode, send } = useVoteHub();
  const { url: joinUrl, lan } = useJoinUrl();
  const player = useWindowPlayer(song.id);
  const { rows, options } = useMemo(() => buildRows(song, state), [song, state]);
  const board = useScoreboard(state?.boot);
  // Reveal / reset / song switch are refused (403) unless this page is opened on localhost.
  const [denied, setDenied] = useState(false);
  useEffect(() => {
    const h = window.location.hostname;
    if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(h)) setDenied(true);
  }, []);
  const ctl = async (a: Parameters<typeof send>[0]) => {
    const r = await send(a);
    if (!r.ok) setDenied(true);
    return r;
  };
  const result = useMemo(() => grade(song, rows, options), [song, rows, options]);
  const revealed = state?.revealed ?? false;
  const engineTop = rows.find((r) => r.engineRank === 1);
  const agrees = engineTop?.crowdWinner && rows.filter((r) => r.crowdWinner).length === 1;

  // Confetti the moment the votes are revealed (bigger when the crowd agrees with the engine).
  const wasRevealed = useRef<boolean | null>(null);
  useEffect(() => {
    if (wasRevealed.current === false && revealed && (state?.total ?? 0) > 0) {
      burstConfetti({ x: 0.62, y: 0.7, count: agrees ? 260 : 120 });
      if (agrees) window.setTimeout(() => burstConfetti({ x: 0.3, y: 0.8, count: 140 }), 250);
    }
    wasRevealed.current = revealed;
  }, [revealed, agrees, state?.total]);

  // Each revealed round with votes and fan data is scored once (keyed by song + round, so a reload doesn't double count).
  const recordRef = useRef(board.record);
  recordRef.current = board.record;
  useEffect(() => {
    if (!revealed || !state || !result || result.total === 0) return;
    recordRef.current(`${state.boot ?? "0"}:${song.id}#${state.round}`, { title: song.title, room: result.room, engine: result.engine, engine1: result.engine1 });
  }, [revealed, state, result, song.id, song.title]);

  // Point the hub at this song once per mount (no-op server-side if it already is, so a reload keeps the votes).
  // Only once: two presenter tabs on different songs must not keep resetting each other.
  const pointed = useRef<string | null>(null);
  useEffect(() => {
    if (!state || pointed.current === song.id) return;
    pointed.current = song.id;
    if (state.songId !== song.id || state.options !== options.length) void ctl({ action: "setSong", songId: song.id, options: options.length });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, song.id, send, options.length]);

  const play = (o: Option) => {
    const opt = options.find((x) => x.option === o);
    if (!opt) return;
    const key = `opt-${o}`;
    if (player.activeKey === key) player.stop();
    else void player.play(opt.candidate, key);
  };

  // Keys: a/b/c play · Enter reveal · Esc stop audio · Shift+R reset.
  // Registered once (latest handlers via ref). Ignores modifier combos (Cmd+C, Ctrl+Shift+R reload) and
  // swallows Enter so a focused button (e.g. Reset, clicked earlier) can't also fire.
  const playFans = () => {
    if (!song.replayPeak) return;
    if (player.activeKey === "fans") player.stop();
    else void player.play(song.replayPeak, "fans");
  };
  const keyRef = useRef({ play, send: ctl, stop: player.stop, playFans, clear: board.clear });
  keyRef.current = { play, send: ctl, stop: player.stop, playFans, clear: board.clear };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e)) return;
      const { play: p, send: s, stop, playFans: f, clear } = keyRef.current;
      const k = e.key.toLowerCase();
      if (k === "a" || k === "b" || k === "c") p(k.toUpperCase() as Option);
      else if (e.key === "Enter") {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur();
        void s({ action: "reveal" });
      } else if (e.key === "Escape") stop();
      else if (e.key === "R" && e.shiftKey) {
        stop(); // same as the Reset button: no audio left playing into the next round
        void s({ action: "reset" });
      }
      else if (e.key === "S" && e.shiftKey) clear();
      else if (k === "f") f();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
    {denied && (
      <p className="mt-2 border-2 border-hook px-4 py-2 text-lead font-bold text-hook" role="alert">
        Controls only work on localhost: open http://localhost:3000/vote/present on this laptop
      </p>
    )}
    <div className="mt-4 grid min-h-0 flex-1 grid-cols-[400px_1fr] gap-20">
      {/* ---------- join ---------- */}
      <aside className="flex flex-col items-start">
        <p className="font-display text-6xl font-extrabold leading-tight">Vote <span className="brand-gradient">now</span></p>
        <div className="ripple mt-5">
          <i />
          <i />
          <i />
          <div className="relative rounded-3xl bg-[#fff] p-5 ring-1 ring-line">
            {joinUrl ? (
              <QRCodeSVG value={joinUrl} size={340} level="M" marginSize={0} />
            ) : (
              <div className="h-[340px] w-[340px] animate-pulse bg-neutral-200" />
            )}
          </div>
        </div>
        <p className="mt-5 whitespace-nowrap text-body font-semibold text-white/85" data-testid="join-url">
          {joinUrl ?? "…"}
        </p>
        {!lan && (
          <p className="mt-2 max-w-[400px] border-2 border-hook px-3 py-1 text-body font-bold text-hook">
            Phones can’t reach this laptop: start a hotspot
          </p>
        )}
        <div className={lan ? "mt-8" : "mt-4"}>
          <BigNumber
            value={
              <span key={state?.total ?? 0} className="pop glow-replay inline-block">
                {state?.total ?? 0}
              </span>
            }
            label={state?.total === 1 ? "vote" : "votes"}
            tone="replay"
          />
        </div>
        {board.rounds > 0 && (
          <div className="mt-8 w-full" data-testid="scoreboard">
            <p className="text-body font-semibold uppercase tracking-wider text-muted">
              Matched the fans · room 1 pick vs engine 3 · {board.rounds} {board.rounds === 1 ? "round" : "rounds"}
            </p>
            <div className="mt-2 grid grid-cols-3 gap-4 font-display font-extrabold">
              <p>
                <span className="block text-6xl tabular-nums">{board.room}</span>
                <span className="text-lead text-muted">The room</span>
              </p>
              <p>
                <span className="glow-hook block text-6xl tabular-nums text-hook">{board.engine}</span>
                <span className="text-lead text-muted">Hook Engine (3 propuneri)</span>
              </p>
              <p>
                <span className="block text-6xl tabular-nums">{board.engine1}</span>
                <span className="text-lead text-muted">Hook Engine #1 only</span>
              </p>
            </div>
            <button type="button" onClick={board.clear} className="mt-2 text-body text-muted underline hover:text-white">
              Clear scoreboard
            </button>
          </div>
        )}
        <p className="mt-auto flex h-[76px] items-center text-body text-muted">
          {mode === "push" ? <span className="text-replay">● live</span> : mode === "poll" ? "● polling every 2 s" : "● connecting…"}
        </p>
      </aside>

      {/* ---------- stage ---------- */}
      <section className="flex min-w-0 flex-col">
        <h1 className="glow-white truncate pr-56 font-display text-[64px] font-extrabold leading-tight">{song.title}</h1>
        <p className="pr-56 text-lead text-muted">
          {song.artist} · Which 15 s becomes the TikTok sound?
        </p>

        <div className="mt-8 grid grid-cols-3 gap-6">
          {options.map(({ option, candidate }) => {
            const on = player.activeKey === `opt-${option}`;
            return (
              <button
                key={option}
                onClick={() => play(option)}
                className={[
                  "lift glass flex items-center justify-between rounded-3xl px-9 py-6 text-left",
                  on ? "outline outline-4 outline-replay/60" : "",
                ].join(" ")}
              >
                <span className="font-display text-[96px] font-extrabold leading-none">{option}</span>
                <span className="text-right">
                  <span className="flex items-center justify-end gap-3 text-lead font-bold">
                    {on && !player.loading && (
                      <span className="eq text-replay">
                        <i />
                        <i />
                        <i />
                        <i />
                      </span>
                    )}
                    {on ? (player.loading ? "…" : "■ Stop") : "▶ Play"}
                  </span>
                  <span className="block text-body tabular-nums text-muted">{fmtRange(candidate.start, candidate.end)}</span>
                </span>
              </button>
            );
          })}
        </div>
        {player.error && <p className="mt-2 text-body text-hook">Audio unavailable: {player.error}</p>}

        <div className="flex flex-1 flex-col justify-center py-4">
          <VoteBars rows={rows} revealed={revealed} />
        </div>

        <p
          className={`mt-6 min-h-[56px] whitespace-nowrap font-display text-[44px] font-bold transition-opacity duration-700 ${revealed ? "opacity-100" : "opacity-0"} ${agrees ? "glow-hook text-hook" : "text-white"}`}
          data-testid="verdict"
        >
          {revealed ? verdict(rows) : " "}
        </p>
        <p
          className={`min-h-[40px] text-lead font-bold transition-opacity delay-700 duration-700 ${revealed && result ? "opacity-100" : "opacity-0"}`}
          data-testid="fans-truth"
        >
          {revealed && result ? (
            <>
              <button onClick={playFans} className="text-replay underline decoration-2 underline-offset-4">
                {player.activeKey === "fans" ? "■" : "▶"} Fans hit replay at {fmtTime(result.fp.start)}
              </button>
              {result.fansOption ? ` — that's ${result.fansOption}. ` : " — none of the three. "}
              {result.total > 0 && (
                <span className="text-muted">
                  Room (1 pick) {result.room ? "✓" : "✗"} · Hook Engine (3 propuneri){" "}
                  {result.engine ? `✓ HIT #${result.engineRank ?? "?"}` : "✗"} · Hook Engine #1 only {result.engine1 ? "✓" : "✗"}
                </span>
              )}
            </>
          ) : (
            " "
          )}
        </p>

        <div className="mt-6 flex items-center gap-4">
          <button
            onClick={() => void ctl({ action: "reveal" })}
            disabled={revealed}
            className="btn-hot rounded-2xl bg-hook px-12 py-4 font-display text-4xl font-extrabold text-black hover:bg-hook/85 disabled:opacity-30 disabled:shadow-none"
          >
            Reveal
          </button>
          <button
            onClick={() => {
              player.stop();
              void ctl({ action: "reset" });
            }}
            className="btn-ghost px-8 py-4 text-lead font-bold text-muted hover:text-white"
          >
            Reset
          </button>
        </div>
      </section>
    </div>
    </>
  );
}
