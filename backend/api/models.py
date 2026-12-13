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
    hit: Optional[bool] = None  # null = no label; True = proposal #1 is within the hit margin
    hitRank: Optional[int] = Field(default=None, ge=1, le=3)  # first of the 3 proposals within the margin (null = none / no label)
    # null/"test set" = scored in the backtest; otherwise graded by the final model (scripts/grade_extra.py):
    # "usable", "usable (second upload)" or "weak: <reason>" (shown, never counted in the headline numbers);
    # "estimate: no fan data" = no graph anywhere, rated only by the test-set rate
    labelQuality: Optional[str] = None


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


class Recognised(Strict):
    songId: str
    title: str
    artist: str
    score: float
    margin: float


class SongDetail(Song):
    peaks: List[float]
    heatmap: Optional[List[HeatPoint]] = None
    replayPeak: Optional[Window] = None
    candidates: List[Candidate]
    beats: List[float]
    recognised: Optional[Recognised] = None  # set when an upload matched a catalogue song


class BacktestSong(Strict):
    id: str
    title: str
    predStart: float
    trueStart: Optional[float] = None
    hit: bool
    hitRank: Optional[int] = Field(default=None, ge=1, le=3)
    distanceSec: Optional[float] = None


class Backtest(Strict):
    n: int
    top1: float = Field(ge=0.0, le=1.0)
    top3: float = Field(ge=0.0, le=1.0)
    baselineRandom: float = Field(ge=0.0, le=1.0)
    baselineHeuristic: float = Field(ge=0.0, le=1.0)
    songs: List[BacktestSong]
