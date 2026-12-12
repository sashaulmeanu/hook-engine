"""M3: LightGBM lambdarank over candidate windows, grouped by song.

    python -m engine.train     # final model on ALL labelled songs -> models/hook_ranker.txt

The honest numbers come from engine.backtest (out-of-fold); this file only fits.
Parameters are small and FIXED: nothing here is tuned on test folds.
"""
from __future__ import annotations

import json
from typing import List, Optional

import numpy as np
import pandas as pd

from . import candidates, config, context, quality
from .features import FEATURE_COLUMNS

POSITIVE_OVERLAP = 0.5  # window is positive if it overlaps the replay peak by >= 50%

PARAMS = {
    "objective": "lambdarank",
    "metric": "ndcg",
    "ndcg_eval_at": [1, 3],
    "learning_rate": 0.05,
    "num_leaves": 7,
    "min_data_in_leaf": 10,
    "feature_fraction": 0.8,
    "lambda_l2": 1.0,
    "seed": 42,
    "deterministic": True,
    "force_row_wise": True,
    "num_threads": 2,
    "verbose": -1,
}
NUM_ROUNDS = 150


def overlap_frac(start: np.ndarray, end: np.ndarray, peak_start: float, peak_end: float) -> np.ndarray:
    """Overlap with the replay peak as a fraction of the 15 s window."""
    inter = np.clip(np.minimum(end, peak_end) - np.maximum(start, peak_start), 0.0, None)
    return inter / config.WINDOW_SEC


def load_dataset() -> pd.DataFrame:
    """All candidate windows of every labelled song that has cached features."""
    if not config.LABELS_JSON.exists():
        raise SystemExit("data/labels.json missing: run `make ingest` first")
    labels = json.loads(config.LABELS_JSON.read_text())["songs"]
    frames, missing, out_of_scope = [], [], {}
    for sid, rec in labels.items():
        if rec["status"] != "labelled":
            continue
        ok, why = quality.in_scope(sid, rec)
        if not ok:
            out_of_scope[why] = out_of_scope.get(why, 0) + 1
            continue
        if not candidates.is_cached(sid):
            missing.append(sid)
            continue
        _, df = candidates.load_cached(sid)
        df = df.copy()
        peak = rec["replay_peak"]
        df["overlap"] = overlap_frac(df["start"].to_numpy(), df["end"].to_numpy(), peak["start"], peak["end"])
        df["label"] = (df["overlap"] >= POSITIVE_OVERLAP).astype(int)
        df.insert(0, "song_id", sid)
        df["title"] = rec["title"]
        df["video_type"] = rec["video_type"]
        df["true_start"] = peak["start"]
        frames.append(df)
    if out_of_scope:
        print("[train] labelled songs left out of training/backtest: "
              + ", ".join(f"{n} {why}" for why, n in sorted(out_of_scope.items(), key=lambda x: -x[1])))
    if missing:
        print(f"[train] {len(missing)} labelled song(s) have no cached features (run `make features`): {missing}")
    if not frames:
        raise SystemExit("no labelled songs with features: run `make ingest` and `make features`")
    return context.add_context(pd.concat(frames, ignore_index=True))


def fit(df: pd.DataFrame, feature_cols: Optional[List[str]] = None):
    """Fit a ranker on the given windows (rows must be contiguous per song)."""
    import lightgbm as lgb

    cols = feature_cols or FEATURE_COLUMNS
    df = df.sort_values("song_id", kind="stable")
    group = df.groupby("song_id", sort=False).size().to_numpy()
    ds = lgb.Dataset(df[cols].to_numpy(dtype=float), label=df["label"].to_numpy(), group=group,
                     feature_name=list(cols), free_raw_data=False)
    return lgb.train(PARAMS, ds, num_boost_round=NUM_ROUNDS)


def main() -> None:
    df = load_dataset()
    n_songs = df["song_id"].nunique()
    # feature set for the final model: chosen by cross-validation over all labelled songs.
    # (The backtest never uses this choice: it re-selects inside every training fold.)
    from . import backtest
    variant, table = backtest.select_variant(df)
    print("[train] feature-set selection (5-fold by song): "
          + ", ".join(f"{k}: top1 {a:.0%} top3 {b:.0%}" for k, (a, b) in table.items()))
    print(f"[train] using feature set '{variant}'")
    model = fit(df, context.VARIANTS[variant])
    config.MODELS.mkdir(parents=True, exist_ok=True)
    model.save_model(str(config.MODEL_PATH))
    print(f"[train] final model on {n_songs} songs / {len(df)} windows "
          f"({int(df['label'].sum())} positive) -> {config.MODEL_PATH}")
    gain = model.feature_importance(importance_type="gain")
    total = gain.sum() or 1.0
    print("[train] feature importance (share of gain):")
    for name, g in sorted(zip(model.feature_name(), gain), key=lambda x: -x[1]):
        print(f"    {name:<16} {g / total:6.1%}")


if __name__ == "__main__":
    main()
