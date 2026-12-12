"""Scoring + SongDetail assembly (dicts in the frozen contract shape).

Honesty rule: for a LABELLED song the candidates shown are the out-of-fold ones written by
engine.backtest (the model that produced them never saw that song), and `hit` is the
backtest's verdict. The final model (trained on everything) is only used for songs without
a label and for uploads.
"""
from __future__ import annotations

import hashlib
import json
from functools import lru_cache
from pathlib import Path
from typing import List, Optional

import numpy as np
import pandas as pd

from . import candidates, config, context
from .features import FEATURE_COLUMNS
from .ingest import load_audio

N_PEAKS = 2000
UPLOADS = config.CACHE / "uploads"


@lru_cache(maxsize=1)
def _model():
    if not config.MODEL_PATH.exists():
        return None
    import lightgbm as lgb

    return lgb.Booster(model_file=str(config.MODEL_PATH))


def score_windows(df: pd.DataFrame) -> np.ndarray:
    """Final-model score per window; falls back to the heuristic if no model is trained."""
    model = _model()
    if model is None:
        return df["heuristic"].to_numpy(dtype=float)
    cols = model.feature_name()                 # the feature set the final model was trained on
    if any(c not in df.columns for c in cols):
        df = context.add_context(df)
    return model.predict(df[cols].to_numpy(dtype=float))


def to_candidates(df: pd.DataFrame, scores: np.ndarray) -> List[dict]:
    """Top 3 non-overlapping windows; score is min-max normalised to 0..1 within the song."""
    lo, hi = float(np.min(scores)), float(np.max(scores))
    d = df[["start", "end"]].copy()
    d["score"] = (scores - lo) / (hi - lo) if hi > lo else np.ones(len(df))
    top = candidates.top_candidates(d, "score", k=3)
    return [{"rank": int(r.rank), "start": round(float(r.start), 2), "end": round(float(r.end), 2),
             "score": round(float(r.score), 4)} for r in top.itertuples(index=False)]


def compute_peaks(y: np.ndarray, n: int = N_PEAKS) -> List[float]:
    """n-point max-abs envelope normalised to 0..1."""
    a = np.abs(np.asarray(y, dtype=np.float32))
    if len(a) == 0:
        return [0.0] * n
    edges = np.linspace(0, len(a), n + 1).astype(int)
    env = np.array([a[s:e].max() if e > s else 0.0 for s, e in zip(edges[:-1], edges[1:])])
    m = float(env.max())
    return [round(float(v), 3) for v in (env / m if m > 0 else env)]


# --------------------------------------------------------------------------- catalogue

def _json(path: Path) -> Optional[dict]:
    return json.loads(path.read_text()) if path.exists() else None


def backtest_hits() -> dict:
    bt = _json(config.BACKTEST_JSON)
    return {s["id"]: s["hit"] for s in bt["songs"]} if bt else {}


def songs_index() -> List[dict]:
    """Song list (contract shape) from labels.json + backtest.json. No audio work."""
    labels = _json(config.LABELS_JSON)
    if labels is None:
        return []
    hits = backtest_hits()
    return [
        {"id": sid, "title": r["title"], "artist": r["artist"], "duration": float(r["audio_duration"]),
         "hit": hits.get(sid) if r["status"] == "labelled" else None}
        for sid, r in labels["songs"].items() if r["audio_duration"] is not None
    ]


def audio_path(song_id: str) -> Optional[Path]:
    """Source audio for a catalogue song or an upload."""
    labels = _json(config.LABELS_JSON)
    if labels and song_id in labels["songs"]:
        p = config.AUDIO_DIR / labels["songs"][song_id]["audio_file"]
        return p if p.is_file() else None
    hits = sorted(UPLOADS.glob(f"{song_id}.*")) if UPLOADS.exists() else []
    return hits[0] if hits else None


def song_detail(song_id: str) -> Optional[dict]:
    """Compute SongDetail for a catalogue song (slow path: decodes the audio once)."""
    labels = _json(config.LABELS_JSON)
    if labels is None or song_id not in labels["songs"]:
        return None
    rec = labels["songs"][song_id]
    path = config.AUDIO_DIR / rec["audio_file"]
    if not path.is_file():
        return None
    y, sr = load_audio(path)
    if candidates.is_cached(song_id):
        meta, df = candidates.load_cached(song_id)
    else:
        meta, df = candidates.analyze_audio(y, sr)
    labelled = rec["status"] == "labelled"
    oof = (_json(config.OOF_JSON) or {}).get(song_id) if labelled else None
    return {
        "id": song_id, "title": rec["title"], "artist": rec["artist"], "duration": meta["duration"],
        "hit": backtest_hits().get(song_id) if labelled else None,
        "peaks": compute_peaks(y),
        "heatmap": rec["heatmap"] if labelled else None,
        "replayPeak": rec["replay_peak"] if labelled else None,
        "candidates": oof if oof else to_candidates(df, score_windows(df)),
        "beats": meta["beats"],
    }


# --------------------------------------------------------------------------- uploads

def upload_id(data: bytes) -> str:
    return "upload-" + hashlib.sha1(data).hexdigest()[:16]


def analyze_upload(data: bytes, filename: str) -> dict:
    """SongDetail for an uploaded file: no label, so heatmap / replayPeak / hit are null."""
    sid = upload_id(data)
    ext = Path(filename or "").suffix.lower() or ".mp3"
    if ext not in (".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"):
        raise ValueError(f"unsupported audio type: {ext}")
    UPLOADS.mkdir(parents=True, exist_ok=True)
    path = UPLOADS / f"{sid}{ext}"
    path.write_bytes(data)
    try:
        y, sr = load_audio(path)
        if len(y) < sr:  # under 1 s: nothing to analyse
            raise ValueError("audio is shorter than 1 second")
        meta, df = candidates.analyze_audio(y, sr)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return {
        "id": sid, "title": Path(filename or "upload").stem, "artist": "upload", "duration": meta["duration"],
        "hit": None, "peaks": compute_peaks(y), "heatmap": None, "replayPeak": None,
        "candidates": to_candidates(df, score_windows(df)), "beats": meta["beats"],
    }
