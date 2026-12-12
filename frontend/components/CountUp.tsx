"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Counts from 0 to `to` once, on mount or when `to` changes (ease-out expo).
 * Renders the final value immediately for reduced-motion users.
 */
export function CountUp({
  to,
  duration = 1100,
  delay = 0,
  format = (n: number) => String(Math.round(n)),
}: {
  to: number;
  duration?: number;
  delay?: number;
  format?: (n: number) => string;
}) {
  const [v, setV] = useState(0);
  const raf = useRef(0);

  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setV(to);
      return;
    }
    let start = 0;
    const tick = (now: number) => {
      if (!start) start = now + delay;
      const p = Math.min(1, Math.max(0, (now - start) / duration));
      const eased = p === 1 ? 1 : 1 - 2 ** (-10 * p);
      setV(to * eased);
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [to, duration, delay]);

  return <span className="tabular-nums">{format(v)}</span>;
}
