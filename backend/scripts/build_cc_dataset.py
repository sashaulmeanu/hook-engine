"""Build the Creative Commons dataset: audio from incompetech.com (CC BY 4.0), labels from YouTube metadata.

    python scripts/build_cc_dataset.py <probe.json> <pieces.json>

probe.json   title -> [{id, views, duration, has_heatmap, channel}]  (YouTube METADATA only)
pieces.json  the official incompetech catalogue (title, filename, length)

A track is kept only if some YouTube upload has a heatmap AND its duration is within
3 s of the official track length. Audio is downloaded ONLY from incompetech.com.
Writes data/audio/*.mp3, data/songs.csv and data/ATTRIBUTION.md. Re-runnable.
"""
from __future__ import annotations

import csv
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from engine import config  # noqa: E402

MP3_BASE = "https://incompetech.com/music/royalty-free/mp3-royaltyfree/"
UA = "Mozilla/5.0 (hackathon dataset builder)"


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")


def seconds(hms: str) -> float:
    parts = [float(p) for p in hms.split(":")]
    while len(parts) < 3:
        parts.insert(0, 0.0)
    return parts[0] * 3600 + parts[1] * 60 + parts[2]


def main() -> None:
    probe = json.loads(Path(sys.argv[1]).read_text())
    pieces = json.loads(Path(sys.argv[2]).read_text())
    by_title = {norm(p["title"]): p for p in pieces if p.get("title") and p.get("filename")}
    config.ensure_dirs()

    rows, skipped = [], []
    for title, cands in probe.items():
        piece = by_title.get(norm(title))
        if piece is None:
            skipped.append((title, "not in the incompetech catalogue under this title"))
            continue
        length = seconds(piece["length"])
        ok = [c for c in cands if c["has_heatmap"] and c.get("duration") is not None
              and abs(c["duration"] - length) <= config.ALIGN_TOLERANCE_SEC]
        if not ok:
            durs = [c["duration"] for c in cands if c["has_heatmap"]]
            skipped.append((title, f"no aligned upload with a heatmap (official {length:.0f}s, YouTube {durs})"))
            continue
        best = max(ok, key=lambda c: c.get("views") or 0)
        filename = urllib.parse.unquote(piece["filename"])
        out = config.AUDIO_DIR / f"{slug(piece['title'])}.mp3"
        if not (out.exists() and out.stat().st_size > 100_000):
            url = MP3_BASE + urllib.parse.quote(filename)
            try:
                req = urllib.request.Request(url, headers={"User-Agent": UA})
                with urllib.request.urlopen(req, timeout=60) as r:
                    ctype = r.headers.get("Content-Type", "")
                    data = r.read()
                is_mp3 = data[:3] == b"ID3" or (len(data) > 1 and data[0] == 0xFF and data[1] & 0xE0 == 0xE0)
                if not is_mp3 or len(data) < 100_000:
                    raise RuntimeError(f"unexpected response ({ctype}, {len(data)} bytes)")
                out.write_bytes(data)
                print(f"downloaded {out.name:<34} {len(data) / 1e6:5.1f} MB", flush=True)
                time.sleep(1.0)
            except Exception as e:
                skipped.append((title, f"download failed: {e}"))
                continue
        rows.append({
            "song_id": slug(piece["title"]), "title": piece["title"], "artist": "Kevin MacLeod",
            "audio_file": out.name, "youtube_id": best["id"], "video_type": "official_audio",
        })

    rows.sort(key=lambda r: r["song_id"])
    with open(config.SONGS_CSV, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=config.SONG_COLUMNS)
        w.writeheader()
        w.writerows(rows)

    lines = [
        "# Music attribution", "",
        "All audio in this dataset is by Kevin MacLeod (incompetech.com), downloaded from incompetech.com.",
        "Licensed under Creative Commons: By Attribution 4.0", "https://creativecommons.org/licenses/by/4.0/", "",
        "YouTube is used for public metadata only (the \"Most replayed\" heatmap); no audio or video is downloaded from it.",
        "", "## Tracks", "",
    ]
    lines += [f"- \"{r['title']}\" Kevin MacLeod (incompetech.com)" for r in rows]
    (config.DATA / "ATTRIBUTION.md").write_text("\n".join(lines) + "\n")

    print(f"\nkept {len(rows)} tracks -> {config.SONGS_CSV}")
    for t, why in skipped:
        print(f"skipped {t}: {why}")


if __name__ == "__main__":
    main()
