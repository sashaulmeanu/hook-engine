"use client";

import Link from "next/link";
import { shownPick } from "@/lib/press/draw";
import { HIT_RULE_LABEL, labelTag, top3Hit } from "@/lib/hit";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { getSong } from "@/lib/api";
import { useWindowPlayer } from "@/lib/useWindowPlayer";
import { fmtRange, fmtTime } from "@/lib/format";
import type { SongDetail } from "@/lib/types";
import { useCatalogue, verdict, type Catalogue, type CatSong } from "@/lib/press/catalogue";
import { RecordDeck } from "@/components/press/RecordDeck";
import { WaveStrip } from "@/components/press/WaveStrip";
import { Stamp } from "@/components/press/Stamp";
import { PencilCircle } from "@/components/press/PencilCircle";
import { toast } from "@/components/press/Toast";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";

const pct = (x: number | undefined) => (typeof x === "number" && Number.isFinite(x) ? Math.round(x * 100) : 0);

export default function Home() {
  const cat = useCatalogue();

  useEffect(() => {
    document.title = "Hook Engine — the 15 seconds that become the sound";
  }, []);

  if (cat.status === "loading")
    return (
      <main id="main">
        <Loading what="Pulling the record from the sleeve" />
      </main>
    );
  if (cat.status === "error")
    return (
      <main id="main">
        <ErrorState message={cat.error} onRetry={cat.retry} />
      </main>
    );

  const db = cat.value;
  return (
    <main id="main">
      <SourceBadge source={db.source} sample={db.sample} estimate={db.estimate} />
      {db.songs.length === 0 ? (
        <Empty message="No records on the shelf" />
      ) : (
        <>
          <Hero db={db} />
          <CatalogueSection db={db} />
        </>
      )}
    </main>
  );
}

/* ---- Hero: title, lede, stat and the featured record ---- */

function Hero({ db }: { db: Catalogue }) {
  const bt = db.bt;
  const n = bt?.n ?? db.sideA.length;
  const hits3 = Math.round((bt?.top3 ?? 0) * n);
  const hits1 = (bt?.songs ?? []).filter((s) => s.hit).length;

  return (
    <section className="wrap hero" aria-labelledby="h-title">
      <h1 id="h-title">
        <span className="line">
          <span style={{ "--i": 0 } as CSSProperties}>Hook</span>
        </span>
        <span className="line">
          <span style={{ "--i": 1 } as CSSProperties}>Engine</span>
        </span>
      </h1>
      <div className="hero-copy">
        <p className="lede">
          Play us a song once. From the audio alone, we circle the <PencilCircle delay="1300ms">15&nbsp;seconds</PencilCircle> most likely to
          become its TikTok sound.
        </p>
        <div className="hero-stat">
          <span className="num">{pct(bt?.top3)}%</span>
          <p>
            first picks hit-rate: we give you 3 moments to post, and one of them is the part fans actually replay in {hits3} of {n} songs.
          </p>
          <p className="hero-rule">
            {HIT_RULE_LABEL} · doar propunerea #1: {hits1} din {n} ({pct(bt?.top1)}%)
          </p>
          <Link className="link" href="/backtest">
            How we graded it →
          </Link>
        </div>
      </div>
      <FeaturedDeck db={db} />
    </section>
  );
}

type Featured = { meta: CatSong; song: SongDetail };

