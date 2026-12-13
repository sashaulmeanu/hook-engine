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

Control (reveal / reset / set_song) is accepted only from this machine (127.0.0.1 / ::1) or with the admin token
(env HOOK_ADMIN_TOKEN; header X-Admin-Token or ?token=). Votes are rate-limited per client IP, and a vote may carry
"songId": when present it must match the room's song (stale phones voting on the previous song are refused).
"""
from __future__ import annotations

import asyncio
import hmac
import json
import os
import time
from collections import deque
from typing import Deque, Dict, List, Optional, Set

from fastapi import APIRouter, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel

OPTIONS = ["A", "B", "C"]
CONTROL = {"reveal", "reset", "set_song"}
LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost"}
RATE_N, RATE_SEC = 10, 10.0   # at most 10 votes per IP per 10 s
_recent: Dict[str, Deque[float]] = {}


def is_admin(host: Optional[str], token: Optional[str]) -> bool:
    if host in LOCAL_HOSTS:
        return True
    want = os.environ.get("HOOK_ADMIN_TOKEN")
    return bool(want and token and hmac.compare_digest(want, token))


def rate_ok(host: Optional[str]) -> bool:
    now = time.monotonic()
    q = _recent.setdefault(host or "?", deque())
    while q and now - q[0] > RATE_SEC:
        q.popleft()
    if len(q) >= RATE_N:
        return False
    q.append(now)
    return True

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
    songId: Optional[str] = None   # optional: when sent, must match the room's song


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
    def vote(self, device_id, option, song_id=None) -> Optional[str]:
        if not isinstance(device_id, str) or not device_id.strip() or len(device_id) > 100:
            return "deviceId is required"
        if song_id is not None and song_id != self.song_id:
            return "this vote is for another song (the room has moved on)"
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


def apply(msg: dict, host: Optional[str] = "127.0.0.1", token: Optional[str] = None) -> Optional[str]:
    """Apply one client message to the room. Returns an error string or None."""
    kind = msg.get("type")
    if kind in CONTROL and not is_admin(host, token):
        return "forbidden: reveal / reset / set_song only from the presenting laptop or with the admin token"
    if kind == "vote":
        if not rate_ok(host):
            return "too many votes, slow down"
        return room.vote(msg.get("deviceId"), msg.get("option"), msg.get("songId"))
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
    host = ws.client.host if ws.client else None
    token = ws.headers.get("x-admin-token") or ws.query_params.get("token")
    try:
        await ws.send_text(json.dumps(room.state()))
        while True:
            frame = await ws.receive()
            if frame.get("type") == "websocket.disconnect":
                break
            raw = frame.get("text")
            if raw is None:   # binary frames are ignored
                continue
            try:
                msg = json.loads(raw)
                err = apply(msg, host, token) if isinstance(msg, dict) else "message must be a JSON object"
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


async def _rest(msg: dict, req: Request) -> dict:
    host = req.client.host if req.client else None
    err = apply(msg, host, req.headers.get("x-admin-token") or req.query_params.get("token"))
    if err:
        code = 403 if err.startswith("forbidden") else 429 if err.startswith("too many") else 409 if "closed" in err or "another song" in err else 400
        raise HTTPException(code, err)
    await room.broadcast()
    return room.state()


@router.get("/vote/state", response_model=VoteState)
async def vote_state() -> dict:
    return room.state()


@router.post("/vote", response_model=VoteState)
async def vote(body: VoteIn, req: Request) -> dict:
    return await _rest({"type": "vote", "deviceId": body.deviceId, "option": body.option, "songId": body.songId}, req)


@router.post("/vote/reveal", response_model=VoteState)
async def vote_reveal(req: Request) -> dict:
    return await _rest({"type": "reveal"}, req)


@router.post("/vote/reset", response_model=VoteState)
async def vote_reset(req: Request) -> dict:
    return await _rest({"type": "reset"}, req)


@router.post("/vote/song", response_model=VoteState)
async def vote_song(body: SongIn, req: Request) -> dict:
    return await _rest({"type": "set_song", "songId": body.songId}, req)
