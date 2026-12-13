"""Fan activity per market (RO, PL, TR, BG): YouTube search METADATA only, nothing downloaded.

    python -m engine.markets [song_id ...]      # default: songs that have clip captions (gr- songs)
    python -m engine.markets --force

For each song and market we search in the market's language ("<artist> <title> taniec" for PL ...),
keep short fan clips of THIS song (same filter as engine.ugc), and attribute a video to a market by
the script / letters of its title (ł ą ę → PL, ğ ı ş → TR, ă ș ț → RO, Cyrillic → BG*).
*Cyrillic cannot separate Bulgarian from Russian or Ukrainian, so the BG column says "Cyrillic".

The recommendation per market is a rule over those counts, written here, not a model:
template from the formats fans in that market use, caption language = market language,
hashtags = the ones fans in that market already use + song + artist.
Output: data/cache/markets/{song_id}.json, served by GET /songs/{id}/markets.
"""
from __future__ import annotations

import json
import os
import random
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

from . import config, ugc

MARKETS_DIR = config.CACHE / "markets"

MARKETS: Dict[str, dict] = {
    "RO": {"name": "Romania", "lang": "ro", "label": "Romanian",
           "queries": ("dans", "cover", "coregrafie"), "letters": "ăâîșşțţ"},
    "PL": {"name": "Poland", "lang": "pl", "label": "Polish",
           "queries": ("taniec", "cover", "układ"), "letters": "ąćęłńśźż"},
    "TR": {"name": "Turkey", "lang": "tr", "label": "Turkish",
           "queries": ("dans", "cover", "koreografi"), "letters": "ğı"},
    "BG": {"name": "Bulgaria", "lang": "bg", "label": "Cyrillic (BG / RU / UA)",
           "queries": ("танц", "кавър", "хореография"), "letters": ""},
}
LOCAL_FORMAT_WORDS = {   # local words for formats, added to engine.ugc.FORMATS
    "dance": ("taniec", "tańcz", "układ", "koreografi", "танц", "хореограф", "dans"),
    "cover": ("кавър", "кавер", "piano", "pian", "gitar", "акустич"),
}


FAN_MAX_SECONDS = 360   # market analysis counts every fan video (Zumba / line-dance classes run long)
UNIQUE_WORDS = {"PL": ("taniec", "tańcz", "układ", "piosenk", ".pl"), "TR": ("koreografi", "şarkı", "sarki"),
                "RO": ("coregrafie", "melodie", "piesa"), "BG": ()}



def _frontend() -> Path:
    """The Next.js app: frontend/ in the repo; FRONTEND_DIR overrides (e.g. a separate checkout)."""
    return Path(os.environ.get("FRONTEND_DIR", config.BACKEND.parent / "frontend"))

def market_of(title: str) -> str:
    """Market a video title most likely comes from, by its letters or a word only that language uses."""
    if re.search(r"[Ѐ-ӿ]", title):
        return "BG"
    if "İ" in title:                      # Turkish dotted capital I
        return "TR"
    low = title.lower()
    for code, words in UNIQUE_WORDS.items():
        if any(w in low for w in words):
            return code
    for code in ("PL", "TR", "RO"):       # ğ ı are Turkish only; ş ç are shared, so they decide nothing
        if any(ch in low for ch in MARKETS[code]["letters"]):
            return code
    return ""


def fmt_of(title: str) -> List[str]:
    low = title.lower()
    out = [k for k, words in ugc.FORMATS.items() if any(w in low for w in words)]
    out += [k for k, words in LOCAL_FORMAT_WORDS.items() if k not in out and any(w in low for w in words)]
    return out


def search_market(artist: str, title: str, code: str) -> List[dict]:
    import yt_dlp

    ydl = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True, "skip_download": True})
    lead = ugc.lead_artist(artist)
    seen, out = set(), []
    for word in MARKETS[code]["queries"]:
        try:
            res = ydl.extract_info(f"ytsearch15:{lead} {title} {word}", download=False)
        except Exception:
            continue
        for e in res.get("entries") or []:
            if not e or not e.get("id") or e["id"] in seen:
                continue
            item = {"videoId": e["id"], "title": (e.get("title") or "").strip(),
                    "channel": e.get("channel") or e.get("uploader") or "",
                    "views": int(e.get("view_count") or 0), "duration": round(float(e.get("duration") or 0), 1),
                    "url": f"https://www.youtube.com/watch?v={e['id']}"}
            if ugc.keep(item, artist, title, max_seconds=FAN_MAX_SECONDS):
                seen.add(e["id"])
                out.append(item)
        time.sleep(random.uniform(0.8, 1.5))
    return out


