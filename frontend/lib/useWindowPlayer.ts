"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getAudioWindow, type AudioWindow } from "./api";
import type { TimeWindow } from "./types";

export type PlayerState = {
  /** Song time (s) of the playhead, or null when stopped. */
  playhead: number | null;
  /** Which window is playing/loading (caller-defined key, e.g. "c1"). */
  activeKey: string | null;
  loading: boolean;
  error: string | null;
};

/**
 * Plays ONLY [start, end] of a song. The api returns a pre-cut slice that starts at 0,
 * so song time = start + audio.currentTime. Hard stop at end as a safety net.
 */
export function useWindowPlayer(songId: string) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const currentRef = useRef<AudioWindow | null>(null);
  const rafRef = useRef<number>(0);
  const reqRef = useRef(0);
  const [state, setState] = useState<PlayerState>({ playhead: null, activeKey: null, loading: false, error: null });

  const stop = useCallback(() => {
    reqRef.current++;
    cancelAnimationFrame(rafRef.current);
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    currentRef.current?.revoke();
    currentRef.current = null;
    setState({ playhead: null, activeKey: null, loading: false, error: null });
  }, []);

  const play = useCallback(
    async (w: TimeWindow, key: string) => {
      stop();
      const req = reqRef.current;
      setState({ playhead: w.start, activeKey: key, loading: true, error: null });
      try {
        const win = await getAudioWindow(songId, w.start, w.end);
        if (req !== reqRef.current) {
          win.revoke();
          return;
        }
        currentRef.current = win;
        const a = (audioRef.current ??= new Audio());
        a.src = win.url;
        a.currentTime = 0;
        await a.play();
        setState((s) => ({ ...s, loading: false }));

        const len = w.end - w.start;
        let lastPaint = 0;
        const tick = () => {
          if (req !== reqRef.current) return;
          const t = a.currentTime;
          if (a.ended || t >= len) {
            stop();
            return;
          }
          // ~30 fps is smooth for a playhead and halves the re-renders of the screen that uses it.
          const now = performance.now();
          if (now - lastPaint >= 33) {
            lastPaint = now;
            setState((s) => ({ ...s, playhead: w.start + t }));
          }
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch (err) {
        if (req !== reqRef.current) return;
        currentRef.current?.revoke();
        currentRef.current = null;
        audioRef.current?.removeAttribute("src");
        setState({ playhead: null, activeKey: null, loading: false, error: err instanceof Error ? err.message : String(err) });
      }
    },
    [songId, stop]
  );

  useEffect(() => stop, [stop]);

  return { ...state, play, stop };
}
