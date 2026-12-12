# Discurs — Hook Engine (≈ 3–4 minute)

**[Slide 1 — Titlu]**
Bună ziua! Noi suntem echipa Hook Engine. Pornim de la o singură întrebare: dintr-o piesă de trei minute, care sunt cele 15 secunde care o să devină sunetul ei de TikTok?

**[Slide 2 — Problema]**
Azi, răspunsul se dă după ureche. Labelul ascultă piesa și alege de obicei primul refren. Doar că, dacă alegi fereastra greșită, piesa nu prinde, oricât buget ai pune în promovare. Și nimeni nu știe dinainte ce moment o să folosească fanii.

**[Slide 3 — Soluția]**
Hook Engine face asta automat. Ascultă piesa: energia, vocea, repetițiile, structura. Propune trei candidați de 15 secunde, ordonați de un model antrenat pe date reale. Ne arată de ce, cu un heatmap pe toată piesa. Apoi face direct clipurile — variante cu versuri, POV și beat-cut, cu texte scrise de Claude — și le pregătește pentru fiecare piață: România, Polonia, Turcia, Bulgaria.

**[Slide 4 — Dovada]**
Dar contează doar dacă funcționează. Am testat pe 144 de piese pop Global Records, unde știm care e momentul pe care oamenii îl reascultă cel mai mult. Hook Engine îl nimerește pe primul loc în 43% din cazuri și îl are în top trei în 70% din cazuri. Asta e de cinci ori mai bine decât la întâmplare. Și ca să fim corecți, regula după care am ales piesele am stabilit-o înainte să antrenăm modelul.

**[Slide 5 — Comparație]**
Cea mai importantă linie e asta: regula „primul refren”, adică ce se face azi, nimerește în 39% din cazuri. Noi suntem peste ea cu primul candidat, iar cu trei candidați ajungem la 70%. Practic, îi dăm echipei de marketing trei variante, iar una dintre ele e aproape sigur cea bună.

**[Slide 6 — Demo]**
Hai să vă arătăm. *(trecere la demo)* Aici e o piesă: vedeți heatmap-ul și cei trei candidați — apăs Space și auziți hook-ul. Acum votați și voi: scanați codul QR și alegeți A, B sau C… *(reveal)* …și iată ce a ales motorul. Mai avem backtest-ul piesă cu piesă, clipurile generate și raportul cu exportul pentru campanie. Totul merge și offline.

**[Slide 7 — Arhitectură]**
Pe scurt, tehnic: un motor în Python care analizează audio și ordonează candidații, un API, o interfață în Next.js, iar clipurile se generează cu ffmpeg și texte scrise de Claude. Exportul doar pregătește fișierele — nimic nu se publică automat.

**[Slide 8 — Ce urmează]**
Pașii următori: mai multe piețe și mai multe date reale, o buclă de feedback — clipul care a mers bine reantrenează modelul — și integrarea direct în fluxul de campanii al labelului.

Hook Engine transformă „cred că refrenul” în „știm care 15 secunde”. Mulțumim! Codul e pe GitHub, la linkul de pe ecran.
