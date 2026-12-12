"""M6: precompute everything the demo needs into data/cache/ (run while online is fine; no network used).

    python scripts/warm_cache.py                      # default demo songs (see below)
    python scripts/warm_cache.py id1 id2 id3          # choose the 3 demo songs
    python scripts/warm_cache.py --all                # SongDetail + 3 slices for EVERY song (frontend never waits)

Writes: cache/songs/_index.json, cache/backtest.json, cache/demo.json,
        cache/songs/{id}.json and its audio slices (3 candidates + the replay peak).

Default demo songs = 2 backtest hits + 1 miss (first by id), so the demo shows a miss too.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))
os.environ.pop("OFFLINE", None)  # warming must be allowed to compute

from api import main as api  # noqa: E402
from api.models import SongDetail  # noqa: E402
from engine import config, predict  # noqa: E402

DEMO_JSON = config.CACHE / "demo.json"


def default_demo(index: list) -> list:
    hits = sorted(s["id"] for s in index if s["hit"] is True)
    misses = sorted(s["id"] for s in index if s["hit"] is False)
    picks = hits[:2] + misses[:1]
    rest = [s["id"] for s in index if s["id"] not in picks]
    return (picks + rest)[:3]


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    config.ensure_dirs()
    index = api.songs()
    known = {s["id"] for s in index}
    print(f"[warm] song list: {len(index)} songs")
    api.backtest()
    api.backtest_baselines()
    print("[warm] backtest + baselines cached")

    demo = args or default_demo(index)
    bad = [d for d in demo if d not in known]
    if bad or len(demo) != 3:
        sys.exit(f"need exactly 3 known song ids for the demo; got {demo} (unknown: {bad})")

    todo = [s["id"] for s in index] if "--all" in sys.argv else demo
    for sid in todo:
        # recompute and swap in atomically: never stale, and a running server never sees a gap
        detail = SongDetail.model_validate(predict.song_detail(sid)).model_dump()
        api._write_json(config.CACHE_SONGS / f"{sid}.json", detail)
    print(f"[warm] SongDetail cached for {len(todo)} song(s)")

    for sid in todo:
        detail = json.loads((config.CACHE_SONGS / f"{sid}.json").read_text())
        windows = list(detail["candidates"])
        if detail["replayPeak"]:  # the "Replay peak" button plays this slice too
            windows.append(detail["replayPeak"])
        for c in windows:
            api.audio_window(sid, c["start"], c["end"])
        if sid in demo:
            hit = {True: "hit", False: "miss", None: "no label"}[detail["hit"]]
            print(f"[warm] demo song {sid:<28} {hit:<8} slices: "
                  + ", ".join(f"{c['start']:.2f}-{c['end']:.2f}" for c in detail["candidates"]))
    print(f"[warm] audio slices cached for {len(todo)} song(s)")

    DEMO_JSON.write_text(json.dumps({"songs": demo}, indent=1))
    print(f"[warm] wrote {DEMO_JSON}. Now run: python scripts/check_cache.py")


if __name__ == "__main__":
    main()
