"""Two pre-declared ideas, tested nested and paired with engine.validate  ->  data/exp_ideas.json

    python -m engine.exp_ideas             # 10 seeds x 5 outer folds (~20 min, LightGBM on 2 threads)
    SEEDS=5 python -m engine.exp_ideas     # fewer seeds if short on time

Declared 13 Dec, BEFORE running (nothing below changes after seeing results):

Harness = engine.validate, unchanged and reused: songs split by SONG; outer 5-fold with folds(songs, seed, 5) for
seed in range(10); every choice (feature-set variant, target, lambda, mode, chorus estimator) is made by inner 4-fold
CV on the TRAINING songs of each outer fold only (inner folds folds(train, 1000 + 10*seed + k, 4), the same ones
engine.validate uses), selection criterion strict top1, then strict top3, then the earlier (simpler) option.
"current" and "expanded" are recomputed here exactly as engine.validate defines them, so every number is paired
(same seeds, same folds, same songs). Reported hit rule = engine.backtest.hit_tolerance (strict also reported).

Idea 1, per-song chorus prior ("chorus"). For each song, estimate where the first chorus starts from the audio
features already in the window table (no labels). Windows starting before 10 s (intros) are never chosen; if no
window qualifies the estimate falls back to 40 s. Four estimators, fixed here:
    rep       first window with rep_max >= 0.9 x the song's max rep_max              (strong recurrence)
    rep_p90   first window with rep_p90 >= 0.9 x the song's max rep_p90              (recurs many times)
    rep_loud  first window with rep_max >= 0.9 x max AND rms_mean_rel >= song median  (repeated and not quiet)
    lift      first window with energy_lift in the song's top 10% AND rms_rank >= 0.5 (energy jump into a loud part)
  prior = closeness to the estimate, -|start - c|, z-scored within the song (same form as the 0:40 prior).
  Pipeline "chorus" = the expanded search space with the 0:40 prior REPLACED by the chorus prior:
    configs = all variants x {peak, curve}; blends = lambda 0, or lambda in {0.5, 1, 2} x {full, first} x estimator.
  Also reported: the chorus estimate alone as a rule ("chorusRule": pick the window at the estimate, then the
  nearest non-overlapping ones), with the estimator chosen on the training songs of each outer fold.

Idea 2, seed bagging ("bag", "bag+prior"). The model score is the mean of the per-song z-scored predictions of 5
LightGBM models (train.PARAMS + bagging_fraction 0.8, bagging_freq 1, seed in 42..46), instead of one model.
    bag        configs = variants x peak, lambda 0                  (bagged analogue of "current")
    bag+prior  configs = variants x peak, lambdas/modes as expanded  (bagged analogue of "expanded", 0:40 prior)
  The curve target is not offered to the bagged pipelines (runtime; it was never chosen in the validate run).

Reported: mean and sd over seeds of top1, top3 and strict top1 per pipeline; per-seed gains vs current and vs
expanded; exact McNemar on seed 0 per-song top1 vs expanded (and vs current); the configurations chosen in inner CV.
Verdict rule (declared): an idea is a real gain only if its mean top1 beats expanded's AND its mean top3 is not lower
than expanded's. Either way all numbers are reported.
"""
from __future__ import annotations

import json
import os
import time
from collections import Counter

import numpy as np
import pandas as pd

from . import config, context, train
from .backtest import HIT_OVERLAP, hit_tolerance_sec
from .validate import CONFIGS, K, LAMBDAS, curve_grades, final_score, fit, folds, mcnemar, oof, zsc

SEEDS = list(range(int(os.environ.get("SEEDS", "10"))))
BAG_SEEDS = [42, 43, 44, 45, 46]
BAG_PARAMS = {"bagging_fraction": 0.8, "bagging_freq": 1}
INTRO_SEC = 10.0
FALLBACK_SEC = 40.0
ESTIMATORS = ["rep", "rep_p90", "rep_loud", "lift"]
OUT = config.DATA / "exp_ideas.json"

PEAK = [(v, "peak") for v in context.VARIANTS]
B_NONE = [(0.0, "full", "_prior")]
B_040 = [(lam, mode, "_prior") for lam, mode in LAMBDAS]
B_CHORUS = B_NONE + [(lam, mode, f"_prior_{e}") for lam, mode in LAMBDAS[1:] for e in ESTIMATORS]
PIPES = {
    "current": {"model": "single", "cfgs": PEAK, "blends": B_NONE},
    "expanded": {"model": "single", "cfgs": list(CONFIGS), "blends": B_040},
    "chorus": {"model": "single", "cfgs": list(CONFIGS), "blends": B_CHORUS},
    "bag": {"model": "bag", "cfgs": PEAK, "blends": B_NONE},
    "bag+prior": {"model": "bag", "cfgs": PEAK, "blends": B_040},
}


