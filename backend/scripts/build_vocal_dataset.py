"""Add vocal Creative Commons songs to the dataset (Josh Woodward CC BY 4.0, Kellee Maize CC BY 3.0).

    python scripts/build_vocal_dataset.py

Audio comes ONLY from the artists' official distribution points:
  Josh Woodward  -> joshwoodward.com song pages (direct MP3)
  Kellee Maize   -> archive.org mirrors of her CC BY albums on Free Music Archive
YouTube is used for METADATA only (search + Most-replayed heatmap).

For each title: read the official duration from the source's own metadata, find the
most-viewed YouTube upload whose duration is within 3 s and that has a heatmap, and only
then download the official file. Songs without such an upload are never downloaded. Merges into data/songs.csv; rewrites
data/ATTRIBUTION.md. Resumable: decisions are cached in data/raw/vocal_probe.json.
"""
from __future__ import annotations

import csv
import json
import random
import re
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from engine import config, heatmap  # noqa: E402

UA = "Mozilla/5.0 (hackathon dataset builder)"
STATE = config.DATA / "raw" / "vocal_probe.json"

JOSH = ["I'm Letting Go", "I'll Be Right Behind You, Josephine", "California Lullabye", "Crazy Glue",
        "Goodbye to Spring", "Do Not Go Gentle", "Learn to Fly", "Shot Down", "Memory Replaced",
        "Follow the Road", "The Maze", "I Will Not Let You Let Me Down", "Cherubs", "Revolution Now",
        "Let It In", "She Dreams in Blue", "Gallows Hill", "Coffee", "This Is Everything",
        "Home Improvement", "Swansong", "Airplane Mode", "Invisible Light", "Stickybee"]
KELLEE_ITEMS = ["Integration-13250", "Owl_Time-13247", "Age_of_Feminine-13285", "Aligned_Archetype-13248"]
KELLEE = ["L'Outro", "Hasta Abajo", "Revival", "Choose a New World", "Third Eye", "Big Plans", "Yesterday",
          "Dancing With Lightning", "Something Sacred", "Mind Right", "In Tune", "Google Female Rapper",
          "City of Champions", "Pre-Fall", "Future"]

LICENCES = {
    "Kevin MacLeod": ("incompetech.com", "Creative Commons: By Attribution 4.0", "https://creativecommons.org/licenses/by/4.0/"),
    "Josh Woodward": ("joshwoodward.com", "Creative Commons Attribution 4.0", "https://creativecommons.org/licenses/by/4.0/"),
    "Kellee Maize": ("archive.org mirror of Free Music Archive", "Creative Commons Attribution 3.0", "https://creativecommons.org/licenses/by/3.0/"),
}


def norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", s.lower())


def slug(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", s.lower().replace("'", "")).strip("-")


def http(url: str, timeout: int = 90) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def is_mp3(data: bytes) -> bool:
    return len(data) > 100_000 and (data[:3] == b"ID3" or (data[0] == 0xFF and data[1] & 0xE0 == 0xE0))


def josh_source(title: str):
    """(mp3 url, listed duration in seconds) from the official song page, or None."""
    page_slug = re.sub(r"[^A-Za-z0-9]+", "", title.replace("'", "").title().replace(" ", ""))
    for cand in dict.fromkeys([page_slug, re.sub(r"[^A-Za-z0-9]+", "", title.replace("'", ""))]):
        try:
            html = http(f"https://www.joshwoodward.com/song/{cand}", 30).decode("utf-8", "replace")
        except Exception:
            continue
        m = [u for u in re.findall(r"/mp3/[A-Za-z0-9_\-/%.]+?\.mp3", html) if "NoVox" not in u]
        d = re.search(r"\b(\d{1,2}):([0-5]\d)\b", html)
        if m and d:
            return "https://www.joshwoodward.com" + m[0], int(d.group(1)) * 60 + int(d.group(2))
    return None


def kellee_index() -> dict:
    idx = {}
    for item in KELLEE_ITEMS:
        try:
            meta = json.loads(http(f"https://archive.org/metadata/{item}", 60))
        except Exception as e:
            print(f"archive.org metadata failed for {item}: {e}", flush=True)
            continue
        for f in meta.get("files", []):
            if f.get("name", "").lower().endswith(".mp3") and f.get("title") and "64kb" not in f["name"].lower():
                try:
                    length = float(f.get("length") or 0)
                except ValueError:
                    continue
                if length > 0:
                    idx.setdefault(norm(f["title"]), ("https://archive.org/download/%s/%s"
                                                      % (item, urllib.parse.quote(f["name"])), length))
    return idx


def find_upload(artist: str, title: str, dur: float):
    import yt_dlp

    flat = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True, "skip_download": True})
    res = flat.extract_info(f"ytsearch8:{artist} {title}", download=False)
    key = norm(title)[:8]
    cands = [e for e in res.get("entries", []) if e and e.get("duration")
             and abs(e["duration"] - dur) <= config.ALIGN_TOLERANCE_SEC + 1
             and key in norm(e.get("title") or "")]
    cands.sort(key=lambda e: -(e.get("view_count") or 0))
    for e in cands[:2]:
        time.sleep(random.uniform(1.0, 2.0))
        try:
            rec = heatmap.fetch_info(e["id"])
        except Exception:
            continue
        if rec.get("heatmap") and abs(rec["duration"] - dur) <= config.ALIGN_TOLERANCE_SEC:
            t = (e.get("title") or "").lower()
            vtype = "lyric" if "lyric" in t else ("music_video" if "video" in t else "official_audio")
            return {"id": e["id"], "views": rec.get("view_count"), "yt_title": e.get("title"), "video_type": vtype}
    return None


