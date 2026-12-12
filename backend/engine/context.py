"""Context features: where a window sits relative to the REST of its own song.

Derived only from the cached per-window audio features (no labels, no YouTube data), so they
can be computed for any song, including uploads. They let the ranker express ideas such as
"the first time the loud, repeated section appears" (a first chorus) instead of only
"how loud is this window".

VARIANTS are the candidate feature sets. Which one is used is decided by cross-validation on
TRAINING songs only (see engine.backtest), never on the songs being scored.
"""
from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd

from .features import FEATURE_COLUMNS

CONTEXT_COLUMNS = [
    "start_sec",         # absolute position, seconds
    "song_dur",          # song length (constant per song)
    "song_vocal",        # how vocal the song is overall (constant per song)
    "rms_rank",          # loudness percentile within the song
    "rep_rank",          # repetition percentile within the song
    "vocal_rank",        # vocal-band percentile within the song
    "rms_vs_prev",       # loudness / loudest window that ended before this one starts
    "rep_vs_prev",       # repetition - best repetition seen before this window
    "since_first_loud",  # seconds since the first top-20% loud window (negative = before it)
    "since_first_rep",   # seconds since the first top-20% repeated window
]

HIGH = 0.8


def _one_song(df: pd.DataFrame) -> pd.DataFrame:
    d = df.sort_values("start", kind="stable").copy()
    start = d["start"].to_numpy(dtype=float)
    end = d["end"].to_numpy(dtype=float)
    rms = d["rms_mean_rel"].to_numpy(dtype=float)
    rep = d["rep_max"].to_numpy(dtype=float)

    d["start_sec"] = start
    d["song_dur"] = float(end.max()) if len(end) else 0.0
    d["song_vocal"] = float(d["vocal_ratio"].mean())
    d["rms_rank"] = d["rms_mean_rel"].rank(pct=True).to_numpy()
    d["rep_rank"] = d["rep_max"].rank(pct=True).to_numpy()
    d["vocal_rank"] = d["vocal_rel"].rank(pct=True).to_numpy()

    prev_rms = np.empty(len(d))
    prev_rep = np.empty(len(d))
    for i in range(len(d)):
        before = end <= start[i] + 1e-6           # windows fully before this one
        prev_rms[i] = rms[before].max() if before.any() else np.nan
        prev_rep[i] = rep[before].max() if before.any() else np.nan
    d["rms_vs_prev"] = np.where(np.isnan(prev_rms), 1.0, rms / np.maximum(prev_rms, 1e-6))
    d["rep_vs_prev"] = np.where(np.isnan(prev_rep), 0.0, rep - prev_rep)

    loud = start[d["rms_rank"].to_numpy() >= HIGH]
    reps = start[d["rep_rank"].to_numpy() >= HIGH]
    d["since_first_loud"] = start - (loud.min() if len(loud) else 0.0)
    d["since_first_rep"] = start - (reps.min() if len(reps) else 0.0)
    return d.loc[df.index]                        # original row order


def add_context(df: pd.DataFrame) -> pd.DataFrame:
    """Add CONTEXT_COLUMNS. Works for one song or for many (needs a song_id column then)."""
    if "song_id" not in df.columns:
        return _one_song(df)
    parts = [_one_song(g) for _, g in df.groupby("song_id", sort=False)]
    return pd.concat(parts).loc[df.index]


_NO_POS = [c for c in FEATURE_COLUMNS if c != "rel_pos"]

# Ordered simplest first: ties in cross-validation go to the earlier (simpler) variant.
VARIANTS: Dict[str, List[str]] = {
    "base": list(FEATURE_COLUMNS),
    "base+context": list(FEATURE_COLUMNS) + CONTEXT_COLUMNS,
    "context, no position": _NO_POS + [c for c in CONTEXT_COLUMNS if c not in ("start_sec", "song_dur")],
    "structure only": ["rep_max", "rep_p90", "novelty_start", "energy_lift", "vocal_rel", "vocal_ratio",
                       "song_vocal", "rms_rank", "rep_rank", "vocal_rank", "rms_vs_prev", "rep_vs_prev",
                       "since_first_loud", "since_first_rep"],
}
