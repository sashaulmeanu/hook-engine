import type { Option, VoteState } from "./vote";

const OPTION_INDEX: Record<Option, number> = { A: 0, B: 1, C: 2 };

/**
 * In-memory vote hub, living in the Next.js server process on the presenter laptop.
 * Kept on globalThis so every route bundle (and dev hot reloads) share ONE store.
 */

type Store = {
  /** Changes on every server start: rounds restart at 1, so the scoreboard keys on boot + round. */
  boot: string;
  round: number;
  songId: string | null;
  revealed: boolean;
  options: number;
  votes: Map<string, Option>;
  listeners: Set<(s: VoteState) => void>;
};

const g = globalThis as unknown as { __hookVote?: Store };
const store: Store = (g.__hookVote ??= {
  boot: Date.now().toString(36),
  round: 1,
  songId: null,
  revealed: false,
  options: 3,
  votes: new Map(),
  listeners: new Set(),
});

export function snapshot(voterId?: string | null): VoteState {
  const counts = { A: 0, B: 0, C: 0 };
  for (const v of store.votes.values()) counts[v]++;
  return {
    boot: store.boot,
    round: store.round,
    songId: store.songId,
    revealed: store.revealed,
    counts,
    total: store.votes.size,
    options: store.options ?? 3,
    ...(voterId !== undefined ? { mine: (voterId && store.votes.get(voterId)) || null } : {}),
  };
}

function broadcast(): void {
  const s = snapshot();
  for (const fn of store.listeners) {
    try {
      fn(s);
    } catch {
      store.listeners.delete(fn);
    }
  }
}

export function subscribe(fn: (s: VoteState) => void): () => void {
  store.listeners.add(fn);
  return () => store.listeners.delete(fn);
}

/** Returns false when voting is closed (after Reveal). Re-voting overwrites: one vote per device. */
export function castVote(voterId: string, option: Option): boolean {
  if (store.revealed) return false;
  if (OPTION_INDEX[option] >= (store.options ?? 3)) return false;
  store.votes.set(voterId, option);
  broadcast();
  return true;
}

export function reveal(): void {
  store.revealed = true;
  broadcast();
}

export function reset(): void {
  store.round++;
  store.revealed = false;
  store.votes.clear();
  broadcast();
}

/** Switching song starts a new round; setting the same song again is a no-op. */
export function setSong(songId: string, options = 3): void {
  if (store.songId === songId && store.options === options) return;
  store.songId = songId;
  store.options = options;
  store.round++;
  store.revealed = false;
  store.votes.clear();
  broadcast();
}
