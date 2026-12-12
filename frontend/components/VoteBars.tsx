"use client";

import { CountUp } from "@/components/CountUp";
import type { Option } from "@/lib/vote";

export type VoteRow = {
  option: Option;
  count: number;
  /** 0..1 share of all votes */
  share: number;
  engineRank: 1 | 2 | 3;
  crowdWinner: boolean;
};

/**
 * Crowd bars (replay/cyan = people) next to the engine’s ranking (hook/blue = model).
 * Bars sit at 0 until `revealed`, then grow with a 1 s transition.
 */
export function VoteBars({ rows, revealed }: { rows: VoteRow[]; revealed: boolean }) {
  return (
    <div className="flex flex-col gap-5" data-testid="vote-bars">
      {rows.map((r) => (
        <div key={r.option} className="grid grid-cols-[80px_1fr_200px_190px] items-center gap-6">
          <span className="font-display text-[96px] font-extrabold leading-none">{r.option}</span>

          <div className="track relative h-16 overflow-hidden">
            <div
              className={`h-full rounded-full transition-[width] duration-1000 ease-out ${r.crowdWinner && revealed ? "bg-replay" : "bg-replay/45"}`}
              style={{ width: revealed ? `${Math.max(r.share * 100, r.count > 0 ? 2 : 0)}%` : "0%" }}
            />
          </div>

          <span className={`text-right font-display text-6xl font-extrabold tabular-nums ${revealed ? "" : "text-white/25"}`}>
            {revealed ? <CountUp to={r.share * 100} duration={1000} format={(n) => `${Math.round(n)}%`} /> : "?"}
            {revealed && <span className="ml-3 align-middle text-lead font-semibold text-muted">({r.count})</span>}
          </span>

          <span
            className={[
              "justify-self-end rounded-xl px-4 py-2 text-lead font-bold transition-opacity duration-500",
              r.engineRank === 1 ? "bg-hook text-black" : "border-[3px] border-dashed border-hook/80 text-hook",
              revealed ? "opacity-100" : "opacity-0",
            ].join(" ")}
          >
            Engine #{r.engineRank}
          </span>
        </div>
      ))}
    </div>
  );
}
