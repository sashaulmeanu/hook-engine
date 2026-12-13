"""Second YouTube uploads of the songs we score, to check the label itself (metadata only).

    python scripts/second_uploads.py            # search + fetch what is missing, then write the summary
    NO_NETWORK=1 python scripts/second_uploads.py   # only rebuild the summary from what is cached

For every in-scope song: search other uploads of the same recording (length within the alignment
tolerance of our audio, title contains the song title), fetch their "Most replayed" graph with the
same metadata-only call as the main label, and label it with the same code and quality rule.

HARD RULE: never downloads audio or video (yt-dlp skip_download / extract_flat only).

Writes data/raw/second_uploads.json:
    {"searched": {song_id: [youtube ids considered]},
     "songs": {song_id: {"youtube_id", "views", "peak_start", "agrees"}}}   # most-viewed usable second upload
"confirmed label" (rule fixed before looking at model results on the added songs, see engine/quality.py):
the two uploads put the 15 s replay peak in the same place by the reported hit rule.
"""
from __future__ import annotations

import json
import os
import random
import re
import sys
import time
import unicodedata
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from engine import config, heatmap, quality  # noqa: E402

OUT = config.DATA / "raw" / "second_uploads.json"
QUERIES = ["{artist} {title}", "{artist} {title} lyrics", "{artist} {title} audio",
           "{artist} {title} official video", "{title} {artist} versuri"]   # last two added 13 Dec (wider search)
MAX_FETCH = 10


def norm(s: str) -> str:
    s = "".join(c for c in unicodedata.normalize("NFKD", (s or "").lower()) if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", "", s)


def search(rec: dict, done: list) -> list:
    """Ids of other uploads worth fetching (most viewed first). One flat search per query."""
    import yt_dlp

    dur = float(rec["audio_duration"])
    flat = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True,
                             "skip_download": True, "socket_timeout": 20})
    found = {}
    for q in QUERIES:
        try:
            res = flat.extract_info("ytsearch10:" + q.format(**rec), download=False)
        except Exception:
            continue
        for e in res.get("entries", []) or []:
            if (e and e.get("duration") and e["id"] != (rec.get("youtube_id") or "")
                    and abs(e["duration"] - dur) <= config.ALIGN_TOLERANCE_SEC
                    and norm(rec["title"])[:8] in norm(e.get("title"))):
                found[e["id"]] = e.get("view_count") or 0
        time.sleep(random.uniform(0.5, 1.0))
    ids = sorted(found, key=lambda k: -found[k])
    return (list(done) + [i for i in ids if i not in done])[:MAX_FETCH]


def summarise(labels: dict, searched: dict) -> dict:
    from engine.backtest import hit_tolerance_sec

    songs = {}
    for sid, ids in searched.items():
        rec = labels[sid]
        dur = float(rec["audio_duration"])
        best = None
        for yid in ids:
            raw = heatmap.load_raw(yid)
            if not raw or not raw.get("heatmap") or abs(raw["duration"] - dur) > config.ALIGN_TOLERANCE_SEC:
                continue
            lab = heatmap.label_from_heatmap(raw["heatmap"], dur)
            if not lab:
                continue
            ok, _ = quality.label_quality({"audio_duration": dur, "replay_peak": lab["replay_peak"],
                                           "heatmap": lab["heatmap"]})
            if ok and (best is None or (raw.get("view_count") or 0) > best["views"]):
                best = {"youtube_id": yid, "views": raw.get("view_count") or 0,
                        "peak_start": float(lab["replay_peak"]["start"])}
        if best:
            if rec.get("replay_peak"):
                best["agrees"] = bool(abs(best["peak_start"] - float(rec["replay_peak"]["start"]))
                                      <= hit_tolerance_sec(dur))
            songs[sid] = best
    return songs


def main() -> None:
    labels = json.loads(config.LABELS_JSON.read_text())["songs"]
    doc = json.loads(OUT.read_text()) if OUT.exists() else {"searched": {}, "queries": {}}
    searched, qdone = doc.get("searched", {}), doc.get("queries", {})
    # parallel workers (SHARD=i/N) each write their own file; every run merges them back in first
    for f in sorted(OUT.parent.glob("second_uploads.shard*.json")):
        d = json.loads(f.read_text())
        for sid, ids_ in d.get("searched", {}).items():
            if d.get("queries", {}).get(sid, 0) >= qdone.get(sid, 0):
                searched[sid], qdone[sid] = ids_, d["queries"][sid]
    shard = os.environ.get("SHARD")
    out_file = OUT if not shard else OUT.parent / f"second_uploads.shard{shard.split('/')[0]}.json"
    ids = [s for s, r in labels.items() if r.get("status") == "labelled" and quality.in_scope(s, r)[0]]
    # supplied pop songs whose own graph is unusable (ramp, pinned peak, no graph, no upload found):
    # a second upload with a usable graph gives them a label. They were never used to train or choose
    # anything, so the final model can be scored on them as extra held-out songs (engine.backtest).
    rescue = [s for s, r in labels.items() if s.startswith(quality.TRAIN_PREFIX) and s not in ids
              and r.get("audio_duration")]
    if not os.environ.get("NO_NETWORK"):
        for i, sid in enumerate(ids + rescue, 1):
            if qdone.get(sid) == len(QUERIES):
                continue
            if shard and (i % int(shard.split("/")[1])) != int(shard.split("/")[0]):
                continue
            searched[sid] = search(labels[sid], searched.get(sid, []))
            heatmap.fetch_all(searched[sid])
            qdone[sid] = len(QUERIES)
            out_file.write_text(json.dumps({"searched": searched, "queries": qdone, "songs": doc.get("songs", {})}, indent=1))
            print(f"[second] {i}/{len(ids) + len(rescue)} {sid}: {len(searched[sid])} other upload(s)", flush=True)
    if shard:
        return   # the merge + summary run is the plain one (NO_NETWORK=1)
    songs = summarise(labels, {s: v for s, v in searched.items() if s in ids})
    rescued = summarise(labels, {s: v for s, v in searched.items() if s in rescue})
    OUT.write_text(json.dumps({"searched": searched, "queries": qdone, "songs": songs, "rescued": rescued}, indent=1))
    print(f"[second] {len(rescued)} of {len(rescue)} songs without a usable graph of their own get a label "
          f"from a second upload")
    agree = sum(s["agrees"] for s in songs.values())
    print(f"[second] {len(songs)} of {len(ids)} songs have a second usable upload; "
          f"the two uploads agree on {agree} ({agree / max(len(songs), 1):.0%})")


if __name__ == "__main__":
    main()
