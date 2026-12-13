"""Is the backtest result solid, or noise?  ->  data/validation.json

    python -m engine.validate            # ~5 min
    QUICK=1 python -m engine.validate    # 3 seeds instead of 10

Declared 13 Dec, BEFORE running (the analyses and the candidate list do not change after seeing results):

1. Uncertainty: Wilson 95% intervals for every rate; the main result is the official backtest (engine.backtest).
2. Is it better than chance / than the obvious rule? Exact paired McNemar test, model vs "window at 0:40"
   (same songs, same hit rule), and a Poisson-binomial test vs random picks. On all songs and on confirmed labels.
3. Stability: the whole nested backtest repeated with 10 different random song-to-fold assignments (mean, sd, range).
4. Would more songs help? Learning curve: train on 25/50/75/100% of each training fold (fixed base features).
5. Label noise: how often two uploads of the same recording agree on the peak (the ceiling any audio model faces).
6. Candidate improvements, chosen ONLY inside the training songs of each outer fold (nested), never on test songs:
     a. training target: "peak" (window overlaps the fans' peak, current) or "curve" (graded 0-4 from the
        whole Most-replayed curve: every window gets credit for how replayed it is, not only the peak one)
     b. blend with the position prior: score = model_z + lambda * prior_z, lambda in {0, 0.5, 1, 2}
        (prior = closeness to 0:40, the typical first chorus)
     d. (added 13 Dec after the 3-seed quick run showed b. raising top1 but lowering top3; still chosen nested)
        the blend decides only proposal #1, proposals #2-3 stay the model's own ("first" vs "full" blend)
     c. the existing feature-set variants (engine.context.VARIANTS)
   Selection criterion (same as engine.backtest): strict top1, then strict top3, then the simpler option.
   The expanded pipeline is shipped only if its nested, repeated-seed result beats the current one on average;
   either way both numbers are reported.
"""
from __future__ import annotations

import json
import os
from itertools import product

import numpy as np
import pandas as pd
from scipy import stats

from . import config, context, train
from .backtest import _pick, hit_tolerance

SEEDS = list(range(3 if os.environ.get("QUICK") else 10))
K = 5
LAMBDAS = [(0.0, "full")] + [(l, m) for l in (0.5, 1.0, 2.0) for m in ("full", "first")]
LABELS = ["peak", "curve"]
OUT = config.DATA / "validation.json"


# ----------------------------------------------------------------------------- statistics
def wilson(k: int, n: int, z: float = 1.96) -> list:
    if n == 0:
        return [0.0, 0.0]
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(float(c - h), 4), round(float(c + h), 4)]


def rate(xs) -> dict:
    xs = np.asarray(list(xs), dtype=bool)
    return {"k": int(xs.sum()), "n": int(len(xs)), "rate": round(float(xs.mean()), 4) if len(xs) else 0.0,
            "ci95": wilson(int(xs.sum()), len(xs))}


def mcnemar(a, b) -> dict:
    """Exact two-sided McNemar: a, b = per-song hits of two methods on the same songs."""
    a, b = np.asarray(a, bool), np.asarray(b, bool)
    only_a, only_b = int((a & ~b).sum()), int((~a & b).sum())
    n = only_a + only_b
    p = 1.0 if n == 0 else float(min(1.0, 2 * stats.binom.cdf(min(only_a, only_b), n, 0.5)))
    return {"onlyFirst": only_a, "onlySecond": only_b, "p": round(p, 6)}


def vs_random(hits, p_random) -> dict:
    """P(random picks get >= our hits), random = Poisson-binomial with each song's own chance."""
    p = np.asarray(p_random, float)
    dist = np.array([1.0])
    for q in p:                                   # exact Poisson-binomial by convolution
        dist = np.convolve(dist, [1 - q, q])
    k = int(np.sum(hits))
    return {"expectedRandomHits": round(float(p.sum()), 1), "hits": k, "p": float(f"{dist[k:].sum():.3g}")}


