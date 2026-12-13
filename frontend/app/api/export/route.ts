import { readFile } from "node:fs/promises";
import path from "node:path";
import { ClipManifestSchema } from "@/lib/clips";
import { isMarket, smartPlusCsv, smartPlusRows, zipName } from "@/lib/smartplus";
import { makeZip } from "@/lib/zip";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const PUBLIC = path.join(process.cwd(), "public");

/** GET /api/export?song=<id>&market=ro → zip (3 MP4 + smartplus.csv). Local files only; works offline. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const song = url.searchParams.get("song") ?? "";
  const market = url.searchParams.get("market");
  if (!/^[\w-]{1,80}$/.test(song)) return Response.json({ error: "bad song id" }, { status: 400 });
  if (!isMarket(market)) return Response.json({ error: "market must be ro, pl, tr or bg" }, { status: 400 });

  let manifest;
  try {
    const raw = JSON.parse(await readFile(path.join(PUBLIC, "clips", song, "manifest.json"), "utf8")) as unknown;
    manifest = ClipManifestSchema.parse(raw);
  } catch {
    return Response.json({ error: `No clips for ${song}. Run: npm run clips -- ${song}` }, { status: 404 });
  }

  const rows = smartPlusRows(manifest, market);
  if (rows.length !== 3) return Response.json({ error: `Expected 3 clips for ${market}, found ${rows.length}` }, { status: 404 });

  try {
    const videos = await Promise.all(
      rows.map(async (r) => {
        const file = path.join(PUBLIC, path.normalize(r.src).replace(/^([/\\])+/, ""));
        if (!file.startsWith(path.join(PUBLIC, "clips") + path.sep)) throw new Error("bad clip path");
        return { name: r.clip_file, data: await readFile(file) };
      })
    );
    const zip = makeZip([...videos, { name: "smartplus.csv", data: Buffer.from(smartPlusCsv(rows), "utf8") }]);
    return new Response(new Uint8Array(zip), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(zip.length),
        "Content-Disposition": `attachment; filename="${zipName(manifest, market)}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return Response.json({ error: `Could not read clip files: ${e instanceof Error ? e.message : e}` }, { status: 500 });
  }
}
