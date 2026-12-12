"use client";

import { useEffect, useRef } from "react";
import { drawStrip, type DrawSong } from "@/lib/press/draw";

/** Catalogue waveform strip: red = our pick, blue hatch = the fans' peak. Redraws on resize. Decorative (row text carries the data). */
export function WaveStrip({ song }: { song: DrawSong | null }) {
  const cv = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = cv.current;
    if (!c || !song) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => drawStrip(c, song));
    });
    ro.observe(c);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(raf);
    };
  }, [song]);
  return <canvas ref={cv} aria-hidden />;
}
