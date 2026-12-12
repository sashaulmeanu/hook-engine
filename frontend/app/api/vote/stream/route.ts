import { snapshot, subscribe } from "@/lib/voteStore";
import type { VoteState } from "@/lib/vote";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET /api/vote/stream → Server-Sent Events: one `data:` line per state change. Push, < 100 ms on LAN. */
export function GET(req: Request) {
  const enc = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        try {
          controller.enqueue(enc.encode(text));
        } catch {
          cleanup(); // client went away without an abort event
        }
      };
      const send = (s: VoteState) => write(`data: ${JSON.stringify(s)}\n\n`);
      send(snapshot());
      const unsub = subscribe(send);
      const ping = setInterval(() => write(`: ping\n\n`), 15_000);
      cleanup = () => {
        unsub();
        clearInterval(ping);
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener("abort", () => cleanup());
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
