/** The 3-minute stage run: 6 screens, → / ← (or a clicker's PageDown / PageUp) to move. */

export type DemoStep = { n: number; title: string; say: string; href: string };

export const DEMO_STORAGE_KEY = "hookEngine.demo";

export function demoSteps(songId: string): DemoStep[] {
  const s = encodeURIComponent(songId);
  return [
    { n: 1, title: "A hit + the replay curve", say: "15 seconds picked from audio alone. Cyan is where fans actually hit replay.", href: `/song/${s}` },
    { n: 2, title: "Backtest + one honest miss", say: "How often the first pick was right on past songs, and where it was wrong.", href: "/backtest" },
    { n: 3, title: "What a wrong hook costs", say: "Same backtest, in money: the budget that rides on the wrong 15 s.", href: "/impact" },
    { n: 4, title: "The room votes", say: "Scan, pick the 15 s you'd post. Then reveal the engine's pick.", href: `/vote/present?song=${s}` },
    { n: 5, title: "12 clips, ready to post", say: "3 templates × 4 languages, cut from the predicted window.", href: `/clips?song=${s}` },
    { n: 6, title: "Hook report + Smart+ export", say: "One page for the label: post these 15 s, export per market.", href: `/report/${s}` },
  ];
}

export const pathOf = (href: string) => href.split("?")[0]!;

export function readDemo(): { song: string } | null {
  try {
    const raw = sessionStorage.getItem(DEMO_STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as { song?: unknown }) : null;
    return v && typeof v.song === "string" ? { song: v.song } : null;
  } catch {
    return null;
  }
}

export function startDemo(song: string): void {
  sessionStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify({ song }));
  localStorage.removeItem("hookEngine.scoreboard"); // a fresh run starts with an empty vote scoreboard
  window.dispatchEvent(new Event("hookdemo"));
}

export function endDemo(): void {
  sessionStorage.removeItem(DEMO_STORAGE_KEY);
  window.dispatchEvent(new Event("hookdemo"));
}

/** Arrow keys should not steal focus from text fields. */
export function isTyping(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
}

export const NEXT_KEYS = ["ArrowRight", "PageDown"];
export const PREV_KEYS = ["ArrowLeft", "PageUp"];
