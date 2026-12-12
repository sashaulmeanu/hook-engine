"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { DataSource } from "@/lib/types";

/**
 * Where this screen's data came from, shown in the label strip (#strip-status):
 * LIVE or OFFLINE (cached), plus SAMPLE DATA whenever the data is synthetic (never hide this)
 * and LOCAL ESTIMATE when hooks come from scripts/ingest.ts rather than the model.
 */
export function SourceBadge({ source, sample, estimate = false }: { source: DataSource; sample: boolean; estimate?: boolean }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("strip-status")), []);

  const badge = (
    <>
      <span className={`status${source === "live" ? " live" : ""}`} data-testid="source-badge">
        {source === "live" ? "LIVE" : "OFFLINE (cached)"}
      </span>
      {sample && (
        <span className="flag sample" data-testid="sample-badge">
          SAMPLE DATA
        </span>
      )}
      {estimate && (
        <span
          className="flag est"
          title="Hooks for imported songs come from a local heuristic (scripts/ingest.ts), not the prediction model"
          data-testid="estimate-badge"
        >
          LOCAL ESTIMATE
        </span>
      )}
    </>
  );

  // No strip (phone vote page): pin it to the corner instead, so it is never hidden.
  if (!slot) return <div className="fixed right-4 top-4 z-50 flex gap-2">{badge}</div>;
  return createPortal(badge, slot);
}