/** Own component so the 30 fps playhead re-renders only the deck, not the 250-row catalogue. */
function FeaturedDeck({ db }: { db: Catalogue }) {
  const [featured, setFeatured] = useState<Featured | "none" | null>(null);

  // Our closest graded hit that has a song file with a waveform, then anything else (first 40 tries).
  useEffect(() => {
    let alive = true;
    (async () => {
      const hitIds = (db.bt?.songs ?? [])
        .filter((s) => s.hit)
        .sort((a, b) => (a.distanceSec ?? Infinity) - (b.distanceSec ?? Infinity))
        .map((s) => s.id);
      const ranked = [...hitIds, ...db.songs.map((s) => s.id)].filter((id) => db.byId.has(id)).slice(0, 40);
      // Batches of 8 in parallel; within a batch the first in ranked order with a waveform wins.
      for (let i = 0; i < ranked.length; i += 8) {
        const batch = ranked.slice(i, i + 8);
        const got = await Promise.allSettled(batch.map((id) => getSong(id)));
        if (!alive) return;
        const k = got.findIndex((g) => g.status === "fulfilled" && g.value.data.peaks.length > 0);
        if (k >= 0) {
          const g = got[k] as PromiseFulfilledResult<Awaited<ReturnType<typeof getSong>>>;
          setFeatured({ meta: db.byId.get(batch[k]!)!, song: g.value.data });
          return;
        }
      }
      if (alive) setFeatured("none");
    })();
    return () => {
      alive = false;
    };
  }, [db]);

  const ready = featured && featured !== "none" ? featured : null;
  const player = useWindowPlayer(ready ? ready.meta.id : "");
  const c1 = ready ? ready.song.candidates.find((c) => c.rank === 1) ?? ready.song.candidates[0] : undefined;
  const playing = player.activeKey === "c1";
  const { play, stop } = player;
  const btnRef = useRef<HTMLButtonElement>(null);

  const toggle = useCallback(() => {
    if (!c1) return;
    if (playing) stop();
    else void play({ start: c1.start, end: c1.end }, "c1");
  }, [c1, playing, play, stop]);

  // Space drops the needle, unless the user is typing or focused on another control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" && e.key !== " ") return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el && (el.isContentEditable || el.closest("input, textarea, select, button, a, [contenteditable]"))) return;
      if (!btnRef.current || btnRef.current.disabled) return;
      e.preventDefault();
      btnRef.current.click();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // One toast per playback error.
  const lastErr = useRef<string | null>(null);
  useEffect(() => {
    if (player.error && player.error !== lastErr.current) toast(`No audio for this window: ${player.error}`);
    lastErr.current = player.error;
  }, [player.error]);

  const row = ready ? db.btMap.get(ready.meta.id) : undefined;

  return (
    <div className="hero-deck">
      {ready && (
        <RecordDeck
          song={ready.song}
          title={ready.meta.title}
          no={ready.meta.no}
          active={playing && c1 ? { start: c1.start, end: c1.end } : null}
          playhead={playing ? player.playhead : null}
          sleeve={{ sideA: db.sideA.length, sideB: db.sideB.length }}
        />
      )}
      <div className="hero-caption">
        <button ref={btnRef} type="button" className="btn primary" aria-pressed={playing} disabled={!ready || !c1} onClick={toggle}>
          Drop the needle <kbd>Space</kbd>
        </button>
        {ready ? (
          <p>
            On the platter: <b>{ready.meta.title}</b>, {ready.meta.artist}.
            {row && row.distanceSec != null && <> Our pick started {row.distanceSec.toFixed(1)}&nbsp;s from the fans’ replay peak.</>}{" "}
            <Link className="link" href={`/song/${encodeURIComponent(ready.meta.id)}`}>
              Full report
            </Link>
          </p>
        ) : (
          <p>{featured === "none" ? "No record with a waveform on the shelf." : "Finding a record…"}</p>
        )}
      </div>
    </div>
  );
}

/* ---- Catalogue: filters, search, Side A / Side B ---- */

type Mode = "all" | "hit" | "miss" | "b";

