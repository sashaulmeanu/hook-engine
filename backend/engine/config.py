"""Paths and constants shared by every engine module. Run everything from backend/."""
from __future__ import annotations

import sys
from pathlib import Path

import pandas as pd

BACKEND = Path(__file__).resolve().parents[1]
DATA = BACKEND / "data"
SONGS_CSV = DATA / "songs.csv"
AUDIO_DIR = DATA / "audio"
RAW_HEATMAPS = DATA / "raw" / "heatmaps"
CACHE = DATA / "cache"
CACHE_FEATURES = CACHE / "features"
CACHE_SONGS = CACHE / "songs"
CACHE_AUDIO = CACHE / "audio"
LABELS_JSON = DATA / "labels.json"
BACKTEST_JSON = DATA / "backtest.json"
BASELINES_JSON = DATA / "backtest_baselines.json"
OOF_JSON = DATA / "oof_candidates.json"  # out-of-fold top 3 per labelled song
MODELS = BACKEND / "models"
MODEL_PATH = MODELS / "hook_ranker.txt"

SR = 22050                 # analysis sample rate (mono)
WINDOW_SEC = 15.0          # length of a hook window
PEAK_STEP_SEC = 0.5        # step when searching the replay peak
IGNORE_START_SEC = 5.0     # heatmap start bias (autoplay) is ignored
IGNORE_END_SEC = 15.0      # heatmap end bias (end-of-video replays / loops) is ignored
ALIGN_TOLERANCE_SEC = 3.0  # |video duration - audio duration| allowed for a label
VIDEO_TYPES = ("official_audio", "lyric", "music_video")

SONG_COLUMNS = ["song_id", "title", "artist", "audio_file", "youtube_id", "video_type"]


def ensure_dirs() -> None:
    for d in (AUDIO_DIR, RAW_HEATMAPS, CACHE_FEATURES, CACHE_SONGS, CACHE_AUDIO, MODELS):
        d.mkdir(parents=True, exist_ok=True)


def load_songs() -> pd.DataFrame:
    """Read data/songs.csv (all columns as stripped strings, empty string = missing)."""
    if not SONGS_CSV.exists():
        sys.exit(
            f"Missing {SONGS_CSV}\n"
            f"Expected columns: {', '.join(SONG_COLUMNS)}\n"
            f"Put the organisers' audio in {AUDIO_DIR}/ and re-run."
        )
    df = pd.read_csv(SONGS_CSV, dtype=str, keep_default_na=False)
    df.columns = [c.strip() for c in df.columns]
    missing = [c for c in SONG_COLUMNS if c not in df.columns]
    if missing:
        sys.exit(f"{SONGS_CSV} is missing columns: {missing}")
    for c in SONG_COLUMNS:
        df[c] = df[c].str.strip()
    dup = df["song_id"][df["song_id"].duplicated()].tolist()
    if dup:
        sys.exit(f"{SONGS_CSV} has duplicate song_id values: {dup}")
    return df[SONG_COLUMNS]
