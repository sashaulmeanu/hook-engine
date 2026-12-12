# Hook Engine

Prezice fereastra de 15 s dintr-o piesă care are cele mai mari șanse să devină sunetul ei de TikTok.

👉 **Prezentarea: [PRESENTATION.md](PRESENTATION.md)**

| Folder | Ce e |
|---|---|
| [`backend/`](backend) | Python: ingest audio, features, candidați, model LightGBM, backtest, API FastAPI |
| [`frontend/`](frontend) | Next.js: ecranele de demo, vot live, clipuri, rapoarte, export Smart+ ([README](frontend/README.md)) |

## Pornire rapidă

```bash
make setup && make serve          # backend (vezi backend/Makefile)
cd frontend && npm install && npm run dev   # http://localhost:3000
```

Frontend-ul merge și fără backend, din cache (`OFFLINE (cached)`).

Rezultat backtest (144 piese pop): **43.1 % top-1, 70.1 % top-3** vs. 38.9 % „primul refren” și 8.9 % aleator.

Audio și video nu sunt incluse în repo (drepturi de autor și mărime).
