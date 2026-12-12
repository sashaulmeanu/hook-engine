"""YouTube "Most replayed" heatmaps: metadata-only fetch + replay-peak labelling.

Fetch (slow, resumable, start it at hour 0):
    python -m engine.heatmap              # every youtube_id in data/songs.csv
    python -m engine.heatmap --retry      # also retry ids that failed last time
    python -m engine.heatmap --id <ytid>  # one id

HARD RULE: this never downloads audio or video. yt-dlp is called with
skip_download=True, download=False and process=False (no format selection at all).
"""
from __future__ import annotations

import argparse
import json
import random
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import numpy as np

from . import config

ERRORS_FILE = "_errors.json"
MAX_ATTEMPTS = 4


# --------------------------------------------------------------------------- fetch

def raw_path(youtube_id: str) -> Path:
    return config.RAW_HEATMAPS / f"{youtube_id}.json"


def load_raw(youtube_id: str) -> Optional[dict]:
    p = raw_path(youtube_id)
    if not p.exists():
        return None
    return json.loads(p.read_text())


def _load_errors() -> dict:
    p = config.RAW_HEATMAPS / ERRORS_FILE
    return json.loads(p.read_text()) if p.exists() else {}


def _save_errors(errors: dict) -> None:
    (config.RAW_HEATMAPS / ERRORS_FILE).write_text(json.dumps(errors, indent=2))


def fetch_info(youtube_id: str) -> dict:
    """One metadata request. Returns the raw record we cache. Raises on failure."""
    import yt_dlp

    opts = {
        "skip_download": True,          # HARD RULE: metadata only
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "ignore_no_formats_error": True,
        "socket_timeout": 20,
    }
    url = f"https://www.youtube.com/watch?v={youtube_id}"
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False, process=False)
    if not info or info.get("duration") is None:
        # with process=False an unavailable / wrong id comes back as an empty shell
        raise RuntimeError("video unavailable (no metadata returned; check the youtube_id)")
    heat = info.get("heatmap")
    return {
        "youtube_id": youtube_id,
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "title": info.get("title"),
        "duration": info.get("duration"),
        "view_count": info.get("view_count"),
        "heatmap": [
            {
                "start_time": float(h["start_time"]),
                "end_time": float(h["end_time"]),
                "value": float(h["value"]),
            }
            for h in heat
        ]
        if heat
        else None,
    }


def fetch_all(youtube_ids: list, retry_failed: bool = False) -> None:
    config.ensure_dirs()
    errors = _load_errors()
    todo = []
    for yid in dict.fromkeys(y for y in youtube_ids if y):
        if raw_path(yid).exists():
            continue
        if yid in errors and not retry_failed:
            continue
        todo.append(yid)
    cached = sum(1 for y in set(youtube_ids) if y and raw_path(y).exists())
    print(f"[heatmap] {len(todo)} to fetch, {cached} already cached, "
          f"{len(errors)} failed earlier{'' if retry_failed else ' (use --retry)'}")

    for i, yid in enumerate(todo, 1):
        last_err = None
        for attempt in range(1, MAX_ATTEMPTS + 1):
            try:
                rec = fetch_info(yid)
                tmp = raw_path(yid).with_suffix(".tmp")
                tmp.write_text(json.dumps(rec))
                tmp.replace(raw_path(yid))
                errors.pop(yid, None)
                n = len(rec["heatmap"]) if rec["heatmap"] else 0
                print(f"[heatmap] {i}/{len(todo)} {yid} ok  dur={rec['duration']}s  "
                      f"{'heatmap ' + str(n) + ' pts' if n else 'NO HEATMAP'}", flush=True)
                last_err = None
                break
            except KeyboardInterrupt:
                _save_errors(errors)
                raise
            except Exception as e:  # yt-dlp raises many types; all are retryable here
                last_err = str(e).strip().splitlines()[-1][:300]
                permanent = any(s in last_err.lower() for s in (
                    "video unavailable", "private video", "removed", "not available in your country",
                    "sign in to confirm your age", "incomplete youtube id"))
                if permanent or attempt == MAX_ATTEMPTS:
                    break
                wait = 2 ** attempt + random.uniform(0, 1)
                print(f"[heatmap] {yid} attempt {attempt} failed ({last_err}); retry in {wait:.0f}s",
                      flush=True)
                time.sleep(wait)
        if last_err is not None:
            errors[yid] = last_err
            print(f"[heatmap] {i}/{len(todo)} {yid} FAILED: {last_err}", flush=True)
        _save_errors(errors)
        if i < len(todo):
            time.sleep(random.uniform(1.0, 2.0))  # be polite: 1-2 s between requests

    print(f"[heatmap] done. cached={sum(1 for y in set(youtube_ids) if y and raw_path(y).exists())} "
          f"failed={len(errors)}")


