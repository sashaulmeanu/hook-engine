import { z } from "zod";

/** Shared between the vote API routes, the presenter and the phones. */

export const OPTIONS = ["A", "B", "C"] as const;
export type Option = (typeof OPTIONS)[number];

export const VoteStateSchema = z.object({
  /** Server start id (rounds restart at 1 on every boot). */
  boot: z.string().optional(),
  round: z.number().int(),
  songId: z.string().nullable(),
  revealed: z.boolean(),
  counts: z.object({ A: z.number(), B: z.number(), C: z.number() }),
  total: z.number().int(),
  /** How many options this round has (2 or 3): phones show only these, the server rejects the rest. */
  options: z.number().int().min(2).max(3).default(3),
  /** The calling device's current vote in this round (only on GET /api/vote). */
  mine: z.enum(OPTIONS).nullable().optional(),
});
export type VoteState = z.infer<typeof VoteStateSchema>;

export const VoteActionSchema = z.discriminatedUnion("action", [
  // voterId is ignored by the server (it issues its own in a cookie); kept optional for older phone pages.
  z.object({ action: z.literal("vote"), option: z.enum(OPTIONS), voterId: z.string().min(8).max(64).optional() }),
  z.object({ action: z.literal("reveal") }),
  z.object({ action: z.literal("reset") }),
  z.object({ action: z.literal("setSong"), songId: z.string(), options: z.number().int().min(2).max(3).optional() }),
]);
export type VoteAction = z.infer<typeof VoteActionSchema>;

export const VOTER_COOKIE = "hv_voter";

/**
 * A/B/C ↔ candidates: ordered by start time, so the letter says nothing about the engine's rank.
 */
export function optionsFor<T extends { start: number }>(candidates: T[]): { option: Option; candidate: T }[] {
  return [...candidates]
    .sort((a, b) => a.start - b.start)
    .slice(0, 3)
    .map((candidate, i) => ({ option: OPTIONS[i] as Option, candidate }));
}
