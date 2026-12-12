"""M6: verify that every file the demo needs is in data/cache/ and matches the contract.

    python scripts/check_cache.py

Reads only data/cache/ (exactly what OFFLINE=1 serves). Exits non-zero if anything is
missing or invalid, so `make offline` refuses to start a demo that would break.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import List

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))

from pydantic import TypeAdapter  # noqa: E402

from api.models import Backtest, Song, SongDetail  # noqa: E402
from engine import config  # noqa: E402

problems: List[str] = []
ok: List[str] = []


def check(label: str, fn) -> None:
    try:
        ok.append(f"{label}: {fn()}")
    except FileNotFoundError as e:
        problems.append(f"{label}: missing file {Path(e.filename).name}")
    except Exception as e:
        problems.append(f"{label}: {type(e).__name__}: {str(e)[:200]}")


def is_mp3(path: Path) -> bool:
    head = path.read_bytes()[:3]
    return path.stat().st_size > 10_000 and (head == b"ID3" or (head[0] == 0xFF and head[1] & 0xE0 == 0xE0))


def main() -> None:
    index: list = []

    def song_list():
        nonlocal index
        index = TypeAdapter(List[Song]).validate_json((config.CACHE_SONGS / "_index.json").read_text())
        return f"{len(index)} songs"

    def backtest():
        bt = Backtest.model_validate_json((config.CACHE / "backtest.json").read_text())
        return f"n={bt.n} top1={bt.top1:.0%} top3={bt.top3:.0%}"

    check("song list", song_list)
    check("backtest", backtest)

    def baselines():
        b = json.loads((config.CACHE / "backtest_baselines.json").read_text())
        return f"firstChorus {b['firstChorus']:.0%} vs top1 {b['top1']:.0%} on {b['n']} songs"

    check("backtest baselines", baselines)

    demo: list = []

    def demo_list():
        nonlocal demo
        demo = json.loads((config.CACHE / "demo.json").read_text())["songs"]
        if len(demo) != 3:
            raise ValueError(f"expected 3 demo songs, found {len(demo)}")
        unknown = [d for d in demo if d not in {s.id for s in index}]
        if unknown:
            raise ValueError(f"demo songs not in the song list: {unknown}")
        return ", ".join(demo)

    check("demo songs", demo_list)

    for sid in demo:
        def detail(sid=sid):
            d = SongDetail.model_validate_json((config.CACHE_SONGS / f"{sid}.json").read_text())
            if len(d.candidates) != 3:
                raise ValueError(f"{len(d.candidates)} candidates, expected 3")
            if not 1900 <= len(d.peaks) <= 2100:
                raise ValueError(f"{len(d.peaks)} peaks, expected ~2000")
            for c in list(d.candidates) + ([d.replayPeak] if d.replayPeak else []):
                p = config.CACHE_AUDIO / f"{sid}_{int(round(c.start * 100))}_{int(round(c.end * 100))}.mp3"
                if not p.exists():
                    raise FileNotFoundError(2, "missing", str(p))
                if not is_mp3(p):
                    raise ValueError(f"{p.name} is not a valid MP3")
            return f"detail ok, {3 + bool(d.replayPeak)} slices ok, hit={d.hit}"

        check(f"song {sid}", detail)

    for line in ok:
        print(f"  ok    {line}")
    for line in problems:
        print(f"  FAIL  {line}")
    if problems:
        print(f"\ncache check FAILED ({len(problems)} problem(s)). Run `make warm`, then check again.")
        sys.exit(1)
    print("\ncache check passed: the demo can run with OFFLINE=1.")


if __name__ == "__main__":
    main()
