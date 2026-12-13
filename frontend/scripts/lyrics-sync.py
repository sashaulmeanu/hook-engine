#!/usr/bin/env python3
"""Word timings for a lyric clip: the label's lyrics text, timed against the hook audio.

Whisper (faster-whisper "small", local, cached) hears the hook and gives word timestamps, but it mishears sung
Romanian ("sublăt" for "suflet"), so its WORDS are never shown. We only borrow its TIMING: the label-supplied
lyrics (data/lyrics/<songId>.txt) are aligned to the heard words; words it didn't hear are interpolated.

usage: lyrics-sync.py --audio hook.mp3 --lyrics lyrics.txt --dur 15 --lang ro --out words.json
out  : {"words": [{"w": str, "start": float, "end": float}], "matched": float}   (only words sung inside the hook)
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import unicodedata
from pathlib import Path


def norm(w: str) -> str:
    w = unicodedata.normalize("NFKD", w.lower()).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", w)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--lyrics", required=True)
    ap.add_argument("--dur", type=float, required=True)
    ap.add_argument("--lang", default="ro")
    ap.add_argument("--out", required=True)
    a = ap.parse_args()

    from faster_whisper import WhisperModel

    model = WhisperModel("small", device="cpu", compute_type="int8")
    segs, _ = model.transcribe(a.audio, language=a.lang, word_timestamps=True, vad_filter=False)
    heard = [(w.word.strip(), float(w.start), float(w.end)) for s in segs for w in (s.words or []) if w.word.strip()]
    # "mi-a" comes back as "mi" + "-a": glue hyphen pieces back onto the previous word
    merged: list[list] = []
    for w, s, e in heard:
        if w.startswith("-") and merged:
            merged[-1][0] += w
            merged[-1][2] = e
        else:
            merged.append([w, s, e])
    hn = [norm(w) for w, _, _ in merged]

    text = Path(a.lyrics).read_text(encoding="utf-8")
    lyr, line_of = [], []
    for li, line in enumerate(l for l in text.splitlines() if l.strip()):
        for w in line.split():
            lyr.append(w)
            line_of.append(li)
    ln = [norm(w) for w in lyr]

    # The hook is a slice of the song: find the lyrics passage that best matches what was heard
    best, best_i = -1.0, 0
    n = max(1, len(hn))
    for i in range(0, max(1, len(ln) - n + 1)):
        r = difflib.SequenceMatcher(None, hn, ln[i:i + n + 4], autojunk=False).ratio()
        if r > best:
            best, best_i = r, i
    window = list(range(best_i, min(len(ln), best_i + n + 4)))
    sm = difflib.SequenceMatcher(None, hn, [ln[i] for i in window], autojunk=False)
    times: dict[int, tuple[float, float]] = {}
    for blk in sm.get_matching_blocks():
        for k in range(blk.size):
            _, s, e = merged[blk.a + k]
            times[window[blk.b + k]] = (s, e)
    # also accept close-but-misheard words (same position in a replace block, similar spelling)
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "replace" and i2 - i1 == j2 - j1:
            for k in range(i2 - i1):
                if difflib.SequenceMatcher(None, hn[i1 + k], ln[window[j1 + k]]).ratio() >= 0.5:
                    times[window[j1 + k]] = (merged[i1 + k][1], merged[i1 + k][2])
    if not times:
        Path(a.out).write_text(json.dumps({"words": [], "matched": 0.0}))
        print(json.dumps({"words": 0, "matched": 0.0}))
        return
    idx = sorted(times)
    first, last = idx[0], idx[-1]
    out = []
    for i in range(first, last + 1):  # interpolate unheard words between heard neighbours
        if i in times:
            s, e = times[i]
        else:
            p = max(j for j in idx if j < i)
            q = min(j for j in idx if j > i)
            frac = (i - p) / (q - p)
            s = times[p][1] + (times[q][0] - times[p][1]) * frac
            e = s + 0.25
        if s < a.dur:
            out.append({"w": lyr[i], "line": line_of[i], "start": round(s, 3), "end": round(min(e, a.dur), 3)})
    matched = round(len([i for i in range(first, last + 1) if i in times]) / max(1, last - first + 1), 2)
    Path(a.out).write_text(json.dumps({"words": out, "matched": matched}, ensure_ascii=False))
    print(json.dumps({"words": len(out), "matched": matched, "passageScore": round(best, 2)}))


if __name__ == "__main__":
    main()
