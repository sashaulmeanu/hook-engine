// AI edit: for every generation Claude writes the captions AND picks the edit format of each clip
// (cut rhythm, which shots, grade, text look and reveal, beat flashes, punch-ins…), so no two
// generations look alike. The footage stays real; only the words and the edit come from the model.
// Every spec is kept in data/edits/<songId>.jsonl and the last ones are sent back to the model as
// "already used", so it keeps inventing new ones.
// Without an API key we fall back to a random format + the cached captions, labelled source "random".
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomInt } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";
import { cleanCaption, LANGS, TEMPLATES, type CaptionFile, type CaptionSet, type Template } from "./captions.ts";

const MODEL = "claude-opus-5-5";

const POSITIONS = ["top", "center", "bottom"] as const;
const STYLES = ["tiktok", "bold-outline", "highlight", "clean-shadow", "serif-glow", "two-tone"] as const;
const ACCENTS = ["yellow", "pink", "cyan", "lime"] as const;
const SIZES = ["small", "medium", "large"] as const;
const REVEALS = ["static", "karaoke", "chunks-on-beat", "pop-lines", "word-per-beat"] as const;
const CUTS = ["0", "1", "2", "4", "8"] as const;
const SHOTS = ["synced", "mixed", "anywhere"] as const;
const GRADES = ["moody", "natural", "warm", "cool", "mono", "punchy", "faded"] as const;

export const Format = z.object({
  concept: z.string().describe("one short line: the idea of this edit"),
  textPosition: z.enum(POSITIONS),
  textStyle: z.enum(STYLES).describe("bold-outline = white bold with black outline + soft shadow (CapCut classic); highlight = same, one keyword in the accent colour; clean-shadow = white bold, no outline, big soft shadow (Reels aesthetic); serif-glow = elegant italic serif with a coloured glow (aesthetic lyric edits, ballads); two-tone = words alternate white/accent"),
  accent: z.enum(ACCENTS),
  textSize: z.enum(SIZES),
  textReveal: z.enum(REVEALS).describe("karaoke = 1–3 word blocks, the current word lights up in the accent colour on each beat (the dominant 2026 style); chunks-on-beat = 1–3 word blocks pop in on the beat; pop-lines = whole lines pop in; word-per-beat = one huge word per beat"),
  cutEveryBeats: z.enum(CUTS),
  shots: z.enum(SHOTS).describe("synced = same musical moment from different takes (lip-sync stays right); anywhere = b-roll from the whole video; mixed = alternate"),
  grade: z.enum(GRADES),
  flashOnBeat: z.boolean(),
  punchIn: z.boolean().describe("alternate shots are zoomed in tighter"),
  mirrorAlternate: z.boolean(),
  progressBar: z.boolean(),
  pushIn: z.boolean().describe("slow push-in (zoom towards the subject) over the whole clip; for emotional/serious moments"),
  frame: z.enum(["full", "letterbox"]).optional(),
});
export type Format = z.infer<typeof Format>;

const Langs = z.object({ ro: z.string(), pl: z.string(), tr: z.string(), bg: z.string() });
// The user's reference clips fix the look; the model only picks what varies between them, plus the words.
const RefFormat = z.object({
  concept: z.string().describe("one short line: the vibe of this clip"),
  textPosition: z.enum(["center", "bottom"]).describe("center = middle of the frame; bottom = a little below the middle (over a chest, not a face)"),
  grade: z.enum(["moody", "faded"]),
  frame: z.enum(["full", "letterbox"]).describe("letterbox = the landscape video sits in the middle with black bars above and below"),
  oneShot: z.boolean().describe("true = one continuous shot for the whole clip; false = a cut every 8 beats"),
});
const TemplateEdit = z.object({ format: RefFormat, captions: Langs });
const Spec = z.object({ lyrics: TemplateEdit, pov: TemplateEdit, beat: TemplateEdit });
type RefFormat = z.infer<typeof RefFormat>;

/** Each clip type follows one reference: lyrics = tiny "every word." line, pov = "the type of music that speaks to my soul.", beat = big "before it gets overplayed…". */
const REF_SIZE: Record<Template, Format["textSize"]> = { lyrics: "small", pov: "medium", beat: "large" };