# ----------------------------------------------------------------------------- data
def curve_grades(df: pd.DataFrame) -> np.ndarray:
    """0-4 per window from the song's own Most-replayed curve (mean replay value inside the window)."""
    labels = json.loads(config.LABELS_JSON.read_text())["songs"]
    out = np.zeros(len(df), dtype=int)
    for sid, idx in df.groupby("song_id").indices.items():
        hm = labels[sid]["heatmap"]
        t = np.array([p["t"] for p in hm]); v = np.array([p["v"] for p in hm])
        w = df.iloc[idx]
        grid = np.linspace(0, 1, 16)
        m = np.array([np.interp(s + grid * (e - s), t, v).mean() for s, e in zip(w["start"], w["end"])])
        lo, hi = m.min(), m.max()
        g = np.zeros(len(m)) if hi <= lo else (m - lo) / (hi - lo)
        g = np.floor(g * 4.999).astype(int)
        g[w["label"].to_numpy() == 1] = 4          # the peak window keeps the top grade
        out[idx] = g
    return out


def fit(tr: pd.DataFrame, cols, target: str):
    import lightgbm as lgb

    tr = tr.sort_values("song_id", kind="stable")
    group = tr.groupby("song_id", sort=False).size().to_numpy()
    y = tr["label"] if target == "peak" else tr["grade"]
    ds = lgb.Dataset(tr[cols].to_numpy(dtype=float), label=y.to_numpy(), group=group, free_raw_data=False)
    return lgb.train(train.PARAMS, ds, num_boost_round=train.NUM_ROUNDS)


def zsc(df: pd.DataFrame, col: str) -> np.ndarray:
    g = df.groupby("song_id")[col]
    return ((df[col] - g.transform("mean")) / g.transform("std").replace(0, 1)).fillna(0).to_numpy()


def folds(ids, seed: int, k: int) -> dict:
    perm = np.random.default_rng(seed).permutation(sorted(ids))
    return {s: i % k for i, s in enumerate(perm)}


def oof(df: pd.DataFrame, fold_of: dict, cols, target: str) -> np.ndarray:
    s = np.full(len(df), np.nan)
    f = df["song_id"].map(fold_of).to_numpy()
    for k in sorted(set(fold_of.values())):
        tr, te = f != k, f == k
        s[te] = fit(df[tr], cols, target).predict(df[te][cols].to_numpy(dtype=float))
    return s


def final_score(d: pd.DataFrame, lam) -> np.ndarray:
    """lam = (lambda, mode): "full" ranks everything by the blend; "first" takes only proposal #1 from it."""
    lam, mode = lam
    m = zsc(d, "_m")
    b = m + lam * d["_prior"].to_numpy()
    if mode == "full" or lam == 0:
        return b
    out = m.copy()
    for idx in d.groupby("song_id").indices.values():
        out[idx[np.argmax(b[idx])]] = 1e9
    return out


def score_rates(df: pd.DataFrame, scores: np.ndarray, lam):
    d = df.assign(_m=scores)
    d["_s"] = final_score(d, lam)
    picks = [_pick(song, "_s") for _, song in d.groupby("song_id", sort=True)]
    return np.mean([p["strict1"] for p in picks]), np.mean([p["strict3"] for p in picks])


CONFIGS = [(v, t) for t, v in product(LABELS, context.VARIANTS)]   # order = simplicity (peak first)


def choose(tr: pd.DataFrame, seed: int, allowed) -> tuple:
    """Best (variant, target, lambda) by inner 4-fold CV on training songs only."""
    inner = folds(tr["song_id"].unique(), 1000 + seed, 4)
    best, key = None, None
    for i, (v, t) in enumerate(CONFIGS):
        if (v, t) not in allowed["configs"]:
            continue
        s = oof(tr, inner, context.VARIANTS[v], t)
        for j, lam in enumerate(allowed["lambdas"]):
            r1, r3 = score_rates(tr, s, lam)
            k = (round(r1, 6), round(r3, 6), -i, -j)
            if key is None or k > key:
                best, key = (v, t, lam), k
    return best


