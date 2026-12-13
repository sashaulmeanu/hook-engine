import { z } from "zod";

// Frozen data contract with the FastAPI backend. Do not change shapes here
// without changing the backend in the same commit.

export const SongSchema = z.object({
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  duration: z.number().positive(),
  hit: z.boolean().nullable(), // proposal #1 inside the hit margin
  // First of the 3 proposals inside the hit margin (null = none, or no fan label). Optional: older cache files lack it.
  hitRank: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullish(),
  // How trustworthy the fans' label is: "test set" (the 144 scored songs), "usable…" (graded, outside the test), "weak: …", null = no graph.
  labelQuality: z.string().nullish(),
});

const WindowSchema = z.object({ start: z.number(), end: z.number() });

export const CandidateSchema = z.object({
  rank: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  start: z.number(),
  end: z.number(),
  score: z.number(),
});

export const SongDetailSchema = SongSchema.extend({
  peaks: z.array(z.number()),
  heatmap: z.array(z.object({ t: z.number(), v: z.number() })).nullable(),
  replayPeak: WindowSchema.nullable(),
  candidates: z.array(CandidateSchema),
  beats: z.array(z.number()),
  // POST /analyze: set when the upload's audio fingerprint matched a catalogue song.
  recognised: z
    .object({ songId: z.string(), title: z.string(), artist: z.string(), score: z.number(), margin: z.number() })
    .nullish(),
});

export const BacktestSchema = z.object({
  n: z.number().int().nonnegative(),
  top1: z.number(),
  top3: z.number(),
  baselineRandom: z.number(),
  baselineHeuristic: z.number(),
  songs: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      predStart: z.number(),
      trueStart: z.number().nullable(),
      hit: z.boolean(),
      hitRank: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullish(),
      distanceSec: z.number().nullable(),
    })
  ),
});

export const SongListSchema = z.array(SongSchema);

/** Fan-made YouTube videos using the song (GET /songs/{id}/ugc): search metadata only, nothing downloaded. */
export const UgcSchema = z.object({
  songId: z.string(),
  source: z.string(),
  fetchedAt: z.string(),
  items: z.array(
    z.object({
      videoId: z.string(),
      title: z.string(),
      channel: z.string(),
      views: z.number().nullable(),
      duration: z.number().nullable(),
      url: z.string().url(),
    }),
  ),
  /** What fans make with the song (backend 4cf575e+). Optional: older caches don't have it. */
  summary: z
    .object({
      formats: z.array(z.object({ format: z.string(), views: z.number() })),
      suggestedTemplate: z.enum(["beat", "lyrics"]),
      hashtags: z.array(z.string()),
    })
    .nullish(),
});
export type Ugc = z.infer<typeof UgcSchema>;

/** GET /songs/{id}/markets: fan videos per market, YouTube metadata only. */
const FormatViews = z.object({ format: z.string(), views: z.number() });
const FanVideo = z.object({
  title: z.string(),
  channel: z.string(),
  views: z.number().nullable(),
  duration: z.number().nullable(),
  url: z.string().url(),
});
export const MarketsSchema = z.object({
  songId: z.string(),
  markets: z.array(
    z.object({
      code: z.enum(["RO", "PL", "TR", "BG"]),
      name: z.string(),
      language: z.string(),
      scriptLabel: z.string().nullish(),
      fanVideos: z.number(),
      fanViews: z.number(),
      formats: z.array(FormatViews),
      topVideos: z.array(FanVideo),
      recommendation: z
        .object({
          template: z.enum(["beat", "lyrics"]),
          why: z.string(),
          captionLanguage: z.string(),
          hashtags: z.array(z.string()),
        })
        .nullish(),
    })
  ),
  global: z.object({ fanVideos: z.number(), fanViews: z.number(), formats: z.array(FormatViews), topVideos: z.array(FanVideo) }),
  unattributed: z.number().nullish(),
  note: z.string().nullish(),
});
export type Markets = z.infer<typeof MarketsSchema>;

export type Song = z.infer<typeof SongSchema>;
export type Candidate = z.infer<typeof CandidateSchema>;
export type SongDetail = z.infer<typeof SongDetailSchema>;
export type Backtest = z.infer<typeof BacktestSchema>;

/** GET /backtest/baselines: simple rules scored on the same songs as the backtest. */
export const BaselinesSchema = z.object({
  n: z.number().int(),
  top1: z.number(),
  firstChorus: z.number(),
  lastWindow: z.number(),
  noPosition: z.number(),
  random: z.number(),
  heuristic: z.number(),
  scope: z.string(),
  // What counts as a hit, in words; `strict` = the same scores under the older, tighter rule.
  hitRule: z.string().nullish(),
  strict: z
    .object({ rule: z.string(), top1: z.number(), top3: z.number(), firstChorus: z.number().nullish(), random: z.number().nullish() })
    .nullish(),
  // Extra songs the model never trained on, labelled from a second YouTube upload; combined = with the main set.
  extraHeldOut: z
    .object({ n: z.number(), top1: z.number(), top3: z.number(), combined: z.object({ n: z.number(), top1: z.number(), top3: z.number() }) })
    .nullish(),
  // Songs whose fans' moment is confirmed by a second YouTube upload of the same recording.
  confirmed: z
    .object({
      rule: z.string(),
      songsWithSecondUpload: z.number(),
      uploadsAgree: z.number(),
      confirmed: z.object({ n: z.number(), top1: z.number(), top3: z.number(), firstChorus: z.number().nullish() }),
    })
    .nullish(),
});
export type Baselines = z.infer<typeof BaselinesSchema>;
export type BacktestRow = Backtest["songs"][number];
export type TimeWindow = z.infer<typeof WindowSchema>;

/** Where a piece of data came from. Shown on screen via <SourceBadge>. */
export type DataSource = "live" | "cache";

export type Loaded<T> = {
  data: T;
  source: DataSource;
  /** True when the data is synthetic sample data (must be labelled on screen). */
  sample: boolean;
  /** True when the hook windows come from scripts/ingest.ts (local heuristic), not the model. */
  estimate?: boolean;
};

/** GET /songs/{id}/explain: what the engine heard in each candidate window (read off the audio features). */
export const ExplainSchema = z.object({
  songId: z.string(),
  windows: z.array(
    z.object({
      rank: z.number().int(),
      start: z.number(),
      end: z.number(),
      reasons: z.array(z.object({ key: z.string(), text: z.string() })),
      summary: z.string(),
    })
  ),
});
export type Explain = z.infer<typeof ExplainSchema>;

/** public/cache/lyrics-<id>.json: automatic transcript with timestamps (scripts/transcribe.py). */
export const LyricsSchema = z.object({
  songId: z.string(),
  source: z.string(),
  model: z.string().nullish(),
  language: z.string().nullish(),
  lines: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
});
export type Lyrics = z.infer<typeof LyricsSchema>;