def main() -> None:
    import soundfile as sf

    config.ensure_dirs()
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    kidx = kellee_index()
    jobs = [("Josh Woodward", t) for t in JOSH] + [("Kellee Maize", t) for t in KELLEE]
    for n, (artist, title) in enumerate(jobs, 1):
        sid = slug(("jw " if artist.startswith("Josh") else "km ") + title)
        if sid in state:
            continue
        out = config.AUDIO_DIR / f"{sid}.mp3"
        try:
            # cheap checks first: official duration from metadata, then YouTube; download only if it will be kept
            src = josh_source(title) if artist.startswith("Josh") else kidx.get(norm(title))
            if not src:
                state[sid] = {"keep": False, "why": "no official file found for this title"}
            else:
                url, listed = src
                up = find_upload(artist, title, float(listed))
                if not up:
                    state[sid] = {"keep": False, "why": f"no aligned YouTube upload with a heatmap ({listed:.0f}s)"}
                else:
                    if not out.exists():
                        data = http(url, 300)
                        if not is_mp3(data):
                            raise RuntimeError("response is not an MP3")
                        out.write_bytes(data)
                    info = sf.info(str(out))
                    dur = info.frames / float(info.samplerate)
                    state[sid] = {"keep": True, "artist": artist, "title": title, "source_url": url,
                                  "duration": round(dur, 1), **up}
        except Exception as e:
            print(f"{n}/{len(jobs)} {artist} - {title}: ERROR {str(e)[:120]} (will retry next run)", flush=True)
            continue
        s = state[sid]
        print(f"{n}/{len(jobs)} {artist} - {title}: "
              + (f"KEEP {s['views']} views, {s['duration']}s, {s['video_type']}" if s["keep"] else f"drop: {s['why']}"),
              flush=True)
        STATE.write_text(json.dumps(state, indent=1))
        time.sleep(random.uniform(1.0, 2.0))

    # merge into songs.csv
    rows = {}
    if config.SONGS_CSV.exists():
        with open(config.SONGS_CSV, newline="") as f:
            rows = {r["song_id"]: r for r in csv.DictReader(f)}
    for sid, s in state.items():
        if s["keep"]:
            rows[sid] = {"song_id": sid, "title": s["title"], "artist": s["artist"], "audio_file": f"{sid}.mp3",
                         "youtube_id": s["id"], "video_type": s["video_type"]}
    with open(config.SONGS_CSV, "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=config.SONG_COLUMNS)
        w.writeheader()
        w.writerows(sorted(rows.values(), key=lambda r: (r["artist"], r["song_id"])))

    lines = ["# Music attribution", "",
             "YouTube is used for public metadata only (the \"Most replayed\" heatmap); "
             "no audio or video is downloaded from it.", ""]
    for artist, (src, lic, url) in LICENCES.items():
        mine = [r for r in rows.values() if r["artist"] == artist]
        if not mine:
            continue
        lines += [f"## {artist}", "", f"Source: {src}", f"Licensed under {lic}", url, ""]
        lines += [f"- \"{r['title']}\" {artist}" + (" (incompetech.com)" if artist == "Kevin MacLeod" else "")
                  for r in sorted(mine, key=lambda r: r["title"])]
        lines.append("")
    (config.DATA / "ATTRIBUTION.md").write_text("\n".join(lines))
    kept = sum(1 for s in state.values() if s["keep"])
    print(f"\nvocal songs kept: {kept} of {len(state)} decided; songs.csv now has {len(rows)} songs")


if __name__ == "__main__":
    main()
