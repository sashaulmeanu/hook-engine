PY := $(if $(wildcard .venv/bin/python),.venv/bin/python,python3)

.PHONY: setup fetch ingest features train backtest warm serve offline refresh test-vote ugc markets fingerprints footage

setup:
	python3 -m venv .venv
	.venv/bin/python -m pip install -q --upgrade pip
	.venv/bin/python -m pip install -q -r requirements.txt

# metadata only, resumable; run this first and leave it running
fetch:
	$(PY) -m engine.heatmap

ingest: fetch
	$(PY) -m engine.ingest

features:
	$(PY) -m engine.features

train:
	$(PY) -m engine.train

backtest:
	$(PY) -m engine.backtest

# --all: every song is precomputed, so the frontend never hits a slow first request
warm:
	$(PY) scripts/warm_cache.py --all

# everything after the data changed: labels -> features -> honest backtest -> final model -> demo cache
refresh: ingest features backtest train warm ugc fingerprints

# needs the server running (make serve or make offline) in another terminal
test-vote:
	$(PY) scripts/test_vote.py http://127.0.0.1:8000

serve:
	$(PY) -m uvicorn api.main:app --host 0.0.0.0 --port 8000

offline:
	$(PY) scripts/check_cache.py
	OFFLINE=1 $(PY) -m uvicorn api.main:app --host 0.0.0.0 --port 8000

# fan-made short videos per song: YouTube search metadata only, cached for offline
ugc:
	$(PY) -m engine.ugc

# fan activity per market (RO, PL, TR, BG) for the songs we make clips for: metadata only
markets:
	$(PY) -m engine.markets

# audio fingerprints of the catalogue, so /analyze recognises an uploaded catalogue song (offline, no network)
fingerprints:
	$(PY) -m engine.identify --force

# match the label's local music videos (~/Movies/Global Records MP4) to songs by audio; lists songs still missing one
footage: fingerprints
	$(PY) scripts/scan_footage.py
