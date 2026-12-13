#!/usr/bin/env python3
"""
Plans the cuts for a footage-backed clip (make-clip.ts --footage=<file>).

The footage is a full concert video the label supplied. We find where in the show the artist
performs the exact 15 s hook (chroma cross-correlation of our audio window against the show's
audio), then cut on the beat between the best-matching performances of that passage, so every
shot is in time with the hook even though the clip's sound is the studio recording.
If nothing matches well (another song, talking), shots are spread across the show instead.

Run with the backend venv (needs librosa):
  python footage-plan.py --footage show.mp4 --audio window.mp3 --dur 15 --beats 0.4,0.9,... --out plan.json
"""
from __future__ import annotations
import argparse
import json
import subprocess
import tempfile
from pathlib import Path

import librosa
import numpy as np

SR = 11025
HOP = 1024  # ~93 ms


def decode(path: str, out: Path) -> np.ndarray:
    subprocess.run(
        ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(SR), str(out)],
        check=True,
    )
    y, _ = librosa.load(str(out), sr=SR, mono=True)
    return y


def chroma(y: np.ndarray) -> np.ndarray:
    c = librosa.feature.chroma_stft(y=y, sr=SR, hop_length=HOP, n_fft=4096).T  # frames × 12
    c = c - c.mean(axis=1, keepdims=True)
    n = np.linalg.norm(c, axis=1, keepdims=True)
    return c / np.maximum(n, 1e-6)


def match(show: np.ndarray, query: np.ndarray) -> np.ndarray:
    """Mean cosine similarity of the query against every offset of the show (frames)."""
    T, L = len(show), len(query)
    if T <= L:
        return np.zeros(1)
    score = np.zeros(T - L + 1)
    for k in range(L):
        score += show[k : k + T - L + 1] @ query[k]
    return score / L


def detect_crop(path: str, show_dur: float) -> str | None:
    """Most common cropdetect result over a few points of the video (letterbox / pillarbox bars)."""
    from collections import Counter
    found: Counter = Counter()
    for frac in (0.2, 0.4, 0.6, 0.8):
        r = subprocess.run(
            ["ffmpeg", "-hide_banner", "-ss", str(show_dur * frac), "-i", path, "-t", "3", "-vf", "cropdetect=24:2:0", "-f", "null", "-"],
            capture_output=True, text=True,
        )
        for line in r.stderr.splitlines():
            if "crop=" in line:
                found[line.rsplit("crop=", 1)[1].strip()] += 1
    if not found:
        return None
    return found.most_common(1)[0][0]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--footage", required=True)
    ap.add_argument("--audio", required=True)
    ap.add_argument("--dur", type=float, required=True)
    ap.add_argument("--beats", default="")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", a.footage],
        capture_output=True, text=True, check=True,
    )
    show_dur = float(probe.stdout.strip())

    with tempfile.TemporaryDirectory() as tmp:
        show = chroma(decode(a.footage, Path(tmp) / "show.wav"))
        query = chroma(decode(a.audio, Path(tmp) / "q.wav"))

    score = match(show, query)
    fps = SR / HOP
    z = (score - score.mean()) / (score.std() + 1e-9)

    # up to 3 distinct performances of the passage (≥ 20 s apart)
    peaks: list[tuple[float, float]] = []
    order = np.argsort(-score)
    for i in order:
        t = i / fps
        if all(abs(t - p) > 20 for p, _ in peaks):
            peaks.append((t, float(z[i])))
        if len(peaks) == 3:
            break
    good = [p for p in peaks if p[1] >= 5.0]  # real music videos score 5.8–13; unrelated material reached 4.2

    # cut points: every 4 beats (≈ a bar), at least 1.2 s per shot
    beats = sorted(float(b) for b in a.beats.split(",") if b.strip())
    cuts = [0.0]
    if len(beats) >= 8:
        for b in beats[4::4]:
            if b - cuts[-1] >= 1.2 and a.dur - b >= 1.2:
                cuts.append(b)
    else:
        t = 2.0
        while a.dur - t >= 1.2:
            cuts.append(t)
            t += 2.0
    cuts.append(a.dur)

    segs = []
    for k in range(len(cuts) - 1):
        t0, t1 = cuts[k], cuts[k + 1]
        if good:
            base = good[k % len(good)][0]  # alternate between performances, same musical position
            src = base + t0
        else:
            src = show_dur * (0.12 + 0.76 * k / max(1, len(cuts) - 2))
        src = min(max(0.0, src), max(0.0, show_dur - (t1 - t0) - 0.1))
        segs.append({"at": round(t0, 3), "len": round(t1 - t0, 3), "src": round(src, 3)})

    plan = {
        "footage": a.footage,
        "crop": detect_crop(a.footage, show_dur),
        "showDuration": round(show_dur, 1),
        "matched": bool(good),
        "performances": [{"t": round(t, 2), "z": round(zv, 1)} for t, zv in peaks],
        "segments": segs,
    }
    Path(a.out).write_text(json.dumps(plan, indent=2))
    print(json.dumps({"matched": plan["matched"], "performances": plan["performances"], "shots": len(segs)}))


if __name__ == "__main__":
    main()
