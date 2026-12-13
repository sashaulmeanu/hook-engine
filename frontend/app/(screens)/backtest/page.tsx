"use client";

import Link from "next/link";
import { HIT_RULE_LABEL, hitRankOf, top3Hit } from "@/lib/hit";
import { useEffect, useMemo } from "react";
import { getBacktest, getBaselines, getSongs } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { fmtPct, fmtTime } from "@/lib/format";
import type { Backtest, BacktestRow, Baselines } from "@/lib/types";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";

/** "Results": the backtest as liner notes (press.html viewResults), with real data from api.ts (live → cache). */
export default function BacktestPage() {
  const bt = useLoad(getBacktest, []);
  // Optional extra: if it fails to load, the rows and sentences that need it are simply not shown.
  const base = useLoad(getBaselines, []);
  // Only used to know which songs have a detail screen (so "Show a miss" never opens a 404 offline).
  const songs = useLoad(getSongs, []);
  const openable = useMemo(
    () => (songs.status === "ok" ? new Set(songs.value.data.map((s) => s.id)) : null),
    [songs]
  );

  useEffect(() => {
    document.title = "Results — Hook Engine";
  }, []);

  return (
    <main>
      {bt.status === "loading" && <Loading what="Loading results" />}
      {bt.status === "error" && <ErrorState message={bt.error} onRetry={bt.retry} />}
      {bt.status === "ok" && (
        <>
          <SourceBadge source={bt.value.source} sample={bt.value.sample} />
          {bt.value.data.n === 0 || bt.value.data.songs.length === 0 ? (
            <Empty message="No backtest results yet" />
          ) : (
            <ResultsView bt={bt.value.data} base={base.status === "ok" ? base.value.data : null} openable={openable} />
          )}
        </>
      )}
    </main>
  );
}

/** Worst miss = largest distance among misses; prefer one we can actually open. */
function worstMiss(rows: BacktestRow[], openable: Set<string> | null): BacktestRow | null {
  const misses = rows.filter((r) => top3Hit(r) === false).sort((a, b) => (b.distanceSec ?? -1) - (a.distanceSec ?? -1));
  if (openable) return misses.find((r) => openable.has(r.id)) ?? null;
  return misses[0] ?? null;
}

/**
 * One honest sentence about the number: is #1 really better than a random 15 s window?
 * Uses a 95% interval on top1 (songs held out from training), so a small set can't oversell itself.
 * firstChorus: share of the same songs where "always pick 0:40" (a typical first chorus) hits; null = unknown.
 */
function verdict(bt: Backtest, firstChorus: number | null): string {
  const margin = 1.96 * Math.sqrt((bt.top1 * (1 - bt.top1)) / Math.max(bt.n, 1));
  const pts = Math.round(margin * 100);
  if (bt.top1 - margin > bt.baselineRandom) {
    const base = `Better than a random 15 s window (${fmtPct(bt.top1)} vs ${fmtPct(bt.baselineRandom)}, ±${pts} pts on ${bt.n} songs).`;
    if (firstChorus !== null && bt.top1 - margin <= firstChorus) {
      return `${base} Not clearly better than always picking 0:40, a typical first chorus: ${fmtPct(firstChorus)} on the same songs.`;
    }
    return base;
  }
  if (bt.top1 > bt.baselineRandom) {
    return `Not yet clearly better than a random 15 s window: ${fmtPct(bt.top1)} vs ${fmtPct(bt.baselineRandom)} is within the ±${pts} pts margin on ${bt.n} songs.`;
  }
  return `No better than a random 15 s window on these ${bt.n} songs (${fmtPct(bt.top1)} vs ${fmtPct(bt.baselineRandom)}).`;
}

/** Global Records pop songs on their own, with the caveat that they were hand-picked for clear peaks. */
function labelSubset(rows: BacktestRow[]): string | null {
  const gr = rows.filter((r) => r.id.startsWith("gr-"));
  if (gr.length < 5) return null;
  if (gr.length === rows.length) {
    return `All ${rows.length} are Global Records pop songs picked from a shortlist with clear replay peaks, so this is a favourable selection.`;
  }
  const hits = gr.filter((r) => top3Hit(r)).length;
  return `Global Records pop alone: ${Math.round((hits / gr.length) * 100)}% on ${gr.length} songs, but they were picked from a shortlist with clear replay peaks, a favourable selection.`;
}

type Bar = { k: "us" | ""; label: string; sub: string; v: number | null | undefined };

/** One chart row: a link to the song when it has a detail screen, a plain row otherwise. */
function DistRow({ href, className, children }: { href: string | null; className: string; children: React.ReactNode }) {
  return href ? (
    <Link className={className} href={href}>
      {children}
    </Link>
  ) : (
    <div className={className}>{children}</div>
  );
}