# --------------------------------------------------------------------------- labels

def _grid(segments: list, duration: float, step: float):
    """Sample the piecewise-constant heatmap at the midpoints of a `step` grid."""
    starts = np.array([s["start_time"] for s in segments], dtype=float)
    vals = np.array([s["value"] for s in segments], dtype=float)
    n = int(np.floor(duration / step + 1e-9))
    t = (np.arange(n) + 0.5) * step
    idx = np.clip(np.searchsorted(starts, t, side="right") - 1, 0, len(vals) - 1)
    return t, vals[idx]


def label_from_heatmap(segments: list, duration: float) -> Optional[dict]:
    """Normalise to 0..1 (ignoring the first 5 s and the last 15 s) and find the 15 s replay peak.

    Returns {"heatmap": [{t, v}], "replay_peak": {start, end}, "peak_mean": float}
    or None when the heatmap is flat / the song is too short for a 15 s window.
    """
    if not segments:
        return None
    segments = sorted(segments, key=lambda s: s["start_time"])
    step = config.PEAK_STEP_SEC
    t, v = _grid(segments, duration, step)
    valid = (t >= config.IGNORE_START_SEC) & (t <= duration - config.IGNORE_END_SEC)
    if valid.sum() < int(config.WINDOW_SEC / step):
        return None
    lo, hi = float(v[valid].min()), float(v[valid].max())
    if hi - lo < 1e-9:
        return None
    norm = lambda x: np.clip((np.asarray(x, dtype=float) - lo) / (hi - lo), 0.0, 1.0)  # noqa: E731
    v = norm(v)

    win = int(round(config.WINDOW_SEC / step))
    first = int(round(config.IGNORE_START_SEC / step))
    csum = np.concatenate([[0.0], np.cumsum(v)])
    last = int(np.floor((duration - config.IGNORE_END_SEC) / step + 1e-9))  # window must end before the tail
    starts_idx = np.arange(first, min(len(v), last) - win + 1)
    if len(starts_idx) == 0:
        return None
    means = (csum[starts_idx + win] - csum[starts_idx]) / win
    best = int(np.argmax(means))  # first maximum on ties
    start = float(starts_idx[best] * step)

    points = [
        {"t": round((s["start_time"] + s["end_time"]) / 2.0, 3), "v": round(float(norm(s["value"])), 4)}
        for s in segments
    ]
    return {
        "heatmap": points,
        "replay_peak": {"start": round(start, 2), "end": round(start + config.WINDOW_SEC, 2)},
        "peak_mean": round(float(means[best]), 4),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Fetch YouTube 'Most replayed' heatmaps (metadata only).")
    ap.add_argument("--retry", action="store_true", help="retry ids that failed on a previous run")
    ap.add_argument("--id", help="fetch a single YouTube id instead of songs.csv")
    args = ap.parse_args()
    if args.id:
        fetch_all([args.id], retry_failed=True)
    else:
        fetch_all(config.load_songs()["youtube_id"].tolist(), retry_failed=args.retry)


if __name__ == "__main__":
    main()
