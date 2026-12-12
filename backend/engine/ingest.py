"""M1: audio durations + heatmap labels -> data/labels.json and a printed summary.

    python -m engine.ingest            # uses whatever heatmaps are cached so far
    python -m engine.ingest --fetch    # fetch missing heatmaps first (same as engine.heatmap)

Safe to re-run at any time: durations and raw heatmaps are cached.
"""
from __future__ import annotations

import argparse
import json
import warnings
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, Tuple

import numpy as np

from . import config, heatmap

DURATIONS_JSON = config.CACHE / "durations.json"

# status -> meaning
STATUSES = {
    "labelled": "heatmap aligned with our audio; replay peak found",
    "no_heatmap": "YouTube has no (or a flat) Most-replayed heatmap for this video",
    "misaligned": "video and audio durations differ by more than 3 s",
    "not_fetched": "heatmap not fetched yet / fetch failed / no youtube_id",
    "missing_audio": "audio file not found or unreadable",
}


def load_audio(path: Path) -> Tuple[np.ndarray, int]:
    """Mono float32 at 22050 Hz."""
    import librosa

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        y, sr = librosa.load(str(path), sr=config.SR, mono=True)
    return y, sr


def audio_duration(path: Path, cache: dict) -> Optional[float]:
    """Decoded duration in seconds (cached by file name + size + mtime)."""
    if not path.is_file():
        return None
    st = path.stat()
    key = path.name
    hit = cache.get(key)
    if hit and hit["size"] == st.st_size and hit["mtime"] == int(st.st_mtime):
        return hit["duration"]
    try:
        y, sr = load_audio(path)
    except Exception as e:
        print(f"[ingest] cannot decode {path.name}: {e}")
        return None
    dur = round(len(y) / float(sr), 3)
    cache[key] = {"size": st.st_size, "mtime": int(st.st_mtime), "duration": dur}
    return dur


def build_labels() -> dict:
    config.ensure_dirs()
    songs = config.load_songs()
    dur_cache = json.loads(DURATIONS_JSON.read_text()) if DURATIONS_JSON.exists() else {}
    out = {}
    for i, row in enumerate(songs.itertuples(index=False), 1):
        rec = {
            "title": row.title,
            "artist": row.artist,
            "video_type": row.video_type,
            "youtube_id": row.youtube_id or None,
            "audio_file": row.audio_file,
            "audio_duration": None,
            "video_duration": None,
            "status": None,
            "heatmap": None,
            "replay_peak": None,
            "peak_mean": None,
        }
        dur = audio_duration(config.AUDIO_DIR / row.audio_file, dur_cache) if row.audio_file else None
        rec["audio_duration"] = dur
        if i % 10 == 0 or i == len(songs):
            print(f"[ingest] durations {i}/{len(songs)}", flush=True)
            DURATIONS_JSON.write_text(json.dumps(dur_cache))

        raw = heatmap.load_raw(row.youtube_id) if row.youtube_id else None
        if raw:
            rec["video_duration"] = raw.get("duration")

        if dur is None:
            rec["status"] = "missing_audio"
        elif raw is None:
            rec["status"] = "not_fetched"
        elif not raw.get("heatmap"):
            rec["status"] = "no_heatmap"
        elif raw.get("duration") is None or abs(float(raw["duration"]) - dur) > config.ALIGN_TOLERANCE_SEC:
            rec["status"] = "misaligned"
        else:
            lab = heatmap.label_from_heatmap(raw["heatmap"], dur)
            if lab is None:
                rec["status"] = "no_heatmap"
            else:
                rec.update(lab)
                rec["status"] = "labelled"
        out[row.song_id] = rec
    DURATIONS_JSON.write_text(json.dumps(dur_cache))

    summary = summarise(out)
    doc = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "window_sec": config.WINDOW_SEC,
        "ignored_start_sec": config.IGNORE_START_SEC,
        "ignored_end_sec": config.IGNORE_END_SEC,
        "summary": summary,
        "songs": out,
    }
    config.LABELS_JSON.write_text(json.dumps(doc, indent=1, ensure_ascii=False))
    return doc


def summarise(songs: dict) -> dict:
    by_status = Counter(r["status"] for r in songs.values())
    by_type = {}
    for r in songs.values():
        vt = r["video_type"] or "(blank)"
        by_type.setdefault(vt, Counter())[r["status"]] += 1
    return {
        "total": len(songs),
        "by_status": {s: by_status.get(s, 0) for s in STATUSES},
        "by_video_type": {vt: {s: c.get(s, 0) for s in STATUSES} for vt, c in sorted(by_type.items())},
    }


def print_summary(doc: dict) -> None:
    s = doc["summary"]
    b = s["by_status"]
    print()
    print("=" * 64)
    print("M1 LABEL SUMMARY")
    print("=" * 64)
    print(f"total songs      {s['total']}")
    print(f"labelled         {b['labelled']}")
    print(f"no heatmap       {b['no_heatmap']}")
    print(f"misaligned       {b['misaligned']}   (|video - audio| > {config.ALIGN_TOLERANCE_SEC:.0f} s)")
    print(f"not fetched      {b['not_fetched']}   (run: python -m engine.heatmap --retry)")
    print(f"missing audio    {b['missing_audio']}")
    print(f"heatmap ignored  first {config.IGNORE_START_SEC:.0f} s and last {config.IGNORE_END_SEC:.0f} s of every song")
    print()
    cols = ["labelled", "no_heatmap", "misaligned", "not_fetched", "missing_audio"]
    print(f"{'video_type':<16}" + "".join(f"{c:>14}" for c in cols) + f"{'total':>8}")
    for vt, c in s["by_video_type"].items():
        print(f"{vt:<16}" + "".join(f"{c[k]:>14}" for k in cols) + f"{sum(c.values()):>8}")
    unknown = [vt for vt in s["by_video_type"] if vt not in config.VIDEO_TYPES]
    if unknown:
        print(f"\nWARNING: unexpected video_type values: {unknown}")
    edge = [sid for sid, r in doc["songs"].items()
            if r["status"] == "labelled" and r["replay_peak"]["start"] <= config.IGNORE_START_SEC + 1.0]
    if edge:
        print(f"\nNOTE: {len(edge)} labelled song(s) have their replay peak right at the "
              f"{config.IGNORE_START_SEC:.0f} s cut-off (possible leftover start bias):")
        print("  " + ", ".join(edge))
    mis = [(sid, r) for sid, r in doc["songs"].items() if r["status"] == "misaligned"]
    if mis:
        print("\nmisaligned (audio s / video s):")
        for sid, r in mis:
            print(f"  {sid:<20} {r['audio_duration']:>8.1f} / {r['video_duration']}")
    print(f"\nwrote {config.LABELS_JSON}")


def main() -> None:
    ap = argparse.ArgumentParser(description="Build data/labels.json")
    ap.add_argument("--fetch", action="store_true", help="fetch missing heatmaps before labelling")
    args = ap.parse_args()
    if args.fetch:
        heatmap.fetch_all(config.load_songs()["youtube_id"].tolist())
    print_summary(build_labels())


if __name__ == "__main__":
    main()
