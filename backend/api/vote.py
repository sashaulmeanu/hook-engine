"""M5: room vote. In-memory state, WebSocket /ws/vote, REST mirror for polling fallback.

WebSocket messages (JSON), client -> server:
    {"type": "vote", "deviceId": "...", "option": "A"}    one vote per device, changeable until reveal
    {"type": "reveal"}
    {"type": "reset"}                                      clears votes, hides the reveal
    {"type": "set_song", "songId": "..."}                  switches song and clears votes
server -> every client, on connect and on every change:
    {"type": "state", "songId": ..., "options": ["A","B","C"], "votes": {"A": 0, ...},
     "total": 0, "revealed": false}
server -> sender only, on a bad message:
    {"type": "error", "message": "..."}

REST mirror: GET /vote/state, POST /vote, POST /vote/reveal, POST /vote/reset, POST /vote/song
"""
from __future__ import annotations

import asyncio
import json
from typing import Dict, List, Optional, Set

from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

OPTIONS = ["A", "B", "C"]

router = APIRouter()


class VoteState(BaseModel):
    type: str = "state"
    songId: Optional[str] = None
    options: List[str] = OPTIONS
    votes: Dict[str, int]
    total: int
    revealed: bool


class VoteIn(BaseModel):
    deviceId: str
    option: str


class SongIn(BaseModel):
    songId: str


class Room:
    def __init__(self) -> None:
        self.song_id: Optional[str] = None
        self.ballots: Dict[str, str] = {}      # deviceId -> option
        self.revealed = False
        self.clients: Set[WebSocket] = set()

    def state(self) -> dict:
        votes = {o: 0 for o in OPTIONS}
        for opt in self.ballots.values():
            votes[opt] += 1
        return {"type": "state", "songId": self.song_id, "options": OPTIONS, "votes": votes,
                "total": len(self.ballots), "revealed": self.revealed}

    # every mutation returns an error string or None
    def vote(self, device_id, option) -> Optional[str]:
        if not isinstance(device_id, str) or not device_id.strip() or len(device_id) > 100:
            return "deviceId is required"
        if option not in OPTIONS:
            return f"option must be one of {OPTIONS}"
        if self.revealed:
            return "voting is closed (revealed)"
        self.ballots[device_id] = option
        return None

    def reveal(self) -> None:
        self.revealed = True

    def reset(self) -> None:
        self.ballots.clear()
        self.revealed = False

    def set_song(self, song_id) -> Optional[str]:
        if not isinstance(song_id, str) or not song_id.strip() or len(song_id) > 100:
            return "songId is required"
        self.song_id = song_id
        self.reset()
        return None

    async def broadcast(self) -> None:
        msg = json.dumps(self.state())
        clients = list(self.clients)
        results = await asyncio.gather(*(c.send_text(msg) for c in clients), return_exceptions=True)
        for c, r in zip(clients, results):
            if isinstance(r, Exception):
                self.clients.discard(c)


room = Room()


def apply(msg: dict) -> Optional[str]:
    """Apply one client message to the room. Returns an error string or None."""
    kind = msg.get("type")
    if kind == "vote":
        return room.vote(msg.get("deviceId"), msg.get("option"))
    if kind == "reveal":
        room.reveal()
        return None
    if kind == "reset":
        room.reset()
        return None
    if kind == "set_song":
        return room.set_song(msg.get("songId"))
    return "type must be one of: vote, reveal, reset, set_song"


@router.websocket("/ws/vote")
async def ws_vote(ws: WebSocket) -> None:
    await ws.accept()
    room.clients.add(ws)
    try:
        await ws.send_text(json.dumps(room.state()))
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
                err = apply(msg) if isinstance(msg, dict) else "message must be a JSON object"
            except json.JSONDecodeError:
                err = "message must be JSON"
            if err:
                await ws.send_text(json.dumps({"type": "error", "message": err}))
            else:
                await room.broadcast()
    except WebSocketDisconnect:
        pass
    finally:
        room.clients.discard(ws)


async def _rest(msg: dict) -> dict:
    err = apply(msg)
    if err:
        raise HTTPException(409 if "closed" in err else 400, err)
    await room.broadcast()
    return room.state()


@router.get("/vote/state", response_model=VoteState)
async def vote_state() -> dict:
    return room.state()


@router.post("/vote", response_model=VoteState)
async def vote(body: VoteIn) -> dict:
    return await _rest({"type": "vote", "deviceId": body.deviceId, "option": body.option})


@router.post("/vote/reveal", response_model=VoteState)
async def vote_reveal() -> dict:
    return await _rest({"type": "reveal"})


@router.post("/vote/reset", response_model=VoteState)
async def vote_reset() -> dict:
    return await _rest({"type": "reset"})


@router.post("/vote/song", response_model=VoteState)
async def vote_song(body: SongIn) -> dict:
    return await _rest({"type": "set_song", "songId": body.songId})
