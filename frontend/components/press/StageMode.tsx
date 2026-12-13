"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";

/**
 * Projector screens (/demo, /vote/present, /clips, /markets/…) are drawn for 1920×1080 and zoomed to fit the window;
 * the redesigned pages (/, /song, /report, /backtest, /credits) are fluid. FIT_STAGE (app/layout.tsx) handles the
 * first paint; this keeps <html class="stage"> and the zoom right after client-side navigation.
 */
export const isStagePath = (p: string) => p === "/demo" || p === "/vote/present" || p === "/clips" || p.startsWith("/markets/");

declare global {
  interface Window {
    __fitStage?: () => void;
  }
}

export function StageMode() {
  const pathname = usePathname() ?? "/";
  useEffect(() => {
    document.documentElement.classList.toggle("stage", isStagePath(pathname));
    window.__fitStage?.();
  }, [pathname]);
  return null;
}
