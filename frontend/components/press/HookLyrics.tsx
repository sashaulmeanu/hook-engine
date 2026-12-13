"use client";

import { getLyrics } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { fmtRange } from "@/lib/format";
import type { TimeWindow } from "@/lib/types";

/** Wraps every whole-word occurrence of the song title in <mark>: hooks very often sing their own title. */
function withTitle(text: string, title: string) {
  const words = title.replace(/\(.*?\)|feat\..*$/gi, "").trim();
  if (words.length < 2) return text;
  const esc = words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = text.split(new RegExp(`(\\b${esc}\\b)`, "gi"));
  return parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : p));
}

/** The words sung inside a window (automatic transcript, demo songs only). Renders nothing without a transcript. */
export function HookLyrics({ songId, win, label, title }: { songId: string; win: TimeWindow; label: string; title: string }) {
  const ly = useLoad(() => getLyrics(songId), [songId]);
  if (ly.status !== "ok") return null;
  const lines = ly.value.data.lines.filter((l) => l.end > win.start + 0.3 && l.start < win.end - 0.3);
  if (lines.length === 0) return null;
  return (
    <figure className="lyrics" aria-label={`Words sung in ${label}`}>
      <figcaption className="eyebrow">
        Sung in {label} · {fmtRange(win.start, win.end)}
      </figcaption>
      <blockquote>
        {lines.map((l) => (
          <span key={`${l.start}-${l.text}`}>{withTitle(l.text, title)}</span>
        ))}
      </blockquote>
      <p className="proof-note">Automatic transcript, may mishear a word.</p>
    </figure>
  );
}
