"""M2: bar-aligned 15 s candidate windows, heuristic baseline, feature cache.

    python -m engine.candidates path/to/file.mp3     # prints the heuristic top 5

Cache per song: data/cache/features/{id}.parquet (one row per window)
                data/cache/features/{id}.json    (duration, tempo, beats, bars)
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from typing import Tuple

import numpy as np
import pandas as pd

from . import config, features
from .ingest import load_audio

# heuristic baseline = weighted loudness + repetition + boundary (z-scored within the song)
HEURISTIC_WEIGHTS = {"rms_mean_rel": 0.40, "rep_max": 0.35, "novelty_start": 0.25}


def bar_lines(beat_times: np.ndarray, beat_onset: np.ndarray, duration: float) -> np.ndarray:
    """Assume 4/4. The downbeat phase is the one whose beats carry the strongest onsets."""
    if len(beat_times) < 8:
        return np.arange(0.0, max(duration, 0.1), 2.0)  # no reliable beat: 2 s grid
    phase = int(np.argmax([beat_onset[p::4].mean() for p in range(4)]))
    return beat_times[phase::4]


def make_windows(bars: np.ndarray, duration: float) -> Tuple[np.ndarray, np.ndarray]:
    starts = bars[bars + config.WINDOW_SEC <= duration + 1e-6]
    if len(starts) == 0:  # clip shorter than 15 s: the whole clip is the only candidate
        return np.array([0.0]), np.array([min(config.WINDOW_SEC, duration)])
    return starts, starts + config.WINDOW_SEC


def heuristic_score(df: pd.DataFrame) -> np.ndarray:
    score = np.zeros(len(df))
    for col, w in HEURISTIC_WEIGHTS.items():
        x = df[col].to_numpy(dtype=float)
        score += w * (x - x.mean()) / (x.std() + 1e-9)
    return score


def top_candidates(df: pd.DataFrame, score_col: str, k: int = 3, max_overlap: float = 0.5) -> pd.DataFrame:
    """Best-first picks; a pick is skipped if it overlaps an earlier pick by >= max_overlap."""
    picked = []
    for idx in df[score_col].to_numpy().argsort()[::-1]:
        s, e = df["start"].iat[idx], df["end"].iat[idx]
        if all(
            max(0.0, min(e, df["end"].iat[j]) - max(s, df["start"].iat[j])) < max_overlap * (e - s)
            for j in picked
        ):
            picked.append(idx)
        if len(picked) == k:
            break
    out = df.iloc[picked].copy()
    out.insert(0, "rank", range(1, len(out) + 1))
    return out


def analyze_audio(y: np.ndarray, sr: int = config.SR) -> Tuple[dict, pd.DataFrame]:
    fr = features.extract_frames(y, sr)
    bars = bar_lines(fr["beat_times"], fr["beat_onset"], fr["duration"])
    starts, ends = make_windows(bars, fr["duration"])
    df = features.window_features(fr, starts, ends, bars)
    df["heuristic"] = heuristic_score(df)
    meta = {
        "duration": round(fr["duration"], 3),
        "tempo": round(fr["tempo"], 2),
        "beats": [round(float(t), 3) for t in fr["beat_times"]],
        "bars": [round(float(t), 3) for t in bars],
    }
    return meta, df


def analyze_file(path: Path) -> Tuple[dict, pd.DataFrame]:
    y, sr = load_audio(Path(path))
    return analyze_audio(y, sr)


def _paths(song_id: str) -> Tuple[Path, Path]:
    return config.CACHE_FEATURES / f"{song_id}.parquet", config.CACHE_FEATURES / f"{song_id}.json"


def is_cached(song_id: str) -> bool:
    pq, js = _paths(song_id)
    return pq.exists() and js.exists()


def load_cached(song_id: str) -> Tuple[dict, pd.DataFrame]:
    pq, js = _paths(song_id)
    return json.loads(js.read_text()), pd.read_parquet(pq)


def save_cached(song_id: str, meta: dict, df: pd.DataFrame) -> None:
    config.CACHE_FEATURES.mkdir(parents=True, exist_ok=True)
    pq, js = _paths(song_id)
    df.to_parquet(pq, index=False)
    js.write_text(json.dumps(meta))


def analyze_song(song_id: str, path: Path, force: bool = False) -> Tuple[dict, pd.DataFrame]:
    """Analyse one song and cache it; served from cache unless force=True."""
    if is_cached(song_id) and not force:
        return load_cached(song_id)
    meta, df = analyze_file(path)
    config.CACHE_FEATURES.mkdir(parents=True, exist_ok=True)
    pq, js = _paths(song_id)
    df.to_parquet(pq, index=False)
    js.write_text(json.dumps(meta))
    return meta, df


def fmt_time(t: float) -> str:
    return f"{int(t // 60)}:{t % 60:04.1f}"


def main() -> None:
    if len(sys.argv) != 2:
        sys.exit("usage: python -m engine.candidates path/to/file.mp3")
    path = Path(sys.argv[1])
    if not path.is_file():
        sys.exit(f"not a file: {path}")
    t0 = time.time()
    y, sr = load_audio(path)
    t1 = time.time()
    meta, df = analyze_audio(y, sr)
    t2 = time.time()
    print(f"{path.name}: {meta['duration']:.1f}s  {meta['tempo']:.1f} bpm  "
          f"{len(meta['beats'])} beats  {len(meta['bars'])} bars  {len(df)} windows")
    print(f"load {t1 - t0:.1f}s + analyse {t2 - t1:.1f}s = {t2 - t0:.1f}s")
    print("\nheuristic top 5 (weighted loudness + repetition + boundary)")
    print(f"{'rank':>4} {'start':>7} {'end':>7} {'score':>6} {'loud':>5} {'repeat':>6} {'bound':>5} {'vocal':>5}")
    for r in top_candidates(df, "heuristic", k=5).itertuples(index=False):
        print(f"{r.rank:>4} {fmt_time(r.start):>7} {fmt_time(r.end):>7} {r.heuristic:>6.2f} "
              f"{r.rms_mean_rel:>5.2f} {r.rep_max:>6.2f} {r.novelty_start:>5.2f} {r.vocal_rel:>5.2f}")


if __name__ == "__main__":
    main()
