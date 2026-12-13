"use client";

import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";

/**
 * QR to this report for the jury's phones. Uses this laptop's LAN address (same as the vote QR),
 * so it works on the venue Wi-Fi or a hotspot. Hidden when phones can't reach the laptop.
 */
export function TakeHome({ path }: { path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/vote/join", { cache: "no-store" })
      .then((r) => r.json() as Promise<{ url: string; lan?: boolean }>)
      .then((j) => {
        if (j.lan === false) return;
        const u = new URL(j.url);
        u.pathname = path;
        setUrl(u.toString());
      })
      .catch(() => setUrl(null));
  }, [path]);
  if (!url) return null;
  return (
    <aside className="take-home" aria-label="Open this report on your phone">
      <div className="qr">
        <QRCodeSVG value={url} size={132} level="M" marginSize={0} bgColor="transparent" />
      </div>
      <div>
        <p className="eyebrow">Take it with you</p>
        <p>Scan to open this report on your phone.</p>
        <p className="proof-note mono">{url}</p>
      </div>
    </aside>
  );
}
