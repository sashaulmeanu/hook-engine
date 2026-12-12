"use client";

import { useCallback, useEffect, useState } from "react";
import type { Loaded } from "./types";

export type LoadState<T> =
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ok"; value: Loaded<T> };

/** Runs an api.ts loader on mount / when deps change. Never throws. */
export function useLoad<T>(loader: () => Promise<Loaded<T>>, deps: unknown[]): LoadState<T> & { retry: () => void } {
  const [state, setState] = useState<LoadState<T>>({ status: "loading" });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    loader()
      .then((value) => alive && setState({ status: "ok", value }))
      .catch((err: unknown) => alive && setState({ status: "error", error: err instanceof Error ? err.message : String(err) }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, retry };
}
