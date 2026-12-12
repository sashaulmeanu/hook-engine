"use client";

import Link from "next/link";

/** Shared loading / error / empty states so no screen ever renders blank or crashes. */

export function Loading({ what = "Loading" }: { what?: string }) {
  return (
    <p className="wrap loading" role="status">
      {what}…
    </p>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  // A missing cached file means "this song/screen doesn't exist offline": say that in plain words, keep the detail small.
  const notFound = /\(404\)|not found/i.test(message);
  return (
    <section className="wrap state" role="alert">
      <p className="eyebrow">{notFound ? "Not in the cache" : "Error"}</p>
      <h1>{notFound ? "No record in this sleeve." : "Couldn’t load this screen."}</h1>
      <p>{notFound ? "This song isn’t in the offline cache on this laptop." : "The data didn’t arrive. Retry, or go back to the catalogue."}</p>
      <div className="row">
        {onRetry && !notFound && (
          <button type="button" onClick={onRetry} className="btn primary">
            Retry
          </button>
        )}
        <Link href="/" className="btn">
          ← Catalogue
        </Link>
      </div>
      <code>{message}</code>
    </section>
  );
}

/** `hint` = the command that fixes it, shown small for the team, not the jury. */
export function Empty({ message, hint }: { message: string; hint?: string }) {
  return (
    <section className="wrap state">
      <p className="big">{message}</p>
      {hint && <code>{hint}</code>}
    </section>
  );
}
