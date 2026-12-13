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
import logging
import os
import re
import tempfile
from pathlib import Path
from typing import List

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response

from api.models import Backtest, Song, SongDetail
from api.vote import router as vote_router
from engine import config, predict

MAX_UPLOAD_BYTES = 40 * 1024 * 1024
MAX_VIDEO_BYTES = 300 * 1024 * 1024  # a music video: we take its audio, and keep the picture for the clips
VIDEO_EXT = (".mp4", ".mov", ".m4v", ".webm", ".mkv")
FOOTAGE_DIR = config.CACHE / "footage"  # <songId><ext>; the frontend's clip renderer uses it as background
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


@app.on_event("startup")
def _warm_up() -> None:
    """librosa/numba compile on first use (~20 s). Do it now, in the background, so the first live
    upload on stage takes seconds, not half a minute."""
    import threading

    def run() -> None:
        try:
            import numpy as np

            from engine import candidates

            t = np.arange(int(config.SR * 30)) / config.SR
            y = (0.3 * np.sin(2 * np.pi * 220 * t) * (1 + np.sign(np.sin(2 * np.pi * 2 * t)))).astype(np.float32)
            candidates.analyze_audio(y, config.SR)
            predict.score_windows  # noqa: B018  (model is loaded lazily on the first real request)
        except Exception as e:  # warm-up must never take the API down
            print(f"[warm-up] skipped: {type(e).__name__}: {e}")

    threading.Thread(target=run, daemon=True).start()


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


log = logging.getLogger("hook.api")


def _atomic_tmp(path: Path) -> Path:
    """A unique temp file next to `path` (two requests never share one), to be replace()d onto it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    os.close(fd)
    return Path(name)


def _write_json(path: Path, obj) -> None:
    tmp = _atomic_tmp(path)
    try:
        tmp.write_text(json.dumps(obj, ensure_ascii=False))
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


# --------------------------------------------------------------------------- endpoints

@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "offline": offline(),
        "model": config.MODEL_PATH.exists(),
        # catalogue songs only; analysed uploads are counted apart
        "cachedSongs": len([p for p in config.CACHE_SONGS.glob("*.json")
                            if p.name != "_index.json" and not p.name.startswith("upload-")])
        if config.CACHE_SONGS.exists() else 0,
        "cachedUploads": len(list(config.CACHE_SONGS.glob("upload-*.json"))) if config.CACHE_SONGS.exists() else 0,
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
        cached = json.loads(path.read_bytes())
        cached.update(predict.corrections(song_id))   # cached details predate the current grades: lay them over
        return cached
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
        # slicing is local (no network), so it works with OFFLINE=1 too, e.g. for a file uploaded live
        src = predict.audio_path(song_id)
        if src is None:
            raise HTTPException(404, f"no audio for '{song_id}'")
        from pydub import AudioSegment

        seg = AudioSegment.from_file(str(src), start_second=start, duration=end - start)
        if len(seg) == 0:
            raise HTTPException(400, "window is outside the audio")
        fade = min(FADE_MS, len(seg) // 2)
        seg = seg.fade_in(fade).fade_out(fade)
        tmp = _atomic_tmp(out)
        try:
            seg.export(str(tmp), format="mp3", bitrate="160k")
            tmp.replace(out)
        finally:
            tmp.unlink(missing_ok=True)
    return FileResponse(str(out), media_type="audio/mpeg")


def _video_audio(data: bytes, ext: str) -> bytes:
    """Audio track of an uploaded video, as MP3 bytes (ffmpeg, local)."""
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory() as d:
        src, dst = Path(d) / f"in{ext}", Path(d) / "out.mp3"
        src.write_bytes(data)
        r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vn", "-ac", "2", "-b:a", "192k", str(dst)],
                           capture_output=True, timeout=180)
        if r.returncode != 0 or not dst.exists() or dst.stat().st_size == 0:
            raise ValueError("this video has no audio track we can read")
        return dst.read_bytes()


def _keep_footage(song_id: str, data: bytes, ext: str) -> None:
    FOOTAGE_DIR.mkdir(parents=True, exist_ok=True)
    out = FOOTAGE_DIR / f"{song_id}{ext}"
    if not out.exists() or out.stat().st_size != len(data):
        tmp = out.with_suffix(out.suffix + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(out)


@app.post("/songs/{song_id}/footage")
async def upload_footage(song_id: str, video: UploadFile = File(...)):
    """Video material to cut this song's clips from (concert, behind the scenes, the music video…).
    Kept locally as data/cache/footage/<songId><ext>; replaces any earlier material. Nothing is sent anywhere.
    The material does not need to contain the song: shots without the song's audio are used as b-roll."""
    _check_id(song_id)
    if not _detail_path(song_id).exists():
        raise HTTPException(404, f"unknown song '{song_id}'")
    ext = Path(video.filename or "").suffix.lower()
    if ext not in VIDEO_EXT:
        raise HTTPException(400, f"unsupported video type: {ext or '?'} (mp4, mov, m4v, webm, mkv)")
    data = await video.read()
    if not data:
        raise HTTPException(400, "empty upload")
    if len(data) > MAX_VIDEO_BYTES:
        raise HTTPException(413, "file too large (300 MB max)")
    for old in FOOTAGE_DIR.glob(f"{song_id}.*"):
        if old.suffix.lower() in VIDEO_EXT and old.suffix.lower() != ext:
            old.unlink()
    _keep_footage(song_id, data, ext)
    return {"songId": song_id, "file": f"{song_id}{ext}", "bytes": len(data)}


