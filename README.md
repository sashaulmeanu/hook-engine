# Hook Engine

**Find the 15 seconds of a song that fans replay, from the audio alone.**
HACKSTAGE · Global Records · 12–13 Dec 2026

👉 Prezentarea: [PRESENTATION.md](PRESENTATION.md) · discursul: [DISCURS.md](DISCURS.md) · PDF: [Hook-Engine-prezentare.pdf](Hook-Engine-prezentare.pdf) · deck animat: [`pitch/`](pitch)

Give it a song and it hands you the 3 moments most likely to be the one people rewind to, then turns the chosen
moment into 12 ready-to-post vertical clips (Lyrics / POV / Beat-cut × RO, PL, TR, BG).

## Results (honest backtest, 144 Global Records pop songs)

| | Hit |
|---|---|
| One of our 3 picks is the fans' moment | **111 / 144 (77%)** |
| Our #1 pick alone | 78 / 144 (54%) |
| "Post the chorus at 0:40" (what labels do today) | 51% |
| Loudest part | 23% |
| Random window | 15% |

- **Answer key:** YouTube's "Most replayed" graph of each song's official upload. It grades the model and is
  never an input.
- **Split by song, never by window.** Out-of-fold predictions (GroupKFold by song). The feature-set choice is made
  inside each training fold. Nothing is tuned on test songs.
- **Hit rule:** a pick starts within 7.5 s + 2% of the song's length + 1.5 s of the fans' peak (≈13 s on a 3:20
  song). Strict numbers (≥ 50% overlap) are saved alongside in `backend/data/backtest.json`.
- **Where two YouTube uploads agree on the moment** (30 songs): 80% at #1, 100% in the top 3.
- **When the viral moment is the first chorus** (85 songs): 84 caught in the top 3. When it is not (59 songs):
  27, exactly where "post the chorus" fails.
- **Misses are shown, not hidden:** every song in the app carries its HIT / MISS stamp.

## Repo

```
backend/    FastAPI + model (Python): features, LightGBM model, backtest, recognition, vote, fan-video data
frontend/   Next.js app the jury sees: catalogue, song "proof sheet", Try a song, Results, Vote, Clips
pitch/      Stage deck (animated, each slide plays the model's pick) + a frame-exact video recorder
```

## Run it

```bash
# 1. backend (Python 3.9+)
cd backend && make setup          # venv + requirements
make serve                        # http://localhost:8000  (OFFLINE=1 make serve: no network at all)

# 2. frontend (Node 22+)
cd frontend && npm install
cp .env.example .env.local        # NEXT_PUBLIC_API_URL=http://localhost:8000, or empty for fully offline
npm run build && npm start        # http://localhost:3000

# 3. stage deck (optional)
python3 -m http.server 4000 --bind 127.0.0.1 --directory pitch   # http://localhost:4000, F = fullscreen
```

Without the backend, the frontend falls back to `frontend/public/cache/` and says so on screen.

## Data, and what is not in this repo

- **Audio** comes only from the files the organisers gave us (`backend/data/audio/`, not committed). We never
  download audio or video from YouTube: `yt-dlp` fetches metadata only (`skip_download=True`).
- The audio cache, slices, rendered clips and uploaded footage (≈2 GB) stay local and are rebuilt with
  `make refresh` / `npm run clips -- <id>`.
- Anything synthetic is written with `"sample": true` and is never mixed into the backtest.
- Lyrics are pasted by the user, never fetched. The app never shows Whisper's own transcription as lyrics.
- `ANTHROPIC_API_KEY` (optional, clip captions and edit choices) lives in `frontend/.env.local`, never committed.
  Without it, saved captions and a random layout are used, and the UI says so.

## Pipeline

1. **Ingest:** decode the organisers' audio. Beats, loudness, onsets, chroma repetition, vocal presence.
2. **Windows:** every 15 s window gets energy, lift ("drop"), repetition, vocal ratio and position features.
3. **Model:** a LightGBM model trained on where fans replay. Picks are the top 3 non-overlapping windows.
4. **Labels:** the fans' peak from "Most replayed". Abnormal spikes are ignored by a declared rule, and unusable
   graphs are rescued from a second upload when one agrees.
5. **Clips:** `frontend/scripts/make-clip.ts`. Footage plan, captions in 4 languages, and lyric videos with the
   sung words on their onsets.
