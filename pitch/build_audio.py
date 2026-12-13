"""Soundtrack + per-frame audio features for the recorded pitch video (called by pitch/record.mjs).

    python build_audio.py <plan.json> <out_dir>

plan.json: {"fps": 30, "segments": [{"file": ".../a0.mp3", "start": 0.0, "end": 13.0}, ...], "total": 84.5}
Writes <out_dir>/audio.wav (the mix the video carries) and <out_dir>/features.json: for every video frame the
same numbers the live deck reads from its WebAudio analyser (256 frequency bytes, 128 waveform bytes), so the
recorded background reacts to exactly the music you hear. Audio comes only from the API's windows of the
organisers' files (data/audio), nothing else.
"""
import json
import subprocess
import sys

import numpy as np
import soundfile as sf

plan = json.load(open(sys.argv[1]))
out = sys.argv[2]
SR, FPS, total = 48000, plan["fps"], plan["total"]
mix = np.zeros((int(total * SR) + SR, 2), dtype=np.float32)

for seg in plan["segments"]:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", seg["file"], "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
                         check=True, capture_output=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2)
    dur = seg["end"] - seg["start"] + 1.0                     # overlap 1 s into the next slide (crossfade)
    n = int(dur * SR)
    reps = int(np.ceil(n / len(x)))
    y = np.tile(x, (reps, 1))[:n].copy()
    fi, fo = int(0.6 * SR), int(1.2 * SR)
    y[:fi] *= np.linspace(0, 1, fi)[:, None]
    y[-fo:] *= np.linspace(1, 0, fo)[:, None]
    a = int(seg["start"] * SR)
    m = min(n, len(mix) - a)
    mix[a:a + m] += y[:m]

mix = mix[: int(total * SR)]
fo = int(2.0 * SR)
mix[-fo:] *= np.linspace(1, 0, fo)[:, None]
peak = np.abs(mix).max() or 1.0
mix *= min(1.0, 0.89 / peak)
sf.write(f"{out}/audio.wav", mix, SR, subtype="PCM_16")

# ---- analyser-like features, one per video frame (fftSize 512, Blackman, -100..-30 dB, smoothing 0.78) ----
mono = mix.mean(axis=1)
N, win = 512, np.blackman(512)
prev = np.zeros(N // 2)
frames = []
for i in range(int(total * FPS)):
    c = int(i / FPS * SR)
    seg = mono[max(0, c - N): c]
    if len(seg) < N:
        seg = np.pad(seg, (N - len(seg), 0))
    mag = np.abs(np.fft.rfft(seg * win))[: N // 2] / N
    prev = 0.78 * prev + 0.22 * mag
    db = 20 * np.log10(np.maximum(prev, 1e-12))
    f = np.clip((db + 100) / 70 * 255, 0, 255).astype(int)
    td = np.clip(128 + seg[::4] * 128, 0, 255).astype(int)
    frames.append({"f": f.tolist(), "t": td.tolist()})
json.dump({"fps": FPS, "frames": frames}, open(f"{out}/features.json", "w"), separators=(",", ":"))
print(f"[audio] {total:.1f}s, {len(frames)} frames")
