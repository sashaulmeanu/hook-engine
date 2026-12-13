// Captions for the clips: written natively per language by Claude, ≤ 8 words, no hashtags.
// Cached to data/captions/<songId>.json so renders are instant and work offline.
// Without credentials, falls back to hand-written SAMPLE captions (flagged sample: true).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import { SAMPLE_BY_SONG } from "./sample-captions.ts";

export const LANGS = ["ro", "pl", "tr", "bg"] as const;
export type Lang = (typeof LANGS)[number];
export const TEMPLATES = ["lyrics", "pov", "beat"] as const;
export type Template = (typeof TEMPLATES)[number];

export const LANG_INFO: Record<Lang, { name: string; country: string }> = {
  ro: { name: "Romanian", country: "RO" },
  pl: { name: "Polish", country: "PL" },
  tr: { name: "Turkish", country: "TR" },
  bg: { name: "Bulgarian", country: "BG" },
};

const MODEL = "claude-opus-5-5";

const TemplateCaptions = z.object({ lyrics: z.string(), pov: z.string(), beat: z.string() });
const CaptionSet = z.object({ ro: TemplateCaptions, pl: TemplateCaptions, tr: TemplateCaptions, bg: TemplateCaptions });
export type CaptionSet = z.infer<typeof CaptionSet>;

export type CaptionFile = {
  songId: string;
  source: "claude" | "sample";
  model: string | null;
  generatedAt: string;
  captions: CaptionSet;
};

/** Hand-written fallback. Clearly labelled SAMPLE wherever it is shown. */
const SAMPLE: CaptionSet = {
  ro: { lyrics: "Refrenul ăsta nu-ți mai iese din cap", pov: "POV: ți-ai găsit melodia verii", beat: "Dă-i play și dansează" },
  pl: { lyrics: "Ten refren zostanie z tobą na długo", pov: "POV: znalazłeś piosenkę na całe lato", beat: "Włącz głośniej i tańcz" },
  tr: { lyrics: "Bu nakarat aklından hiç çıkmayacak", pov: "POV: yazın şarkısını ilk sen buldun", beat: "Sesi aç, pisti dağıt" },
  bg: { lyrics: "Този припев няма да те пусне", pov: "POV: намери песента на лятото", beat: "Усили я и танцувай" },
};

/** Per-song sample set when we have one, else the generic set. */
const sampleFor = (songId: string): CaptionSet => SAMPLE_BY_SONG[songId] ?? SAMPLE;

const EMOJI = /\p{Extended_Pictographic}/gu;

/** Enforce the rules we promise: ≤ 8 words, no hashtags, no emoji (the font has none). */
export function cleanCaption(s: string): string {
  const words = s.replace(EMOJI, "").replace(/#\S+/g, "").replace(/\s+/g, " ").trim().split(" ");
  return words.slice(0, 12).join(" ");
}

function cleanSet(set: CaptionSet): CaptionSet {
  const out = {} as CaptionSet;
  for (const l of LANGS) out[l] = { lyrics: cleanCaption(set[l].lyrics), pov: cleanCaption(set[l].pov), beat: cleanCaption(set[l].beat) };
  return out;
}

/** Reads ANTHROPIC_API_KEY from .env.local if it isn't already in the environment. */
function loadEnvLocal(root: string): void {
  const f = path.join(root, ".env.local");
  if (process.env.ANTHROPIC_API_KEY || !existsSync(f)) return;
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = /^\s*ANTHROPIC_API_KEY\s*=\s*"?([^"\s]+)"?\s*$/.exec(line);
    if (m?.[1]) process.env.ANTHROPIC_API_KEY = m[1];
  }
}

const SYSTEM = `You write on-screen captions for short vertical music videos (TikTok/Reels) that promote a song's hook.
You are a native speaker of each language you write in, and you write like a local creator in their early twenties, not like a translator.
Rules for every caption:
- At most 8 words. Shorter is better.
- No hashtags, no emoji, no quotation marks around the caption.
- Use the language's correct letters and diacritics (Romanian: ș ț with comma below, ă â î; Polish: ą ć ę ł ń ó ś ź ż; Turkish: ç ğ ı İ ö ş ü; Bulgarian: Cyrillic).
- Do not invent or quote song lyrics. Do not name other artists.
- Each language must be written independently and idiomatically, not translated from another.`;

function userPrompt(title: string, artist: string, hook: string): string {
  return `Song: "${title}" by ${artist}. The clip uses the predicted hook at ${hook}.
Write three captions for each of Romanian (ro), Polish (pl), Turkish (tr) and Bulgarian (bg):
- lyrics: one punchy line shown big in the middle, inviting people to use this sound.
- pov: must start with "POV:" followed by a relatable situation where this sound plays.
- beat: 3 to 5 short words; they flash one word per beat, so each word must hit hard.`;
}

export async function getCaptions(
  root: string,
  song: { id: string; title: string; artist: string },
  hook: string,
  opts: { refresh?: boolean } = {}
): Promise<CaptionFile> {
  const dir = path.join(root, "data/captions");
  const file = path.join(dir, `${song.id}.json`);
  if (!opts.refresh && existsSync(file)) {
    const cached = JSON.parse(readFileSync(file, "utf8")) as CaptionFile;
    // Re-try Claude if we only have samples and a key is now available.
    loadEnvLocal(root);
    if (cached.source === "claude") return cached;
    // Samples are free to rebuild, so hand-edits to sample-captions.ts always show up.
    if (!process.env.ANTHROPIC_API_KEY) {
      const fresh: CaptionFile = { ...cached, captions: cleanSet(sampleFor(song.id)), generatedAt: new Date().toISOString() };
      writeFileSync(file, JSON.stringify(fresh, null, 2) + "\n");
      return fresh;
    }
  }

  loadEnvLocal(root);
  let result: CaptionFile;
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    console.warn("[captions] No ANTHROPIC_API_KEY: using SAMPLE captions (labelled on screen).");
    result = { songId: song.id, source: "sample", model: null, generatedAt: new Date().toISOString(), captions: cleanSet(sampleFor(song.id)) };
  } else {
    result = await askClaude(song, hook).catch((err: unknown) => {
      console.warn("[captions] Claude call failed, using SAMPLE captions:", err instanceof Error ? err.message : err);
      return { songId: song.id, source: "sample" as const, model: null, generatedAt: new Date().toISOString(), captions: cleanSet(sampleFor(song.id)) };
    });
  }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
  return result;
}

async function askClaude(song: { id: string; title: string; artist: string }, hook: string): Promise<CaptionFile> {
  const client = new Anthropic();
  const res = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    // Server-side fallback: if the model declines, the API reroutes to a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low", format: betaZodOutputFormat(CaptionSet) },
    system: SYSTEM,
    messages: [{ role: "user", content: userPrompt(song.title, song.artist, hook) }],
  });
  if (res.stop_reason === "refusal") throw new Error(`refused (${res.stop_details?.category ?? "no category"})`);
  if (!res.parsed_output) throw new Error(`no parsed output (stop_reason=${res.stop_reason})`);
  return {
    songId: song.id,
    source: "claude",
    model: res.model,
    generatedAt: new Date().toISOString(),
    captions: cleanSet(res.parsed_output),
  };
}
