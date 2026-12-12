"""Label quality and training scope (both fixed BEFORE looking at model results).

A YouTube "Most replayed" label is usable when the 15 s replay peak is not pinned (within 2 s)
to the first or last allowed position and the graph is not a near-monotone ramp
(|corr(time, value)| <= 0.8). Pinned peaks and ramps measure viewing habits (people settling in,
end-of-video replays), not a musical moment.

Training scope: the supplied pop catalogue (song ids starting with "gr-"). Creative Commons songs
stay in the catalogue and the demo, but are not used to train or to score the model.
"""
from __future__ import annotations

from typing import Tuple

import numpy as np

from . import config

EDGE_SEC = 2.0
MAX_RAMP = 0.8
TRAIN_PREFIX = "gr-"


def label_quality(rec: dict) -> Tuple[bool, str]:
    """(usable, reason) for a labels.json record with status 'labelled'."""
    d = float(rec["audio_duration"])
    ps = float(rec["replay_peak"]["start"])
    lo = config.IGNORE_START_SEC
    hi = d - config.IGNORE_END_SEC - config.WINDOW_SEC
    t = np.array([p["t"] for p in rec["heatmap"]])
    v = np.array([p["v"] for p in rec["heatmap"]])
    m = (t >= lo) & (t <= d - config.IGNORE_END_SEC)
    ramp = float(np.corrcoef(t[m], v[m])[0, 1]) if m.sum() > 3 and v[m].std() > 0 else 1.0
    if ps <= lo + EDGE_SEC:
        return False, "peak pinned to the start"
    if ps >= hi - EDGE_SEC:
        return False, "peak pinned to the end"
    if abs(ramp) > MAX_RAMP:
        return False, "graph is a ramp"
    return True, ""


def in_scope(song_id: str, rec: dict) -> Tuple[bool, str]:
    """Is this labelled song used for training and the backtest?"""
    if not song_id.startswith(TRAIN_PREFIX):
        return False, "not in the pop catalogue"
    return label_quality(rec)
