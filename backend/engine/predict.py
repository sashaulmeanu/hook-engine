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


def backtest_ranks() -> dict:
    """Song id -> first of the 3 out-of-fold proposals within the hit margin (None = no proposal was)."""
    bt = _json(config.BACKTEST_JSON)
    return {s["id"]: s.get("hitRank") for s in bt["songs"]} if bt else {}


def grades() -> dict:
    """Song id -> {hit, hitRank, labelQuality} for every graded song: the backtest ("test set") plus the songs
    graded outside it by the final model (data/extra_grades.json)."""
    out = {sid: {"hit": h, "hitRank": r, "labelQuality": "test set"}
           for (sid, h), r in zip(backtest_hits().items(), backtest_ranks().values())}
    for sid, g in (_json(config.DATA / "extra_grades.json") or {}).items():
        out.setdefault(sid, {"hit": g["hit"], "hitRank": g["hitRank"], "labelQuality": g["labelQuality"]})
    # No fan graph anywhere (own upload and second uploads searched): no hit/miss is possible. The only honest
    # rating is the test-set rate (the model's confidence does not predict hits: 50/44/60% by margin tercile).
    for sid, r in ((_json(config.LABELS_JSON) or {}).get("songs") or {}).items():
        if r.get("audio_duration") is not None:
            why = "only an abnormal spike" if r.get("status") == "labelled" else "no fan data"
            out.setdefault(sid, {"hit": None, "hitRank": None, "labelQuality": f"estimate: {why}"})
    return out


def rescued_label(song_id: str) -> Optional[dict]:
    """{heatmap, replayPeak} from the second upload that a "usable (second upload)" grade was scored against
    (data/raw/second_uploads.json "rescued"), so the peak shown in the UI is the one behind HIT/MISS.
    None when the song was not rescued. Falls back to the stored peak start (no heatmap) if the raw graph is gone."""
    rescued = ((_json(config.DATA / "raw" / "second_uploads.json") or {}).get("rescued") or {}).get(song_id)
    if not rescued:
        return None
    from . import heatmap

    labels = (_json(config.LABELS_JSON) or {}).get("songs") or {}
    dur = (labels.get(song_id) or {}).get("audio_duration")
    raw = heatmap.load_raw(rescued["youtube_id"]) if rescued.get("youtube_id") else None
    lab = heatmap.label_from_heatmap(raw["heatmap"], float(dur)) if raw and raw.get("heatmap") and dur else None
    peak_start = float(rescued["peak_start"])
    if lab and abs(float(lab["replay_peak"]["start"]) - peak_start) < 0.01:
        return {"heatmap": lab["heatmap"], "replayPeak": lab["replay_peak"]}
    return {"heatmap": None,
            "replayPeak": {"start": round(peak_start, 2), "end": round(peak_start + config.WINDOW_SEC, 2)}}


def corrections(song_id: str) -> dict:
    """Fields to lay over a cached SongDetail so it matches the current grades (and, for songs graded on a
    second upload, the peak that grade used). Empty dict = nothing to change."""
    g = grades().get(song_id)
    if not g:
        return {}
    out = dict(g)
    q = str(g.get("labelQuality") or "")
    if q.startswith("usable (second upload)"):
        out.update(rescued_label(song_id) or {})
    elif q.startswith("spike ignored"):   # graded on the peak left after ignoring the abnormal spike: show that one
        ts = ((_json(config.DATA / "extra_grades.json") or {}).get(song_id) or {}).get("trueStart")
        if ts is not None:
            out["replayPeak"] = {"start": round(float(ts), 2), "end": round(float(ts) + config.WINDOW_SEC, 2)}
    return out


def songs_index() -> List[dict]:
    """Song list (contract shape) from labels.json + backtest.json. No audio work."""
    labels = _json(config.LABELS_JSON)
    if labels is None:
        return []
    g = grades()
    return [
        {"id": sid, "title": r["title"], "artist": r["artist"], "duration": float(r["audio_duration"]),
         "hit": g.get(sid, {}).get("hit"), "hitRank": g.get(sid, {}).get("hitRank"),
         "labelQuality": g.get(sid, {}).get("labelQuality")}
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
    detail = {
        "id": song_id, "title": rec["title"], "artist": rec["artist"], "duration": meta["duration"],
        **{k: (grades().get(song_id) or {}).get(k) for k in ("hit", "hitRank", "labelQuality")},
        "peaks": compute_peaks(y),
        "heatmap": rec["heatmap"] if labelled else None,
        "replayPeak": rec["replay_peak"] if labelled else None,
        "candidates": oof if oof else to_candidates(df, score_windows(df)),
        "beats": meta["beats"],
    }
    detail.update(corrections(song_id))  # a second-upload grade shows the peak it was scored against
    return detail


# --------------------------------------------------------------------------- uploads

def upload_id(data: bytes) -> str:
    return "upload-" + hashlib.sha1(data).hexdigest()[:16]


def recognise_upload(data: bytes, filename: str) -> Optional[dict]:
    """Catalogue song this upload is (see identify.py), or None. Never raises on bad audio."""
    import tempfile

    from . import identify

    ext = Path(filename or "").suffix.lower() or ".mp3"
    try:
        with tempfile.NamedTemporaryFile(suffix=ext) as f:
            f.write(data)
            f.flush()
            y, sr = load_audio(Path(f.name))
        return identify.identify(y, sr) if len(y) >= 10 * sr else None
    except Exception:
        return None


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
        try:
            y, sr = load_audio(path)
        except Exception as e:  # decoder failure = the file's fault (400); anything later is ours (500)
            raise ValueError(f"could not decode audio: {type(e).__name__}") from e
        if len(y) < sr:  # under 1 s: nothing to analyse
            raise ValueError("audio is shorter than 1 second")
        meta, df = candidates.analyze_audio(y, sr)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    candidates.save_cached(sid, meta, df)  # lets /songs/{id}/explain work for uploads too
    return {
        "id": sid, "title": Path(filename or "upload").stem, "artist": "upload", "duration": meta["duration"],
        "hit": None, "peaks": compute_peaks(y), "heatmap": None, "replayPeak": None,
        "candidates": to_candidates(df, score_windows(df)), "beats": meta["beats"],
    }
