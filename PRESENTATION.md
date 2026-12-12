# 🎧 Hook Engine — prezentare

> Ce bucată de 15 secunde dintr-o piesă devine sunetul de TikTok?

---

## 1. Problema

- Labelurile aleg „hook-ul” pentru TikTok după ureche — de obicei primul refren.
- Dacă alegi greșit fereastra de 15 s, piesa nu prinde, oricât buget pui în promovare.
- Nimeni nu știe dinainte care moment o să-l folosească fanii.

## 2. Soluția: Hook Engine

1. **Ascultă piesa** — extrage features audio (energie, voce, repetiție, structură).
2. **Propune 3 candidați** de 15 s, ordonați de un model de ranking (LightGBM).
3. **Arată de ce** — heatmap pe toată piesa, cu poziția fiecărui candidat.
4. **Face clipurile** — 12 variante gata de postat (lyrics / POV / beat-cut), cu captions scrise de Claude.
5. **Exportă pe piețe** — RO / PL / TR / BG, pachet Smart+ (MP4 + CSV), fără să trimită nimic automat.

## 3. Dovada: backtest

Testat pe **144 de piese pop Global Records** cu etichetă reală (vârful de replay):

| Metodă | Top-1 corect |
|---|---|
| Aleator | 8.9 % |
| Heuristică simplă | 16.0 % |
| Fără poziție în piesă | 18.1 % |
| „Primul refren” (ce fac oamenii azi) | 38.9 % |
| **Hook Engine** | **43.1 %** |
| **Hook Engine, în top-3** | **70.1 %** |

Regula de selecție a pieselor a fost declarată *înainte* de antrenare (fără cherry-picking).

## 4. Demo live (ce vede juriul)

| Ecran | Ce face |
|---|---|
| `/song` | piesa, heatmap, cei 3 candidați — `Space` cântă hook-ul #1 |
| `/vote` | sala votează pe telefon (QR) între A/B/C, apoi reveal vs. motor |
| `/backtest` | cifrele de mai sus, piesă cu piesă |
| `/clips` | clipurile generate + ce fel de videoclipuri fac fanii |
| `/markets` | analiză pe piețe |
| `/report/<id>` | raport pe o pagină + export Smart+ |

Merge și **offline** (cache local), etichetat clar „OFFLINE (cached)”.

## 5. Arhitectură

```
audio  ──►  backend/engine  (Python: ingest → features → candidates → LightGBM ranker → heatmap)
                 │
                 ▼
          backend/api (FastAPI)  ──►  frontend (Next.js)  ──►  clips (ffmpeg + Pillow + Claude captions)
                                          │
                                          └─► vot live (SSE), export Smart+ (zip)
```

## 6. Ce urmează

- Mai multe piețe și mai multe etichete reale (date de replay de la parteneri).
- Feedback loop: ce clip a performat → reantrenare.
- Integrare directă cu fluxul de campanii al labelului.

---

## Status

Repo-ul conține tot ce era gata la momentul prezentării; o sesiune lucra încă în paralel.
Fișierele audio/video nu sunt incluse (drepturi + mărime) — vezi `backend/data/ATTRIBUTION.md`.
