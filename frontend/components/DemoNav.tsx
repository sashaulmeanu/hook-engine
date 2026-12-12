"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { NEXT_KEYS, PREV_KEYS, demoSteps, isTyping, pathOf, readDemo } from "@/lib/demo";

/** Mounted in the root layout. Only visible (and only listening) while a demo run is active on one of its 5 screens. */
export function DemoNav() {
  const pathname = usePathname();
  const router = useRouter();
  const [song, setSong] = useState<string | null>(null);

  useEffect(() => {
    const sync = () => setSong(readDemo()?.song ?? null);
    sync();
    window.addEventListener("hookdemo", sync);
    return () => window.removeEventListener("hookdemo", sync);
  }, [pathname]);

  const steps = useMemo(() => (song ? demoSteps(song) : []), [song]);
  const i = steps.findIndex((s) => pathOf(s.href) === pathname);

  // Show the pill for 2.5 s after each step change, then fade so it never covers the screen's own buttons.
  const [shown, setShown] = useState(true);
  useEffect(() => {
    setShown(true);
    const t = setTimeout(() => setShown(false), 2500);
    return () => clearTimeout(t);
  }, [pathname]);

  useEffect(() => {
    for (const s of steps) router.prefetch(s.href);
  }, [steps, router]);

  useEffect(() => {
    if (i < 0) return;
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (NEXT_KEYS.includes(e.key)) {
        e.preventDefault();
        if (i < steps.length - 1) router.push(steps[i + 1]!.href);
      } else if (PREV_KEYS.includes(e.key)) {
        e.preventDefault();
        router.push(i > 0 ? steps[i - 1]!.href : "/demo");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [i, steps, router]);

  if (i < 0) return null;
  const step = steps[i]!;
  return (
    <nav
      aria-label="Demo progress"
      className={`pointer-events-none fixed bottom-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-4 rounded-full bg-black/60 px-6 py-2 text-body text-white/70 ring-1 ring-white/10 backdrop-blur transition-opacity duration-700 min-[800px]:bottom-7 min-[800px]:left-5 min-[800px]:w-[200px] min-[800px]:translate-x-0 min-[800px]:flex-col min-[800px]:items-start min-[800px]:gap-2 min-[800px]:rounded-3xl min-[800px]:px-5 min-[800px]:py-4 min-[800px]:leading-snug ${shown ? "opacity-100" : "opacity-0"}`}
      data-testid="demo-nav"
    >
      <span className="flex gap-2" aria-hidden>
        {steps.map((s, k) => (
          <span
            key={s.n}
            className={`h-2.5 rounded-full transition-all duration-300 ${k === i ? "w-8 bg-hook" : k < i ? "w-2.5 bg-white/70" : "w-2.5 bg-white/25"}`}
          />
        ))}
      </span>
      <span className="font-bold tabular-nums text-white">
        {step.n}/{steps.length}
      </span>
      <span>{step.title}</span>
      <span className="text-white/40">{i < steps.length - 1 ? "→ next" : "end"}</span>
    </nav>
  );
}
