# Discurs — Hook Engine (≈ 3 minute + demo)

**[1 — Titlu]**
Bună ziua! Noi suntem Hook Engine. Găsim cele 15 secunde dintr-o piesă care devin sunetul ei de TikTok — înainte de lansare.

**[2 — Problema]**
Pe TikTok, o piesă trăiește sau moare în 15 secunde. Și totuși, azi, fragmentul ăsta se alege după ureche — de obicei primul refren. Dacă alegi greșit, tot bugetul de promovare merge într-un fragment pe care nimeni nu-l folosește.

**[3 — Soluția]**
Hook Engine ascultă toată piesa și vă arată, ca pe o hartă, unde e hook-ul. Roz înseamnă probabilitate mare. Nu vă dă un singur răspuns, ci trei candidați, în ordine.

**[4 — Cum funcționează]**
Patru pași. Ascultă: energia, vocea, repetițiile, structura. Alege: trei ferestre de 15 secunde, ordonate de un model antrenat pe date reale. Creează: clipuri gata de postat, cu texte scrise de Claude. Și lansează: pachete pentru fiecare piață — România, Polonia, Turcia, Bulgaria.

**[5 — Rezultate]**
Am testat pe 144 de piese pop Global Records, unde știm care e momentul cel mai reascultat. Hook Engine îl pune pe primul loc în 43% din cazuri și în top trei în 70%. E de aproape cinci ori mai bine decât la întâmplare. Și regula după care am ales piesele am fixat-o înainte să antrenăm — fără să alegem doar exemplele bune.

**[6 — Comparație]**
Cel mai important: regula de azi, „primul refren”, nimerește în 39% din cazuri. Noi o batem din prima, iar cu trei variante ajungem la 70%. Adică, în 7 piese din 10, echipa de marketing are hook-ul bun în mână.

**[7 — Demo]**
Hai să vedem. *(treci la aplicație)*
Asta e piesa — heatmap-ul și cei trei candidați. *(Space)* Ăsta e hook-ul.
Acum votați voi: scanați QR-ul și alegeți A, B sau C. *(aștepți câteva secunde, Enter)* …și iată ce a ales motorul.
Aici sunt clipurile generate automat, iar aici raportul cu exportul pentru campanie. Și totul merge offline, deci fără risc pe scenă.

**[8 — Sub capotă]**
Tehnic, l-am construit end-to-end în hackathon: un motor în Python care analizează audio și ordonează candidații, un API, aplicația în Next.js cu vot live, iar clipurile se fac cu ffmpeg și texte scrise de Claude. Exportul doar pregătește fișierele — nu publică nimic automat.

**[9 — Final]**
Următorii pași: mai multe piețe, un feedback loop din performanța clipurilor și integrarea direct în campaniile labelului.
Pe scurt: transformăm „cred că e refrenul” în „știm care 15 secunde”. Mulțumim! Codul e pe GitHub, la linkul de pe ecran.
