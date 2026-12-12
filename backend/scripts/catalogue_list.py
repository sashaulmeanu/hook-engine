"""List an UNSELECTED catalogue of the label's songs to request audio for (metadata only).

    python scripts/catalogue_list.py [--top 400] [--min-views 100000]

Unlike scripts/shortlist.py this does NOT look at the "Most replayed" graph, so the songs are not
chosen for having a clear peak: a backtest on them is a fair sample of the catalogue. The only filters
are song length, an "Artist - Title" name, no live/remix/teaser uploads, and enough views for YouTube
to publish a heatmap at all. One upload per song (the most viewed). Nothing is downloaded.

Output: data/catalogue_global_records.md + data/raw/catalogue.json
"""
from __future__ import annotations

import csv
import json
import random
import re
import sys
import time
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from engine import config, heatmap  # noqa: E402
from scripts.shortlist import ARTISTS, SKIP, arg, vtype  # noqa: E402
from scripts.shortlist_split import song_key  # noqa: E402

STATE = config.DATA / "raw" / "catalogue.json"
OUT = config.DATA / "catalogue_global_records.md"
CACHE = config.DATA / "raw" / "catalogue_videos.json"
norm = lambda x: re.sub(r"[^a-z0-9]+", "", (x or "").lower())


def main() -> None:
    import yt_dlp

    top = int(arg("--top", "400"))
    min_views = int(arg("--min-views", "100000"))
    flat = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True, "skip_download": True})

    def get(url: str) -> list:
        for _ in range(3):
            try:
                return [e for e in (flat.extract_info(url, download=False).get("entries") or []) if e]
            except Exception:
                time.sleep(3)
        return []

    found: dict = {}
    cache = json.loads(CACHE.read_text()) if CACHE.exists() else {}
    for artist in ARTISTS:
        # the artist's own channel = the channel of the search hits whose name contains the artist
        hits = get(f"ytsearch15:{artist} official video")
        chans = {e.get("channel_id") for e in hits if e.get("channel_id") and norm(artist) in norm(e.get("channel"))}
        entries = list(hits)
        for cid in chans:
            time.sleep(random.uniform(0.8, 1.5))
            ups = get(f"https://www.youtube.com/channel/{cid}/videos")
            for e in ups:
                e.setdefault("channel", artist)
                e["_own"] = True
            entries += ups
        n0 = len(found)
        # channel listings carry no length or view count: read them per video (cached, metadata only)
        known = {song_key(e.get("title") or "") for e in entries if e.get("duration")}
        for e in entries:
            title = e.get("title") or ""
            if e.get("duration") or not e.get("id") or " - " not in title or any(w in title.lower() for w in SKIP):
                continue
            k = song_key(title)
            if not k or k in known:
                continue
            known.add(k)
            if e["id"] not in cache:
                try:
                    rec = heatmap.fetch_info(e["id"])
                    cache[e["id"]] = {"duration": rec.get("duration"), "views": rec.get("view_count") or 0}
                except Exception:
                    cache[e["id"]] = {"duration": None, "views": 0}
                CACHE.write_text(json.dumps(cache))
                time.sleep(random.uniform(0.7, 1.3))
            e["duration"], e["view_count"] = cache[e["id"]]["duration"], cache[e["id"]]["views"]
        for e in entries:
            title = e.get("title") or ""
            ch = norm(e.get("channel") or e.get("uploader"))
            if (not e.get("id") or e["id"] in found or not e.get("duration") or not 120 <= e["duration"] <= 330
                    or " - " not in title or any(w in title.lower() for w in SKIP)
                    or (e.get("view_count") or 0) < min_views
                    or not (e.get("_own") or norm(artist) in ch or "globalrecords" in ch)):
                continue
            found[e["id"]] = {"artist": artist, "title": title, "views": int(e["view_count"]),
                              "duration": float(e["duration"]), "type": vtype(title)}
        print(f"{artist}: {len(chans)} channel(s), {len(found) - n0} song upload(s)", flush=True)
        time.sleep(random.uniform(0.8, 1.5))
    STATE.write_text(json.dumps(found, indent=1, ensure_ascii=False))

    best: dict = {}
    for vid, r in found.items():
        k = song_key(r["title"])
        if k and (k not in best or r["views"] > best[k]["views"]):
            best[k] = dict(r, id=vid)
    have = set()
    if config.SONGS_CSV.exists():
        with open(config.SONGS_CSV, newline="") as f:
            have = {song_key("x - " + r["title"]) for r in csv.DictReader(f) if r["song_id"].startswith("gr-")}
    rows = sorted(best.values(), key=lambda r: -r["views"])[:top]
    todo = [r for r in rows if song_key(r["title"]) not in have]
    per = {}
    for r in todo:
        per[r["artist"]] = per.get(r["artist"], 0) + 1
    lines = ["# Global Records catalogue: songs to request audio for", "",
             f"{len(rows)} distinct songs from {len(per)} artists' own YouTube channels (public metadata only, nothing downloaded);",
             f"{len(rows) - len(todo)} are already in the dataset, {len(todo)} are listed below, most viewed first.",
             "NOT chosen by how clear the replay graph is: only by song length, an Artist - Title name, no live/remix",
             f"uploads, and at least {min_views:,} views (below that YouTube rarely publishes a replay graph).",
             "Ask the label to confirm each song is theirs. The audio must be the SAME recording as the linked upload",
             "(within 3 s of the listed length).", "",
             "Per artist: " + ", ".join(f"{a} {n}" for a, n in sorted(per.items(), key=lambda x: -x[1])), "",
             "| # | Song | Type | Length | Views | Link |", "|---|---|---|---|---|---|"]
    for n, r in enumerate(todo, 1):
        d = int(r["duration"])
        lines.append(f"| {n} | {re.sub(r'[|]', '/', r['title'])} | {r['type']} | {d // 60}:{d % 60:02d} | "
                     f"{r['views']:,} | https://www.youtube.com/watch?v={r['id']} |")
    OUT.write_text("\n".join(lines) + "\n")
    print(f"\n{len(found)} uploads -> {len(best)} distinct songs -> {len(todo)} listed in {OUT.name}")


if __name__ == "__main__":
    main()