function toFormat(t: Template, r: RefFormat): Format {
  return {
    concept: r.concept, textPosition: r.textPosition, textStyle: "tiktok", accent: "yellow", textSize: REF_SIZE[t],
    textReveal: "static", cutEveryBeats: r.oneShot ? "0" : "8", shots: "synced", grade: r.grade,
    flashOnBeat: false, punchIn: false, mirrorAlternate: false, progressBar: false, pushIn: false,
    frame: t === "lyrics" ? "full" : r.frame,
  };
}

/** Fallback captions in the references' voice (lowercase fan voice, nothing about title or artist). RO only: the demo renders RO. */
const REF_CAPTIONS: Record<Template, string[]> = {
  lyrics: ["fiecare cuvânt.", "pe de rost.", "cu ochii închiși.", "partea asta.", "iar și iar.", "tot refrenul."],
  pov: [
    "genul de muzică ce îmi vorbește sufletului.",
    "piesa asta face ceva cu mine",
    "muzica asta mă înțelege mai bine decât oamenii",
    "genul de piesă pe care o asculți singur noaptea",
    "nu știu de ce, dar piesa asta mă doare frumos",
  ],
  beat: [
    "înainte să devină virală, asta e piesa mea preferată",
    "e o nebunie că piesa asta nu e mai cunoscută",
    "o ascult de 50 de ori pe zi și tot nu mă satur",
    "cine n-a auzit-o încă o să-mi mulțumească",
  ],
};

export type EditSpec = {
  songId: string;
  source: "claude" | "random" | "manual";
  model: string | null;
  generatedAt: string;
  formats: Record<Template, Format>;
  captions: CaptionSet;
  /** Hook headline per template and language (null = none, e.g. the random fallback). */
  openers: Record<Template, Record<"ro" | "pl" | "tr" | "bg", string>> | null;
};

const SYSTEM = `ROLE
You write and lay out fan-style music clips (9:16, ~15 s) for TikTok and Instagram Reels, on the song's predicted hook, over real
footage of the artist supplied by the label. The look is FIXED by the label's reference clips; follow it exactly, do not invent effects.

THE REFERENCE LOOK (already implemented, you only fill it in)
- One plain white sentence in TikTok's classic font with a faint shadow, no outline, no boxes, no colours, no emoji, no animation:
  it is on screen for the whole clip. Dark, moody, mostly continuous footage (a single shot or a slow cut every 8 beats).
- Three clip types, each copying one reference:
  lyrics = tiny text, 1–3 words, like "every word." (the viewer sings along to every word)
  pov    = medium text, one relatable feeling, like "the type of music that speaks to my soul."
  beat   = big text, a fan's claim about the song, like "before it gets overplayed this is my favourite song"

THE WORDS
- Fan voice, first person, lowercase, casual, as if typed on a phone; a final full stop is fine. lyrics 1–3 words; pov and beat 5–12 words.
- No hashtags, emoji, quotation marks or "POV:"; correct diacritics (Romanian ș ț ă â î; Polish; Turkish; Bulgarian Cyrillic).
- NEVER the song title, any word of it, or the artist's name; never quote real lyrics; write each language natively, not as a translation.
- Say something new each generation: do not reuse the captions already used for this song.

THE LAYOUT YOU CHOOSE
- textPosition center (default) or bottom (a little below the middle, when a face fills the centre); grade moody or faded;
  frame letterbox only now and then (pov/beat); oneShot true for slow/emotional songs, false for dance tracks.`;

function prompt(song: { title: string; artist: string }, hook: string, bpm: number | null, used: string[], n: number): string {
  return `Song: "${song.title}" by ${song.artist}. Hook window: ${hook}.${bpm ? ` Tempo ≈ ${Math.round(bpm)} BPM.` : ""}
This is generation #${n} for this song.${used.length ? `\nEdits already used (do something else):\n- ${used.join("\n- ")}` : ""}
Return, for lyrics, pov and beat: the captions and the layout.`;
}

function history(root: string, songId: string): EditSpec[] {
  const f = path.join(root, "data/edits", `${songId}.jsonl`);
  if (!existsSync(f)) return [];
  return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as EditSpec);
}

