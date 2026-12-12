"use client";

import { useEffect } from "react";

/** Last line of defence: a render crash on any screen shows this instead of a blank page or the Next overlay. */
export default function ScreenError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("[screen crashed]", error);
  }, [error]);
  return (
    <main>
      <section className="wrap state" role="alert">
        <p className="eyebrow">Error</p>
        <h1>Something broke on this screen</h1>
        <p>The rest of the app still works. Try again, or go back to the catalogue.</p>
        <div className="row">
          <button type="button" onClick={reset} className="btn primary">
            Try again
          </button>
          {/* Plain <a>: a full reload also clears whatever state crashed the screen. */}
          <a href="/" className="btn">
            ← Catalogue
          </a>
        </div>
        <code>{error.message}</code>
      </section>
    </main>
  );
}
