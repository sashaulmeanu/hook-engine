import type { Verdict } from "@/lib/press/catalogue";

/** Rotated rubber stamp for a verdict: HIT (red), MISS (grey), EST. (dashed blue), — (not graded). */
export function Stamp({ v, big = false }: { v: Verdict; big?: boolean }) {
  return (
    <span className={`stamp ${v.k}${big ? " big" : ""}`} title={v.d}>
      {v.t}
      <span className="sr"> — {v.d}</span>
    </span>
  );
}
