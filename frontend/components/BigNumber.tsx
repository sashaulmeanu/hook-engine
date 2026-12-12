import type { ReactNode } from "react";

type Tone = "white" | "hook" | "replay";
const toneClass: Record<Tone, string> = { white: "text-white", hook: "text-hook", replay: "text-replay" };

/** A key number readable from 10 m: ≥ 96 px. `size="huge"` for the one number per screen. */
export function BigNumber({
  value,
  label,
  tone = "white",
  size = "big",
}: {
  value: ReactNode;
  label?: ReactNode;
  tone?: Tone;
  size?: "big" | "huge";
}) {
  return (
    <div className="flex flex-col">
      <span
        className={`font-display font-extrabold tabular-nums ${size === "huge" ? "text-huge" : "text-big"} ${toneClass[tone]}`}
      >
        {value}
      </span>
      {label && <span className="mt-2 text-lead text-muted">{label}</span>}
    </div>
  );
}
