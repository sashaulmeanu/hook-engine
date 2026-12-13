import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { VOTER_COOKIE, VoteActionSchema } from "@/lib/vote";
import { castVote, reset, reveal, setSong, snapshot } from "@/lib/voteStore";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const ONE_DAY = 60 * 60 * 24;

/** GET /api/vote[?voter=id] → current state (+ this device's vote). Used by polling fallback. */
export function GET(req: NextRequest) {
  const voter = req.cookies.get(VOTER_COOKIE)?.value ?? req.nextUrl.searchParams.get("voter");
  return NextResponse.json(snapshot(voter ?? null), { headers: { "Cache-Control": "no-store" } });
}

/** POST /api/vote { action: vote | reveal | reset | setSong } */
export async function POST(req: NextRequest) {
  const parsed = VoteActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Bad request" }, { status: 400 });
  const a = parsed.data;

  if (a.action === "vote") {
    if (rateLimited(clientIp(req))) return NextResponse.json({ error: "Too many votes, slow down" }, { status: 429 });
    // One vote per device: the id is issued here (cookie), never taken from the request body, so a script
    // can't stuff the ballot by inventing ids.
    const voterId = req.cookies.get(VOTER_COOKIE)?.value ?? randomUUID();
    const ok = castVote(voterId, a.option);
    const res = NextResponse.json({ ...snapshot(voterId), voterId }, { status: ok ? 200 : 409 });
    res.cookies.set(VOTER_COOKIE, voterId, { maxAge: ONE_DAY, sameSite: "lax", path: "/" });
    return res;
  }
  // Reveal / reset / song switch only from the presenter laptop (it opens localhost; phones use the LAN IP),
  // so someone in the audience can't wipe the round mid-demo.
  if (!isLocalHost(req)) return NextResponse.json({ error: "Only the presenter laptop can do this" }, { status: 403 });
  if (a.action === "reveal") reveal();
  if (a.action === "reset") reset();
  if (a.action === "setSong") setSong(a.songId, a.options);
  return NextResponse.json(snapshot());
}

// ~10 votes per 10 s per IP; more than that is a script, not a person.
const WINDOW_MS = 10_000;
const MAX_VOTES = 10;
const gl = globalThis as unknown as { __voteHits?: Map<string, number[]> };
const hits = (gl.__voteHits ??= new Map());

function clientIp(req: NextRequest): string {
  return (req.headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || req.headers.get("x-real-ip") || req.ip || "unknown";
}

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t: number) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear(); // bound memory
  return recent.length > MAX_VOTES;
}

function isLocalHost(req: NextRequest): boolean {
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
