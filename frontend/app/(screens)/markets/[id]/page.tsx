"use client";

// Where fans post a song, per market (RO / PL / TR / BG), and what to post there.
// Source: GET /songs/{id}/markets, YouTube search metadata only (titles, channels, views);
// no fan footage is shown or stored, links open YouTube.
import Link from "next/link";
import { useParams } from "next/navigation";
import { getMarkets, getSong } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import type { Markets } from "@/lib/types";
import { getClipManifest, TEMPLATE_LABEL, type ClipManifest } from "@/lib/clips";
import { useEffect, useState } from "react";
import { SourceBadge } from "@/components/SourceBadge";
import { Empty, ErrorState, Loading } from "@/components/States";

type Market = Markets["markets"][number];
type FanVideo = Market["topVideos"][number];

const fmtViews = (n: number | null) =>
  n === null ? "–" : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n);
const topFormat = (f: { format: string; views: number }[]) => f.slice().sort((a, b) => b.views - a.views)[0]?.format ?? null;

export default function MarketsPage() {
  const { id } = useParams<{ id: string }>();
  const mk = useLoad(() => getMarkets(id), [id]);
  const song = useLoad(() => getSong(id), [id]);
  const title = song.status === "ok" ? `${song.value.data.title} — ${song.value.data.artist}` : id;

  return (
    <main className="mx-auto flex max-w-[1800px] flex-col px-14 pb-12 pt-6">
      <p className="flex gap-6 text-body">
        <Link href={`/clips?song=${encodeURIComponent(id)}`} className="text-muted hover:text-white">
          ← Clips
        </Link>
        <Link href={`/report/${encodeURIComponent(id)}`} className="font-semibold text-hook hover:text-white">
          Hook report →
        </Link>
      </p>
      <h1 className="mt-1 font-display text-[56px] font-extrabold leading-tight">
        Where fans post <span className="text-muted">·</span> <span className="brand-gradient">{title}</span>
      </h1>
      <p className="text-body text-muted">
        YouTube search metadata only (not TikTok): fan videos, their views and format. Links open YouTube; nothing is downloaded.
      </p>

      {mk.status === "loading" && <Loading what="Loading market analysis" />}
      {mk.status === "error" && (
        <Empty message="No market analysis for this song" hint="Available for the Global Records songs with captions." />
      )}
      {mk.status === "ok" && (
        <>
          <SourceBadge source={mk.value.source} sample={mk.value.sample} />
          <MarketsView m={mk.value.data} songId={id} />
        </>
      )}
      {song.status === "error" && mk.status !== "ok" && <ErrorState message={song.error} onRetry={song.retry} />}
    </main>
  );
}

function MarketsView({ m, songId }: { m: Markets; songId: string }) {
  // Our rendered clips for this song (public/clips/<id>/manifest.json): one per template × language.
  const [clips, setClips] = useState<ClipManifest | null>(null);
  useEffect(() => {
    getClipManifest(songId).then(setClips).catch(() => setClips(null));
  }, [songId]);
  // Hide markets with no fan videos AND no recommendation; keep the backend's order (by fan views).
  const rows = m.markets.filter((x) => x.fanVideos > 0 || x.recommendation);
  const g = m.global;
  return (
    <div className="mt-5 flex min-h-0 flex-1 flex-col gap-4">
      <div className="glass flex items-center gap-10 rounded-2xl px-6 py-3 text-body">
        <span className="font-bold">All fan videos found</span>
        <span>
          <b className="text-lead">{g.fanVideos}</b> videos
        </span>
        <span>
          <b className="text-lead">{fmtViews(g.fanViews)}</b> views
        </span>
        <span>
          top format <b>{topFormat(g.formats) ?? "–"}</b>
        </span>
        {m.unattributed != null && (
          <span className="text-muted">
            {m.unattributed} with no country clue, so they count only here
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <Empty message="No fan videos found on YouTube for this song in RO, PL, TR or BG" />
      ) : (
        <div className="flex flex-col gap-3">
          {rows.map((x) => (
            <MarketRow
              key={x.code}
              x={x}
              clip={x.recommendation ? (clips?.clips.find((c) => c.template === x.recommendation!.template && c.lang === x.code.toLowerCase()) ?? null) : null}
            />
          ))}
        </div>
      )}
      {m.note && <p className="text-body text-muted">{m.note}</p>}
    </div>
  );
}

function MarketRow({ x, clip }: { x: Market; clip: ClipManifest["clips"][number] | null }) {
  const r = x.recommendation;
  const fmt = topFormat(x.formats);
  return (
    <section className="glass grid grid-cols-[200px_170px_minmax(0,1fr)_minmax(0,1.1fr)_190px] items-start gap-6 rounded-2xl px-6 py-4">
      <div>
        <p className="font-display text-5xl font-extrabold">{x.code}</p>
        <p className="text-body font-semibold">{x.name}</p>
        <p className="text-body text-muted">{x.language}</p>
        {x.scriptLabel && <p className="mt-1 text-body font-semibold text-replay">{x.scriptLabel}</p>}
      </div>
      <div className="text-body">
        <p>
          <b className="font-display text-4xl">{x.fanVideos}</b> fan videos
        </p>
        <p>
          <b className="text-lead">{fmtViews(x.fanViews)}</b> views
        </p>
        <p className="text-muted">top format: {fmt ?? "none"}</p>
      </div>
      <div className="min-w-0">
        <p className="text-body font-bold text-muted">Top fan videos</p>
        {x.topVideos.length === 0 ? (
          <p className="text-body text-muted">None found for this market</p>
        ) : (
          x.topVideos.slice(0, 2).map((v: FanVideo) => (
            <a key={v.url} href={v.url} target="_blank" rel="noreferrer" title={`${v.title} — ${v.channel}`} className="block truncate text-body hover:text-hook">
              <b>{v.title}</b> <span className="text-muted">· {v.channel} · {fmtViews(v.views)} ↗</span>
            </a>
          ))
        )}
      </div>
      <div className="min-w-0">
        {r ? (
          <>
            <p className="text-body">
              <span className="rounded-full bg-hook px-3 py-0.5 font-bold text-black">Post: {TEMPLATE_LABEL[r.template]}</span>
              <span className="ml-3 text-muted">caption in {r.captionLanguage}</span>
            </p>
            <p className="mt-1 line-clamp-2 text-body">{r.why}</p>
            <p className="mt-1 truncate text-body font-semibold text-hook">{r.hashtags.join(" ")}</p>
          </>
        ) : (
          <p className="text-body text-muted">No recommendation for this market</p>
        )}
      </div>
      {/* Our edited clip for this market: its language, in the template the fan data recommends. */}
      <figure className="flex flex-col items-center">
        {clip ? (
          <>
            <video src={clip.file} poster={clip.poster} controls playsInline preload="none" className="aspect-[9/16] h-[320px] rounded-xl bg-black object-cover ring-1 ring-line" />
            <figcaption className="mt-1 text-center text-body font-bold">Our clip · {x.code}</figcaption>
          </>
        ) : (
          <p className="text-body text-muted">No clip rendered yet</p>
        )}
      </figure>
    </section>
  );
}
