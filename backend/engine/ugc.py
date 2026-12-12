"""Fan-made short videos (UGC) that use a song: YouTube search METADATA only.

    python -m engine.ugc            # every song in songs.csv, resumable
    python -m engine.ugc --force    # refetch
    python -m engine.ugc --summaries   # re-filter cached videos + recompute formats / hashtags, no network

Nothing is downloaded: one flat search per song, we keep id / title / channel / views / duration
of short videos that are not on the artist's own channel. Results are real YouTube search
results at fetch time, cached in data/cache/ugc/{song_id}.json so the API serves them offline.
"""
from __future__ import annotations

import json
import random
import re
import sys
import time
from datetime import datetime, timezone
from typing import List

from . import config

UGC_DIR = config.CACHE / "ugc"
MAX_SECONDS = 90          # short-form only (Shorts / TikTok-style)
MIN_VIEWS = 100
KEEP = 6


def _norm(s: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (s or "").lower())


SKIP_WORDS = ("lyric", "official", "audio", "hour", "vietsub", "karaoke", "instrumental", "remix",
              "nightcore", "8d", "full album", "playlist",
              "radio", "live la", "live at", "live @", "concert", "unplugged")   # broadcasts, not fans


def lead_artist(artist: str) -> str:
    return re.split(r"\s+(?:x|feat\.?|ft\.?|&|,)\s+", artist, flags=re.I)[0].strip()


def keep(item: dict, artist: str, title: str, max_seconds: float = MAX_SECONDS) -> bool:
    """Is this video a short fan-made clip of THIS song? (title / channel / views / duration only)"""
    lead = _norm(lead_artist(artist))
    key = _norm(title)[:12]
    name = item.get("title") or ""
    low, n = name.lower(), _norm(name)
    if not item.get("duration") or item["duration"] > max_seconds:
        return False                                   # short-form only
    if int(item.get("views") or 0) < MIN_VIEWS:
        return False                                   # too small to say anything about fans
    if lead and lead in _norm(item.get("channel")):
        return False                                   # the artist's own channel is not UGC
    if any(w in low for w in SKIP_WORDS):
        return False                                   # re-uploads, lyric videos, remixes
    if key not in n:
        return False                                   # must name the song
    if lead not in n:
        return False                                   # artist must be named: titles like "Memories" are not unique
    return True


def search(artist: str, title: str) -> List[dict]:
    import yt_dlp

    ydl = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True, "skip_download": True})
    lead_name = lead_artist(artist)
    seen, out = set(), []
    # several phrasings: one long query often returns nothing
    for q in (f"{lead_name} {title} #shorts", f"{lead_name} {title} dance", f"{lead_name} {title} cover",
              f"{lead_name} {title} dance challenge", f"{lead_name} {title} choreography"):
        try:
            res = ydl.extract_info(f"ytsearch20:{q}", download=False)
        except Exception:
            continue
        for e in res.get("entries") or []:
            if not e or not e.get("id") or e["id"] in seen:
                continue
            item = {"videoId": e["id"], "title": (e.get("title") or "").strip(),
                    "channel": e.get("channel") or e.get("uploader") or "",
                    "views": int(e.get("view_count") or 0), "duration": round(float(e.get("duration") or 0), 1),
                    "url": f"https://www.youtube.com/watch?v={e['id']}"}
            if keep(item, artist, title):
                seen.add(e["id"])
                out.append(item)
        time.sleep(random.uniform(0.8, 1.5))
    out.sort(key=lambda r: -r["views"])
    return out[:KEEP]


FORMATS = {                     # what fans make with the song, read from their video titles
    "dance": ("dance", "choreo", "dans", "coregraf", "workshop", "zumba", "tutorial"),
    "challenge": ("challenge", "trend", "tiktok"),
    "fitness": ("zumba", "workout", "fitness", "line dance", "cardio", "aerobic", "shuffle"),
    "cover": ("cover", "piano", "guitar", "acoustic", "acustic", "violin", "sax", "acapella", "karaoke"),
    "lip-sync / edit": ("edit", "lip", "pov", "aesthetic", "slowed", "sped up", "reverb"),
    "live / reaction": ("live", "react", "concert", "x factor", "vocea", "voice"),
}
TEMPLATE_FOR = {"dance": "beat", "challenge": "beat", "lip-sync / edit": "beat", "fitness": "beat",
                "cover": "lyrics", "live / reaction": "lyrics"}


def summarise(items: List[dict]) -> dict:
    """Formats fans use (by views) and the hashtags they put in titles. Metadata only."""
    views = {k: 0 for k in FORMATS}
    tags = {}
    for it in items:
        low = it["title"].lower()
        for k, words in FORMATS.items():
            if any(w in low for w in words):
                views[k] += it["views"]
        for t in re.findall(r"#\w+", it["title"]):
            tags[t.lower()] = tags.get(t.lower(), 0) + it["views"] + 1
    ranked = [k for k, v in sorted(views.items(), key=lambda x: -x[1]) if v > 0]
    return {"formats": [{"format": k, "views": views[k]} for k in ranked],
            "suggestedTemplate": TEMPLATE_FOR[ranked[0]] if ranked else "lyrics",
            "hashtags": [t for t, _ in sorted(tags.items(), key=lambda x: -x[1])
                         if t not in ("#shorts", "#short", "#youtube", "#viral")][:6]}


def path(song_id: str):
    return UGC_DIR / f"{song_id}.json"


def fetch_song(song_id: str, artist: str, title: str) -> dict:
    UGC_DIR.mkdir(parents=True, exist_ok=True)
    rec = {"songId": song_id, "source": "YouTube search (metadata only)",
           "fetchedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
           "items": search(artist, title)}
    rec["summary"] = summarise(rec["items"])
    tmp = path(song_id).with_suffix(".tmp")
    tmp.write_text(json.dumps(rec, indent=1, ensure_ascii=False))
    tmp.replace(path(song_id))
    return rec


def resummarise() -> int:
    """Re-apply keep() and refresh the summary in every cached file, without searching again."""
    songs = {r.song_id: r for r in config.load_songs().itertuples(index=False)}
    n = 0
    for f in sorted(UGC_DIR.glob("*.json")):
        rec = json.loads(f.read_text())
        s = songs.get(f.stem)
        if s is not None:
            rec["items"] = [it for it in rec.get("items", []) if keep(it, s.artist, s.title)]
        rec["summary"] = summarise(rec.get("items", []))
        tmp = f.with_suffix(".tmp")
        tmp.write_text(json.dumps(rec, indent=1, ensure_ascii=False))
        tmp.replace(f)
        n += 1
    return n


def main() -> None:
    if "--summaries" in sys.argv:
        print(f"[ugc] summaries refreshed for {resummarise()} song(s)")
        return
    force = "--force" in sys.argv
    songs = config.load_songs()
    done = failed = 0
    for i, s in enumerate(songs.itertuples(index=False), 1):
        if path(s.song_id).exists() and not force:
            done += 1
            continue
        try:
            rec = fetch_song(s.song_id, s.artist, s.title)
            done += 1
            print(f"{i}/{len(songs)} {s.artist} - {s.title}: {len(rec['items'])} fan video(s)", flush=True)
        except Exception as e:
            failed += 1
            print(f"{i}/{len(songs)} {s.artist} - {s.title}: FAILED {str(e)[:90]}", flush=True)
        time.sleep(random.uniform(1.0, 2.0))
    print(f"[ugc] done. cached={done} failed={failed} -> {UGC_DIR}")


if __name__ == "__main__":
    main()
