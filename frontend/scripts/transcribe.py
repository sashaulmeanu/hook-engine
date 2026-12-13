"""Lyrics with timestamps for the demo songs, so the proof sheet can show WHAT is sung in each window.

    <venv>/bin/python scripts/transcribe.py <audio file> <song id> [--model small] [--lang ro]

Needs faster-whisper (pip install faster-whisper). Writes public/cache/lyrics-<id>.json:
    {songId, source, model, language, lines: [{start, end, text}]}
It is an automatic transcript (it can mishear words) and is labelled that way on screen.
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "public" / "cache"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("audio")
    ap.add_argument("song_id")
    ap.add_argument("--model", default="small")
    ap.add_argument("--lang", default=None, help="force a language code (default: auto-detect)")
    ap.add_argument("--no-vad", action="store_true", help="keep every second (VAD can drop vocals buried in a loud mix)")
    args = ap.parse_args()

    from faster_whisper import WhisperModel

    model = WhisperModel(args.model, device="cpu", compute_type="int8")
    segments, info = model.transcribe(args.audio, language=args.lang, vad_filter=not args.no_vad, beam_size=5,
                                      condition_on_previous_text=False)
    lines = []
    for s in segments:
        text = " ".join(s.text.split())
        if text:
            lines.append({"start": round(float(s.start), 2), "end": round(float(s.end), 2), "text": text})
    out = {
        "songId": args.song_id,
        "source": "automatic transcript (Whisper)",
        "model": f"faster-whisper {args.model}",
        "language": info.language,
        "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "lines": lines,
    }
    CACHE.mkdir(parents=True, exist_ok=True)
    dest = CACHE / f"lyrics-{args.song_id}.json"
    dest.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n")
    print(f"{args.song_id}: {len(lines)} lines, language {info.language} -> {dest}")


if __name__ == "__main__":
    main()