# ----------------------------------------------------------------------------- idea 1: chorus estimate
def chorus_starts(song: pd.DataFrame) -> dict:
    """Estimated first-chorus start (seconds) per estimator, from audio features only."""
    d = song.sort_values("start", kind="stable")
    st = d["start"].to_numpy(float)
    rep, p90 = d["rep_max"].to_numpy(float), d["rep_p90"].to_numpy(float)
    rms, lift = d["rms_mean_rel"].to_numpy(float), d["energy_lift"].to_numpy(float)
    rms_rank = d["rms_mean_rel"].rank(pct=True).to_numpy()
    ok = st >= INTRO_SEC

    def first(mask):
        m = mask & ok
        return (float(st[m][0]), False) if m.any() else (FALLBACK_SEC, True)

    return {
        "rep": first(rep >= 0.9 * rep.max()),
        "rep_p90": first(p90 >= 0.9 * p90.max()),
        "rep_loud": first((rep >= 0.9 * rep.max()) & (rms >= np.median(rms))),
        "lift": first((lift >= np.quantile(lift, 0.9)) & (rms_rank >= 0.5)),
    }


# ----------------------------------------------------------------------------- idea 2: seed bagging
def fit_bag(tr: pd.DataFrame, cols) -> list:
    import lightgbm as lgb

    tr = tr.sort_values("song_id", kind="stable")
    group = tr.groupby("song_id", sort=False).size().to_numpy()
    X, y = tr[cols].to_numpy(dtype=float), tr["label"].to_numpy()
    return [lgb.train({**train.PARAMS, **BAG_PARAMS, "seed": s},
                      lgb.Dataset(X, label=y, group=group, free_raw_data=False), num_boost_round=train.NUM_ROUNDS)
            for s in BAG_SEEDS]


def predict_bag(models: list, te: pd.DataFrame, cols) -> np.ndarray:
    X = te[cols].to_numpy(dtype=float)
    sid = te["song_id"].to_numpy()
    zs = [zsc(pd.DataFrame({"song_id": sid, "_x": m.predict(X)}), "_x") for m in models]
    return np.mean(zs, axis=0)


def oof_bag(df: pd.DataFrame, fold_of: dict, cols) -> np.ndarray:
    s = np.full(len(df), np.nan)
    f = df["song_id"].map(fold_of).to_numpy()
    for k in sorted(set(fold_of.values())):
        tr, te = f != k, f == k
        s[te] = predict_bag(fit_bag(df[tr], cols), df[te], cols)
    return s


# ----------------------------------------------------------------------------- fast, exact per-song picks
class Songs:
    """Per-song slices of a frame sorted by song_id; picks() == engine.backtest._pick for every song."""

    def __init__(self, d: pd.DataFrame):
        sid = d["song_id"].to_numpy()
        cut = np.r_[0, np.flatnonzero(sid[1:] != sid[:-1]) + 1, len(sid)]
        self.ids = list(sid[cut[:-1]])
        assert self.ids == sorted(set(self.ids)), "rows must be contiguous and sorted by song"
        self.sl = list(zip(cut[:-1], cut[1:]))
        self.start = d["start"].to_numpy(float)
        self.end = d["end"].to_numpy(float)
        self.ov = d["overlap"].to_numpy(float)
        self.ts = d["true_start"].to_numpy(float)
        self.tol = [hit_tolerance_sec(float(self.end[a:b].max())) for a, b in self.sl]

    def picks(self, score: np.ndarray) -> np.ndarray:
        """(n_songs, 4) bool: hit1, hit3, strict1, strict3 (reported rule, strict rule)."""
        out = np.zeros((len(self.sl), 4), dtype=bool)
        for n, (a, b) in enumerate(self.sl):
            st, en = self.start[a:b], self.end[a:b]
            picked = []
            for i in np.asarray(score[a:b]).argsort()[::-1]:    # same order as candidates.top_candidates
                s, e = st[i], en[i]
                if all(max(0.0, min(e, en[j]) - max(s, st[j])) < 0.5 * (e - s) for j in picked):
                    picked.append(i)
                if len(picked) == 3:
                    break
            off = np.abs(st[picked] - self.ts[a:b][picked]) <= self.tol[n]
            ov = self.ov[a:b][picked] >= HIT_OVERLAP
            out[n] = (off[0], off.any(), ov[0], ov.any())
        return out


