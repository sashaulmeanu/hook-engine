"""Plain-language reasons for each predicted window: what the engine HEARD there.

    python -m engine.explain <song_id>      # print the reasons for one song

The reasons are read off the same per-window audio features the ranker uses (engine.features +
engine.context), compared with the rest of the same song. They describe the window; they are not
a breakdown of the model's internal weights. No language model is involved, so nothing is invented
and it works offline.

Shape: {songId, windows: [{rank, start, end, reasons: [{key, text}], summary}]}
"""
from __future__ import annotations

import json
import math
import sys
from typing import List, Optional

import numpy as np
import pandas as pd

from . import candidates, config, context

EXPLAIN_DIR = config.CACHE / "explain"
MAX_REASONS = 3


def path(song_id: str):
    return EXPLAIN_DIR / f"{song_id}.json"


def _pct(x: float) -> int:
    return int(round(100 * float(x)))


def _reasons(row: pd.Series) -> List[dict]:
    """Candidate reasons with a strength, strongest first."""
    out = []
    lift = float(row["energy_lift"])
    if lift > math.log(1.25):
        out.append((lift, "lift", f"The energy jumps {round((math.exp(lift) - 1) * 100)}% as it starts: a drop or a chorus coming in."))
    rep, rep_rank = float(row["rep_max"]), float(row["rep_rank"])
    first_rep = abs(float(row["since_first_rep"])) <= 6.0
    if rep_rank >= 0.8 and first_rep:
        out.append((1.2 + rep_rank, "first-chorus", "It is the first time the song's most repeated part arrives, so by the end listeners already know it."))
    elif rep_rank >= 0.7 and rep > 0.2:
        out.append((0.8 + rep_rank, "repeat", f"This part comes back later in the song (more repeated than {_pct(rep_rank)}% of it)."))
    rms_rank = float(row["rms_rank"])
    if rms_rank >= 0.75:
        out.append((0.6 + rms_rank, "loud", f"One of the fullest-sounding parts: louder than {_pct(rms_rank)}% of the song."))
    if float(row.get("has_loudest_bar", 0.0)) >= 0.5:
        out.append((1.0, "peak-bar", "It contains the single loudest bar of the track."))
    vocal_rank = float(row["vocal_rank"])
    if vocal_rank >= 0.75:
        out.append((0.5 + vocal_rank, "vocal", f"Voice-forward: more singing than {_pct(vocal_rank)}% of the song, easy to lip-sync."))
    if float(row["novelty_start"]) >= 0.5:
        out.append((0.9, "clean-start", "It starts right on a section change, so the clip opens cleanly instead of mid-phrase."))
    out.sort(key=lambda r: -r[0])
    reasons = [{"key": k, "text": t} for _, k, t in out[:MAX_REASONS]]
    if not reasons:
        reasons = [{"key": "balance", "text": "No single extreme here: the best overall mix of loudness, repetition and a clean start."}]
    return reasons


def _summary(reasons: List[dict]) -> str:
    short = {
        "lift": "energy jumps in", "first-chorus": "first time the hook arrives", "repeat": "it comes back later",
        "loud": "one of the loudest parts", "peak-bar": "has the loudest bar", "vocal": "voice-forward",
        "clean-start": "starts on a section change", "balance": "best overall balance",
    }
    parts = [short[r["key"]] for r in reasons[:2]]
    s = " + ".join(parts)
    return s[:1].upper() + s[1:]


def explain(song_id: str, detail: dict) -> Optional[dict]:
    """Reasons for the candidates in `detail` (a SongDetail dict). None when features are not cached."""
    if not candidates.is_cached(song_id):
        return None
    _, df = candidates.load_cached(song_id)
    df = context.add_context(df.copy())
    starts = df["start"].to_numpy(dtype=float)
    windows = []
    for c in sorted(detail["candidates"], key=lambda c: c["rank"]):
        row = df.iloc[int(np.argmin(np.abs(starts - float(c["start"]))))]
        reasons = _reasons(row)
        windows.append({"rank": int(c["rank"]), "start": float(c["start"]), "end": float(c["end"]),
                        "reasons": reasons, "summary": _summary(reasons)})
    return {"songId": song_id, "windows": windows}


def save(song_id: str, rec: dict) -> None:
    EXPLAIN_DIR.mkdir(parents=True, exist_ok=True)
    tmp = path(song_id).with_name(f".{song_id}.{id(rec)}.tmp")
    tmp.write_text(json.dumps(rec, ensure_ascii=False, indent=1))
    tmp.replace(path(song_id))


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python -m engine.explain <song_id>")
    sid = sys.argv[1]
    detail_path = config.CACHE_SONGS / f"{sid}.json"
    if not detail_path.exists():
        sys.exit(f"no cached SongDetail for {sid}: open /songs/{sid} once (or run make warm)")
    rec = explain(sid, json.loads(detail_path.read_text()))
    if rec is None:
        sys.exit(f"no cached features for {sid}: run make features")
    for w in rec["windows"]:
        print(f"#{w['rank']} {candidates.fmt_time(w['start'])}  {w['summary']}")
        for r in w["reasons"]:
            print(f"    - {r['text']}")


if __name__ == "__main__":
    main()
