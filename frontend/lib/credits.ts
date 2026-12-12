// Music credits. CC BY songs must credit the artist (source: the backend's data/ATTRIBUTION.md,
// copied to /public/ATTRIBUTION.md); Global Records songs are used with the label's permission.

export type Credit = {
  /** Heading on /credits: the artist, or the label for licensed catalogue songs. */
  name: string;
  /** Artist names as they appear on songs (matched case-insensitively). */
  artists: string[];
  source: string;
  licence: string;
  url?: string;
};

export const CREDITS: Credit[] = [
  {
    name: "Global Records",
    // Mirrors the backend's data/SOURCES_LOCAL.md ("used with permission, as stated by the team").
    artists: [
      "AMI", "ANTONIA", "ANTONIA feat. Erik Frank", "Alina Eremia", "Alina Eremia x Oscar", "Carla's Dreams",
      "DJ PROJECT feat. AMI", "DJ PROJECT feat. Andia", "DJ Project", "EMAA", "INNA", "INNA feat. Play & Win",
      "INNA x Sean Paul", "INNA x florianrus", "Irina Rimes", "Minelli", "Minelli x R3HAB", "Olivia Addams",
      "Roxen x RAVA", "Dharia",
    ],
    source: "globalrecords.com",
    licence: "Used with permission",
    url: "https://globalrecords.com/",
  },
  { name: "Kevin MacLeod", artists: ["Kevin MacLeod"], source: "incompetech.com", licence: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  { name: "Josh Woodward", artists: ["Josh Woodward"], source: "joshwoodward.com", licence: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
  { name: "Kellee Maize", artists: ["Kellee Maize"], source: "Free Music Archive (archive.org mirror)", licence: "CC BY 3.0", url: "https://creativecommons.org/licenses/by/3.0/" },
];

const byArtist = new Map(CREDITS.flatMap((c) => c.artists.map((a) => [a.toLowerCase(), c] as const)));

/**
 * The credit for a song, or null when no licence or permission is on file.
 * Every "gr-" song comes from the team's Global Records files (backend data/SOURCES_LOCAL.md,
 * "used with permission"), so new artists in that set are covered without listing them here.
 */
export function creditFor(artist: string, songId?: string): Credit | null {
  const byName = byArtist.get(artist.trim().toLowerCase());
  if (byName) return byName;
  return songId?.startsWith("gr-") ? (CREDITS.find((c) => c.name === "Global Records") ?? null) : null;
}
