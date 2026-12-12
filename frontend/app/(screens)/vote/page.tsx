"use client";

import { useEffect, useState } from "react";
import { burstConfetti } from "@/components/Confetti";
import { getSongs } from "@/lib/api";
import { OPTIONS, type Option } from "@/lib/vote";
import { useVoteHub } from "@/lib/useVoteHub";

const LS_KEY = "hook-voter-id";

/** Stable per-device id. crypto.randomUUID needs a secure context, which http://<LAN IP> is not. */
function voterId(): string {
  let id: string | null = null;
  try {
    id = localStorage.getItem(LS_KEY);
  } catch {
    /* private mode */
  }
  if (!id || id.length < 8) {
    id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    try {
      localStorage.setItem(LS_KEY, id);
    } catch {
      /* cookie still identifies the device */
    }
  }
  return id;
}

export default function VotePhone() {
  const { state, mode, send } = useVoteHub();
  const [title, setTitle] = useState<string | null>(null);
  const [sample, setSample] = useState(false);
  const [pending, setPending] = useState<Option | null>(null);
  const [failed, setFailed] = useState(false);

  // Song title for context (optional: the phone works without it).
  useEffect(() => {
    if (!state?.songId) return;
    let alive = true;
    getSongs()
      .then((r) => {
        if (!alive) return;
        setTitle(r.data.find((s) => s.id === state.songId)?.title ?? null);
        setSample(r.sample);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [state?.songId]);

  if (!state) {
    return (
      <main className="flex min-h-[100dvh] items-center justify-center p-6">
        <span className="animate-pulse font-display text-4xl font-bold text-muted">Connecting…</span>
      </main>
    );
  }

  const mine = pending ?? state.mine ?? null;
  const closed = state.revealed;

  const vote = async (o: Option, el?: HTMLElement) => {
    if (closed) return;
    try {
      navigator.vibrate?.(25);
    } catch {
      /* ignore */
    }
    setPending(o);
    setFailed(false);
    const r = await send({ action: "vote", option: o, voterId: voterId() });
    setPending(null);
    if (!r.ok) setFailed(true);
    else if (el) {
      const b = el.getBoundingClientRect();
      burstConfetti({ x: (b.left + b.width / 2) / window.innerWidth, y: (b.top + b.height / 2) / window.innerHeight, count: 70, spread: 1.6 });
    }
    if (r.voterId) {
      try {
        localStorage.setItem(LS_KEY, r.voterId); // adopt the cookie's id
      } catch {
        /* ignore */
      }
    }
  };

  return (
    <main className="flex min-h-[100dvh] flex-col gap-4 p-5">
      <header className="text-center">
        <p className="text-body text-muted">Which 15 s becomes the TikTok sound?</p>
        {title && <p className="glow-white font-display text-3xl font-extrabold">{title}</p>}
        {sample && (
          <span className="mt-1 inline-block flag sample">
            SAMPLE DATA
          </span>
        )}
      </header>

      <div className="flex flex-1 flex-col gap-4">
        {OPTIONS.slice(0, state.options ?? 3).map((o) => {
          const selected = mine === o;
          return (
            <button
              key={o}
              onClick={(e) => void vote(o, e.currentTarget)}
              disabled={closed}
              className={[
                "flex flex-1 items-center justify-center rounded-3xl border-4 font-display text-[110px] font-extrabold leading-none transition-colors",
                selected
                  ? "pop border-hook bg-hook text-black"
                  : "border-line bg-panel/80 text-white active:scale-[0.97] active:bg-white/10",
                closed && !selected ? "opacity-40" : "",
              ].join(" ")}
              aria-pressed={selected}
            >
              <span className="flex flex-col items-center">
                <span>{o}</span>
                {selected && <span className="mt-1 text-body font-bold">✓ your vote</span>}
              </span>
            </button>
          );
        })}
      </div>

      <footer className="min-h-[3.5rem] text-center text-body">
        {closed ? (
          <span className="font-bold">Votes are in. Look at the big screen!</span>
        ) : failed ? (
          <span className="text-hook">Vote didn’t go through. Tap again.</span>
        ) : mine ? (
          <span className="text-muted">You can change your vote until the reveal.</span>
        ) : (
          <span className="text-muted">{(state.options ?? 3) === 2 ? "Tap A or B." : "Tap A, B or C."}</span>
        )}
        <span className="block text-sm text-muted">{mode === "poll" ? "slow connection mode" : ""}</span>
      </footer>
    </main>
  );
}
