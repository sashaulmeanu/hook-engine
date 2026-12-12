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
    // One vote per device: the cookie wins over the localStorage id, so clearing one isn't enough.
    const voterId = req.cookies.get(VOTER_COOKIE)?.value ?? a.voterId;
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

function isLocalHost(req: NextRequest): boolean {
  const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
