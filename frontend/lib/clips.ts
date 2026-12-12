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
  const r = await fetch(`/clips/${encodeURIComponent(id)}/manifest.json`, { cache: "no-store" });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`clips manifest ${r.status}`);
  const parsed = ClipManifestSchema.safeParse(await r.json());
  if (!parsed.success) throw new Error("Clip manifest does not match the expected shape. Re-run npm run clips.");
  return parsed.data;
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
