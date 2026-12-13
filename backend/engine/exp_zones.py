"""Experiment: typical-position zones + the model choosing the exact window inside each zone.  -> data/exp_zones.json

    python -m engine.exp_zones

Declared 13 Dec, after engine.validate showed that 3 fixed positions learned from training songs reach top3 75%
(model 71%) while the model wins clearly on confirmed labels. Idea: keep the 3 typical zones (learned from the
TRAINING songs' peaks only) and let the model pick the best window within +-X s of each zone.

Everything nested, 10 seeds x 5 outer folds (same as engine.validate):
  inner 4-fold CV on the training songs chooses jointly: feature-set variant, X in {0,5,10,15,20,30} s,
  order of the 3 picks (zone order / model score), mode ("zones" = 3 zone picks; "model1+zones" = model's own #1,
  then the 2 best zone picks), or "plain" (= current pipeline, no zones). Zones are learned from inner-training
  songs for the inner evaluation and from all training songs for the outer test.
  Criterion (same as backtest): strict top1, then strict top3, then simpler.
"""
from __future__ import annotations

import json
from collections import Counter

import numpy as np
import pandas as pd

from . import config, context, train
from .backtest import HIT_OVERLAP, hit_tolerance
from .validate import fit, folds, mcnemar, rate, oof

SEEDS = list(range(10))
K = 5
XS = [0, 5, 10, 15, 20, 30]
GRID = [("plain", None, None)] + [(m, x, o) for m in ("zones", "model1+zones") for x in XS for o in ("zone", "model")] \
    + [("model2+zone", x, "zone") for x in XS]   # added after the first run: model's own #1-#2, #3 from the best uncovered zone
PIPES = {"current": {"plain"}, "zones": {"plain", "zones", "model1+zones"}, "hybrid": {"plain", "model2+zone"}}
OUT = config.DATA / "exp_zones.json"


def zones(song_frames: dict, ids) -> list:
    """3 start times covering most training peaks (greedy), >= 7.5 s apart."""
    grid = np.arange(10.0, 180.0, 2.5)
    ts = {s: (float(song_frames[s]["true_start"].iat[0]), hit_tolerance(song_frames[s])) for s in ids}
    out = []
    for _ in range(3):
        left = [s for s in ids if not any(abs(g - ts[s][0]) <= ts[s][1] for g in out)]
        ok = [g for g in grid if all(abs(g - c) >= 7.5 for c in out)]
        out.append(max(ok, key=lambda g: sum(abs(g - ts[s][0]) <= ts[s][1] for s in left)))
    return out


def _overlaps(a, b, st, en) -> bool:
    return max(0.0, min(en[a], en[b]) - max(st[a], st[b])) >= 0.5 * (en[a] - st[a])


def picks(song: pd.DataFrame, score: np.ndarray, zs: list, mode: str, x, order) -> list:
    st, en = song["start"].to_numpy(), song["end"].to_numpy()
    rank = list(np.argsort(score)[::-1])
    chosen: list = []

    def add(cands):
        for i in cands:
            if all(not _overlaps(i, j, st, en) for j in chosen):
                chosen.append(i)
                return

    if mode == "plain":
        add_all = rank
        for i in add_all:
            if len(chosen) == 3:
                break
            add([i])
        return chosen
    if mode == "model1+zones":
        add(rank[:1])
    if mode == "model2+zone":
        for i in rank:
            if len(chosen) == 2:
                break
            add([i])
    zpicks = []
    for z in zs:
        near = [i for i in rank if abs(st[i] - z) <= x] or [int(np.abs(st - z).argmin())]
        zpicks.append(near)
    if order == "model":
        zpicks.sort(key=lambda c: -score[c[0]])
    for c in zpicks:
        if len(chosen) == 3:
            break
        add(c)
    for i in rank:          # fill if zones collided
        if len(chosen) == 3:
            break
        add([i])
    return chosen


def outcome(song: pd.DataFrame, idx: list) -> dict:
    st = song["start"].to_numpy()
    ts, tol = float(song["true_start"].iat[0]), hit_tolerance(song)
    ov = song["overlap"].to_numpy()
    return {"hit1": abs(st[idx[0]] - ts) <= tol, "hit3": any(abs(st[i] - ts) <= tol for i in idx),
            "strict1": ov[idx[0]] >= HIT_OVERLAP, "strict3": any(ov[i] >= HIT_OVERLAP for i in idx)}


def evaluate(df, frames, scores, zs, combo) -> list:
    d = df.assign(_m=scores)
    return [outcome(frames[s], picks(frames[s], song["_m"].to_numpy(), zs, *combo))
            for s, song in d.groupby("song_id", sort=True)]


