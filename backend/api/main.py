"""Hook engine API (frozen contract in api/models.py).

    uvicorn api.main:app --port 8000              # normal: compute on a cache miss
    OFFLINE=1 uvicorn api.main:app --port 8000    # demo: serve ONLY from data/cache/

Cache layout (data/cache/):
    songs/_index.json            GET /songs
    songs/{id}.json              GET /songs/{id} and POST /analyze (id = upload-<sha1>)
    backtest.json                GET /backtest
    audio/{id}_{start}_{end}.mp3 GET /audio/{id}/window
"""
from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import List

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response

from api.models import Backtest, Song, SongDetail
from api.vote import router as vote_router
from engine import config, predict

MAX_UPLOAD_BYTES = 40 * 1024 * 1024
MAX_SLICE_SEC = 60.0
FADE_MS = 300
ID_RE = re.compile(r"^[A-Za-z0-9_\-]{1,80}$")

INDEX_CACHE = config.CACHE_SONGS / "_index.json"
BACKTEST_CACHE = config.CACHE / "backtest.json"

app = FastAPI(title="Hook engine", version="1.0",
              description="Predicts the 15 s window of a song most likely to become its TikTok sound.")
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.environ.get("FRONTEND_ORIGIN", "*").split(",")],
    allow_methods=["*"],
    allow_headers=["*"],
)


app.include_router(vote_router)


def offline() -> bool:
    return os.environ.get("OFFLINE") == "1"


def _raw_json(path: Path) -> Response:
    """Serve a cached JSON file as-is (already validated when it was written)."""
    return Response(content=path.read_bytes(), media_type="application/json")


def _missing(what: str) -> HTTPException:
    return HTTPException(404, f"OFFLINE=1 and {what} is not in data/cache/. "
                              f"Run `make warm` while online, or start without OFFLINE.")


def _check_id(song_id: str) -> None:
    if not ID_RE.match(song_id):
        raise HTTPException(400, "invalid song id")


def _detail_path(song_id: str) -> Path:
    return config.CACHE_SONGS / f"{song_id}.json"


def _write_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False))
    tmp.replace(path)


# --------------------------------------------------------------------------- endpoints

@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "offline": offline(),
        "model": config.MODEL_PATH.exists(),
        "cachedSongs": len([p for p in config.CACHE_SONGS.glob("*.json") if p.name != "_index.json"])
        if config.CACHE_SONGS.exists() else 0,
    }


@app.get("/songs", response_model=List[Song])
def songs():
    if offline():
        if not INDEX_CACHE.exists():
            raise _missing("the song list")
        return _raw_json(INDEX_CACHE)
    index = [Song.model_validate(s).model_dump() for s in predict.songs_index()]
    _write_json(INDEX_CACHE, index)
    return index


@app.get("/songs/{song_id}", response_model=SongDetail)
def song(song_id: str):
    _check_id(song_id)
    path = _detail_path(song_id)
    if path.exists():
        return _raw_json(path)
    if offline():
        raise _missing(f"song '{song_id}'")
    detail = predict.song_detail(song_id)
    if detail is None:
        raise HTTPException(404, f"unknown song '{song_id}' (or its audio file is missing)")
    detail = SongDetail.model_validate(detail).model_dump()
    _write_json(path, detail)
    return detail


@app.get("/songs/{song_id}/ugc")
def song_ugc(song_id: str):
    """Fan-made short videos that use the song: real YouTube search metadata, nothing downloaded.

    Shape: {songId, source, fetchedAt, items: [{videoId, title, channel, views, duration, url}]}.
    Addition next to the frozen contract (the contract types are untouched).
    """
    from engine import ugc

    _check_id(song_id)
    path = ugc.path(song_id)
    if path.exists():
        return _raw_json(path)
    if offline():
        raise HTTPException(404, f"OFFLINE=1 and fan videos for '{song_id}' are not in data/cache/ugc/. "
                                 f"Run `make ugc` while online.")
    songs = config.load_songs()
    row = songs[songs["song_id"] == song_id]
    if row.empty:
        raise HTTPException(404, f"unknown song '{song_id}'")
    try:
        return ugc.fetch_song(song_id, row.iloc[0]["artist"], row.iloc[0]["title"])
    except Exception as e:
        raise HTTPException(502, f"YouTube search failed: {str(e)[:120]}")


