"""M2: frame-level analysis and per-window features.

    python -m engine.features            # analyse every song in data/songs.csv (cached)
    python -m engine.features --force    # recompute

One STFT is shared by everything; HPSS runs only on the 300-3000 Hz band, which
keeps a full song well under 10 s on a laptop CPU.
"""
from __future__ import annotations

import argparse
import time
import warnings

import numpy as np
import pandas as pd

from . import config

N_FFT = 2048
HOP = 512
EPS = 1e-10
STACK = 4          # beats of context when comparing two moments of the song
NOVELTY_HALF = 8   # beats on each side of a candidate section boundary

FEATURE_COLUMNS = [
    "rms_mean_rel", "rms_max_rel", "onset_mean_rel", "flux_mean_rel",
    "rep_max", "rep_p90", "novelty_start", "energy_lift",
    "vocal_rel", "vocal_ratio", "rel_pos", "has_loudest_bar",
]


# --------------------------------------------------------------------------- frames

def extract_frames(y: np.ndarray, sr: int = config.SR) -> dict:
    """Everything computed once per song at frame / beat resolution."""
    import librosa

    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        S = np.abs(librosa.stft(y, n_fft=N_FFT, hop_length=HOP)).astype(np.float32)
        T = S.shape[1]
        rms = librosa.feature.rms(S=S, frame_length=N_FFT, hop_length=HOP)[0]
        mel = librosa.feature.melspectrogram(S=S ** 2, sr=sr, n_mels=64)
        logmel = librosa.power_to_db(mel, ref=np.max)
        onset = librosa.onset.onset_strength(S=logmel, sr=sr, hop_length=HOP)

        # spectral flux: L2 norm of the positive change of the log-magnitude spectrum
        logS = np.log1p(S)
        d = np.diff(logS, axis=1)
        np.maximum(d, 0.0, out=d)
        flux = np.concatenate([[0.0], np.sqrt((d ** 2).sum(axis=0))])
        del logS, d

        # vocal-presence proxy: harmonic energy in 300-3000 Hz after HPSS
        freqs = librosa.fft_frequencies(sr=sr, n_fft=N_FFT)
        band = (freqs >= 300.0) & (freqs <= 3000.0)
        H, P = librosa.decompose.hpss(S[band], kernel_size=31)
        harm = (H ** 2).sum(axis=0)
        perc = (P ** 2).sum(axis=0)
        del H, P

        tempo, beat_frames = librosa.beat.beat_track(onset_envelope=onset, sr=sr, hop_length=HOP)
        beat_frames = np.unique(np.asarray(beat_frames, dtype=int))
        beat_times = librosa.frames_to_time(beat_frames, sr=sr, hop_length=HOP)

        chroma = librosa.feature.chroma_stft(S=S ** 2, sr=sr, n_fft=N_FFT)
        mfcc = librosa.feature.mfcc(S=logmel, n_mfcc=14)[1:]  # drop the loudness coefficient

    # beat-synchronous segments (fallback: 0.5 s grid when beat tracking fails)
    if len(beat_frames) >= 8:
        bounds = np.unique(np.concatenate([[0], beat_frames]))
    else:
        bounds = np.arange(0, T, max(1, int(round(0.5 * sr / HOP))))
    bounds = bounds[bounds < T]
    seg_len = np.diff(np.concatenate([bounds, [T]])).astype(float)
    seg_times = bounds * HOP / float(sr)

    def sync(X):
        return np.add.reduceat(X, bounds, axis=1) / seg_len

    sim = _self_similarity(sync(chroma), sync(mfcc))
    return {
        "sr": sr,
        "duration": len(y) / float(sr),
        "n_frames": T,
        "rms": rms.astype(float),
        "onset": onset.astype(float),
        "flux": flux.astype(float),
        "harm": harm.astype(float),
        "perc": perc.astype(float),
        "tempo": float(np.atleast_1d(tempo)[0]),
        "beat_times": beat_times.astype(float),
        "beat_onset": onset[beat_frames].astype(float) if len(beat_frames) else np.zeros(0),
        "seg_times": seg_times.astype(float),
        "sim": sim,
        "novelty": _foote_novelty(sim, NOVELTY_HALF),
    }


def _unit_columns(X: np.ndarray) -> np.ndarray:
    return X / (np.linalg.norm(X, axis=0, keepdims=True) + EPS)


