"""Grade the songs outside the backtest wherever SOME replay label exists -> data/extra_grades.json

    python scripts/grade_extra.py

None of these songs was used to train or choose anything (training = in-scope pop songs only), so the FINAL
model's top 3 is out-of-sample for all of them. Label used, in order:
  1. a second upload's usable graph (scripts/second_uploads.py "rescued")       -> quality "usable (second upload)"
  2. the song's own graph when it passes the quality rule (Creative Commons songs) -> "usable"
  3. the song's own graph when it FAILS the rule, with the abnormal spike / trend ignored -> "spike ignored: <reason>"
Songs with no graph at all stay ungraded. Weak-label grades are shown but never counted in the headline numbers.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from engine import candidates, config, context, predict, quality  # noqa: E402
from engine.backtest import hit_tolerance_sec  # noqa: E402

OUT = config.DATA / "extra_grades.json"


def main() -> None:
    labels = json.loads(config.LABELS_JSON.read_text())["songs"]
    in_bt = {s["id"] for s in json.loads(config.BACKTEST_JSON.read_text())["songs"]}
    rescued = json.loads((config.DATA / "raw" / "second_uploads.json").read_text()).get("rescued", {})
    out = {}
    for sid, rec in sorted(labels.items()):
        if sid in in_bt or not candidates.is_cached(sid):
            continue
        if sid in rescued:
            peak, q = float(rescued[sid]["peak_start"]), "usable (second upload)"
        elif rec.get("status") == "labelled" and rec.get("replay_peak"):
            ok, why = quality.label_quality(rec)
            if ok:
                peak, q = float(rec["replay_peak"]["start"]), "usable"
            else:   # abnormal spike / trend ignored (engine/quality.py, declared 13 Dec)
                p2 = quality.peak_ignoring_spikes(rec)
                if p2 is None:
                    continue
                peak, q = p2, f"spike ignored: {why}"
        else:
            continue
        meta, df = candidates.load_cached(sid)
        df = context.add_context(df.assign(song_id=sid))
        cands = predict.to_candidates(df, predict.score_windows(df))
        tol = hit_tolerance_sec(float(meta["duration"]))
        rank = next((c["rank"] for c in cands if abs(c["start"] - peak) <= tol), None)
        out[sid] = {"hit": rank == 1, "hitRank": rank, "trueStart": round(peak, 2), "labelQuality": q,
                    "predStart": cands[0]["start"], "distanceSec": round(abs(cands[0]["start"] - peak), 2)}
    OUT.write_text(json.dumps(out, indent=1))
    for grp in ("usable", "spike ignored"):
        g = [v for v in out.values() if v["labelQuality"].startswith(grp)]
        if g:
            print(f"[grade] {grp}: n={len(g)}  #1 {sum(v['hit'] for v in g)}  top3 {sum(v['hitRank'] is not None for v in g)}")
    print(f"wrote {OUT} ({len(out)} songs)")


if __name__ == "__main__":
    main()