def blended(d: pd.DataFrame, s: np.ndarray, blend) -> np.ndarray:
    lam, mode, prior = blend
    return final_score(pd.DataFrame({"song_id": d["song_id"].to_numpy(), "_m": s, "_prior": d[prior].to_numpy()}),
                       (lam, mode))


def select(d: pd.DataFrame, songs: Songs, scores: dict, pipe: dict):
    """engine.validate.choose with the given inner OOF scores: strict top1, strict top3, simpler option."""
    best, key = None, None
    for i, cfg in enumerate(pipe["cfgs"]):
        for j, bl in enumerate(pipe["blends"]):
            p = songs.picks(blended(d, scores[cfg], bl))
            k = (round(float(p[:, 2].mean()), 6), round(float(p[:, 3].mean()), 6), -i, -j)
            if key is None or k > key:
                best, key = (cfg, bl), k
    return best


def run_seed(df: pd.DataFrame, seed: int) -> dict:
    outer = folds(df["song_id"].unique(), seed, K)
    f = df["song_id"].map(outer).to_numpy()
    res = {n: {} for n in list(PIPES) + ["chorusRule", "rule040"]}
    chosen = {n: [] for n in list(PIPES) + ["chorusRule"]}
    for k in range(K):
        tr, te = df[f != k], df[f == k]
        s_tr, s_te = Songs(tr), Songs(te)
        inner = folds(tr["song_id"].unique(), 1000 + seed * 10 + k, 4)
        inner_scores = {"single": {cfg: oof(tr, inner, context.VARIANTS[cfg[0]], cfg[1]) for cfg in CONFIGS},
                        "bag": {cfg: oof_bag(tr, inner, context.VARIANTS[cfg[0]]) for cfg in PEAK}}
        final = {"single": {}, "bag": {}}
        for name, pipe in PIPES.items():
            (v, t), bl = select(tr, s_tr, inner_scores[pipe["model"]], pipe)
            chosen[name].append(f"{v}/{t}/λ{bl[0]}/{bl[1]}" + (f"/{bl[2][7:]}" if bl[2] != "_prior" and bl[0] else ""))
            cols, cache = context.VARIANTS[v], final[pipe["model"]]
            if (v, t) not in cache:
                cache[(v, t)] = (fit(tr, cols, t).predict(te[cols].to_numpy(dtype=float)) if pipe["model"] == "single"
                                 else predict_bag(fit_bag(tr, cols), te, cols))
            p = s_te.picks(blended(te, cache[(v, t)], bl))
            res[name].update(dict(zip(s_te.ids, p.tolist())))
        # rules without a model: chorus estimate (estimator chosen on training songs), fixed 0:40
        best, key = None, None
        for j, e in enumerate(ESTIMATORS):
            p = s_tr.picks(tr[f"_raw_{e}"].to_numpy())
            kk = (round(float(p[:, 2].mean()), 6), round(float(p[:, 3].mean()), 6), -j)
            if key is None or kk > key:
                best, key = e, kk
        chosen["chorusRule"].append(best)
        res["chorusRule"].update(dict(zip(s_te.ids, s_te.picks(te[f"_raw_{best}"].to_numpy()).tolist())))
        res["rule040"].update(dict(zip(s_te.ids, s_te.picks(te["_prior_raw"].to_numpy()).tolist())))
    return {"picks": res, "chosen": chosen}


# ----------------------------------------------------------------------------- report
METRICS = {"top1": 0, "top3": 1, "strictTop1": 2, "strictTop3": 3}