@app.post("/analyze", response_model=SongDetail)
async def analyze(audio: UploadFile = File(...)):
    """MP3/WAV/… or a music video (MP4/MOV/…). For a video we analyse its audio and keep the picture
    in data/cache/footage/<songId><ext> so the clips can be cut from it."""
    data = await audio.read()
    name = audio.filename or "upload.mp3"
    ext = Path(name).suffix.lower()
    is_video = ext in VIDEO_EXT
    if not data:
        raise HTTPException(400, "empty upload")
    if len(data) > (MAX_VIDEO_BYTES if is_video else MAX_UPLOAD_BYTES):
        raise HTTPException(413, "file too large (300 MB max for video, 40 MB for audio)")
    path = _detail_path(predict.upload_id(data))
    if path.exists():
        cached = json.loads(path.read_text())
        if is_video:
            _keep_footage(cached["id"], data, ext)
        if cached.get("recognised"):   # a recognised catalogue song: its grades may have changed since
            cached.update(predict.corrections(cached["id"]))
        return cached
    # OFFLINE=1 only gates network calls: decoding, recognition and analysis are local, so live uploads work
    video = data if is_video else None
    if is_video:
        try:
            data = await run_in_threadpool(_video_audio, video, ext)
        except Exception as e:
            raise HTTPException(400, str(e) if isinstance(e, ValueError) else f"could not read the video: {type(e).__name__}")
        name = Path(name).stem + ".mp3"
    # Recognition first: a catalogue song gets its full report (labels, fan videos, clips) at once.
    rec = await run_in_threadpool(predict.recognise_upload, data, name)
    detail = None
    if rec is not None:
        try:   # song() may decode audio (uncached detail): keep it off the event loop
            cat = await run_in_threadpool(song, rec["songId"])
            cat = json.loads(cat.body) if isinstance(cat, Response) else cat
            detail = SongDetail.model_validate({**cat, "recognised": rec}).model_dump()
        except HTTPException:   # catalogue detail not available (e.g. OFFLINE=1, not cached): analyse the file itself
            rec = None
    if detail is None:
        try:
            # decoding + STFT take seconds of CPU: run them off the event loop so live votes keep flowing
            detail = await run_in_threadpool(predict.analyze_upload, data, name)
        except ValueError as e:   # the file's fault: bad / unsupported / too short audio
            raise HTTPException(400, str(e))
        except Exception as e:   # ours: log it and say so
            log.exception("analyze failed for %s", name)
            raise HTTPException(500, f"analysis failed: {type(e).__name__}")
        detail = SongDetail.model_validate(detail).model_dump()
    if video is not None:
        _keep_footage(detail["id"], video, ext)
        own = _detail_path(detail["id"])  # an unknown video's id comes from its audio track, not the file
        if rec is None and own != path:
            _write_json(own, detail)
    _write_json(path, detail)
    return detail


@app.get("/songs/{song_id}/explain")
def song_explain(song_id: str):
    """Plain-language reasons per candidate window (what the engine heard there).

    Shape: {songId, windows: [{rank, start, end, reasons: [{key, text}], summary}]}.
    Addition next to the frozen contract; computed from cached features by engine.explain.
    """
    from engine import explain

    _check_id(song_id)
    cached = explain.path(song_id)
    if cached.exists():
        return _raw_json(cached)
    # explaining is local (cached features), so it works with OFFLINE=1 too (live uploads)
    detail_path = _detail_path(song_id)
    detail = json.loads(detail_path.read_text()) if detail_path.exists() else predict.song_detail(song_id)
    if detail is None:
        raise HTTPException(404, f"unknown song '{song_id}'")
    rec = explain.explain(song_id, detail)
    if rec is None:
        raise HTTPException(404, f"no cached features for '{song_id}': run `make features`")
    explain.save(song_id, rec)
    return rec
