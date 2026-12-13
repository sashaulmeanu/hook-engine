import { z } from "zod";

/** Written by scripts/make-clip.ts into public/clips/<songId>/manifest.json. Local files, not the backend. */

export const TEMPLATE_LABEL = { lyrics: "Lyrics", pov: "POV", beat: "Beat-cut" } as const;
export const LANG_LABEL = { ro: "Romanian", pl: "Polish", tr: "Turkish", bg: "Bulgarian" } as const;

export const ClipSchema = z.object({
  template: z.enum(["lyrics", "pov", "beat"]),
  lang: z.enum(["ro", "pl", "tr", "bg"]),
  country: z.string(),
  file: z.string(),
  poster: z.string(),
  caption: z.string(),
});

export const ClipManifestSchema = z.object({
  songId: z.string(),
  title: z.string(),
  artist: z.string(),
  window: z.object({ start: z.number(), end: z.number() }),
  sampleData: z.boolean(),
  captionSource: z.enum(["claude", "sample"]),
  captionModel: z.string().nullable(),
  generatedAt: z.string(),
  footage: z.string().nullish(),
  // Which of the engine's 3 proposals the clips were cut from (make-clip --rank); absent on older renders = #1.
  rank: z.number().int().min(1).max(3).nullish(),
  // --ai renders: who chose the edit format of each template (scripts/ai-edit.ts). "random" = no API key, not AI.
  edit: z
    .object({
      source: z.enum(["claude", "random", "manual"]),
      model: z.string().nullable(),
      // Hook headline shown alone for the first 1.8 s, per template and language (null for random).
      openers: z.record(z.string(), z.record(z.string(), z.string())).nullish(),
      formats: z.record(z.string(), z.object({ concept: z.string() }).passthrough()),
    })
    .nullish(),
  clips: z.array(ClipSchema),
});

export type Clip = z.infer<typeof ClipSchema>;
export type ClipManifest = z.infer<typeof ClipManifestSchema>;

/** songId omitted → the latest render (public/clips/index.json). */
export async function getClipManifest(songId?: string): Promise<ClipManifest | null> {
  let id = songId;
  if (!id) {
    const r = await fetch("/clips/index.json", { cache: "no-store" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`/clips/index.json ${r.status}`);
    id = ((await r.json()) as { latest?: string }).latest;
    if (!id) return null;
  }
  let r = await fetch(`/clips/${encodeURIComponent(id)}/manifest.json`, { cache: "no-store" });
  // Clips rendered on demand after `next start` are not in the static file list yet: read them through the API.
  const viaApi = r.status === 404;
  if (viaApi) r = await fetch(`/api/clips/file/${encodeURIComponent(id)}/manifest.json`, { cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`clips manifest ${r.status}`);
  const parsed = ClipManifestSchema.safeParse(await r.json());
  if (!parsed.success) throw new Error("Clip manifest does not match the expected shape. Re-run npm run clips.");
  // ?v= busts the browser cache when clips are re-rendered in place.
  const v = `?v=${encodeURIComponent(parsed.data.generatedAt)}`;
  // Files are always read through the API: a re-render can add files (e.g. PL/TR/BG) after `next start`,
  // and those 404 as static files even when the manifest itself was in the static list.
  const url = (u: string) => u.replace(/^\/clips\//, "/api/clips/file/") + v;
  return { ...parsed.data, clips: parsed.data.clips.map((c) => ({ ...c, file: url(c.file), poster: url(c.poster) })) };
}

/** Songs that have rendered clips (public/clips/index.json). Empty when nothing was rendered. */
export async function getClipIndex(): Promise<{ latest: string | null; songs: string[] }> {
  const r = await fetch("/clips/index.json", { cache: "no-store" });
  if (r.status === 404) return { latest: null, songs: [] };
  if (!r.ok) throw new Error(`/clips/index.json ${r.status}`);
  const j = (await r.json()) as { latest?: string; songs?: string[] };
  const latest = j.latest ?? null;
  return { latest, songs: j.songs ?? (latest ? [latest] : []) };
}