def _stack(X: np.ndarray, n: int) -> np.ndarray:
    """Concatenate each column with the next n-1 columns (edge padded)."""
    N = X.shape[1]
    idx = np.minimum(np.arange(N)[None, :] + np.arange(n)[:, None], N - 1)
    return np.concatenate([X[:, idx[k]] for k in range(n)], axis=0)


def _self_similarity(chroma: np.ndarray, mfcc: np.ndarray) -> np.ndarray:
    """Beat x beat similarity in [-1, 1]: mean of chroma and MFCC cosine similarity.

    Features are centred on the song so "sounds like the rest of the song" scores ~0
    and only real recurrences (same harmony + same timbre, 4 beats in a row) score high.
    """
    c = chroma - chroma.mean(axis=1, keepdims=True)
    m = (mfcc - mfcc.mean(axis=1, keepdims=True)) / (mfcc.std(axis=1, keepdims=True) + EPS)
    out = 0.0
    for X in (c, m):
        Xs = _unit_columns(_stack(_unit_columns(X), STACK))
        out = out + 0.5 * (Xs.T @ Xs)
    return np.asarray(out, dtype=np.float32)


def _foote_novelty(sim: np.ndarray, half: int) -> np.ndarray:
    """Checkerboard-kernel novelty along the diagonal; nov[k] = boundary before segment k."""
    N = sim.shape[0]
    if N < 2 * half:
        return np.zeros(N)
    ax = np.arange(-half, half) + 0.5
    g = np.exp(-0.5 * (ax / (0.5 * half)) ** 2)
    K = np.outer(g, g) * np.outer(np.sign(ax), np.sign(ax))
    padded = np.pad(sim, half, mode="edge")
    nov = np.array([(K * padded[k:k + 2 * half, k:k + 2 * half]).sum() for k in range(N)])
    nov = np.maximum(nov, 0.0)
    nov[:2] = 0.0  # the very start of the file is not a section boundary
    return nov / (nov.max() + EPS)


# --------------------------------------------------------------------------- windows

def _repetition(sim: np.ndarray, seg_i: np.ndarray, seg_j: np.ndarray):
    """For each window [i, j) in beats: how strongly the whole window recurs elsewhere.

    For every lag L >= window length we average the lag-L diagonal over the window
    (both directions). rep_max = best single recurrence, rep_p90 = recurs many times.
    """
    N = sim.shape[0]
    W = len(seg_i)
    n = np.maximum(seg_j - seg_i, 1)
    rows = []
    for L in range(1, N):
        cs = np.concatenate([[0.0], np.cumsum(np.diagonal(sim, L))])  # len N-L+1
        fwd = np.full(W, np.nan)
        ok = (L >= n) & (seg_j + L <= N)
        fwd[ok] = (cs[seg_j[ok]] - cs[seg_i[ok]]) / n[ok]
        bwd = np.full(W, np.nan)
        ok = (L >= n) & (seg_i - L >= 0)
        bwd[ok] = (cs[seg_j[ok] - L] - cs[seg_i[ok] - L]) / n[ok]
        rows.append(fwd)
        rows.append(bwd)
    if not rows:
        return np.zeros(W), np.zeros(W)
    R = np.vstack(rows)  # (2(N-1), W)
    has = ~np.all(np.isnan(R), axis=0)
    rep_max = np.zeros(W)
    rep_p90 = np.zeros(W)
    if has.any():
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            rep_max[has] = np.nanmax(R[:, has], axis=0)
            rep_p90[has] = np.nanpercentile(R[:, has], 90, axis=0)
    return rep_max, rep_p90