def main() -> None:
    df = train.load_dataset()
    frames = {s: g for s, g in df.groupby("song_id", sort=True)}
    songs = sorted(frames)
    variants = list(context.VARIANTS)
    res = {n: [] for n in PIPES}
    per_song0 = {}
    all_hits_seed = []
    chosen = []
    for seed in SEEDS:
        outer = folds(songs, seed, K)
        f = df["song_id"].map(outer).to_numpy()
        hits = {n: {} for n in PIPES}
        for k in range(K):
            tr = df[f != k]
            tr_ids = sorted(tr["song_id"].unique())
            inner = folds(tr_ids, 1000 + seed * 10 + k, 4)
            fi = tr["song_id"].map(inner).to_numpy()
            # inner zones: learned without the inner test songs
            best = {n: (None, None) for n in PIPES}
            zin = {kk: zones(frames, [x for x in tr_ids if inner[x] != kk]) for kk in range(4)}
            for vi, v in enumerate(variants):
                s = oof(tr, inner, context.VARIANTS[v], "peak")
                for gi, combo in enumerate(GRID):
                    outs = []
                    for kk in range(4):
                        m = fi == kk
                        outs += evaluate(tr[m], frames, s[m], zin[kk], combo)
                    key = (round(np.mean([o["strict1"] for o in outs]), 6), round(np.mean([o["strict3"] for o in outs]), 6), -gi, -vi)
                    for name in PIPES:
                        if combo[0] not in PIPES[name]:
                            continue
                        if best[name][0] is None or key > best[name][0]:
                            best[name] = (key, (v, combo))
            zs_out = zones(frames, tr_ids)
            te = df[f == k]
            for name in PIPES:
                v, combo = best[name][1]
                s = fit(tr, context.VARIANTS[v], "peak").predict(te[context.VARIANTS[v]].to_numpy(dtype=float))
                for (sid, _), o in zip(te.groupby("song_id", sort=True), evaluate(te, frames, s, zs_out, combo)):
                    hits[name][sid] = o
                if name == "hybrid":
                    chosen.append(f"{v}/{combo[0]}/X{combo[1]}/{combo[2]}")
        for name in res:
            res[name].append({m: float(np.mean([hits[name][s][m] for s in songs])) for m in ("hit1", "hit3", "strict1", "strict3")})
        all_hits_seed.append(hits)
        if seed == 0:
            per_song0 = hits
        print(f"[zones] seed {seed}: " + "  ".join(f"{n} top1={res[n][-1]['hit1']:.1%} top3={res[n][-1]['hit3']:.1%}" for n in PIPES), flush=True)

    summ = lambda name, m: {"mean": round(float(np.mean([r[m] for r in res[name]])), 4),  # noqa: E731
                            "sd": round(float(np.std([r[m] for r in res[name]], ddof=1)), 4)}
    second = json.loads((config.DATA / "raw" / "second_uploads.json").read_text()).get("songs", {})
    conf = [s for s in songs if s in second and second[s].get("agrees")]
    all_hits = [h for hs in all_hits_seed for h in [hs]]
    all_hits = {n: [h[n] for h in all_hits_seed] for n in PIPES}
    out = {
        "declared": "13 Dec, see module docstring",
        **{name: {m: summ(name, m) for m in ("hit1", "hit3", "strict1", "strict3")} for name in res},
        "perSeedGain": {n: {m: [round(z[m] - c[m], 4) for z, c in zip(res[n], res["current"])] for m in ("hit1", "hit3")} for n in ("zones", "hybrid")},
        "seed0": {n: {"top1": mcnemar([per_song0[n][s]["hit1"] for s in songs], [per_song0["current"][s]["hit1"] for s in songs]),
                      "top3": mcnemar([per_song0[n][s]["hit3"] for s in songs], [per_song0["current"][s]["hit3"] for s in songs]),
                      "confirmedTop1": rate(per_song0[n][s]["hit1"] for s in conf),
                      "confirmedTop3": rate(per_song0[n][s]["hit3"] for s in conf),
                      "confirmedTop3VsCurrent": mcnemar([per_song0[n][s]["hit3"] for s in conf], [per_song0["current"][s]["hit3"] for s in conf])}
                  for n in PIPES},
        "confirmedPooledOverSeeds": {n: {m: round(float(np.mean([h[s][m] for h in all_hits[n] for s in conf])), 4) for m in ("hit1", "hit3")}
                                     for n in PIPES},
        "chosen": Counter(chosen).most_common(),
    }
    OUT.write_text(json.dumps(out, indent=1, ensure_ascii=False))
    print(json.dumps(out, indent=1, ensure_ascii=False)[:3000])


if __name__ == "__main__":
    main()
