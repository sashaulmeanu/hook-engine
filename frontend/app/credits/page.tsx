"use client";

import { getSongs } from "@/lib/api";
import { useLoad } from "@/lib/useLoad";
import { CREDITS, creditFor } from "@/lib/credits";
import { ErrorState, Loading } from "@/components/States";

export default function CreditsPage() {
  const songs = useLoad(getSongs, []);
  const unlicensed = songs.status === "ok" ? songs.value.data.filter((s) => !creditFor(s.artist, s.id)) : [];

  return (
    <main>
      <section className="wrap page-top">
        <p className="eyebrow">Liner notes</p>
        <h1>Music credits</h1>
        <p className="lede">
          Global Records songs are used with the label’s permission; the others are licensed under Creative Commons Attribution.
        </p>
        {unlicensed.length > 0 && (
          <p className="warn-line">
            Not Creative Commons, no licence on file: {unlicensed.map((s) => `“${s.title}” ${s.artist}`).join(" · ")}
          </p>
        )}

        {songs.status === "ok" && (
          <div className="credit-list">
            {CREDITS.map((c) => {
              const mine = songs.value.data.filter((s) => creditFor(s.artist, s.id)?.name === c.name);
              const titles = mine.map((s) => (c.artists.length > 1 ? `${s.title} — ${s.artist}` : s.title));
              // Too many songs to list: show each artist with a song count instead.
              const byArtistCount = [...mine.reduce((m, s) => m.set(s.artist, (m.get(s.artist) ?? 0) + 1), new Map<string, number>())].sort(
                (a, b) => b[1] - a[1] || a[0].localeCompare(b[0])
              );
              const long = titles.length > 45;
              return (
                <section key={c.name}>
                  <h2>{c.name}</h2>
                  <p className="src">
                    {c.source} ·{" "}
                    <a href={c.url} target="_blank" rel="noreferrer">
                      {c.licence}
                    </a>
                  </p>
                  <p>
                    {titles.length === 0
                      ? "No songs in this list"
                      : long
                        ? `${titles.length} songs by ${byArtistCount.length} artists: ${byArtistCount.map(([a, n]) => `${a} (${n})`).join(" · ")}`
                        : titles.map((t) => `“${t}”`).join(" · ")}
                  </p>
                </section>
              );
            })}
          </div>
        )}

        <p className="lede">
          Full list:{" "}
          <a href="/ATTRIBUTION.md" className="link">
            ATTRIBUTION.md
          </a>
        </p>
      </section>
      {songs.status === "loading" && <Loading what="Loading credits" />}
      {songs.status === "error" && <ErrorState message={songs.error} onRetry={songs.retry} />}
    </main>
  );
}
