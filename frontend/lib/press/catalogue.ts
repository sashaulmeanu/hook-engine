"use client";

import { useEffect, useState } from "react";
import { getBacktest, getImportedIds, getSongs } from "@/lib/api";
import type { Backtest, BacktestRow, DataSource, Song } from "@/lib/types";

/**
 * The record catalogue, as in press.html: Side A = songs graded by the backtest, Side B = the rest
 * (imported tracks first, then Global Records, then the Creative Commons songs). Every song gets a
 * catalogue number (A01…, B01…). Data comes from the app's api.ts (live → cache), nothing else.
 */
export type CatSong = Song & { no: string };

export type Catalogue = {
  songs: CatSong[];
  sideA: CatSong[];
  sideB: CatSong[];
  byId: Map<string, CatSong>;
  bt: Backtest | null;
  btMap: Map<string, BacktestRow>;
  imported: Set<string>;
  source: DataSource;
  sample: boolean;
  estimate: boolean;
};

export type CatalogueState = { status: "loading" } | { status: "error"; error: string } | { status: "ok"; value: Catalogue };

export type Verdict = { k: "est" | "hit" | "miss" | "none"; t: string; d: string };

export function verdict(s: Song, imported: Set<string>): Verdict {
  if (imported.has(s.id)) return { k: "est", t: "Est.", d: "Local estimate — imported track, no fan data yet" };
  if (s.hit === true) return { k: "hit", t: "Hit", d: "First pick matched the fans’ replay peak" };
  if (s.hit === false) return { k: "miss", t: "Miss", d: "First pick missed the fans’ replay peak" };
  return { k: "none", t: "—", d: "Not in the scored test set" };
}

function build(songs: Song[], bt: Backtest | null, imported: Set<string>): Omit<Catalogue, "source" | "sample" | "estimate"> {
  const btMap = new Map((bt?.songs ?? []).map((s) => [s.id, s]));
  const byArtist = (a: Song, b: Song) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title);
  const sideA = songs.filter((s) => btMap.has(s.id)).sort(byArtist);
  const rest = songs.filter((s) => !btMap.has(s.id));
  const sideB = [
    ...rest.filter((s) => imported.has(s.id)),
    ...rest.filter((s) => !imported.has(s.id) && s.id.startsWith("gr-")).sort(byArtist),
    ...rest.filter((s) => !imported.has(s.id) && !s.id.startsWith("gr-")).sort(byArtist),
  ];
  const a = sideA.map((s, i) => ({ ...s, no: "A" + String(i + 1).padStart(2, "0") }));
  const b = sideB.map((s, i) => ({ ...s, no: "B" + String(i + 1).padStart(2, "0") }));
  const all = [...a, ...b];
  return { songs: all, sideA: a, sideB: b, byId: new Map(all.map((s) => [s.id, s])), bt, btMap, imported };
}

let cached: Promise<Catalogue> | null = null;

function loadCatalogue(): Promise<Catalogue> {
  cached ??= Promise.all([
    getSongs(),
    getBacktest().catch(() => null), // the catalogue still works without the backtest (everything on Side B)
    getImportedIds(),
  ])
    .then(([songs, bt, imported]) => ({
      ...build(songs.data, bt?.data ?? null, imported),
      source: songs.source,
      sample: songs.sample,
      estimate: !!songs.estimate,
    }))
    .catch((e: unknown) => {
      cached = null; // failures are not kept: Retry really retries
      throw e;
    });
  return cached;
}

export function useCatalogue(): CatalogueState & { retry: () => void } {
  const [state, setState] = useState<CatalogueState>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    loadCatalogue()
      .then((value) => alive && setState({ status: "ok", value }))
      .catch((e: unknown) => alive && setState({ status: "error", error: e instanceof Error ? e.message : String(e) }));
    return () => {
      alive = false;
    };
  }, [nonce]);
  return { ...state, retry: () => setNonce((n) => n + 1) };
}