def nested(df: pd.DataFrame, seed: int, pipelines: dict) -> dict:
    """Outer 5-fold by song; each pipeline chooses inside the training songs; returns per-song picks."""
    outer = folds(df["song_id"].unique(), seed, K)
    f = df["song_id"].map(outer).to_numpy()
    res = {name: {} for name in pipelines}
    chosen = {name: [] for name in pipelines}
    for k in range(K):
        tr, te = df[f != k], df[f == k]
        for name, allowed in pipelines.items():
            v, t, lam = choose(tr, seed * 10 + k, allowed)
            chosen[name].append(f"{v}/{t}/λ{lam[0]}/{lam[1]}")
            s = fit(tr, context.VARIANTS[v], t).predict(te[context.VARIANTS[v]].to_numpy(dtype=float))
            d = te.assign(_m=s)
            d["_s"] = final_score(d, lam)
            for sid, song in d.groupby("song_id", sort=True):
                res[name][sid] = _pick(song, "_s")
    return {"picks": res, "chosen": chosen}


# ----------------------------------------------------------------------------- main
def main() -> None:
    from .backtest import run as backtest_run

    official = backtest_run()      # the official numbers (also rewrites data/backtest*.json, unchanged logic)
    base = json.loads(config.BASELINES_JSON.read_text())
    df = train.load_dataset()
    df["grade"] = curve_grades(df)
    df["_prior_raw"] = -(df["start"] - 40.0).abs()
    df["_prior"] = zsc(df, "_prior_raw")
    songs = sorted(df["song_id"].unique())
    per_song = {sid: s for sid, s in df.groupby("song_id", sort=True)}
    rnd = {sid: float(((s["start"] - s["true_start"]).abs() <= hit_tolerance(s)).mean()) for sid, s in per_song.items()}
    first = {sid: _pick(s.assign(_f=s["_prior_raw"]), "_f") for sid, s in per_song.items()}

    second = json.loads((config.DATA / "raw" / "second_uploads.json").read_text()).get("songs", {})
    confirmed = [s for s in songs if s in second and second[s].get("agrees")]

    pipelines = {
        "current": {"configs": {(v, "peak") for v in context.VARIANTS}, "lambdas": [(0.0, "full")]},
        "expanded": {"configs": set(CONFIGS), "lambdas": LAMBDAS},
    }
    runs = []
    for seed in SEEDS:
        r = nested(df, seed, pipelines)
        runs.append(r)
        print(f"[validate] seed {seed}: " + "  ".join(
            f"{n} top1={np.mean([p['hit1'] for p in r['picks'][n].values()]):.1%} "
            f"top3={np.mean([p['hit3'] for p in r['picks'][n].values()]):.1%}" for n in pipelines), flush=True)

    def summary(name: str, metric: str) -> dict:
        xs = [np.mean([r["picks"][name][s][metric] for s in songs]) for r in runs]
        return {"mean": round(float(np.mean(xs)), 4), "sd": round(float(np.std(xs, ddof=1)) if len(xs) > 1 else 0.0, 4),
                "min": round(float(np.min(xs)), 4), "max": round(float(np.max(xs)), 4)}

    def tests(name: str, ids: list) -> dict:
        """Per-song hits pooled over seeds as a majority vote would hide variance: use seed 0 for paired tests."""
        p = runs[0]["picks"][name]
        h1 = [p[s]["hit1"] for s in ids]
        return {
            "top1": rate(h1), "top3": rate(p[s]["hit3"] for s in ids),
            "firstChorusTop1": rate(first[s]["hit1"] for s in ids),
            "randomTop1": round(float(np.mean([rnd[s] for s in ids])), 4),
            "vsFirstChorus": mcnemar(h1, [first[s]["hit1"] for s in ids]),
            "vsRandom": vs_random(h1, [rnd[s] for s in ids]),
            "positionOnlyTop3": rate(pos3[s]["hit3"] for s in ids),
            "top3VsPositionOnlyTop3": mcnemar([p[s]["hit3"] for s in ids], [pos3[s]["hit3"] for s in ids]),
        }

    # fair top-3 baseline: 3 fixed positions (start times) learned from the TRAINING songs' peaks, same folds as seed 0
    outer0 = folds(songs, SEEDS[0], K)
    pos3 = {}
    for k in range(K):
        tr_ids = [s for s in songs if outer0[s] != k]
        grid = np.arange(10.0, 180.0, 2.5)
        hit_at = lambda g, s: abs(g - float(per_song[s]["true_start"].iat[0])) <= hit_tolerance(per_song[s])  # noqa: E731
        chosen_pos = []
        for _ in range(3):   # greedy: next position that covers most not-yet-covered training songs, >= 7.5 s apart
            left = [s for s in tr_ids if not any(hit_at(g, s) for g in chosen_pos)]
            ok = [g for g in grid if all(abs(g - c) >= 7.5 for c in chosen_pos)]
            chosen_pos.append(max(ok, key=lambda g: sum(hit_at(g, s) for s in left)))
        for s in songs:
            if outer0[s] == k:
                st = per_song[s]["start"].to_numpy()
                near = [st[np.abs(st - g).argmin()] for g in chosen_pos]
                tol = hit_tolerance(per_song[s]); ts = float(per_song[s]["true_start"].iat[0])
                pos3[s] = {"hit1": abs(near[0] - ts) <= tol, "hit3": any(abs(x - ts) <= tol for x in near), "pos": chosen_pos}
    print(f"[validate] position-only top3 baseline: top1 {np.mean([pos3[s]['hit1'] for s in songs]):.1%} "
          f"top3 {np.mean([pos3[s]['hit3'] for s in songs]):.1%}  (positions e.g. {pos3[songs[0]]['pos']})", flush=True)

    # learning curve: fixed base features, peak target, no prior; fraction of each training fold
    lc = {}
    for frac in (0.25, 0.5, 0.75, 1.0):
        xs = []
        for seed in SEEDS[:5]:
            outer = folds(songs, seed, K)
            f = df["song_id"].map(outer).to_numpy()
            hits = []
            for k in range(K):
                tr_ids = [s for s in songs if outer[s] != k]
                keep = set(np.random.default_rng(seed + 7).permutation(tr_ids)[: max(10, int(len(tr_ids) * frac))])
                tr, te = df[df["song_id"].isin(keep)], df[f == k]
                s = fit(tr, context.VARIANTS["base"], "peak").predict(te[context.VARIANTS["base"]].to_numpy(dtype=float))
                hits += [_pick(song, "_m")["hit1"] for _, song in te.assign(_m=s).groupby("song_id")]
            xs.append(np.mean(hits))
        lc[str(int(round(frac * (K - 1) / K * len(songs))))] = round(float(np.mean(xs)), 4)
        print(f"[validate] learning curve: {frac:.0%} of training songs -> top1 {np.mean(xs):.1%}", flush=True)

    n2 = len([s for s in songs if s in second])
    agree = sum(bool(second[s].get("agrees")) for s in songs if s in second)
    out = {
        "declared": "13 Dec, before running: see engine/validate.py docstring",
        "official": {
            "n": official["n"], "top1": rate(r["hit"] for r in official["songs"]),
            "top3": {"rate": official["top3"], "ci95": wilson(round(official["top3"] * official["n"]), official["n"])},
            "firstChorus": base.get("firstChorus"), "random": official["baselineRandom"],
        },
        "repeatedCV": {"seeds": len(SEEDS), "folds": K,
                       **{n: {"top1": summary(n, "hit1"), "top3": summary(n, "hit3"), "strictTop1": summary(n, "strict1"),
                              "chosen": [c for r in runs for c in r["chosen"][n]]} for n in pipelines}},
        "tests": {n: {"all": tests(n, songs), "confirmed": tests(n, confirmed)} for n in pipelines},
        "expandedVsCurrent": {
            "perSeedTop1Gain": [round(float(np.mean([r["picks"]["expanded"][s]["hit1"] for s in songs])
                                           - np.mean([r["picks"]["current"][s]["hit1"] for s in songs])), 4) for r in runs],
            "seed0": mcnemar([runs[0]["picks"]["expanded"][s]["hit1"] for s in songs],
                             [runs[0]["picks"]["current"][s]["hit1"] for s in songs]),
        },
        "learningCurve": {"trainingSongs->top1": lc, "note": "fixed base features, peak target, 5 seeds"},
        "labelNoise": {"songsWithSecondUpload": n2, "uploadsAgree": rate([True] * agree + [False] * (n2 - agree)),
                       "confirmed": len(confirmed)},
    }
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False))
    print(json.dumps({k: out[k] for k in ("repeatedCV", "expandedVsCurrent", "learningCurve", "labelNoise")}, indent=1,
                     ensure_ascii=False, default=str)[:4000])
    print(json.dumps(out["tests"], indent=1)[:3000])
    print(f"wrote {OUT}")


if __name__ == "__main__":
    main()
