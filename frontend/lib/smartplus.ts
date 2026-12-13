import type { Clip, ClipManifest } from "@/lib/clips";
import { TEMPLATE_LABEL } from "@/lib/clips";
import { fmtRange } from "@/lib/format";

/**
 * "Export for TikTok Smart+": a zip of 3 MP4s (one per template) for one market + a CSV.
 * Export only. Nothing is sent to TikTok; the label team uploads it in Ads Manager.
 * Shared by the API route (builds the zip) and the report page (previews the rows).
 */

export const MARKETS = ["ro", "pl", "tr", "bg"] as const;
export type Market = (typeof MARKETS)[number];
export const CSV_COLUMNS = ["ad_name", "language", "country", "clip_file", "caption"] as const;

export type SmartPlusRow = Record<(typeof CSV_COLUMNS)[number], string> & { src: string; poster: string };

export function isMarket(x: string | null): x is Market {
  return !!x && (MARKETS as readonly string[]).includes(x);
}

export function smartPlusRows(m: ClipManifest, market: Market): SmartPlusRow[] {
  const order = ["lyrics", "pov", "beat"] as const;
  return order
    .map((t) => m.clips.find((c) => c.template === t && c.lang === market))
    .filter((c): c is Clip => !!c)
    .map((c) => ({
      ad_name: `${m.artist} – ${m.title} | Hook ${fmtRange(m.window.start, m.window.end)} | ${TEMPLATE_LABEL[c.template]} | ${c.country}`,
      language: c.lang,
      country: c.country,
      clip_file: `${m.songId}_${c.country}_${c.template}.mp4`,
      caption: c.caption,
      src: c.file,
      poster: c.poster,
    }));
}

// Cells starting with = + - @ (or tab/CR) run as formulas in Excel/Sheets: prefix ' so they stay text.
const q = (s: string) => `"${(/^[=+\-@＠\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;

/** UTF-8 with BOM + CRLF, every field quoted: opens with correct diacritics in Excel and Sheets. */
export function smartPlusCsv(rows: SmartPlusRow[]): string {
  const lines = [CSV_COLUMNS.join(","), ...rows.map((r) => CSV_COLUMNS.map((k) => q(r[k])).join(","))];
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export function zipName(m: ClipManifest, market: Market): string {
  const sample = m.sampleData || m.captionSource === "sample";
  return `smartplus_${m.songId}_${market.toUpperCase()}${sample ? "_SAMPLE" : ""}.zip`;
}
