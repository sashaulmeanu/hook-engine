"use client";

import { getExplain } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { fmtRange } from "@/lib/format";

/**
 * "What the engine heard here": reasons read off the audio features of the selected window,
 * compared with the rest of the same song (backend engine/explain.py). Renders nothing when unavailable.
 */
export function WhyHook({ songId, rank }: { songId: string; rank: number }) {
  const ex = useLoad(() => getExplain(songId), [songId]);
  if (ex.status !== "ok") return null;
  const w = ex.value.data.windows.find((x) => x.rank === rank) ?? ex.value.data.windows[0];
  if (!w) return null;
  return (
    <section className="why" aria-labelledby="why-title">
      <p className="eyebrow" id="why-title">
        Why #{w.rank} · {fmtRange(w.start, w.end)} · what the engine heard
      </p>
      <p className="why-summary">{w.summary}.</p>
      <ul>
        {w.reasons.map((r) => (
          <li key={r.key}>{r.text}</li>
        ))}
      </ul>
    </section>
  );
}
