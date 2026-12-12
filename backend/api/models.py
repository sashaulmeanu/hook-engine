"""Frozen data contract (camelCase, exactly what the frontend expects)."""
from __future__ import annotations

from typing import List, Optional

from pydantic import BaseModel, ConfigDict, Field


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Song(Strict):
    id: str
    title: str
    artist: str
    duration: float
    hit: Optional[bool] = None  # null = no label


class HeatPoint(Strict):
    t: float
    v: float = Field(ge=0.0, le=1.0)


class Window(Strict):
    start: float
    end: float


class Candidate(Strict):
    rank: int = Field(ge=1, le=3)
    start: float
    end: float
    score: float


class SongDetail(Song):
    peaks: List[float]
    heatmap: Optional[List[HeatPoint]] = None
    replayPeak: Optional[Window] = None
    candidates: List[Candidate]
    beats: List[float]


class BacktestSong(Strict):
    id: str
    title: str
    predStart: float
    trueStart: Optional[float] = None
    hit: bool
    distanceSec: Optional[float] = None


class Backtest(Strict):
    n: int
    top1: float = Field(ge=0.0, le=1.0)
    top3: float = Field(ge=0.0, le=1.0)
    baselineRandom: float = Field(ge=0.0, le=1.0)
    baselineHeuristic: float = Field(ge=0.0, le=1.0)
    songs: List[BacktestSong]
