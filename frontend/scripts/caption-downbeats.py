#!/usr/bin/env python3
"""Bar starts (downbeats) inside the hook, for the /clips lyrics template (old style, --sync-vocals).

The song's beats come from the backend (already in the clip's time). Which beat of four starts a bar is picked
from the audio: the phase whose beats carry the most low-end onset energy (kick / bass on the one). Deterministic.
usage: caption-downbeats.py --audio hook.wav --beats 0.41,0.88,... --out downbeats.json
out  : {"downbeats": [t, ...], "phase": int}
"""
from __future__ import annotations

import argparse
import json

import librosa
import numpy as np


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--beats", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    beats = [float(b) for b in a.beats.split(",") if b.strip()]
    y, sr = librosa.load(a.audio, sr=22050, mono=True)
    S = np.abs(librosa.stft(y, n_fft=2048, hop_length=512))
    freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
    low = librosa.onset.onset_strength(S=librosa.amplitude_to_db(S[freqs < 200]), sr=sr, hop_length=512)
    full = librosa.onset.onset_strength(S=librosa.amplitude_to_db(S), sr=sr, hop_length=512)
    env = low / (low.max() or 1) + 0.5 * full / (full.max() or 1)
    fr = librosa.time_to_frames(beats, sr=sr, hop_length=512).clip(0, len(env) - 1)
    strength = np.array([env[max(0, f - 1): f + 2].max() for f in fr])
    if len(beats) < 4:
        phase, down = 0, beats
    else:
        phase = int(np.argmax([strength[p::4].mean() for p in range(4)]))
        down = beats[phase::4]
    json.dump({"downbeats": [round(t, 3) for t in down], "phase": phase}, open(a.out, "w"))
    print(f"{len(down)} downbeats (phase {phase})")


if __name__ == "__main__":
    main()
