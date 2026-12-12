# Hook Engine — frontend

Predicts the 15 s window of a song most likely to become its TikTok sound. This repo is everything the jury sees.

## Run

```bash
npm install
cp .env.example .env.local   # set NEXT_PUBLIC_API_URL, or leave it empty for offline
npm run dev                  # http://localhost:3000
```

No backend? Everything falls back to `public/cache/` and shows **OFFLINE (cached)**.
Synthetic data is always labelled **SAMPLE DATA** until `public/cache/meta.json` says `"sample": false`
(written by `scripts/warm-cache.ts` from real backend data).

## Scripts

- `npm run sample-data` — regenerate synthetic cache (3 songs, 40-song backtest, WAV slices).
- `npm run fonts` — re-download Noto Sans / Noto Sans Display (Latin Ext + Cyrillic) into `public/fonts`.

## Song screen keys

`Space` play hook #1 · `1` `2` `3` play candidate · `R` play replay peak · `Esc` stop

## Vote (M3)

- Presenter: `/vote/present?song=<id>` (defaults to the first song). Phones scan the QR → `/vote`.
- The vote hub runs inside this Next server (in memory, `lib/voteStore.ts`): push via Server-Sent Events
  (`/api/vote/stream`), fallback polling `GET /api/vote` every 2 s. It works without the backend.
- QR uses this laptop's LAN IP. Override with `NEXT_PUBLIC_VOTE_URL=http://<ip>:3000/vote` (e.g. phone hotspot).
- Keys on the presenter: `A` `B` `C` play · `Enter` reveal · `Esc` stop audio · `Shift+R` reset.
- A/B/C = candidates in time order, so the letter never leaks the engine's rank.

## Clips (M4)

```bash
npm run clips                      # 12 clips for the first song (≈30 s)
npm run clips -- sample-02         # another song
npm run clips -- --refresh-captions  # ask Claude again
```

- Needs `ffmpeg` and `python3` with Pillow. Text is drawn with Pillow because Homebrew ffmpeg has no drawtext/libass.
- Captions: Claude (`claude-opus-5-5`, server-side fallbacks on) when `ANTHROPIC_API_KEY` is set (env or `.env.local`), cached in `data/captions/<song>.json`. Without a key: hand-written SAMPLE captions, labelled on the clips and on /clips.
- Output: `public/clips/<song>/` (MP4 + poster + manifest.json). /clips shows the latest render.

## Report + Smart+ export (M5)

- `/report/<id>`: one screen per song with the hook, the proof numbers, clips per market and the export.
  Keys: Space = hear the hook, 1–4 = market (RO/PL/TR/BG), E = export, Esc = stop.
- `GET /api/export?song=<id>&market=ro` → `smartplus_<id>_RO.zip`: 3 MP4s (lyrics/POV/beat-cut) + `smartplus.csv`
  (`ad_name, language, country, clip_file, caption`, UTF-8 with BOM). **Export only:** nothing is sent to TikTok.
  Zip name ends in `_SAMPLE` while captions or data are samples. Built with `lib/zip.ts` (no dependency, works offline).

## Sample content and stage design

- `npm run sample-data` synthesizes 6 full pop songs (drums, bass, sidechained pads, a lead hook in each chorus,
  risers before drops) so the hook windows sound like real hooks. Waveforms are computed from the rendered audio.
  Still SAMPLE DATA, labelled everywhere.
- Without a Claude key, each song gets its own hand-written SAMPLE captions (`scripts/sample-captions.ts`).
- Render clips for every song (about 50 s each):
  ```bash
  for id in sample-01 sample-02 sample-03 sample-04 sample-05 sample-06; do npm run clips -- $id; done
  ```
  Only `sample-01` clips are committed (size); the others are rendered locally.
- Stage FX live in `app/globals.css` (aurora, glow, `rise`/`pop` entrance, `btn-hot`, `pulse-hook`),
  `components/CountUp.tsx` and `components/Confetti.tsx`. All of it is switched off under prefers-reduced-motion.

## Import real songs (MP3/WAV/FLAC/M4A)

```bash
npm run ingest -- ~/Music/GR/*.mp3            # title/artist from ID3 tags, else "Artist - Title.mp3"
npm run ingest -- song.mp3 --title "X" --artist "Y"
npm run ingest -- ~/Music/GR/*.mp3 --clips    # also renders the 12 TikTok clips per song
npm run ingest -- --list=imported             # home/vote list only imported songs (--list=all to undo)
npm run ingest -- --remove <id>
```

Takes ~1–2 s per song (clips: ~45 s more). Writes waveform, beat grid and 15 s slices into `public/cache`.
The 3 hook windows come from a **local heuristic** (loudness + repeated harmony + rhythmic density, snapped to bars),
not from the backend model, so every screen shows a **LOCAL ESTIMATE** badge and "Estimated" instead of "Predicted".
There is no replay data, so imported songs are "not scored" (no HIT/MISS). When the backend is live, its predictions win.
`npm run sample-data` keeps imported songs. Imported audio is not committed to git by default, so check the licence before committing it.

## M6 · Stage demo (`/demo`)

```bash
npm run build && npm start                               # production server: no compile pauses on stage
npm run warm-cache -- --url http://localhost:3000        # checks every asset + times each step (< 1 s)
npm run warm-cache -- --api http://<backend>:8000        # once, before going offline: pulls REAL data into the cache
```

Open `/demo`. It re-checks all 5 steps in the browser and picks the demo song (change it with the chips or `--song`).
**→ / PageDown** (clicker) next, **← / PageUp** back. Steps: hit + replay curve → backtest + one miss → room vote → 12 clips → report.
The progress pill fades after 2.5 s. Songs with `sample-` ids are always labelled SAMPLE, even after a real-data pull.
Wi-Fi off: everything is served from this laptop. Phones can only vote if they share a network with it (hotspot or `NEXT_PUBLIC_VOTE_URL`).
