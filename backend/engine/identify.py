"""Recognise an uploaded file as one of the catalogue songs (audio-only, no network).

Fingerprint = chroma at ~5 frames/s, mean-centred and L2-normalised per frame. A 30 s excerpt
from the middle of the upload is slid over every catalogue fingerprint; the score is the best
mean cosine similarity. We accept a match only when it is both high and clearly ahead of the
runner-up, so an unknown song falls through to the normal upload analysis.

Catalogue fingerprints are built once from data/audio (the organisers' files) and cached in
data/cache/fingerprints.npz, so recognition itself never re-reads the catalogue.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Dict, Optional

import numpy as np

from . import config

HOP = 4096  # at 22050 Hz → 5.38 frames/s
EXCERPT_S = 30.0
FP_FILE = config.CACHE / "fingerprints.npz"
MIN_SCORE = 0.65  # mean cosine; catalogue cuts with 10 dB noise score ≥ 0.81, non-catalogue songs ≤ 0.49
MIN_MARGIN = 0.10  # ahead of the second-best song (two versions of one song score ~0.85)

_cache: Optional[Dict[str, np.ndarray]] = None


def fingerprint(y: np.ndarray, sr: int) -> np.ndarray:
    import librosa

    c = librosa.feature.chroma_stft(y=y, sr=sr, hop_length=HOP, n_fft=8192)
    c = c - c.mean(axis=0, keepdims=True)
    c = c / (np.linalg.norm(c, axis=0, keepdims=True) + 1e-8)
    return c.astype(np.float32)  # (12, frames)


def build(force: bool = False) -> int:
    """Fingerprint every catalogue song in data/audio (gr-* files). Returns the count."""
    from .ingest import load_audio

    if FP_FILE.exists() and not force:
        return len(np.load(FP_FILE).files)
    fps = {}
    for p in sorted(config.AUDIO_DIR.glob("gr-*.*")):
        y, sr = load_audio(p)
        fps[p.stem] = fingerprint(y, sr)
    FP_FILE.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(FP_FILE, **fps)
    global _cache
    _cache = None
    return len(fps)


def _load() -> Dict[str, np.ndarray]:
    global _cache
    if _cache is None:
        _cache = dict(np.load(FP_FILE)) if FP_FILE.exists() else {}
    return _cache


def _best(q: np.ndarray, ref: np.ndarray) -> float:
    n = q.shape[1]
    if ref.shape[1] < n:
        q, ref = ref, q
        n = q.shape[1]
    # sliding mean cosine via one matrix product: sim[i, j] = q_i · ref_j, then sum diagonals
    sim = q.T @ ref  # (n, m)
    m = ref.shape[1]
    from numpy.lib.stride_tricks import as_strided

    s0, s1 = sim.strides
    diag = as_strided(sim, shape=(m - n + 1, n), strides=(s1, s0 + s1))
    return float(diag.mean(axis=1).max())


def identify(y: np.ndarray, sr: int) -> Optional[dict]:
    fps = _load()
    if not fps:
        return None
    fp = fingerprint(y, sr)
    fps_per_s = sr / HOP
    n = int(EXCERPT_S * fps_per_s)
    if fp.shape[1] > n:
        mid = fp.shape[1] // 2
        fp = fp[:, mid - n // 2: mid - n // 2 + n]
    scores = sorted(((_best(fp, ref), sid) for sid, ref in fps.items()), reverse=True)
    (s1, best), s2 = scores[0], (scores[1][0] if len(scores) > 1 else 0.0)
    if s1 < MIN_SCORE or s1 - s2 < MIN_MARGIN:
        return None
    detail = config.CACHE_SONGS / f"{best}.json"
    meta = json.loads(detail.read_text()) if detail.exists() else {}
    return {"songId": best, "title": meta.get("title", best), "artist": meta.get("artist", ""),
            "score": round(s1, 3), "margin": round(s1 - s2, 3)}


if __name__ == "__main__":
    import sys

    print(build(force="--force" in sys.argv), "fingerprints →", FP_FILE)
