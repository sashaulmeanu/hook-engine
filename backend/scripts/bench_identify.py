"""Recognition benchmark on fresh excerpts -> data/identify_bench.json  (audio-only, no network)

    python scripts/bench_identify.py

Declared 13 Dec before running; thresholds (engine.identify MIN_SCORE / MIN_MARGIN) are NOT changed by this.
- Positives: for every catalogue song, 2 random excerpts (new seed, never used before) x lengths 10 s / 20 s
  x conditions clean / noise (10 dB SNR) / phone (300-3400 Hz band + 20 dB noise). Correct = the right song.
- Negatives ("a song we do not have"): the same excerpts scored with the song's OWN fingerprint removed
  (leave-one-out). Correct = no match. A match to another version of the same title is counted separately.
"""
from __future__ import annotations

import json
import re
import sys
import time
import unicodedata
from pathlib import Path

import numpy as np

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from engine import config, identify  # noqa: E402
from engine.ingest import load_audio  # noqa: E402

SEED = 20261213
LENGTHS = (10.0, 20.0)
CONDITIONS = ("clean", "noise10dB", "phone")
OUT = config.DATA / "identify_bench.json"


def degrade(x: np.ndarray, cond: str, rng, sr: int) -> np.ndarray:
    if cond == "clean":
        return x
    from scipy.signal import butter, sosfilt

    if cond == "phone":
        x = sosfilt(butter(4, [300, 3400], btype="band", fs=sr, output="sos"), x)
        snr = 20.0
    else:
        snr = 10.0
    p = float(np.mean(x ** 2)) or 1e-9
    return (x + rng.normal(0, np.sqrt(p / 10 ** (snr / 10)), len(x))).astype(np.float32)


def title_key(sid: str, labels: dict) -> str:
    t = labels.get(sid, {}).get("title", sid)
    t = unicodedata.normalize("NFKD", t.lower()).encode("ascii", "ignore").decode()
    return re.sub(r"\(.*?\)|[^a-z0-9]", "", t)


def wilson(k: int, n: int) -> list:
    if not n:
        return [0, 0]
    z, p = 1.96, k / n
    d = 1 + z * z / n
    c, h = (p + z * z / (2 * n)) / d, z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [round(c - h, 4), round(c + h, 4)]


def main() -> None:
    refs = identify._load()
    ids = sorted(refs)
    labels = json.loads(config.LABELS_JSON.read_text())["songs"]
    key = {s: title_key(s, labels) for s in ids}
    rng = np.random.default_rng(SEED)
    trials = []
    t0 = time.time()
    for i, sid in enumerate(ids, 1):
        path = next(config.AUDIO_DIR.glob(f"{sid}.*"))
        y, sr = load_audio(path)
        dur = len(y) / sr
        for _ in range(2):
            for L in LENGTHS:
                st = float(rng.uniform(0.1 * dur, max(0.1 * dur, 0.9 * dur - L)))
                seg = y[int(st * sr): int((st + L) * sr)]
                for cond in CONDITIONS:
                    fp = identify.fingerprint(degrade(seg, cond, rng, sr), sr)
                    sc = np.array([identify._best(fp, refs[r]) for r in ids])
                    trials.append({"song": sid, "len": L, "cond": cond, "start": round(st, 1), "scores": sc})
        if i % 20 == 0:
            print(f"[bench] {i}/{len(ids)} songs, {len(trials)} trials, {time.time() - t0:.0f}s", flush=True)

    def decide(sc: np.ndarray, mask: np.ndarray):
        s = np.where(mask, sc, -1.0)
        o = np.argsort(s)[::-1]
        s1, s2 = s[o[0]], s[o[1]]
        return None if s1 < identify.MIN_SCORE or s1 - s2 < identify.MIN_MARGIN else ids[o[0]]

    def same_song(a: str, b: str) -> bool:
        """Another version of the same song: same artist and one title contains the other (Nostalgia / Nostalgia de Craciun)."""
        ka, kb = key[a], key[b]
        same_artist = labels.get(a, {}).get("artist") == labels.get(b, {}).get("artist")
        return ka == kb or (same_artist and (ka.startswith(kb) or kb.startswith(ka)))

    rows = []
    for t in trials:
        own = ids.index(t["song"])
        allm = np.ones(len(ids), bool)
        loo = allm.copy(); loo[own] = False
        pos, neg = decide(t["scores"], allm), decide(t["scores"], loo)
        rows.append({"len": t["len"], "cond": t["cond"],
                     "pos": "correct" if pos == t["song"] else ("unknown" if pos is None else "wrong"),
                     "neg": "unknown" if neg is None else ("other version" if same_song(neg, t["song"]) else "false match"),
                     "negMatch": neg,
                     "song": t["song"], "own": float(t["scores"][own]),
                     "bestOther": float(np.max(t["scores"][loo]))})

    def block(rs) -> dict:
        n = len(rs)
        k = sum(r["pos"] == "correct" for r in rs)
        fm = sum(r["neg"] == "false match" for r in rs)
        return {"trials": n, "recognised": k, "recognisedRate": round(k / n, 4), "ci95": wilson(k, n),
                "wrongSong": sum(r["pos"] == "wrong" for r in rs),
                "unknownSongFalseMatches": fm, "falseMatchRate": round(fm / n, 4), "falseMatchCi95": wilson(fm, n),
                "otherVersionMatches": sum(r["neg"] == "other version" for r in rs)}

    out = {"declared": "13 Dec, before running; thresholds unchanged", "seed": SEED, "songs": len(ids),
           "thresholds": {"minScore": identify.MIN_SCORE, "minMargin": identify.MIN_MARGIN},
           "all": block(rows),
           "byLength": {str(int(L)): block([r for r in rows if r["len"] == L]) for L in LENGTHS},
           "byCondition": {c: block([r for r in rows if r["cond"] == c]) for c in CONDITIONS},
           "scoreSeparation": {"ownSongMin": round(min(r["own"] for r in rows), 3),
                               "ownSongP05": round(float(np.percentile([r["own"] for r in rows], 5)), 3),
                               "bestOtherP99": round(float(np.percentile([r["bestOther"] for r in rows], 99)), 3),
                               "bestOtherMax": round(max(r["bestOther"] for r in rows), 3)},
           "falseMatches": [{k: r[k] for k in ("song", "negMatch", "len", "cond", "bestOther")} for r in rows if r["neg"] == "false match"],
           "misses": [r for r in rows if r["pos"] != "correct"][:40]}
    OUT.write_text(json.dumps(out, indent=1))
    print(json.dumps({k: out[k] for k in ("all", "byLength", "byCondition", "scoreSeparation")}, indent=1))


if __name__ == "__main__":
    main()
