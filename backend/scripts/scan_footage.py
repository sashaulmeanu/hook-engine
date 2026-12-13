"""Match the label's local music videos to catalogue songs by their AUDIO (not the file name).

Scans a folder of videos the label supplied (default ~/Movies/Global Records MP4), recognises each
one with engine.identify, and writes the frontend's data/footage-map.json. Nothing is downloaded.
Also writes data/footage_missing.md: catalogue songs that still have no video.

    python scripts/scan_footage.py [--dir DIR] [--map PATH]
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import os
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from engine import config, identify  # noqa: E402
from engine.ingest import load_audio  # noqa: E402

VIDEO = {".mp4", ".mov", ".m4v", ".webm", ".mkv"}
FRONT = Path(os.environ.get("FRONTEND_DIR", Path(__file__).resolve().parents[2] / "frontend"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dir", default=str(Path.home() / "Movies" / "Global Records MP4"))
    ap.add_argument("--map", default=str(FRONT / "data" / "footage-map.json"))
    a = ap.parse_args()
    folder, map_path = Path(a.dir).expanduser(), Path(a.map)
    old = json.loads(map_path.read_text()) if map_path.exists() else {"files": {}}
    known = {v: k for k, v in old.get("files", {}).items()}  # file -> songId, already matched
    files: dict[str, str] = {}
    unmatched = []
    for v in sorted(p for p in folder.iterdir() if p.suffix.lower() in VIDEO):
        sid = known.get(v.name)
        if sid is None:
            with tempfile.TemporaryDirectory() as d:
                wav = Path(d) / "a.wav"
                r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(v), "-vn", "-ac", "1", "-ar", "22050", str(wav)])
                rec = identify.identify(*load_audio(wav)) if r.returncode == 0 and wav.exists() else None
            sid = rec["songId"] if rec else None
            print(("✓ " + sid if sid else "✗ no match") + "  ← " + v.name, flush=True)
        if sid:
            files.setdefault(sid, v.name)
        else:
            unmatched.append(v.name)
    map_path.write_text(json.dumps({"dir": "~/Movies/Global Records MP4" if a.dir.endswith("Global Records MP4") else a.dir,
                                    "files": dict(sorted(files.items()))}, indent=1, ensure_ascii=False) + "\n")
    songs = sorted(p.stem for p in config.AUDIO_DIR.glob("gr-*.*"))
    missing = [s for s in songs if s not in files]
    lines = [f"# Catalogue songs without a music video ({len(missing)} of {len(songs)})", "",
             "Put the official MP4 in ~/Movies/Global Records MP4/ and run `make footage`.", ""]
    for s in missing:
        p = config.CACHE_SONGS / f"{s}.json"
        m = json.loads(p.read_text()) if p.exists() else {}
        lines.append(f"- {m.get('artist', '?')} – {m.get('title', s)}  (`{s}`)")
    (config.DATA / "footage_missing.md").write_text("\n".join(lines) + "\n")
    print(f"{len(files)} songs have a video · {len(missing)} without · {len(unmatched)} videos not in the catalogue")


if __name__ == "__main__":
    main()