def report(runs: list, songs: list, est_desc: dict, t0: float) -> dict:
    names = list(PIPES) + ["chorusRule", "rule040"]

    def per_seed(name, m):
        return [float(np.mean([r["picks"][name][s][METRICS[m]] for s in songs])) for r in runs]

    def summ(xs):
        return {"mean": round(float(np.mean(xs)), 4), "sd": round(float(np.std(xs, ddof=1)), 4) if len(xs) > 1 else 0.0,
                "min": round(float(np.min(xs)), 4), "max": round(float(np.max(xs)), 4)}

    pipes = {}
    for n in names:
        pipes[n] = {m: summ(per_seed(n, m)) for m in METRICS}
        pipes[n]["perSeed"] = {m: [round(x, 4) for x in per_seed(n, m)] for m in ("top1", "top3")}
        if n in runs[0]["chosen"]:
            pipes[n]["chosen"] = dict(Counter(c for r in runs for c in r["chosen"][n]).most_common())

    def gains(n, ref):
        out = {}
        for m in ("top1", "top3"):
            g = np.array(per_seed(n, m)) - np.array(per_seed(ref, m))
            out[m] = {"perSeed": [round(float(x), 4) for x in g], "mean": round(float(g.mean()), 4),
                      "seedsUp": int((g > 1e-9).sum()), "seedsDown": int((g < -1e-9).sum())}
        return out

    new = ["chorus", "bag", "bag+prior", "chorusRule"]
    r0 = runs[0]["picks"]
    hit1 = lambda n: [r0[n][s][0] for s in songs]  # noqa: E731
    verdict = {}
    for n in ["chorus", "bag", "bag+prior"]:
        d1 = pipes[n]["top1"]["mean"] - pipes["expanded"]["top1"]["mean"]
        d3 = pipes[n]["top3"]["mean"] - pipes["expanded"]["top3"]["mean"]
        verdict[n] = {"top1VsExpanded": round(d1, 4), "top3VsExpanded": round(d3, 4),
                      "realGain": bool(d1 > 1e-9 and d3 >= -1e-9)}
    return {
        "declared": "13 Dec, before running: see engine/exp_ideas.py docstring",
        "n": len(songs), "seeds": len(runs), "folds": K, "runtimeSec": round(time.time() - t0),
        "pipelines": pipes,
        "gains": {n: {"vsCurrent": gains(n, "current"), "vsExpanded": gains(n, "expanded")} for n in new},
        "mcnemarSeed0Top1": {n: {"vsExpanded": mcnemar(hit1(n), hit1("expanded")),
                                 "vsCurrent": mcnemar(hit1(n), hit1("current"))} for n in new},
        "chorusEstimatorsDescriptive": est_desc,
        "verdict": verdict,
        "perSongSeedHits": {n: ["".join("1" if r["picks"][n][s][0] else "0" for s in songs) for r in runs]
                            for n in names},
        "songOrder": songs,
    }


def main() -> None:
    t0 = time.time()
    df = train.load_dataset().sort_values("song_id", kind="stable").reset_index(drop=True)
    df["grade"] = curve_grades(df)
    df["_prior_raw"] = -(df["start"] - 40.0).abs()
    df["_prior"] = zsc(df, "_prior_raw")
    songs = sorted(df["song_id"].unique())

    est = {sid: chorus_starts(g) for sid, g in df.groupby("song_id", sort=True)}
    for e in ESTIMATORS:
        c = df["song_id"].map({s: est[s][e][0] for s in songs})
        df[f"_raw_{e}"] = -(df["start"] - c).abs()
        df[f"_prior_{e}"] = zsc(df, f"_raw_{e}")

    # descriptive only (all songs, no choice is made from it): how close each estimate is to the fans' peak
    ts = df.groupby("song_id", sort=True)["true_start"].first()
    est_desc = {"0:40": {"medianAbsErrSec": round(float(np.median(np.abs(40.0 - ts))), 1)}}
    for e in ESTIMATORS:
        c = np.array([est[s][e][0] for s in songs])
        est_desc[e] = {"medianAbsErrSec": round(float(np.median(np.abs(c - ts.to_numpy()))), 1),
                       "medianEstimateSec": round(float(np.median(c)), 1),
                       "fallbacks": int(sum(est[s][e][1] for s in songs))}
    print("[exp_ideas] chorus estimates (descriptive):", json.dumps(est_desc), flush=True)

    runs = []
    for seed in SEEDS:
        ts0 = time.time()
        r = run_seed(df, seed)
        r["picks"] = {n: {s: tuple(v) for s, v in p.items()} for n, p in r["picks"].items()}
        runs.append(r)
        print(f"[exp_ideas] seed {seed} ({time.time() - ts0:.0f}s): " + "  ".join(
            f"{n} {np.mean([r['picks'][n][s][0] for s in songs]):.1%}/{np.mean([r['picks'][n][s][1] for s in songs]):.1%}"
            for n in r["picks"]), flush=True)
        OUT.write_text(json.dumps(report(runs, songs, est_desc, t0), indent=1, ensure_ascii=False))

    out = json.loads(OUT.read_text())
    for n, p in out["pipelines"].items():
        print(f"{n:<11} top1 {p['top1']['mean']:.1%} ± {p['top1']['sd']:.1%}   top3 {p['top3']['mean']:.1%} ± "
              f"{p['top3']['sd']:.1%}   strict top1 {p['strictTop1']['mean']:.1%}")
    print(json.dumps({k: out[k] for k in ("gains", "mcnemarSeed0Top1", "verdict")}, indent=1, ensure_ascii=False))
    print(f"wrote {OUT}  ({out['runtimeSec']} s)")


if __name__ == "__main__":
    main()
