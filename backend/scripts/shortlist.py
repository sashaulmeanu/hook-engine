"""Shortlist songs whose YouTube "Most replayed" graph has a CLEAR peak (metadata only).

    python scripts/shortlist.py [--top 200]

Searches each artist's own uploads (flat, no downloads), keeps song-length videos, reads the heatmap of
the most viewed ones and applies a label-quality rule that is FIXED here, before any model sees
these songs:

    usable  =  a heatmap exists
           and the 15 s replay peak is not pinned (within 2 s) to the first or last allowed position
           and the graph is not a near-monotone ramp (|corr(time, value)| <= 0.8)

Output: data/shortlist_global_records.md (songs to bring audio for) + data/raw/shortlist.json.
"""
from __future__ import annotations

import json
import random
import re
import sys
import time
from pathlib import Path

import numpy as np

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
from engine import config, heatmap  # noqa: E402

STATE = config.DATA / "raw" / "shortlist.json"
OUT = config.DATA / "shortlist_global_records.md"
EDGE_SEC = 2.0
MAX_RAMP = 0.8
SKIP = ("live", "remix", "making of", "behind", "teaser", "trailer", "interview", "session", "concert",
        "karaoke", "instrumental", "mix", "playlist", "reaction", "vlog", "episode", "podcast", "#shorts")


# Artists the label's own YouTube mixes feature, plus its best-known acts. The team confirms the label.
ARTISTS = ["INNA", "Carla's Dreams", "Irina Rimes", "ANTONIA", "Minelli", "The Motans", "Alina Eremia",
           "Erika Isac", "Ursaru", "EMAA", "florianrus", "DJ Project", "Roxen", "Olivia Addams", "Gran Error",
           "AMI", "Nicole Cherry", "WRS"]


def arg(name: str, default: str) -> str:
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else default


def vtype(title: str) -> str:
    low = title.lower()
    if "lyric" in low or "versuri" in low:
        return "lyric"
    if "audio" in low or "visualizer" in low:
        return "official_audio"
    return "music_video"


def quality(segments, duration: float) -> dict:
    lab = heatmap.label_from_heatmap(segments, duration)
    t = np.array([p["t"] for p in lab["heatmap"]])
    v = np.array([p["v"] for p in lab["heatmap"]])
    lo = config.IGNORE_START_SEC
    hi = duration - config.IGNORE_END_SEC - config.WINDOW_SEC
    m = (t >= lo) & (t <= duration - config.IGNORE_END_SEC)
    ramp = float(np.corrcoef(t[m], v[m])[0, 1]) if m.sum() > 3 and v[m].std() > 0 else 1.0
    ps = float(lab["replay_peak"]["start"])
    inpk = (t >= ps) & (t <= ps + config.WINDOW_SEC)
    contrast = float(v[inpk].mean() - np.median(v[m])) if inpk.any() else 0.0
    reason = ("peak pinned to the start" if ps <= lo + EDGE_SEC else
              "peak pinned to the end" if ps >= hi - EDGE_SEC else
              "graph is a ramp" if abs(ramp) > MAX_RAMP else "")
    return {"peak_start": round(ps, 1), "ramp": round(ramp, 2), "contrast": round(contrast, 2),
            "usable": reason == "", "reason": reason}


def main() -> None:
    import yt_dlp

    top = int(arg("--top", "200"))
    config.ensure_dirs()
    state = json.loads(STATE.read_text()) if STATE.exists() else {}

    # The label's own channel posts mixes, so songs are found per artist: search the artist and keep
    # song-length uploads from the artist's own channel (or the label's).
    flat = yt_dlp.YoutubeDL({"extract_flat": True, "quiet": True, "no_warnings": True, "skip_download": True})
    norm = lambda x: re.sub(r"[^a-z0-9]+", "", (x or "").lower())
    vids, seen = [], set()
    for artist in ARTISTS:
        entries = []
        for q in (f"{artist} official video", f"{artist} lyric video", f"{artist} official audio"):
            for attempt in range(3):
                try:
                    entries += flat.extract_info(f"ytsearch25:{q}", download=False).get("entries") or []
                    break
                except Exception:
                    time.sleep(3)
            time.sleep(random.uniform(0.8, 1.5))
        n0 = len(vids)
        for e in entries:
            ch = norm(e.get("channel") or e.get("uploader"))
            title = e.get("title") or ""
            if (not e or e.get("id") in seen or not e.get("duration") or not 120 <= e["duration"] <= 330
                    or " - " not in title or any(w in title.lower() for w in SKIP)
                    or not (norm(artist) in ch or "globalrecords" in ch)):
                continue
            seen.add(e["id"])
            e["artist"] = artist
            vids.append(e)
        print(f"{artist}: {len(vids) - n0} song upload(s)", flush=True)
    vids.sort(key=lambda e: -(e.get("view_count") or 0))
    vids = vids[:top]
    print(f"{len(vids)} song-length candidates to check", flush=True)

    for i, e in enumerate(vids, 1):
        if e["id"] in state:
            continue
        row = {"artist": e.get("artist", ""), "title": e["title"], "views": int(e.get("view_count") or 0), "duration": e["duration"],
               "type": vtype(e["title"])}
        try:
            rec = heatmap.fetch_info(e["id"])
            if rec.get("heatmap"):
                row.update(quality(rec["heatmap"], float(rec["duration"])))
            else:
                row.update({"usable": False, "reason": "no heatmap"})
        except Exception as ex:
            row.update({"usable": False, "reason": f"fetch failed: {str(ex)[:60]}"})
        state[e["id"]] = row
        STATE.write_text(json.dumps(state, indent=1, ensure_ascii=False))
        print(f"{i}/{len(vids)} {'KEEP' if row['usable'] else 'drop'} {row['title'][:60]} "
              f"{'' if row['usable'] else '(' + row['reason'] + ')'}", flush=True)
        time.sleep(random.uniform(1.0, 2.0))

    rows = [dict(v, id=k) for k, v in state.items()]
    keep = sorted([r for r in rows if r.get("usable")],
                  key=lambda r: ({"official_audio": 0, "lyric": 0, "music_video": 1}[r["type"]], -r["views"]))
    lines = ["# Global Records songs with a clear replay peak on YouTube", "",
             f"Checked {len(rows)} uploads (metadata only, nothing downloaded). {len(keep)} have a usable label:",
             "a heatmap exists, the 15 s peak is not pinned to the start or end, and the graph is not a ramp.",
             "Bring the audio for these (the file must be the same recording, within 3 s of the listed length).",
             "", "| # | Song | Type | Length | Views | Fans' peak | YouTube id |", "|---|---|---|---|---|---|---|"]
    for n, r in enumerate(keep, 1):
        m, s = divmod(int(r["peak_start"]), 60)
        d = int(r["duration"])
        clean = re.sub(r"\|", "/", r["title"])
        lines.append(f"| {n} | {clean} | {r['type']} | {d // 60}:{d % 60:02d} | {r['views']:,} | {m}:{s:02d} | {r['id']} |")
    drops = {}
    for r in rows:
        if not r.get("usable"):
            key = "fetch failed" if r["reason"].startswith("fetch failed") else r["reason"]
            drops[key] = drops.get(key, 0) + 1
    lines += ["", "Dropped: " + ", ".join(f"{v} {k}" for k, v in sorted(drops.items(), key=lambda x: -x[1]))]
    OUT.write_text("\n".join(lines) + "\n")
    print(f"\n{len(keep)} usable of {len(rows)} checked -> {OUT}")


if __name__ == "__main__":
    main()