function CatalogueSection({ db }: { db: Catalogue }) {
  const [mode, setMode] = useState<Mode>("all");
  const [q, setQ] = useState("");

  const filters = useMemo<[Mode, string, number][]>(
    () => [
      ["all", "All", db.songs.length],
      ["hit", "Hits", db.sideA.filter((s) => top3Hit(s) === true).length],
      ["miss", "Misses", db.sideA.filter((s) => top3Hit(s) === false).length], // test set only, like the headline
      ["b", "Side B", db.sideB.length],
    ],
    [db]
  );

  // Songs graded outside the 144-song test set: counted apart, never in Hits/Misses or the headline.
  const extra = useMemo(() => {
    const group = (t: string) => {
      const g = db.songs.filter((s) => labelTag(s.labelQuality) === t && top3Hit(s) !== null);
      return g.length ? `${g.filter((s) => top3Hit(s)).length}/${g.length}` : null;
    };
    const out = group("outside the test");
    const spike = group("abnormal spike ignored");
    const est = db.songs.filter((s) => s.labelQuality?.startsWith("estimate")).length;
    if (!out && !spike && !est) return null;
    return `Graded outside the test (not in the counts above): ${[
      out && `usable ${out} in top 3`,
      spike && `abnormal spike ignored ${spike} in top 3`,
      est && `${est} estimates (no usable fan data)`,
    ]
      .filter(Boolean)
      .join(" · ")}`;
  }, [db]);

  // press.html apply()
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const ok = (s: CatSong) => {
      const side = s.no[0];
      const okMode =
        mode === "all" ||
        (mode === "hit" && top3Hit(s) === true && side === "A") ||
        (mode === "miss" && top3Hit(s) === false && side === "A") ||
        (mode === "b" && side === "B");
      const okQ = !needle || `${s.title} ${s.artist}`.toLowerCase().includes(needle);
      return okMode && okQ;
    };
    return new Set(db.songs.filter(ok).map((s) => s.id));
  }, [db, mode, q]);

  const anyA = db.sideA.some((s) => shown.has(s.id));
  const anyB = db.sideB.some((s) => shown.has(s.id));

  return (
    <section className="wrap catalogue" aria-labelledby="c-title">
      <div className="cat-head">
        <div>
          <p className="eyebrow">{db.songs.length} songs pressed</p>
          <h2 id="c-title">The catalogue</h2>
        </div>
        <div className="cat-tools">
          <div className="filters" role="group" aria-label="Filter songs">
            {filters.map(([k, l, c]) => (
              <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}>
                {l}
                <sup>{c}</sup>
              </button>
            ))}
          </div>
          {extra && <p className="cat-extra">{extra}</p>}
          <label className="sr" htmlFor="q">
            Find a song or artist
          </label>
          <input
            className="search"
            id="q"
            type="search"
            placeholder="Find a song or artist"
            autoComplete="off"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
      {/* Side labels are unmounted rather than [hidden]: .side-label sets display:flex, which would beat the attribute. */}
      {anyA && (
        <div className="side-label" data-side="A">
          <h3>Side A</h3>
          <p>Graded. Fans’ replay data was hidden from the engine, then used to mark its answer.</p>
        </div>
      )}
      <ol className="tracks" data-side="A">
        {db.sideA.map((s) => (
          <Row key={s.id} s={s} imported={db.imported} top3={db.bt?.top3 ?? null} hidden={!shown.has(s.id)} />
        ))}
      </ol>
      {anyB && (
        <div className="side-label" data-side="B">
          <h3>Side B</h3>
          <p>Graded outside the test: abnormal graph spikes ignored, second-upload labels, and estimates where no usable fan data exists. Not counted in the headline.</p>
        </div>
      )}
      <ol className="tracks" data-side="B">
        {db.sideB.map((s) => (
          <Row key={s.id} s={s} imported={db.imported} top3={db.bt?.top3 ?? null} hidden={!shown.has(s.id)} />
        ))}
      </ol>
      {shown.size === 0 && <p className="empty">Nothing pressed under that name.</p>}
    </section>
  );
}

/**
 * One catalogue row. Rows stay mounted when filtered out (just [hidden]) so a strip already loaded is kept.
 * Its song file (waveform + our window) loads only once the row comes within 300px of the viewport.
 */
const Row = memo(function Row({ s, imported, top3, hidden }: { s: CatSong; imported: Set<string>; top3: number | null; hidden: boolean }) {
  const ref = useRef<HTMLLIElement>(null);
  const [near, setNear] = useState(false);
  const [detail, setDetail] = useState<SongDetail | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const li = ref.current;
    if (!li || near) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          setNear(true);
        }
      },
      { rootMargin: "300px 0px" }
    );
    io.observe(li);
    return () => io.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let alive = true;
    getSong(s.id).then(
      (r) => {
        if (alive) setDetail(r.data);
      },
      () => {
        if (alive) setFailed(true);
      }
    );
    return () => {
      alive = false;
    };
  }, [near, s.id]);

  // Same window the strip boxes: the proposal that hit (#2/#3), else #1.
  const c1 = detail ? shownPick(detail) : undefined;
  const when = failed ? "not cached" : detail ? (c1 ? fmtRange(c1.start, c1.end) + (c1.rank > 1 ? ` · #${c1.rank}` : "") : "—") : "·";

  return (
    <li className="cat-track" ref={ref} hidden={hidden}>
      <Link href={`/song/${encodeURIComponent(s.id)}`}>
        <span className="no">{s.no}</span>
        <span className="tt">
          <b>{s.title}</b>
          <i>{s.artist}</i>
        </span>
        <WaveStrip song={detail} />
        <span className="when mono">{when}</span>
        <Stamp v={verdict(s, imported, top3)} />
        <span className="dur mono">{fmtTime(s.duration)}</span>
      </Link>
    </li>
  );
});
