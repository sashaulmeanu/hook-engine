"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * The label strip (header): brand, "Test pressing · not for sale", main nav, and a slot (#strip-status)
 * where each screen's <SourceBadge> shows LIVE / OFFLINE (cached), SAMPLE DATA and LOCAL ESTIMATE.
 * Publishes its height as --strip-h so full-height projector screens fit under it.
 */
const NAV: { href: string; label: string; match: (p: string) => boolean }[] = [
  { href: "/", label: "Catalogue", match: (p) => p === "/" || p.startsWith("/song/") || p.startsWith("/report/") },
  { href: "/backtest", label: "Results", match: (p) => p === "/backtest" || p === "/impact" },
  { href: "/try", label: "Try a song", match: (p) => p === "/try" },
  { href: "/demo", label: "Demo", match: (p) => p === "/demo" },
  { href: "/vote/present", label: "Vote", match: (p) => p.startsWith("/vote") },
  { href: "/clips", label: "Clips", match: (p) => p === "/clips" || p.startsWith("/markets/") },
];

export function LabelStrip() {
  const pathname = usePathname() ?? "/";
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => document.documentElement.style.setProperty("--strip-h", `${el.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The phone vote page stays full-screen, as before (the old side rail was hidden there too).
  const hidden = pathname === "/vote";
  useEffect(() => {
    if (hidden) document.documentElement.style.setProperty("--strip-h", "0px");
  }, [hidden]);

  return (
    <header className="strip" ref={ref} hidden={hidden}>
      <div className="wrap">
        <Link className="brand" href="/">
          <i aria-hidden />
          Hook Engine
        </Link>
        <span className="strip-note">Test pressing · not for sale</span>
        <nav aria-label="Main">
          {NAV.map((n) => (
            <Link key={n.href} href={n.href} aria-current={n.match(pathname) ? "page" : undefined}>
              {n.label}
            </Link>
          ))}
        </nav>
        <span className="status-slot" id="strip-status" />
      </div>
    </header>
  );
}
