"""M5 load test: 300 devices vote within 10 s (240 over WebSocket, 60 over REST), 60 change their mind.

    python scripts/test_vote.py [http://127.0.0.1:8000]

The server must be running. Exits non-zero on any error or wrong tally.
"""
from __future__ import annotations

import asyncio
import json
import random
import sys
import time
import urllib.request
from collections import Counter

import websockets

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000").rstrip("/")
WS = BASE.replace("http", "ws", 1) + "/ws/vote"
N, N_REST, N_CHANGE, SPAN = 300, 60, 60, 10.0
errors: list = []
final = Counter()   # the last option each device chose


def post(path: str, body=None) -> dict:
    req = urllib.request.Request(BASE + path, data=json.dumps(body or {}).encode(),
                                 headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.loads(r.read())


async def ws_device(i: int, rng: random.Random, done: asyncio.Event, seen: dict) -> None:
    try:
        async with websockets.connect(WS, open_timeout=20) as ws:
            async def reader():
                async for raw in ws:
                    msg = json.loads(raw)
                    if msg["type"] == "error":
                        errors.append(f"device {i}: {msg['message']}")
                    else:
                        seen[i] = msg
            task = asyncio.create_task(reader())
            await asyncio.sleep(rng.uniform(0, SPAN * 0.8))
            opt = rng.choice("ABC")
            await ws.send(json.dumps({"type": "vote", "deviceId": f"dev-{i}", "option": opt}))
            if i < N_CHANGE:  # change of mind before the reveal
                await asyncio.sleep(rng.uniform(0.1, SPAN * 0.15))
                opt = rng.choice("ABC")
                await ws.send(json.dumps({"type": "vote", "deviceId": f"dev-{i}", "option": opt}))
            final[f"dev-{i}"] = opt
            await done.wait()
            await asyncio.sleep(0.5)
            task.cancel()
    except Exception as e:
        errors.append(f"device {i}: {type(e).__name__}: {e}")


async def rest_device(i: int, rng: random.Random) -> None:
    await asyncio.sleep(rng.uniform(0, SPAN * 0.95))
    opt = rng.choice("ABC")
    try:
        await asyncio.get_running_loop().run_in_executor(
            None, post, "/vote", {"deviceId": f"dev-{i}", "option": opt})
        final[f"dev-{i}"] = opt
    except Exception as e:
        errors.append(f"rest device {i}: {type(e).__name__}: {e}")


async def main() -> None:
    rng = random.Random(7)
    post("/vote/song", {"songId": "load-test"})
    done, seen = asyncio.Event(), {}
    t0 = time.time()
    tasks = [asyncio.create_task(ws_device(i, random.Random(rng.random()), done, seen)) for i in range(N - N_REST)]
    tasks += [asyncio.create_task(rest_device(i, random.Random(rng.random()))) for i in range(N - N_REST, N)]
    await asyncio.sleep(SPAN)
    elapsed = time.time() - t0
    state = post("/vote/reveal")
    try:  # a vote after the reveal must be refused
        post("/vote", {"deviceId": "late", "option": "A"})
        errors.append("vote after reveal was accepted")
    except urllib.error.HTTPError as e:
        if e.code != 409:
            errors.append(f"vote after reveal: HTTP {e.code}, expected 409")
    done.set()
    await asyncio.gather(*tasks)

    expected = Counter(final.values())
    want = {o: expected.get(o, 0) for o in "ABC"}
    state = json.loads(urllib.request.urlopen(BASE + "/vote/state", timeout=10).read())
    print(f"{N} devices ({N - N_REST} WebSocket, {N_REST} REST), {N + N_CHANGE} votes sent in {elapsed:.1f}s")
    print(f"tally    {state['votes']} total={state['total']} revealed={state['revealed']}")
    print(f"expected {want} total={N}")
    if state["votes"] != want or state["total"] != N:
        errors.append("final tally does not match the votes sent")
    if not state["revealed"]:
        errors.append("state is not revealed")
    stale = [i for i, s in seen.items() if s["votes"] != want or not s["revealed"]]
    if len(seen) != N - N_REST or stale:
        errors.append(f"{N - N_REST - len(seen)} WebSocket clients got no state, {len(stale)} got a stale final state")
    else:
        print(f"all {len(seen)} WebSocket clients received the final revealed tally")
    post("/vote/reset")
    if errors:
        print(f"\nFAILED with {len(errors)} error(s):")
        for e in errors[:10]:
            print("  ", e)
        sys.exit(1)
    print("OK: no errors")


if __name__ == "__main__":
    asyncio.run(main())