function ResultsView({ bt, base, openable }: { bt: Backtest; base: Baselines | null; openable: Set<string> | null }) {
  const n = bt.n || bt.songs.length;
  // The 0:40 rule is only comparable when it was scored on the same songs.
  const firstChorus = base && base.n === bt.n ? base.firstChorus : null;
  const heur = base?.heuristic ?? bt.baselineHeuristic;
  const rnd = base?.random ?? bt.baselineRandom;
  const top1 = bt.top1 || 0;
  const times = heur ? top1 / heur : 0;
  const miss = worstMiss(bt.songs, openable);
  const subset = labelSubset(bt.songs);

  const rows: Bar[] = [
    { k: "us", label: "Hook Engine, first pick", sub: "what we show you", v: bt.top1 },
    { k: "", label: "Any of our top 3", sub: "if you’d post all three", v: bt.top3 },
    { k: "", label: "Always ~0:40", sub: "a typical first chorus", v: firstChorus },
    { k: "", label: "The loudest 15 s", sub: "the obvious heuristic", v: heur },
    { k: "", label: "A random 15 s", sub: "chance", v: rnd },
  ];
  void rows;
  const bars = [{ k: "us", label: "One of our 3 picks", sub: "is the moment fans replay", v: bt.top3 }].filter((r): r is Bar & { v: number } => r.v !== null && r.v !== undefined);

  // Chart: rows with a fans' start and a distance get a lane; the rest are listed after with "—".
  const charted = bt.songs
    .filter((s): s is BacktestRow & { trueStart: number; distanceSec: number } => s.trueStart !== null && s.distanceSec !== null)
    .sort((a, b) => a.distanceSec - b.distanceSec);
  const uncharted = bt.songs.filter((s) => s.trueStart === null || s.distanceSec === null);
  const maxStart = Math.max(0, ...bt.songs.map((s) => Math.max(s.predStart, s.trueStart ?? 0)));
  const scale = Math.max(150, Math.ceil(maxStart / 30) * 30);
  const ticks: number[] = [];
  for (let t = 0; t <= scale; t += 30) ticks.push(t);
  const pos = (t: number) => `${(t / scale) * 100}%`;

  const hitDists = charted.filter((s) => s.hit).map((s) => s.distanceSec);
  const missDists = charted.filter((s) => !s.hit).map((s) => s.distanceSec);
  const maxHit = hitDists.length ? Math.max(...hitDists) : null;
  const minMiss = missDists.length ? Math.min(...missDists) : null;

  const scope = base?.scope ? base.scope.charAt(0).toLowerCase() + base.scope.slice(1) : "";
  // Songs unknown (list still loading or failed): link anyway, as before.
  const hrefFor = (id: string) => (openable === null || openable.has(id) ? `/song/${encodeURIComponent(id)}` : null);
  const rowClass = (s: BacktestRow) => `dist-row ${top3Hit(s) ? "hit" : "miss"}${miss && s.id === miss.id ? " worst" : ""}`;
  // The chart draws proposal #1; a row that hit through #2/#3 says so next to the title.
  const rankTag = (s: BacktestRow) => {
    const r = hitRankOf(s);
    return r && r > 1 ? <small className="dist-rank"> · hit #{r}</small> : null;
  };

  return (
    <article className="wrap results">
      <div className="res-top">
        <h1>
          <span className="line">
            <span style={{ "--i": 0 } as React.CSSProperties}>
              {Math.round((bt.top3 || 0) * n)} of {n},
            </span>
          </span>
          <span className="line">
            <span style={{ "--i": 1 } as React.CSSProperties}>in 3 tries.</span>
          </span>
        </h1>
        <p className="lede">
          Give us a song and we hand you 3 moments to post. In {fmtPct(bt.top3)} of songs, one of the 3 is exactly where real
          listeners keep hitting replay (YouTube’s “Most replayed”). We hid that curve from the engine: it only heard the audio.
        </p>
        <p className="lede rule-line">
          {HIT_RULE_LABEL} · doar propunerea #1: {bt.songs.filter((x) => x.hit).length} din {n} ({fmtPct(bt.top1)})
        </p>
      </div>

      <div className="bars" role="list">
        {bars.map((r, i) => (
          <div key={r.label} className={`bar-row ${r.k}`.trim()} role="listitem" style={{ "--i": i } as React.CSSProperties}>
            <span className="lab">
              {r.label}
              <small>{r.sub}</small>
            </span>
            <span className="bar-track">
              <span className="bar-fill" style={{ "--v": r.v, "--i": i, display: "block" } as React.CSSProperties} />
            </span>
            <span className="v">{fmtPct(r.v)}</span>
          </div>
        ))}
      </div>

      <section className="honest">
        <h2>What this does and doesn’t prove</h2>
        <div>
          <p>
            <b>Three tries, one song.</b> Post all 3 and one lands in {fmtPct(bt.top3)} of songs. Our single best guess alone lands in{" "}
            {fmtPct(top1)}.
          </p>
          <p>
            <b>Know the test set.</b> {n} songs{scope ? `: ${scope}` : ""}. Messier catalogues will be harder.
            {subset && <> {subset}</>}
          </p>
          {base?.hitRule && (
            <p>
              <b>What counts as finding it.</b> A pick starts within about 13&nbsp;s of the fans’ favourite moment (7.5&nbsp;s plus 2% of the
              song, plus 1.5&nbsp;s, so 13&nbsp;s on a 3:20 song).
            </p>
          )}
          {base?.confirmed && base.n === bt.n && (
            <p>
              <b>Where the fans’ moment is certain.</b> All {n} songs: {fmtPct(top1)} first try, {fmtPct(bt.top3)} in the top three. Where two
              YouTube uploads of the same song agree on the fans’ moment ({base.confirmed.confirmed.n} songs): {fmtPct(base.confirmed.confirmed.top1)} first
              try, {fmtPct(base.confirmed.confirmed.top3)} in the top three
              {base.confirmed.confirmed.firstChorus != null ? `; the “first chorus at 0:40” rule gets ${fmtPct(base.confirmed.confirmed.firstChorus)} there` : ""}.
              Two uploads agree with each other on only {fmtPct(base.confirmed.uploadsAgree)} of songs, so that is roughly the ceiling for any model on all
              songs.
            </p>
          )}
          {base?.extraHeldOut && base.n === bt.n && (
            <p>
              <b>Songs it never saw.</b> Plus {base.extraHeldOut.n} extra songs the model never saw: {Math.round(base.extraHeldOut.top1 * base.extraHeldOut.n)} of{" "}
              {base.extraHeldOut.n} first try, {Math.round(base.extraHeldOut.top3 * base.extraHeldOut.n)} of {base.extraHeldOut.n} in the top three; all{" "}
              {base.extraHeldOut.combined.n} together: {fmtPct(base.extraHeldOut.combined.top1)} / {fmtPct(base.extraHeldOut.combined.top3)}.
            </p>
          )}
          <p>
            <b>The engine never peeks.</b> Fan data is the answer key only. Every prediction comes from the audio file.
          </p>
          {miss && hrefFor(miss.id) && (
            <p>
              <Link className="link" href={hrefFor(miss.id)!}>
                Show a miss → {miss.title}
              </Link>
            </p>
          )}
        </div>
      </section>

      <section className="dist" aria-labelledby="d-title">
        <div className="dist-head">
          <h2 id="d-title">Where we aimed vs. where fans replayed</h2>
          <div className="legend">
            <span>
              <i className="lg-dot lg-p" />
              Our pick starts
            </span>
            <span>
              <i className="lg-dot lg-f" />
              Fans’ peak starts
            </span>
          </div>
        </div>
        {charted.map((s) => {
          const a = Math.min(s.predStart, s.trueStart);
          const b = Math.max(s.predStart, s.trueStart);
          return (
            <DistRow key={s.id} href={hrefFor(s.id)} className={rowClass(s)}>
              <span className="n">
                {s.title}
                {rankTag(s)}
              </span>
              <span className="lane">
                <i className="span" style={{ left: pos(a), width: pos(b - a) }} />
                <i className="dot f" style={{ left: pos(s.trueStart) }} />
                <i className="dot p" style={{ left: pos(s.predStart) }} />
              </span>
              <span className="d">{s.distanceSec.toFixed(1)} s</span>
            </DistRow>
          );
        })}
        {uncharted.map((s) => (
          <DistRow key={s.id} href={hrefFor(s.id)} className={rowClass(s)}>
            <span className="n">{s.title}</span>
            <span className="lane" />
            <span className="d">—</span>
          </DistRow>
        ))}
        <div className="dist-axis">
          <div className="axis" aria-hidden="true">
            {ticks.map((t) => (
              <span key={t} style={{ left: pos(t) }}>
                {fmtTime(t)}
              </span>
            ))}
          </div>
        </div>
        {maxHit !== null && minMiss !== null && (
          <p className="threshold">
            The dots show proposal #1. Every #1 hit started within {maxHit.toFixed(1)}&nbsp;s of the fans’ peak; every #1 miss was{" "}
            {minMiss.toFixed(1)}&nbsp;s or more away. Rows marked “hit #2/#3” were caught by another proposal. Sorted closest first.
          </p>
        )}
      </section>
    </article>
  );
}
