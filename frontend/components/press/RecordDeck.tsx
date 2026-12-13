"use client";

import { useEffect, useRef } from "react";
import { ARM_REST, armAngleFor, drawRecord, radiusAt, type DrawSong } from "@/lib/press/draw";
import { fmtTime } from "@/lib/format";
import type { TimeWindow } from "@/lib/types";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The record deck: a vinyl drawn from the song's own loudness (spiral rim → run-out), red band = our pick,
 * blue band = the fans' replay peak, and a tonearm that drops onto `active.start` and tracks `playhead`.
 * Playback itself is the app's useWindowPlayer; this only follows it.
 */
export function RecordDeck({
  song,
  title,
  no,
  active,
  playhead,
  sleeve,
}: {
  song: DrawSong;
  title: string;
  no?: string;
  /** The window that is playing (or loading), null when stopped. */
  active: TimeWindow | null;
  /** Song time of the playhead, null when stopped. */
  playhead: number | null;
  /** Home hero: the record is pulled out of a kraft sleeve. */
  sleeve?: { sideA: number; sideB: number };
}) {
  const cv = useRef<HTMLCanvasElement>(null);
  const arm = useRef<HTMLDivElement>(null);
  const dropped = useRef<number>(0);

  // Draw (and redraw on resize) the record.
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => drawRecord(c, song));
    });
    ro.observe(c);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [song]);

  const setArm = (deg: number, ms: number, ease = "var(--ease-out)") => {
    const a = arm.current;
    if (!a) return;
    a.style.transition = reduced() || !ms ? "none" : `transform ${ms}ms ${ease}`;
    a.style.transform = `rotate(${deg}deg)`;
  };

  // Arm: rest → drop onto the window start (640 ms) → follow the playhead → back to rest.
  const key = active ? `${active.start}-${active.end}` : "";
  useEffect(() => {
    if (!active) {
      setArm(ARM_REST, dropped.current ? 900 : 0, "var(--ease-io)");
      dropped.current = 0;
      return;
    }
    dropped.current = performance.now();
    setArm(armAngleFor(radiusAt(active.start, song.duration)), 640);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, song.duration]);

  useEffect(() => {
    if (!active || playhead === null) return;
    if (performance.now() - dropped.current < 660) return; // let the needle land first
    setArm(armAngleFor(radiusAt(playhead, song.duration)), 120, "linear");
  }, [playhead, active, song.duration]);

  return (
    <div className={`deck${sleeve ? " has-sleeve" : ""}${active ? " is-playing" : ""}`}>
      {sleeve && (
        <div className="sleeve" aria-hidden>
          <span className="sl-brand">
            Hook
            <br />
            Engine
          </span>
          <span className="sl-stamp">
            Test pressing
            <br />
            Not for sale
          </span>
          <span className="sl-meta">
            Side A · {sleeve.sideA} songs, graded
            <br />
            Side B · {sleeve.sideB} songs, graded outside the test
            <br />
            Judge: the fans’ replay button
          </span>
        </div>
      )}
      <div className="platter-wrap">
        <div className="platter">
          <canvas
            ref={cv}
            role="img"
            aria-label={`Record for ${title}: grooves drawn from the song’s loudness. Red band marks our pick, blue band the fans’ replay peak.`}
          />
          <div className="label" aria-hidden>
            <span className="l-top">Hook Engine</span>
            <span className="l-no">{no ?? ""}</span>
            <span className="l-title">{title}</span>
            <span className="l-bot">33⅓ · {fmtTime(song.duration)}</span>
            <i className="spindle" />
          </div>
        </div>
        <div className="sheen" aria-hidden />
        <div className="arm" ref={arm} aria-hidden style={{ transform: `rotate(${ARM_REST}deg)` }}>
          <i className="tube" />
          <i className="head" />
        </div>
        <i className="arm-base" aria-hidden />
      </div>
    </div>
  );
}
