import { networkInterfaces } from "node:os";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * GET /api/vote/join → { url } that phones can open (for the QR code).
 * The presenter browser is on localhost, which phones can't reach, so we use this laptop's LAN IP.
 * Override with NEXT_PUBLIC_VOTE_URL (e.g. a hotspot IP or tunnel).
 */
export function GET(req: NextRequest) {
  const override = process.env.NEXT_PUBLIC_VOTE_URL;
  if (override) return NextResponse.json({ url: override, lan: false });

  const port = req.nextUrl.port || (req.nextUrl.protocol === "https:" ? "443" : "80");
  const host = req.nextUrl.hostname;
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const ip = isLocal ? lanIp() : host;
  return NextResponse.json({ url: `http://${ip ?? host}:${port}/vote`, lan: ip !== null });
}

function lanIp(): string | null {
  const candidates: string[] = [];
  for (const [name, addrs] of Object.entries(networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === "IPv4" && !a.internal) {
        // Prefer Wi-Fi/Ethernet (en*) over VPN/bridge interfaces.
        if (name.startsWith("en")) candidates.unshift(a.address);
        else candidates.push(a.address);
      }
    }
  }
  return candidates[0] ?? null;
}
