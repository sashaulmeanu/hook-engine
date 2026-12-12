import localFont from "next/font/local";

/**
 * Test-pressing type, self-hosted so the offline demo keeps it:
 * Gambarino (display) and Switzer (text) from Fontshare, JetBrains Mono from Google Fonts.
 * Glyphs these files lack (Cyrillic, some Romanian diacritics) fall back to Noto Sans (app/fonts.css).
 */
export const gambarino = localFont({
  src: [{ path: "../public/fonts/Gambarino-Regular.woff2", weight: "400", style: "normal" }],
  variable: "--font-gambarino",
  display: "swap",
  fallback: ["Iowan Old Style", "Palatino", "Georgia", "serif"],
});

export const switzer = localFont({
  src: [
    { path: "../public/fonts/Switzer-Regular.woff2", weight: "400", style: "normal" },
    { path: "../public/fonts/Switzer-Medium.woff2", weight: "500", style: "normal" },
    { path: "../public/fonts/Switzer-Semibold.woff2", weight: "600", style: "normal" },
  ],
  variable: "--font-switzer",
  display: "swap",
  fallback: ["Helvetica Neue", "Arial", "sans-serif"],
});

// Latin here; the latin-ext and Cyrillic subsets are declared in globals.css with a unicode-range
// ("JetBrains Mono Ext"), because next/font/local cannot give each file its own range.
export const jetbrains = localFont({
  src: [{ path: "../public/fonts/JetBrainsMono-latin.woff2", weight: "400 500", style: "normal" }],
  variable: "--font-jetbrains",
  display: "swap",
  fallback: ["ui-monospace", "Menlo", "monospace"],
});