function describe(f: Format): string {
  if (f.textStyle === "tiktok") return `${f.concept} [${f.textPosition}, ${f.grade}, ${f.frame ?? "full"}, cut ${f.cutEveryBeats}]`;
  return `${f.concept} [${f.textReveal}, ${f.textPosition}/${f.textStyle}/${f.textSize}, cut ${f.cutEveryBeats} beats, ${f.shots}, ${f.grade}${f.flashOnBeat ? ", flashes" : ""}${f.punchIn ? ", punch-in" : ""}${f.mirrorAlternate ? ", mirror" : ""}]`;
}

const pick = <T,>(xs: readonly T[]): T => xs[randomInt(xs.length)]!;

function randomFormat(t: Template): Format {
  return toFormat(t, {
    concept: "reference look, random layout (no AI key)",
    textPosition: randomInt(4) === 0 ? "bottom" : "center",
    grade: pick(["moody", "faded"] as const),
    frame: randomInt(3) === 0 ? "letterbox" : "full",
    oneShot: randomInt(2) === 1,
  });
}

/** Random captions from the reference-voice bank, avoiding the ones this song used last time. */
function randomCaptions(fallback: CaptionSet, past: EditSpec[]): CaptionSet {
  const last = past[past.length - 1]?.captions.ro;
  const out = JSON.parse(JSON.stringify(fallback)) as CaptionSet;
  for (const t of TEMPLATES) {
    const opts = REF_CAPTIONS[t].filter((c) => c !== last?.[t]);
    out.ro[t] = pick(opts.length ? opts : REF_CAPTIONS[t]);
  }
  return out;
}

export async function getEditSpec(
  root: string,
  song: { id: string; title: string; artist: string },
  hook: string,
  bpm: number | null,
  fallbackCaptions: CaptionFile
): Promise<EditSpec> {
  // Test hook: EDIT_SPEC_FILE=<json> renders a hand-written spec, always labelled source "manual" (never "claude").
  if (process.env.EDIT_SPEC_FILE) {
    const m = JSON.parse(readFileSync(process.env.EDIT_SPEC_FILE, "utf8")) as Pick<EditSpec, "formats" | "openers"> & { captions?: CaptionSet };
    return { songId: song.id, source: "manual", model: null, generatedAt: new Date().toISOString(), formats: m.formats, openers: m.openers ?? null, captions: m.captions ?? randomCaptions(fallbackCaptions.captions, []) };
  }
  const past = history(root, song.id);
  const used = past.slice(-6).flatMap((s) => TEMPLATES.map((t) => `${t}: "${s.captions.ro[t]}" ${describe(s.formats[t])}`));
  let spec: EditSpec;
  const hasKey = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  try {
    if (!hasKey) throw new Error("no ANTHROPIC_API_KEY");
    const client = new Anthropic();
    const res = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(Spec) },
      system: SYSTEM,
      messages: [{ role: "user", content: prompt(song, hook, bpm, used, past.length + 1) }],
    });
    if (res.stop_reason === "refusal") throw new Error("refused");
    const out = res.parsed_output;
    if (!out) throw new Error(`no parsed output (${res.stop_reason})`);
    const captions = {} as CaptionSet;
    for (const l of LANGS) captions[l] = { lyrics: cleanCaption(out.lyrics.captions[l]), pov: cleanCaption(out.pov.captions[l]), beat: cleanCaption(out.beat.captions[l]) };
    spec = {
      songId: song.id, source: "claude", model: res.model, generatedAt: new Date().toISOString(),
      formats: { lyrics: toFormat("lyrics", out.lyrics.format), pov: toFormat("pov", out.pov.format), beat: toFormat("beat", out.beat.format) }, captions,
      openers: null, // the references have no hook headline
    };
  } catch (err) {
    console.warn(`[edit] AI edit unavailable (${err instanceof Error ? err.message : err}): random format + cached captions`);
    spec = {
      songId: song.id, source: "random", model: null, generatedAt: new Date().toISOString(),
      formats: { lyrics: randomFormat("lyrics"), pov: randomFormat("pov"), beat: randomFormat("beat") },
      captions: randomCaptions(fallbackCaptions.captions, past),
      openers: null,
    };
  }
  mkdirSync(path.join(root, "data/edits"), { recursive: true });
  appendFileSync(path.join(root, "data/edits", `${song.id}.jsonl`), JSON.stringify(spec) + "\n");
  return spec;
}