def analyse(song_id: str, artist: str, title: str, videos: List[dict]) -> dict:
    """Per-market counts, formats, hashtags and a rule-based recommendation."""
    by_market = {code: [] for code in MARKETS}
    unknown = []
    for v in videos:
        code = market_of(v["title"]) or v.get("searchedIn", "")
        # a video found by a local-language query but with no local letters stays "unattributed"
        (by_market[code] if code and market_of(v["title"]) else unknown).append(v)
    song_tag = "#" + re.sub(r"[^a-z0-9]+", "", title.lower())
    artist_tag = "#" + re.sub(r"[^a-z0-9]+", "", ugc.lead_artist(artist).lower())
    markets = []
    for code, info in MARKETS.items():
        vs = sorted(by_market[code], key=lambda v: -v["views"])
        fviews: Dict[str, int] = {}
        tags: Dict[str, int] = {}
        for v in vs:
            for f in fmt_of(v["title"]):
                fviews[f] = fviews.get(f, 0) + v["views"]
            for t in re.findall(r"#\w+", v["title"]):
                if t.lower() not in ("#shorts", "#short", "#youtube", "#viral"):
                    tags[t.lower()] = tags.get(t.lower(), 0) + v["views"] + 1
        formats = [{"format": f, "views": n} for f, n in sorted(fviews.items(), key=lambda x: -x[1])]
        top = formats[0]["format"] if formats else None
        local_tags = [t for t, _ in sorted(tags.items(), key=lambda x: -x[1])][:4]
        markets.append({
            "code": code, "name": info["name"], "language": info["lang"], "scriptLabel": info["label"],
            "fanVideos": len(vs), "fanViews": sum(v["views"] for v in vs),
            "formats": formats, "topVideos": vs[:3],
            "recommendation": {
                "template": ugc.TEMPLATE_FOR.get(top, "lyrics") if top else "lyrics",
                "why": (f"fans in {info['name']} mostly post {top} clips" if top else
                        f"no fan clips found for {info['name']} yet: start with the lyrics template"),
                "captionLanguage": info["lang"],
                "hashtags": list(dict.fromkeys([song_tag, artist_tag] + local_tags))[:6],
            },
        })
    # all fan clips, whatever their market: the fallback when a market has no local evidence
    gviews: Dict[str, int] = {}
    for v in videos:
        for f in fmt_of(v["title"]):
            gviews[f] = gviews.get(f, 0) + v["views"]
    gformats = [{"format": f, "views": n} for f, n in sorted(gviews.items(), key=lambda x: -x[1])]
    gtop = gformats[0]["format"] if gformats else None
    for m in markets:
        if not m["formats"] and gtop:
            m["recommendation"]["template"] = ugc.TEMPLATE_FOR.get(gtop, "lyrics")
            m["recommendation"]["why"] = (f"no local fan clips found for {m['name']} yet; fans elsewhere "
                                          f"mostly post {gtop} clips")
    markets.sort(key=lambda m: -m["fanViews"])
    return {"songId": song_id, "source": "YouTube search (metadata only)",
            "fetchedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "markets": markets, "unattributed": len(unknown),
            "global": {"fanVideos": len(videos), "fanViews": sum(v["views"] for v in videos), "formats": gformats,
                       "topVideos": sorted(videos, key=lambda v: -v["views"])[:3]},
            "note": "Market = letters in the fan video's title; Cyrillic covers BG, RU and UA."}


def path(song_id: str):
    return MARKETS_DIR / f"{song_id}.json"


def fetch_song(song_id: str, artist: str, title: str) -> dict:
    MARKETS_DIR.mkdir(parents=True, exist_ok=True)
    videos, seen = [], set()
    for code in MARKETS:
        for v in search_market(artist, title, code):
            if v["videoId"] not in seen:
                seen.add(v["videoId"])
                videos.append(dict(v, searchedIn=code))
    # the general fan videos from engine.ugc count too (they may carry local letters)
    if ugc.path(song_id).exists():
        for v in json.loads(ugc.path(song_id).read_text()).get("items", []):
            if v["videoId"] not in seen:
                seen.add(v["videoId"])
                videos.append(v)
    rec = analyse(song_id, artist, title, videos)
    tmp = path(song_id).with_suffix(".tmp")
    tmp.write_text(json.dumps(rec, indent=1, ensure_ascii=False))
    tmp.replace(path(song_id))
    return rec


def default_ids() -> List[str]:
    """Songs that have clip captions in the frontend (the ones we make content for), else all gr- songs."""
    caps = Path(os.environ.get("CAPTIONS_DIR", _frontend() / "data" / "captions"))
    ids = sorted(p.stem for p in caps.glob("gr-*.json")) if caps.exists() else []
    return ids or [s for s in config.load_songs()["song_id"] if s.startswith("gr-")]


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    force = "--force" in sys.argv
    songs = config.load_songs().set_index("song_id")
    ids = args or default_ids()
    for i, sid in enumerate(ids, 1):
        if sid not in songs.index:
            print(f"{i}/{len(ids)} {sid}: unknown song")
            continue
        if path(sid).exists() and not force:
            continue
        s = songs.loc[sid]
        try:
            rec = fetch_song(sid, s["artist"], s["title"])
            top = ", ".join(f"{m['code']} {m['fanVideos']}" for m in rec["markets"] if m["fanVideos"])
            print(f"{i}/{len(ids)} {s['artist']} - {s['title']}: {top or 'no local fan clips'}", flush=True)
        except Exception as e:
            print(f"{i}/{len(ids)} {sid}: FAILED {str(e)[:80]}", flush=True)
    print(f"[markets] done -> {MARKETS_DIR}")


if __name__ == "__main__":
    main()