def window_features(fr: dict, starts: np.ndarray, ends: np.ndarray, bars: np.ndarray) -> pd.DataFrame:
    """One row per candidate window. All loudness-type features are relative to the song."""
    sr, T, dur = fr["sr"], fr["n_frames"], fr["duration"]
    to_f = lambda t: np.clip(np.round(np.asarray(t) * sr / HOP).astype(int), 0, T)  # noqa: E731
    f0, f1 = to_f(starts), np.maximum(to_f(ends), to_f(starts) + 1)

    def csum(x):
        return np.concatenate([[0.0], np.cumsum(x)])

    def mean_between(c, a, b):
        return (c[b] - c[a]) / np.maximum(b - a, 1)

    rms, onset, flux, harm, perc = fr["rms"], fr["onset"], fr["flux"], fr["harm"], fr["perc"]
    c_rms, c_on, c_fl, c_h, c_p = csum(rms), csum(onset), csum(flux), csum(harm), csum(perc)

    rms_mean = mean_between(c_rms, f0, f1)
    rms_max = np.array([rms[a:b].max() if b > a else 0.0 for a, b in zip(f0, f1)])
    h_sum, p_sum = c_h[f1] - c_h[f0], c_p[f1] - c_p[f0]

    # energy lift: first 4 s of the window vs the 4 s before it (a drop / chorus entry)
    lift_f = int(round(4.0 * sr / HOP))
    after = mean_between(c_rms, f0, np.minimum(f0 + lift_f, T))
    before_start = np.maximum(f0 - lift_f, 0)
    before = np.where(f0 > before_start, mean_between(c_rms, before_start, f0), after)
    energy_lift = np.log((after + EPS) / (before + EPS))

    # repetition + boundary novelty on the beat grid
    seg_t = fr["seg_times"]
    seg_i = np.searchsorted(seg_t, starts - 1e-6, side="left")
    seg_j = np.maximum(np.searchsorted(seg_t, ends - 1e-6, side="left"), seg_i + 1)
    seg_i = np.minimum(seg_i, len(seg_t) - 1)
    seg_j = np.minimum(seg_j, len(seg_t))
    rep_max, rep_p90 = _repetition(fr["sim"], seg_i, seg_j)
    nov = fr["novelty"]
    novelty_start = np.array([nov[max(i - 1, 0):i + 2].max() for i in seg_i])

    # loudest bar of the song
    has_loudest = np.zeros(len(starts))
    if len(bars) >= 2:
        b0, b1 = to_f(bars[:-1]), to_f(bars[1:])
        bar_rms = mean_between(c_rms, b0, b1)
        k = int(np.argmax(bar_rms))
        has_loudest = ((starts <= bars[k] + 1e-6) & (ends >= bars[k + 1] - 1e-6)).astype(float)

    return pd.DataFrame({
        "start": np.round(starts, 3),
        "end": np.round(ends, 3),
        "rms_mean_rel": rms_mean / (rms.mean() + EPS),
        "rms_max_rel": rms_max / (rms.max() + EPS),
        "onset_mean_rel": mean_between(c_on, f0, f1) / (onset.mean() + EPS),
        "flux_mean_rel": mean_between(c_fl, f0, f1) / (flux.mean() + EPS),
        "rep_max": rep_max,
        "rep_p90": rep_p90,
        "novelty_start": novelty_start,
        "energy_lift": energy_lift,
        "vocal_rel": mean_between(c_h, f0, f1) / (harm.mean() + EPS),
        "vocal_ratio": h_sum / (h_sum + p_sum + EPS),
        "rel_pos": starts / max(dur, EPS),
        "has_loudest_bar": has_loudest,
    })


# --------------------------------------------------------------------------- batch CLI

def main() -> None:
    from . import candidates  # local import: candidates imports this module

    ap = argparse.ArgumentParser(description="Compute and cache window features for all songs")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    config.ensure_dirs()
    songs = config.load_songs()
    t_all, done, skipped, failed = time.time(), 0, 0, []
    for i, row in enumerate(songs.itertuples(index=False), 1):
        path = config.AUDIO_DIR / row.audio_file
        if not row.audio_file or not path.is_file():
            failed.append((row.song_id, "missing audio"))
            continue
        if candidates.is_cached(row.song_id) and not args.force:
            skipped += 1
            continue
        t0 = time.time()
        try:
            meta, df = candidates.analyze_song(row.song_id, path, force=True)
        except Exception as e:  # keep going; report at the end
            failed.append((row.song_id, f"{type(e).__name__}: {e}"))
            continue
        done += 1
        print(f"[features] {i}/{len(songs)} {row.song_id:<24} {meta['duration']:6.1f}s "
              f"{len(df):>3} windows  {meta['tempo']:5.1f} bpm  {time.time() - t0:4.1f}s", flush=True)
    print(f"[features] analysed={done} cached={skipped} failed={len(failed)} "
          f"in {time.time() - t_all:.0f}s -> {config.CACHE_FEATURES}")
    for sid, why in failed:
        print(f"[features]   FAILED {sid}: {why}")


if __name__ == "__main__":
    main()