@app.get("/songs/{song_id}/markets")
def song_markets(song_id: str):
    """Fan activity per market (RO, PL, TR, BG) + a content recommendation per market.

    Shape: {songId, source, fetchedAt, markets: [{code, name, language, scriptLabel, fanVideos, fanViews,
    formats, topVideos, recommendation: {template, why, captionLanguage, hashtags}}], global: {...},
    unattributed, note}. YouTube metadata only; written by `python -m engine.markets`.
    """
    from engine import markets

    _check_id(song_id)
    path = markets.path(song_id)
    if path.exists():
        return _raw_json(path)
    if offline():
        raise HTTPException(404, f"OFFLINE=1 and the market analysis for '{song_id}' is not in "
                                 f"data/cache/markets/. Run `make markets` while online.")
    songs = config.load_songs()
    row = songs[songs["song_id"] == song_id]
    if row.empty:
        raise HTTPException(404, f"unknown song '{song_id}'")
    try:
        return markets.fetch_song(song_id, row.iloc[0]["artist"], row.iloc[0]["title"])
    except Exception as e:
        raise HTTPException(502, f"YouTube search failed: {str(e)[:120]}")


@app.get("/backtest/baselines")
def backtest_baselines():
    """Extra comparisons for the backtest screen: {n, top1, firstChorus, lastWindow, noPosition,
    random, heuristic, scope}. Addition next to the frozen contract; written by engine.backtest."""
    cached = config.CACHE / "backtest_baselines.json"
    if offline():
        if not cached.exists():
            raise _missing("the backtest baselines")
        return _raw_json(cached)
    if not config.BASELINES_JSON.exists():
        raise HTTPException(404, "data/backtest_baselines.json not found: run `make backtest`")
    cached.write_bytes(config.BASELINES_JSON.read_bytes())
    return _raw_json(cached)


@app.get("/backtest", response_model=Backtest)
def backtest():
    if offline():
        if not BACKTEST_CACHE.exists():
            raise _missing("the backtest")
        return _raw_json(BACKTEST_CACHE)
    if not config.BACKTEST_JSON.exists():
        raise HTTPException(404, "data/backtest.json not found: run `make backtest`")
    bt = Backtest.model_validate_json(config.BACKTEST_JSON.read_text()).model_dump()
    _write_json(BACKTEST_CACHE, bt)
    return bt


@app.get("/audio/{song_id}/window", response_class=Response,
         responses={200: {"content": {"audio/mpeg": {}}, "description": "MP3 slice with 0.3 s fades"}})
def audio_window(song_id: str, start: float = Query(..., ge=0.0), end: float = Query(..., gt=0.0)):
    _check_id(song_id)
    if end <= start or end - start > MAX_SLICE_SEC:
        raise HTTPException(400, f"need start < end and at most {MAX_SLICE_SEC:.0f} s")
    out = config.CACHE_AUDIO / f"{song_id}_{int(round(start * 100))}_{int(round(end * 100))}.mp3"
    if not out.exists():
        if offline():
            raise _missing(f"audio slice {start:g}-{end:g} s of '{song_id}'")
        src = predict.audio_path(song_id)
        if src is None:
            raise HTTPException(404, f"no audio for '{song_id}'")
        from pydub import AudioSegment

        seg = AudioSegment.from_file(str(src), start_second=start, duration=end - start)
        if len(seg) == 0:
            raise HTTPException(400, "window is outside the audio")
        fade = min(FADE_MS, len(seg) // 2)
        seg = seg.fade_in(fade).fade_out(fade)
        config.CACHE_AUDIO.mkdir(parents=True, exist_ok=True)
        tmp = out.with_suffix(".tmp")
        seg.export(str(tmp), format="mp3", bitrate="160k")
        tmp.replace(out)
    return FileResponse(str(out), media_type="audio/mpeg")


@app.post("/analyze", response_model=SongDetail)
async def analyze(audio: UploadFile = File(...)):
    data = await audio.read()
    if not data:
        raise HTTPException(400, "empty upload")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(413, "file too large (40 MB max)")
    path = _detail_path(predict.upload_id(data))
    if path.exists():
        return _raw_json(path)
    if offline():
        raise _missing("this upload (it was never analysed online)")
    try:
        detail = predict.analyze_upload(data, audio.filename or "upload.mp3")
    except ValueError as e:
        raise HTTPException(400, str(e))
    except Exception as e:
        raise HTTPException(400, f"could not decode audio: {type(e).__name__}")
    detail = SongDetail.model_validate(detail).model_dump()
    _write_json(path, detail)
    return detail
