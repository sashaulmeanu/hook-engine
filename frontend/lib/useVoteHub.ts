"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { VoteStateSchema, type VoteAction, type VoteState } from "./vote";

export type HubMode = "connecting" | "push" | "poll";

const POLL_MS = 2000;
const SSE_RETRY_MS = 10_000;

/**
 * Live vote state. Primary: Server-Sent Events from /api/vote/stream (push).
 * Fallback: poll GET /api/vote every 2 s, while retrying push every 10 s.
 */
export function useVoteHub() {
  const [state, setState] = useState<VoteState | null>(null);
  const [mode, setMode] = useState<HubMode>("connecting");
  const esRef = useRef<EventSource | null>(null);

  const apply = useCallback((raw: unknown) => {
    const p = VoteStateSchema.safeParse(raw);
    if (!p.success) return;
    const next = p.data;
    // SSE frames carry no `mine`; keep ours within the same round, drop it when a new round starts.
    setState((prev) => ({
      ...next,
      mine: next.mine !== undefined ? next.mine : prev && prev.round === next.round ? (prev.mine ?? null) : null,
    }));
  }, []);

  const poll = useCallback(async () => {
    try {
      const r = await fetch("/api/vote", { cache: "no-store" });
      if (r.ok) apply(await r.json());
    } catch {
      /* keep last state */
    }
  }, [apply]);

  useEffect(() => {
    let alive = true;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const stopPolling = () => {
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = null;
    };
    const startPolling = () => {
      if (pollTimer || !alive) return;
      setMode("poll");
      void poll();
      pollTimer = setInterval(() => void poll(), POLL_MS);
    };

    const connect = () => {
      if (!alive) return;
      if (typeof EventSource === "undefined") return startPolling();
      const es = new EventSource("/api/vote/stream");
      esRef.current = es;
      es.onopen = () => {
        stopPolling();
        setMode("push");
      };
      es.onmessage = (e) => {
        try {
          apply(JSON.parse(e.data as string));
        } catch {
          /* ignore malformed frame */
        }
      };
      es.onerror = () => {
        es.close();
        esRef.current = null;
        startPolling();
        retryTimer = setTimeout(connect, SSE_RETRY_MS);
      };
    };

    void poll(); // first paint + this device's own vote (cookie)
    connect();

    return () => {
      alive = false;
      stopPolling();
      if (retryTimer) clearTimeout(retryTimer);
      esRef.current?.close();
    };
  }, [apply, poll]);

  /** Sends an action; the response state is applied immediately (no waiting for the push). */
  const send = useCallback(
    async (action: VoteAction): Promise<{ ok: boolean; voterId?: string }> => {
      try {
        const r = await fetch("/api/vote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(action),
          cache: "no-store",
        });
        const body = (await r.json()) as { voterId?: string };
        apply(body);
        return { ok: r.ok, voterId: body.voterId };
      } catch {
        return { ok: false };
      }
    },
    [apply]
  );

  return { state, mode, send, refresh: poll };
}
