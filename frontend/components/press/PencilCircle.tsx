import type { CSSProperties, ReactNode } from "react";

/** A hand-drawn grease-pencil loop drawn around its children (red = ours, blue = the fans'). */
export function PencilCircle({ children, delay = "900ms", blue = false }: { children: ReactNode; delay?: string; blue?: boolean }) {
  return (
    <span className="circled">
      {children}
      <svg className={`loop${blue ? " blue" : ""}`} style={{ "--d": delay } as CSSProperties} viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden>
        <path pathLength={1} d="M14 33C16 11 116 1 184 15c22 8 15 35-30 41C94 64 22 60 8 42 0 28 34 12 82 8" />
      </svg>
    </span>
  );
}
