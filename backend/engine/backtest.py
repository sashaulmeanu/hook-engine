"""M3: honest out-of-fold backtest -> data/backtest.json (contract shape).

    python -m engine.backtest

Songs are split by SONG (5-fold GroupKFold), every prediction comes from a model that
never saw that song, parameters are fixed in engine.train. Whatever comes out is reported,
misses included. Extra diagnostics (console only) show how much of the result is explained
by position in the song alone.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from . import candidates, config, context, predict, train
from .features import FEATURE_COLUMNS

N_FOLDS = 5
HIT_OVERLAP = 0.5


def _pick(df: pd.DataFrame, col: str) -> dict:
    """Top-1 / top-3 outcome for one song using score column `col`."""
    top = candidates.top_candidates(df, col, k=3)
    first = top.iloc[0]
    return {
        "pred_start": float(first["start"]),
        "hit1": bool(first["overlap"] >= HIT_OVERLAP),
        "hit3": bool((top["overlap"] >= HIT_OVERLAP).any()),
        "dist": abs(float(first["start"]) - float(first["true_start"])),
    }


def oof_scores(df: pd.DataFrame, feature_cols=None, n_folds: int = N_FOLDS) -> np.ndarray:
    """Out-of-fold model scores for every window (GroupKFold by song)."""
    from sklearn.model_selection import GroupKFold

    cols = feature_cols or FEATURE_COLUMNS
    scores = np.full(len(df), np.nan)
    groups = df["song_id"].to_numpy()
    n_splits = min(n_folds, df["song_id"].nunique())
    for tr, te in GroupKFold(n_splits=n_splits).split(df, groups=groups):
        assert not set(groups[tr]) & set(groups[te])  # split by song, never by window
        model = train.fit(df.iloc[tr], cols)
        scores[te] = model.predict(df.iloc[te][cols].to_numpy(dtype=float))
    return scores


def _cv_rates(df: pd.DataFrame, cols, n_splits: int):
    """(top1, top3) of a feature set, cross-validated by song inside `df` only."""
    d = df.copy()
    d["_s"] = oof_scores(d, cols, n_splits)
    picks = [_pick(song, "_s") for _, song in d.groupby("song_id", sort=True)]
    return _rate(p["hit1"] for p in picks), _rate(p["hit3"] for p in picks)


def select_variant(df: pd.DataFrame, n_splits: int = N_FOLDS):
    """Pick the feature set with the best cross-validated top1 (then top3) on `df`.

    Ties go to the earlier, simpler variant. Callers pass TRAINING songs only.
    """
    table = {name: _cv_rates(df, cols, n_splits) for name, cols in context.VARIANTS.items()}
    best = max(table, key=lambda k: (round(table[k][0], 6), round(table[k][1], 6), -list(table).index(k)))
    return best, table


def oof_selected(df: pd.DataFrame):
    """Out-of-fold scores where the feature set is ALSO chosen without the test songs.

    For every outer fold: choose the variant by inner cross-validation on the training songs,
    fit it on the training songs, score the held-out songs. Returns (scores, chosen variants).
    """
    from sklearn.model_selection import GroupKFold

    scores = np.full(len(df), np.nan)
    groups = df["song_id"].to_numpy()
    chosen = []
    for tr, te in GroupKFold(n_splits=N_FOLDS).split(df, groups=groups):
        assert not set(groups[tr]) & set(groups[te])
        variant, _ = select_variant(df.iloc[tr], n_splits=4)
        cols = context.VARIANTS[variant]
        model = train.fit(df.iloc[tr], cols)
        scores[te] = model.predict(df.iloc[te][cols].to_numpy(dtype=float))
        chosen.append(variant)
    return scores, chosen


def _rate(xs) -> float:
    xs = list(xs)
    return float(np.mean(xs)) if xs else 0.0


def _reason(song: pd.DataFrame, pred_start: float) -> str:
    """A plain-language reason for a miss, from the features of the two windows."""
    dur_pos = song["rel_pos"]
    true_start = float(song["true_start"].iat[0])
    last_start = float(song["start"].max())
    t = song.iloc[(song["start"] - true_start).abs().argmin()]
    p = song.iloc[(song["start"] - pred_start).abs().argmin()]
    if true_start >= last_start - 5.0:
        return "replay peak is the last 15 s of the track (end-of-video replays, not a musical hook)"
    if t["rel_pos"] <= 0.1:
        return "replay peak is right after the intro (viewers settle in / leftover start bias)"
    if p["rms_mean_rel"] > t["rms_mean_rel"] * 1.15:
        return "we picked the loudest section; listeners replay a quieter one"
    if p["rep_max"] > t["rep_max"] + 0.05:
        return "we picked the most repeated section; the replayed one occurs only once"
    if abs(p["rel_pos"] - t["rel_pos"]) < 0.2:
        return "right region of the song, wrong bar: off by less than a section"
    _ = dur_pos
    return "sections sound alike in our features; nothing in loudness/repetition separates them"


def run() -> dict:
    df = train.load_dataset()
    n_songs = df["song_id"].nunique()
    if n_songs < N_FOLDS:
        raise SystemExit(f"only {n_songs} labelled songs: need at least {N_FOLDS} for the backtest")

    df["model_base"] = oof_scores(df)              # previous model: fixed base features
    df["model"], chosen = oof_selected(df)         # feature set chosen inside each training fold
    no_pos = [c for c in FEATURE_COLUMNS if c != "rel_pos"]
    df["model_nopos"] = oof_scores(df, no_pos)     # diagnostic: model without position
    df["last_window"] = df["rel_pos"]              # diagnostic: always pick the end of the song

    rows = []
    for sid, song in df.groupby("song_id", sort=True):
        m, h = _pick(song, "model"), _pick(song, "heuristic")
        rows.append({
            "id": sid, "title": song["title"].iat[0], "video_type": song["video_type"].iat[0],
            "true_start": float(song["true_start"].iat[0]),
            "pred_start": m["pred_start"], "hit1": m["hit1"], "hit3": m["hit3"], "dist": m["dist"],
            "heur_hit1": h["hit1"], "random_hit1": float(song["label"].mean()),
            "nopos_hit1": _pick(song, "model_nopos")["hit1"],
            "base_hit1": _pick(song, "model_base")["hit1"],
            "vocal": float(song["song_vocal"].iat[0]),
            "last_hit1": _pick(song, "last_window")["hit1"],
            "first_hit1": _pick(song.assign(_f=-(song["start"] - 40.0).abs()), "_f")["hit1"],
            "reason": None if m["hit1"] else _reason(song, m["pred_start"]),
        })
    res = pd.DataFrame(rows)

    out = {
        "n": int(len(res)),
        "top1": round(_rate(res["hit1"]), 4),
        "top3": round(_rate(res["hit3"]), 4),
        "baselineRandom": round(_rate(res["random_hit1"]), 4),
        "baselineHeuristic": round(_rate(res["heur_hit1"]), 4),
        "songs": [
            {"id": r.id, "title": r.title, "predStart": round(r.pred_start, 2),
             "trueStart": round(r.true_start, 2), "hit": bool(r.hit1), "distanceSec": round(r.dist, 2)}
            for r in res.itertuples(index=False)
        ],
    }
    config.BACKTEST_JSON.write_text(json.dumps(out, indent=1, ensure_ascii=False))
    # extra comparisons, served at GET /backtest/baselines (the Backtest contract stays frozen)
    config.BASELINES_JSON.write_text(json.dumps({
        "n": out["n"],
        "top1": out["top1"],
        "firstChorus": round(_rate(res["first_hit1"]), 4),   # always the window nearest 0:40
        "lastWindow": round(_rate(res["last_hit1"]), 4),
        "noPosition": round(_rate(res["nopos_hit1"]), 4),     # model without position features
        "random": out["baselineRandom"],
        "heuristic": out["baselineHeuristic"],
        "scope": "Global Records pop songs with a usable replay-peak label",
    }, indent=1))

    # out-of-fold top 3 per song: what the API shows for labelled songs (never in-sample)
    oof = {sid: predict.to_candidates(song, song["model"].to_numpy())
           for sid, song in df.groupby("song_id", sort=True)}
    config.OOF_JSON.write_text(json.dumps(oof, indent=1))

    # validate against the frozen contract
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from api.models import Backtest
    Backtest.model_validate(out)

    _report(res, out, chosen)
    return out


def _report(res: pd.DataFrame, out: dict, chosen=()) -> None:
    print()
    print("=" * 72)
    print(f"M3 BACKTEST  (out-of-fold, {N_FOLDS}-fold GroupKFold by song, fixed params, nested feature-set choice)")
    print("=" * 72)

    def block(name: str, r: pd.DataFrame) -> None:
        if len(r) == 0:
            print(f"{name:<32} n=0")
            return
        print(f"{name:<32} n={len(r):<3} top1={_rate(r['hit1']):.0%}  top3={_rate(r['hit3']):.0%}  "
              f"median dist={r['dist'].median():.1f}s  | random={_rate(r['random_hit1']):.0%}  "
              f"heuristic={_rate(r['heur_hit1']):.0%}")

    block("ALL", res)
    block("official_audio + lyric", res[res["video_type"].isin(["official_audio", "lyric"])])
    block("music_video (picture-driven)", res[res["video_type"] == "music_video"])
    print()
    print(f"feature set chosen per fold (on training songs only): {list(chosen)}")
    print(f"  previous model (base features, fixed)  top1={_rate(res['base_hit1']):.0%}")
    print()
    print("diagnostics (how much is just position in the song):")
    print(f"  always pick the LAST window      top1={_rate(res['last_hit1']):.0%}")
    print(f"  always pick the window at 0:40   top1={_rate(res['first_hit1']):.0%}   (typical first chorus)")
    print(f"  model WITHOUT the position feature top1={_rate(res['nopos_hit1']):.0%}")
    n_small = len(res)
    se = (out["top1"] * (1 - out["top1"]) / max(n_small, 1)) ** 0.5
    print(f"  n={n_small} songs: top1 is {out['top1']:.0%} +/- {1.96 * se:.0%} (95% interval)")

    misses = res[~res["hit1"]].sort_values("dist", ascending=False).head(5)
    print(f"\n5 worst misses (of {int((~res['hit1']).sum())}):")
    for r in misses.itertuples(index=False):
        print(f"  {r.title[:34]:<34} predicted {candidates.fmt_time(r.pred_start):>6}  "
              f"true {candidates.fmt_time(r.true_start):>6}  off {r.dist:5.0f}s")
        print(f"      -> {r.reason}")
    print(f"\nwrote {config.BACKTEST_JSON} (validated against api.models.Backtest)")


if __name__ == "__main__":
    run()
