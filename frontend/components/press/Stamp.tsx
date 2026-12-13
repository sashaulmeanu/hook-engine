import type { Verdict } from "@/lib/press/catalogue";

/** Rotated rubber stamp for a verdict: HIT (red), MISS (grey), EST. (dashed blue), — (not graded).
 *  The label tag ("vârf anormal ignorat"…) sits under the stamp as plain text, so it can wrap and never spills out. */
export function Stamp({ v, big = false }: { v: Verdict; big?: boolean }) {
  return (
    <span className={`stamp-wrap${big ? " big" : ""}`} title={v.d}>
      <span className={`stamp ${v.k}${big ? " big" : ""}`}>
        {v.t}
        {v.rank && <small className="stamp-rank">#{v.rank}</small>}
      </span>
      {v.tag && <small className="stamp-tag">{v.tag}</small>}
      <span className="sr"> — {v.d}</span>
    </span>
  );
}
