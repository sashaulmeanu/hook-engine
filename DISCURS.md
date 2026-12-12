# Prejurizare — Hook Engine

**Format:** 3 minute prezentare + 2 minute întrebări.
Structura urmează punctajul: Impact 30% · Funcționalitate 25% · Originalitate 20% · Aplicabilitate 15% · Prezentare 10%.

## De trimis la link (categoria + ideea în două fraze)

> **Categoria:** _[completează categoria aleasă — ex. „Conținut produs mai ușor / mai mulți fani”]_
>
> Hook Engine ascultă o piesă și prezice cele 15 secunde care au cele mai mari șanse să devină sunetul ei de TikTok, înainte de lansare. Apoi generează automat clipurile și pachetele de campanie pe fiecare piață, iar pe 144 de piese Global Records găsește momentul cel mai reascultat în top 3 în 70% din cazuri.

Materiale: repo https://github.com/sashaulmeanu/hook-engine · PDF `Hook-Engine-prezentare.pdf`

---

## Discurs (3:00)

**[1 — Titlu] · 0:00–0:10**
Bună! Noi suntem Hook Engine. Găsim cele 15 secunde dintr-o piesă care devin sunetul ei de TikTok — și facem clipurile — înainte de lansare.

**[2 — Impact] · 0:10–0:40**
Pe TikTok, o piesă trăiește sau moare în 15 secunde. Fragmentul potrivit e cel pe care fanii îl iau în propriile video-uri — asta înseamnă mai mulți fani. Azi, fragmentul se alege după ureche, de obicei primul refren, iar dacă e greșit, bugetul de promovare se duce degeaba. Noi dăm labelurilor și artiștilor fragmentul bun și clipurile gata făcute.

**[3 — Demo] · 0:40–1:45** *(treci în aplicație — cea mai importantă parte)*
Uitați: asta e o piesă. Motorul a ascultat-o toată — heatmap-ul arată unde e hook-ul, cu trei candidați. *(Space)* Ăsta e #1.
Puteți vota și voi: scanați QR-ul și alegeți A, B sau C. *(Enter — reveal)* Iată ce a ales motorul.
Din hook-ul ales, aplicația face automat clipurile — versuri, POV, beat-cut — cu texte scrise de Claude. *(arăți /clips)*
Și la final, raportul cu exportul pe piață: România, Polonia, Turcia, Bulgaria. *(arăți /report, apeși E)*

**[4 — Dovada] · 1:45–2:10**
Și nu e noroc. Am testat pe 144 de piese pop Global Records. Regula de azi, „primul refren”, nimerește în 39% din cazuri. Noi, cu primul candidat, 43%, iar cu trei candidați, 70%. Adică în 7 piese din 10, hook-ul bun e în mâna echipei de marketing.

**[5 — Originalitate] · 2:10–2:30**
Ce e nou: instrumentele de trend îți spun ce a prins *după* ce a prins. Noi prezicem din audio, *înainte* de lansare, și ducem totul până la clipuri și export, într-un singur flux.

**[6 — Aplicabilitate] · 2:30–2:50**
E gândit pentru cum lucrează un label: antrenat pe catalogul real, multi-piață, și cu omul în buclă — exportă fișiere pentru campanii, nu publică nimic singur. Poate fi folosit de mâine.

**[7 — Final] · 2:50–3:00**
Pe scurt: din „cred că e refrenul” în „știm care 15 secunde”. Mulțumim!

> Dacă demo-ul se blochează: aplicația merge offline din cache — dați refresh și continuați. Dacă rămâneți fără timp, săriți slide-urile 5–6 și spuneți doar fraza de final.

---

## Întrebări probabile (2:00) — răspunsuri scurte

**De unde știți care e hook-ul „real”?**
Folosim vârful de replay — momentul pe care ascultătorii îl reascultă cel mai mult. Pe asta antrenăm și testăm.

**Cum funcționează modelul?**
Împărțim piesa în ferestre de 15 s aliniate pe măsuri, calculăm caracteristici audio (energie, voce, repetiție, poziție în structură), iar un model de ranking le ordonează. *(Slide-ul A, la nevoie.)*

**43% nu e mult?**
E peste regula pe care o folosește industria azi (39%) și de ~5 ori peste întâmplare. Și dăm 3 variante: în 70% din piese, cea bună e printre ele.

**Nu ați trișat la test?**
Regula de selecție a pieselor a fost fixată înainte de antrenare, iar fiecare piesă e testată pe un model care nu a văzut-o.

**Ce rol are Claude?**
Scrie textele pentru clipuri, adaptate pe fiecare piață. Fără cheie API, aplicația merge cu texte demonstrative, etichetate clar.

**Postează automat pe TikTok?**
Nu, intenționat: exportă un pachet (clipuri + CSV) pentru echipa de campanii. Omul decide.

**Ce urmează?**
Mai multe piețe și date, un feedback loop din performanța clipurilor și integrare în fluxul de campanii al labelului.
