import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// The label's official lyrics for one song, pasted by the user (never fetched): data/lyrics/<id>.txt, one sung line per line.
// make-clip turns the RO Lyrics clip into a karaoke video when the file exists.
const DIR = path.join(process.cwd(), "data/lyrics");
const MAX_BYTES = 20 * 1024;
const okId = (id: unknown): id is string => typeof id === "string" && /^[\w-]{1,80}$/.test(id);
const file = (id: string) => path.join(DIR, `${id}.txt`);

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!okId(id)) return Response.json({ error: "bad song id" }, { status: 400 });
  const text = (await readFile(file(id), "utf8").catch(() => "")).trim();
  return Response.json({ id, text });
}

/** POST {id, text}: saves the trimmed lyrics; empty text deletes the file. */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; text?: unknown } | null;
  const id = body?.id;
  if (!okId(id)) return Response.json({ error: "bad song id" }, { status: 400 });
  if (typeof body?.text !== "string") return Response.json({ error: "text must be a string" }, { status: 400 });
  const text = body.text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) return Response.json({ error: "Versurile au peste 20 KB" }, { status: 413 });
  if (!text) {
    await rm(file(id), { force: true });
    return Response.json({ id, text: "", lines: 0 });
  }
  await mkdir(DIR, { recursive: true });
  await writeFile(file(id), text + "\n", "utf8");
  return Response.json({ id, text, lines: text.split("\n").length });
}
