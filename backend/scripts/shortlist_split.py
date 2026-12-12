"""Split the usable shortlist into EASY and HARD songs (rule fixed before any model sees them).

    python scripts/shortlist_split.py [--n 30]

contrast = mean heatmap value inside the 15 s replay peak minus the song's median value.
EASY = highest contrast (the fans' favourite moment clearly stands out).
HARD = lowest contrast among usable labels (several moments come close).
One upload per song title; official audio / lyric preferred over music videos on ties.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
STATE = BACKEND / "data" / "raw" / "shortlist.json"
OUT = BACKEND / "data" / "shortlist_global_records.md"


def song_key(title: str) -> str:
    """Song title only (artist part dropped), so 'INNA - Up' and 'INNA x Sean Paul - Up' are one song."""
    base = title.split(" - ", 1)[-1]
    base = re.split(r"\s*[(\[|/]", base, maxsplit=1)[0]
    return re.sub(r"[^a-z0-9]+", "", base.lower())


def fmt(sec: float) -> str:
    return f"{int(sec) // 60}:{int(sec) % 60:02d}"


def table(rows) -> list:
    out = ["| # | Song | Type | Length | Views | Fans' peak | Contrast | Link |",
           "|---|---|---|---|---|---|---|---|"]
    for n, r in enumerate(rows, 1):
        title = r["title"].replace("|", "/")
        out.append(f"| {n} | {title} | {r['type']} | {fmt(r['duration'])} | {r['views']:,} | "
                   f"{fmt(r['peak_start'])} | {r['contrast']:.2f} | https://www.youtube.com/watch?v={r['id']} |")
    return out


def main() -> None:
    n = int(sys.argv[sys.argv.index("--n") + 1]) if "--n" in sys.argv else 30
    state = json.loads(STATE.read_text())
    import csv
    with open(BACKEND / "data" / "songs.csv", newline="") as f:
        have = {r["youtube_id"] for r in csv.DictReader(f)} | {""}
        f.seek(0)
        have_titles = {song_key(f"x - {r['title']}") for r in csv.DictReader(f)}
    best = {}
    for vid, r in state.items():
        if not r.get("usable"):
            continue
        r = dict(r, id=vid)
        k = song_key(r["title"])
        if vid in have or k in have_titles:
            continue                      # already in the dataset
        pref = (r["type"] != "music_video", r["views"])
        if k not in best or pref > (best[k]["type"] != "music_video", best[k]["views"]):
            best[k] = r
    rows = sorted(best.values(), key=lambda r: -r["contrast"])
    easy = rows[:n]
    hard = sorted(rows[n:], key=lambda r: r["contrast"])[:n]
    dropped = {}
    for r in state.values():
        if not r.get("usable"):
            dropped[r["reason"]] = dropped.get(r["reason"], 0) + 1

    lines = ["# Global Records songs for training: 30 easy + 30 hard", "",
             f"Checked {len(state)} YouTube uploads (metadata only, nothing downloaded); "
             f"{len(rows)} distinct songs have a usable replay peak.",
             "Usable = heatmap exists, 15 s peak not pinned to the start or end, graph not a ramp.",
             "Contrast = how far the peak stands above the song's typical level (0..1). "
             "Easy = highest contrast, hard = lowest contrast among usable songs.",
             "Bring the audio of the SAME recording (within 3 s of the listed length).", "",
             f"## Easy: the fans' favourite moment clearly stands out ({len(easy)})", ""] + table(easy) + [
             "", f"## Hard: several moments come close ({len(hard)})", ""] + table(hard) + [
             "", "Not usable: " + ", ".join(f"{v} {k}" for k, v in sorted(dropped.items(), key=lambda x: -x[1]))]
    OUT.write_text("\n".join(lines) + "\n")
    print(f"{len(rows)} usable songs -> easy {len(easy)}, hard {len(hard)} -> {OUT}")


if __name__ == "__main__":
    main()
