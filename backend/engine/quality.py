"""Label quality and training scope (both fixed BEFORE looking at model results).

A YouTube "Most replayed" label is usable when the 15 s replay peak is not pinned (within 2 s)
to the first or last allowed position and the graph is not a near-monotone ramp
(|corr(time, value)| <= 0.8). Pinned peaks and ramps measure viewing habits (people settling in,
end-of-video replays), not a musical moment.

Training scope: the supplied pop catalogue (song ids starting with "gr-"). Creative Commons songs
stay in the catalogue and the demo, but are not used to train or to score the model.

Confirmed label (declared 13 Dec, before scoring the model on the added songs): a label is
"confirmed" when the most-viewed OTHER upload of the same recording (same length, usable graph by
the rule above) puts its 15 s replay peak in the same place by the reported hit rule
(scripts/second_uploads.py). The backtest reports accuracy on all songs AND on confirmed labels;
confirmed labels are never used to choose or tune anything.

Wider second-upload search (declared 13 Dec, before its results are scored): 5 search queries instead of 3 and up
to 10 other uploads per song instead of 5 (scripts/second_uploads.py). The confirmed rule itself is unchanged
(the most-viewed usable OTHER upload agrees by the reported hit rule). Songs whose own graph is unusable can still
be labelled from that upload ("rescued", scored only by the final model, never trained on).

Abnormal spikes ignored (declared 13 Dec, before regrading; Side B only, the backtest is unchanged): when a graph
fails the rule above, the abnormal part is ignored and the peak is taken from what is left
(peak_ignoring_spikes):
  - peak pinned to the start / end: the edge spike is ignored; the peak is the best 15 s window that is a local
    maximum of the window-mean curve and not within EDGE_SEC of either end of the allowed range;
  - graph is a ramp: the linear trend is removed first, then the same rule.
No such window -> no label. These grades are shown as "spike ignored", never counted in the headline numbers.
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


def peak_ignoring_spikes(rec: dict) -> "float | None":
    """15 s replay-peak start for a graph that fails label_quality, with its abnormal spike/trend ignored."""
    d = float(rec["audio_duration"])
    step = config.PEAK_STEP_SEC
    pts = rec.get("heatmap") or []
    if len(pts) < 4:
        return None
    pt = np.array([p["t"] for p in pts], dtype=float)
    pv = np.array([p["v"] for p in pts], dtype=float)
    t = (np.arange(int(d / step)) + 0.5) * step
    v = np.interp(t, pt, pv)
    valid = (t >= config.IGNORE_START_SEC) & (t <= d - config.IGNORE_END_SEC)
    if valid.sum() < 4:
        return None
    _, why = label_quality(rec)
    if why == "graph is a ramp":   # remove the trend, keep the bumps
        a, b = np.polyfit(t[valid], v[valid], 1)
        v = v - (a * t + b)
    win = int(round(config.WINDOW_SEC / step))
    first = int(round(config.IGNORE_START_SEC / step))
    last = int(np.floor((d - config.IGNORE_END_SEC) / step + 1e-9))
    idx = np.arange(first, min(len(v), last) - win + 1)
    if len(idx) < 3:
        return None
    csum = np.concatenate([[0.0], np.cumsum(v)])
    means = (csum[idx + win] - csum[idx]) / win
    edge = int(round(EDGE_SEC / step))
    best, best_i = None, None
    for k in range(1, len(means) - 1):
        if k <= edge or k >= len(means) - 1 - edge:
            continue
        if means[k] >= means[k - 1] and means[k] >= means[k + 1] and (best is None or means[k] > best):
            best, best_i = means[k], k
    return None if best_i is None else round(float(idx[best_i] * step), 2)
