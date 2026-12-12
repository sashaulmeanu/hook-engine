"""Add audio files that are already on this machine to the dataset.

    python scripts/add_local_songs.py "/path/Artist - Title (Official Video).mp3" [more files...]

For each file: copy it into data/audio/, parse "Artist - Title" from the file name, find the
YouTube upload of that song (METADATA only: search + Most-replayed heatmap) whose duration is
within 3 s of the file, and add a row to data/songs.csv. Nothing is downloaded.

The audio is supplied by the team; its provenance is recorded in data/SOURCES_LOCAL.md.
"""
from __future__ import annotations

import csv
import os
import random
import re
import shutil
import sys
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from engine import config, heatmap  # noqa: E402

PREFIX = "gr-"


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower().replace("'", "")).strip("-")


def parse_name(stem: str):
    """'INNA x Sean Paul - Up (Official Video) 4' -> ('INNA x Sean Paul', 'Up', 'music_video')."""
    stem = re.sub(r"\s+\d+$", "", stem).strip()          # browser's duplicate counter
    low = stem.lower()
    vtype = "lyric" if "lyric" in low else ("music_video" if "video" in low else "official_audio")
    artist, _, rest = stem.partition(" - ")
    title = re.split(r"\s*[(\[_|]", rest or artist, maxsplit=1)[0].strip()
    return artist.strip(), title, vtype


def find_known(artist: str, title: str, dur: float):
    """Match against uploads already listed by scripts/shortlist.py / catalogue_list.py (no network)."""
    import json

    best = None
    for name in ("shortlist.json", "catalogue.json"):
        f = config.DATA / "raw" / name
        if not f.exists():
            continue
        for vid, r in json.loads(f.read_text()).items():
            yt = norm(r.get("title", ""))
            if (r.get("duration") and abs(float(r["duration"]) - dur) <= config.ALIGN_TOLERANCE_SEC
                    and norm(title) in yt and norm(re.split(r"\s+(?:x|feat\.?|&)\s+|,", artist)[0]) in yt
                    and (best is None or r.get("views", 0) > best["views"])):
                best = {"id": vid, "views": r.get("views", 0), "yt_title": r["title"],
                        "channel": r.get("artist", ""), "has_heatmap": r.get("reason") != "no heatmap"}
    return best


def find_upload(artist: str, title: str, dur: float):
    import yt_dlp

    known = find_known(artist, title, dur)
    if known or os.environ.get("NO_NETWORK"):
        return known
    flat = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True, "skip_download": True,
                             "socket_timeout": 20})
    res = flat.extract_info(f"ytsearch8:{artist} {title}", download=False)
    cands = [e for e in res.get("entries", []) if e and e.get("duration")
             and abs(e["duration"] - dur) <= config.ALIGN_TOLERANCE_SEC + 1
             and norm(title)[:8] in norm(e.get("title") or "")]
    cands.sort(key=lambda e: -(e.get("view_count") or 0))
    for e in cands[:3]:
        time.sleep(random.uniform(1.0, 2.0))
        try:
            rec = heatmap.fetch_info(e["id"])
        except Exception:
            continue
        if abs(rec["duration"] - dur) <= config.ALIGN_TOLERANCE_SEC:
            return {"id": e["id"], "views": rec.get("view_count"), "yt_title": e.get("title"),
                    "channel": e.get("channel"), "has_heatmap": bool(rec.get("heatmap"))}
    return None


def main() -> None:
    import soundfile as sf

    files = [Path(a) for a in sys.argv[1:]]
    if not files:
        sys.exit(__doc__)
    config.ensure_dirs()
    rows = {}
    if config.SONGS_CSV.exists():
        with open(config.SONGS_CSV, newline="") as f:
            rows = {r["song_id"]: r for r in csv.DictReader(f)}
    notes = []
    for src in files:
        if not src.is_file():
            print(f"skip (not a file): {src}")
            continue
        artist, title, vtype = parse_name(src.stem)
        sid = PREFIX + slug(f"{artist} {title}")
        dst = config.AUDIO_DIR / f"{sid}{src.suffix.lower()}"
        if not dst.exists():
            shutil.copy2(src, dst)
        info = sf.info(str(dst))
        dur = info.frames / float(info.samplerate)
        try:
            up = find_upload(artist, title, dur)
        except Exception as e:
            up = None
            print(f"{artist} - {title}: YouTube search failed ({str(e)[:80]})")
        rows[sid] = {"song_id": sid, "title": title, "artist": artist, "audio_file": dst.name,
                     "youtube_id": up["id"] if up else "", "video_type": vtype}
        print(f"{artist} - {title}: {dur:.0f}s, {vtype}, "
              + (f"YouTube {up['id']} ({up['views']:,} views, {up['channel']}, "
                 f"{'heatmap' if up['has_heatmap'] else 'NO heatmap'})" if up else "no aligned YouTube upload found"),
              flush=True)
        notes.append(f"- \"{title}\" {artist} (file: {src.name}"
                     + (f"; YouTube upload by {up['channel']}" if up else "") + ")")
        time.sleep(random.uniform(1.0, 2.0))

    with open(config.SONGS_CSV, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=config.SONG_COLUMNS)
        w.writeheader()
        w.writerows(sorted(rows.values(), key=lambda r: (r["artist"], r["song_id"])))

    doc = config.DATA / "SOURCES_LOCAL.md"
    head = ("# Locally supplied audio\n\n"
            "Global Records · used with permission (as stated by the team). The audio files were supplied by\n"
            "the team from their own machine. They are not Creative Commons and are not redistributed\n"
            "(data/audio/ is git-ignored). YouTube is queried for public metadata only.\n\n")
    old = doc.read_text().split("\n\n", 3)[-1].splitlines() if doc.exists() else []
    lines = sorted(set([ln for ln in old if ln.startswith("- ")] + notes))
    doc.write_text(head + "\n".join(lines) + "\n")
    print(f"\nsongs.csv now has {len(rows)} songs; provenance noted in {doc.name}")


if __name__ == "__main__":
    main()
