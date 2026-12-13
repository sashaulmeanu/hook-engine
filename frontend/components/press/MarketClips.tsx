"use client";

import { useEffect, useRef, useState } from "react";
import { TEMPLATE_LABEL, type ClipManifest } from "@/lib/clips";
import { MARKETS, smartPlusRows, zipName, type Market } from "@/lib/smartplus";
import { ClipSource, EditNotes, MakeClips, type Proposal } from "@/components/press/MakeClips";

export const MARKET_NAME: Record<Market, string> = { ro: "Română", pl: "Polski", tr: "Türkçe", bg: "Български" };

/** Fired to mute every market clip, so hook audio and a clip's sound never play together. */
export const MUTE_CLIPS = "hookengine:mute-clips";

export type ClipsState = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; manifest: ClipManifest | null };

/**
 * The markets section of the report: RO / PL / TR / BG picker, the three muted, looping clips for the
 * chosen market (tap one for sound: mutes the others and stops the hook audio) and the TikTok Smart+ export.
 * Export only: the zip is downloaded from /api/export, nothing is sent to TikTok.
 */
export function MarketClips({
  songId,
  clips,
  market,
  onMarket,
  exportRef,
  onPlayClip,
  onClipsMade,
  proposals,
  defaultRank,
}: {
  songId: string;
  proposals?: Proposal[];
  defaultRank?: number;
  clips: ClipsState;
  market: Market;
  onMarket: (m: Market) => void;
  exportRef: React.RefObject<HTMLAnchorElement>;
  /** Called when a clip's sound is switched on (stops the hook audio). */
  onPlayClip: () => void;
  /** Called after on-demand clips finish rendering, to reload the manifest. */
  onClipsMade?: () => void;
}) {
  return (
    <section className="markets" aria-labelledby="mk-title">
      <div className="markets-head">
        <h2 id="mk-title">Clips per market</h2>
        <div className="mk-tabs" role="radiogroup" aria-label="Market">
          {MARKETS.map((m, i) => (
            <button key={m} type="button" role="radio" aria-checked={market === m} onClick={() => onMarket(m)}>
              {m.toUpperCase()}
              <small lang={m}>{MARKET_NAME[m]}</small>
              <kbd>{i + 1}</kbd>
            </button>
          ))}
        </div>
      </div>
      {clips.status === "ok" && !clips.manifest && onClipsMade ? (
        <MakeClips songId={songId} onDone={onClipsMade} hasClips={false} proposals={proposals} defaultRank={defaultRank} />
      ) : (
        <>
          {clips.status === "ok" && clips.manifest && onClipsMade && (
            <MakeClips key={clips.manifest.generatedAt} songId={songId} onDone={onClipsMade} hasClips proposals={proposals} defaultRank={defaultRank} />
          )}
          {clips.status === "ok" && clips.manifest && <ClipSource manifest={clips.manifest} />}
          <ClipsAndExport songId={songId} clips={clips} market={market} exportRef={exportRef} onPlayClip={onPlayClip} />
          {clips.status === "ok" && clips.manifest && <EditNotes manifest={clips.manifest} />}
        </>
      )}
    </section>
  );
}

function ClipsAndExport({
  songId,
  clips,
  market,
  exportRef,
  onPlayClip,
}: {
  songId: string;
  clips: ClipsState;
  market: Market;
  exportRef: React.RefObject<HTMLAnchorElement>;
  onPlayClip: () => void;
}) {
  const videos = useRef(new Map<string, HTMLVideoElement>());
  const [loud, setLoud] = useState<string | null>(null);
  const [exported, setExported] = useState<Market | null>(null);

  useEffect(() => {
    const mute = () => {
      videos.current.forEach((v) => (v.muted = true));
      setLoud(null);
    };
    window.addEventListener(MUTE_CLIPS, mute);
    return () => window.removeEventListener(MUTE_CLIPS, mute);
  }, []);

  useEffect(() => setLoud(null), [market]);

  if (clips.status !== "ok" || !clips.manifest) {
    const msg =
      clips.status === "loading"
        ? "Loading clips…"
        : clips.status === "error"
          ? clips.error
          : `No clips for this song yet. Run: npm run clips -- ${songId}`;
    return (
      <p className="mk-empty" role={clips.status === "error" ? "alert" : undefined}>
        {msg}
      </p>
    );
  }

  const m = clips.manifest;
  const rows = smartPlusRows(m, market);
  const sample = m.sampleData || m.captionSource === "sample";
  const href = `/api/export?song=${encodeURIComponent(m.songId)}&market=${market}`;
  const ready = rows.length === 3;

  const toggleSound = (file: string) => {
    onPlayClip();
    videos.current.forEach((v, f) => (v.muted = f !== file || loud === file));
    const v = videos.current.get(file);
    if (v && loud !== file) {
      v.currentTime = 0;
      v.play().catch(() => {}); // AbortError when paused right after play: harmless
    }
    setLoud(loud === file ? null : file);
  };

  return (
    <div className="mk-body">
      {rows.length === 0 ? (
        <p className="mk-empty">No clips for {market.toUpperCase()} yet.</p>
      ) : (
        <div className="mk-clips">
          {rows.map((r) => (
            <figure key={r.src} className="mk-clip">
              <button
                type="button"
                aria-pressed={loud === r.src}
                onClick={() => toggleSound(r.src)}
                title={loud === r.src ? "Mute" : "Play with sound"}
                aria-label={`${r.ad_name.split(" | ")[2] ?? "Clip"}: ${loud === r.src ? "mute" : "play with sound"}`}
              >
                <video
                  ref={(el) => {
                    if (el) videos.current.set(r.src, el);
                    else videos.current.delete(r.src);
                  }}
                  src={r.src}
                  poster={r.poster}
                  autoPlay
                  muted
                  loop
                  playsInline
                />
                <span aria-hidden>{loud === r.src ? "Sound on" : "Muted"}</span>
              </button>
              <figcaption>{r.ad_name.split(" | ")[2]}</figcaption>
            </figure>
          ))}
        </div>
      )}

      <div className="mk-export">
        <h3>TikTok Smart+ export · 3 MP4 + CSV</h3>
        <table>
          <tbody>
            {rows.map((r) => (
              <tr key={r.clip_file}>
                <td>{TEMPLATE_LABEL[r.src.includes("/lyrics-") ? "lyrics" : r.src.includes("/pov-") ? "pov" : "beat"]}</td>
                <td lang={r.language} title={r.caption}>
                  “{r.caption}”
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="zip">
          Zip: {m.songId}_{market.toUpperCase()}_{"{lyrics,pov,beat}"}.mp4 + smartplus.csv
        </p>

        <div className="row">
          <a
            ref={exportRef}
            href={href}
            download={zipName(m, market)}
            aria-disabled={!ready}
            className="btn primary"
            onClick={(e) => {
              if (!ready) {
                e.preventDefault(); // clips missing for this market: the zip would 404
                return;
              }
              setExported(market);
              window.setTimeout(() => setExported((x) => (x === market ? null : x)), 2500);
            }}
          >
            {exported === market ? "✓ Saved" : `↓ Export ${market.toUpperCase()} .zip`}
            <kbd>E</kbd>
          </a>
          <p>
            Export only. Nothing is sent to TikTok.
            <br />
            {sample ? <span className="warn">Contains SAMPLE captions</span> : <span>Upload in Ads Manager → Smart+</span>}
          </p>
        </div>
      </div>
    </div>
  );
}
