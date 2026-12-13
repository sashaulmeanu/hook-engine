"use client";

import { useEffect, useRef } from "react";
import { drawProof, type DrawSong } from "@/lib/press/draw";
import { fmtTime } from "@/lib/format";
import type { TimeWindow } from "@/lib/types";
import { toast } from "./Toast";

/**
 * The proof sheet: loudness, our three picks (solid = the one that hit, else #1; the others dashed), the fans' replay peak (blue hatch)
 * and YouTube's "Most replayed" curve. Click a marked window to hear it; the playhead follows playback.
 */
export function ProofSheet({
  song,
  title,
  playhead,
  onPlay,
}: {
  song: DrawSong;
  title: string;
  playhead: number | null;
  /** key: "c1" | "c2" | "c3" | "replay" (same keys the screen's buttons use). */
  onPlay: (w: TimeWindow, key: string) => void;
}) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const draw = () => drawProof(c, song);
    draw();
    void document.fonts?.ready.then(draw);
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [song]);

  const cands = [...song.candidates].sort((a, b) => a.rank - b.rank).slice(0, 3);
  const fp = song.replayPeak;
  const ticks: number[] = [];
  for (let t = 0; t <= song.duration; t += 30) ticks.push(t);

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * song.duration;
    const hit = cands.find((c) => t >= c.start && t <= c.end);
    if (hit) onPlay(hit, `c${hit.rank}`);
    else if (fp && t >= fp.start && t <= fp.end) onPlay(fp, "replay");
    else toast("Click inside a marked window to hear it.");
  };

  return (
    <figure className="proof">
      <div className="proof-head">
        <h2>The proof sheet</h2>
        <div className="legend">
          <span>
            <i className="lg-pick" />
            Our pick
          </span>
          <span>
            <i className="lg-alt" />
            Runners-up
          </span>
          {fp && (
            <span>
              <i className="lg-fans" />
              Fans’ replay peak
            </span>
          )}
          {song.heatmap && (
            <span>
              <i className="lg-heat" />
              “Most replayed”
            </span>
          )}
        </div>
      </div>
      <div className="proof-canvas-wrap" title="Click a marked window to hear it" onClick={onClick}>
        <canvas ref={cv} role="img" aria-label={`Waveform of ${title} with our three picks and the fans' replay curve`} />
        <i className={`playhead${playhead !== null ? " on" : ""}`} style={{ left: `${((playhead ?? 0) / song.duration) * 100}%` }} />
      </div>
      <div className="axis" aria-hidden>
        {ticks.map((t) => (
          <span key={t} style={{ left: `${(t / song.duration) * 100}%` }}>
            {fmtTime(t)}
          </span>
        ))}
      </div>
      <figcaption className="proof-note">
        Top: loudness over time. Bottom: YouTube’s “Most replayed” curve, which the engine never sees. Click any marked window to hear it.
      </figcaption>
    </figure>
  );
}
