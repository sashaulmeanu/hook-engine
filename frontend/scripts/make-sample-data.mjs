// Generates SAMPLE DATA for offline development: public/cache/{songs,song-*,backtest,meta}.json
// and 15 s WAV slices in public/cache/audio/ (+ index.json).
// The songs are fully synthesized pop tracks (drums, bass, sidechained pads, a lead hook in the chorus,
// risers before each drop), so the predicted windows actually sound like hooks.
// Pure Node, deterministic, no ffmpeg needed. Everything it writes is flagged sample: true.
// Run: npm run sample-data
import { mkdir, writeFile, readFile, readdir, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, "public/cache");
const AUDIO = path.join(CACHE, "audio");
const SR = 22050;

// ---------- deterministic PRNG ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const round = (x, d = 3) => +x.toFixed(d);

// ---------- songs ----------
// sections: [start, end, type]. Diacritics + Cyrillic on purpose (font test).
// motifA = chorus hook, motifB = verse line: 16 eighth-notes (2 bars) of scale degrees, null = rest.
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];

const SONGS = [
  {
    id: "sample-01", title: "Inimă de vară", artist: "Ștefania Țene",
    duration: 192, bpm: 124, root: 220, scale: MINOR, prog: [0, 5, 2, 6], seed: 11,
    sections: [[0, 12, "intro"], [12, 34, "verse"], [34, 42, "pre"], [42, 58, "chorus"], [58, 76, "verse"], [76, 84, "pre"],
      [84, 102, "chorus"], [102, 132, "bridge"], [132, 142, "verse"], [142, 148, "pre"], [148, 168, "chorus"], [168, 192, "outro"]],
    motifA: [4, 4, null, 4, 5, 4, 2, null, 2, 2, null, 2, 3, 2, 0, null],
    motifB: [0, null, 2, null, 4, null, 2, null, 0, null, null, -1, 0, null, null, null],
    candidates: [[42, 57, 0.87], [86, 101, 0.74], [150, 165, 0.61]],
    replayPeak: [43, 58], hit: true,
    heatBumps: [[50, 1.0, 6], [94, 0.62, 7], [158, 0.55, 8]],
  },
  {
    id: "sample-02", title: "Лятна нощ", artist: "Деси Пробна",
    duration: 176, bpm: 102, root: 196, scale: MINOR, prog: [0, 3, 5, 4], seed: 23,
    sections: [[0, 8, "intro"], [8, 30, "verse"], [30, 46, "pre"], [46, 54, "verse"], [54, 58, "pre"], [58, 78, "chorus"],
      [78, 104, "verse"], [104, 118, "bridge"], [118, 138, "chorus"], [138, 176, "outro"]],
    motifA: [7, null, 6, 4, null, 4, 6, 7, 6, null, 4, null, 3, 4, null, null],
    motifB: [2, null, null, 3, 4, null, null, null, 3, null, 2, null, 0, null, null, null],
    candidates: [[61, 76, 0.81], [31, 46, 0.69], [120, 135, 0.66]],
    replayPeak: [58, 73], hit: true,
    heatBumps: [[66, 1.0, 7], [38, 0.45, 6], [127, 0.7, 8]],
  },
  {
    id: "sample-03", title: "Gece Yarısı", artist: "Łucja Żak & Doğan Işık",
    duration: 205, bpm: 128, root: 174.6, scale: MINOR, prog: [0, 6, 5, 6], seed: 37,
    sections: [[0, 16, "intro"], [16, 40, "verse"], [40, 46, "pre"], [46, 64, "chorus"], [64, 90, "verse"], [90, 96, "pre"],
      [96, 116, "chorus"], [116, 140, "bridge"], [140, 146, "pre"], [146, 168, "final"], [168, 205, "outro"]],
    motifA: [0, 0, 2, 0, 3, null, 2, 0, 4, 4, 3, 2, 3, null, null, null],
    motifB: [0, null, null, null, 2, null, null, null, 3, null, 2, null, null, null, null, null],
    candidates: [[48, 63, 0.72], [100, 115, 0.7], [150, 165, 0.68]],
    replayPeak: [150, 165], hit: false,
    heatBumps: [[157, 1.0, 7], [55, 0.38, 6], [106, 0.33, 6]],
  },
  {
    id: "sample-04", title: "Noc nad Wisłą", artist: "Zofia Łęcka",
    duration: 184, bpm: 118, root: 233.1, scale: MAJOR, prog: [0, 4, 5, 3], seed: 41,
    sections: [[0, 10, "intro"], [10, 36, "verse"], [36, 44, "pre"], [44, 62, "chorus"], [62, 86, "verse"], [86, 94, "pre"],
      [94, 112, "chorus"], [112, 136, "bridge"], [136, 160, "chorus"], [160, 184, "outro"]],
    motifA: [4, null, 4, 5, 4, null, 2, 4, 5, null, 5, 4, 2, null, 0, null],
    motifB: [2, null, 2, null, 0, null, null, null, 2, null, 4, null, 2, null, null, null],
    candidates: [[95, 110, 0.84], [45, 60, 0.79], [137, 152, 0.7]],
    replayPeak: [96, 111], hit: true,
    heatBumps: [[103, 1.0, 6], [52, 0.6, 6], [145, 0.5, 7]],
  },
  {
    id: "sample-05", title: "Dansează până dimineață", artist: "DJ Mărțișor feat. Ioana",
    duration: 200, bpm: 126, root: 207.7, scale: MINOR, prog: [0, 5, 3, 4], seed: 53,
    sections: [[0, 16, "intro"], [16, 40, "verse"], [40, 48, "pre"], [48, 66, "chorus"], [66, 92, "verse"], [92, 100, "pre"],
      [100, 118, "chorus"], [118, 150, "bridge"], [150, 156, "pre"], [156, 176, "final"], [176, 200, "outro"]],
    motifA: [7, 7, 4, 7, null, 7, 8, 7, 4, null, 4, 3, 4, null, null, null],
    motifB: [0, null, 0, null, 2, null, 3, null, 2, null, 0, null, null, null, null, null],
    candidates: [[49, 64, 0.9], [101, 116, 0.83], [157, 172, 0.77]],
    replayPeak: [50, 65], hit: true,
    heatBumps: [[57, 1.0, 6], [108, 0.8, 7], [165, 0.6, 7]],
  },
  {
    id: "sample-06", title: "Kalbim Seninle", artist: "Ece Şahin",
    duration: 190, bpm: 110, root: 185, scale: MAJOR, prog: [5, 3, 0, 4], seed: 67,
    sections: [[0, 10, "intro"], [10, 40, "verse"], [40, 50, "pre"], [50, 70, "chorus"], [70, 98, "verse"], [98, 106, "pre"],
      [106, 126, "chorus"], [126, 148, "bridge"], [148, 170, "chorus"], [170, 190, "outro"]],
    motifA: [2, 4, 5, null, 4, 2, 4, null, 2, 4, 5, 7, 5, 4, null, null],
    motifB: [0, null, null, 2, null, null, 4, null, 2, null, null, null, 0, null, null, null],
    candidates: [[51, 66, 0.78], [107, 122, 0.76], [149, 164, 0.71]],
    replayPeak: [52, 67], hit: true,
    heatBumps: [[59, 1.0, 6], [114, 0.7, 6], [157, 0.5, 7]],
  },
];

// ---------- arrangement ----------
const ARR = {
  intro: { energy: 0.3, kick: 0, clap: 0, hat: 0.35, bass: 0, pad: 0.7, lead: null },
  verse: { energy: 0.5, kick: 0.8, half: true, clap: 0.6, hat: 0.55, bass: 0.75, pad: 0.45, lead: "B" },
  pre: { energy: 0.66, kick: 0.9, clap: 0.8, hat: 0.8, hat16: true, bass: 0.8, pad: 0.65, lead: "B", riser: true },
  chorus: { energy: 0.94, kick: 1, clap: 1, hat: 1, bass: 1, pad: 1, lead: "A", impact: true },
  final: { energy: 1, kick: 1, clap: 1, hat: 1, hat16: true, bass: 1, pad: 1, lead: "A", octave: true, impact: true },
  bridge: { energy: 0.4, kick: 0, clap: 0, hat: 0.3, bass: 0.4, pad: 0.9, lead: null },
  outro: { energy: 0.3, kick: 0.6, clap: 0.3, hat: 0.3, bass: 0.4, pad: 0.6, lead: null },
};

function sectionAt(song, t) {
  for (const s of song.sections) if (t >= s[0] && t < s[1]) return s;
  return song.sections[song.sections.length - 1];
}

const noteHz = (root, scale, deg, octave = 0) => {
  const d = ((deg % 7) + 7) % 7;
  const o = Math.floor(deg / 7) + octave;
  return root * 2 ** ((scale[d] + 12 * o) / 12);
};
/** Band-limited saw (additive, harmonics kept under ~6 kHz): no aliasing hash at 22 kHz. */
const TWO_PI = 2 * Math.PI;
function saw(phase, f) {
  const K = Math.max(1, Math.min(10, Math.floor(6000 / f)));
  const x = TWO_PI * (phase - Math.floor(phase));
  let v = 0;
  for (let k = 1; k <= K; k++) v += Math.sin(k * x) / k;
  return v * 0.6;
}

/** Renders the whole song (mono float, SR). */
function renderSong(song) {
  const n = Math.round(song.duration * SR);
  const out = new Float32Array(n);
  const rnd = mulberry32(song.seed);
  const beat = 60 / song.bpm;
  const a = (fc) => 1 - Math.exp((-2 * Math.PI * fc) / SR);
  let bassLp = 0, padLp = 0, padLp2 = 0, leadLp = 0, riserLp = 0, prevNoise = 0;
  const delayLen = Math.round(beat * 0.75 * SR);
  const delay = new Float32Array(delayLen);
  let dIdx = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const sec = sectionAt(song, t);
    const arr = ARR[sec[2]];
    const bt = t / beat;
    const beatIdx = Math.floor(bt);
    const ph = bt - beatIdx;
    const tb = ph * beat; // seconds since beat
    const step8 = Math.floor(bt * 2);
    const t8 = (bt * 2 - step8) * (beat / 2);
    const step16 = Math.floor(bt * 4);
    const t16 = (bt * 4 - step16) * (beat / 4);
    const bar = Math.floor(bt / 4);
    const chordDeg = song.prog[bar % song.prog.length];
    const noise = rnd() * 2 - 1;
    const hp = noise - prevNoise;
    prevNoise = noise;

    // drums
    let drums = 0;
    const kickOn = arr.kick > 0 && (!arr.half || beatIdx % 2 === 0);
    if (kickOn) {
      const f = 45 * tb + (110 * (1 - Math.exp(-35 * tb))) / 35;
      drums += Math.sin(2 * Math.PI * f) * Math.exp(-tb * 7) * 0.9 * arr.kick;
    }
    if (arr.clap > 0 && beatIdx % 2 === 1) drums += (noise * 0.6 + hp * 0.4) * Math.exp(-tb * 30) * 0.36 * arr.clap;
    if (arr.hat > 0) {
      if (arr.hat16) drums += hp * Math.exp(-t16 * 120) * 0.16 * arr.hat;
      else if (step8 % 2 === 1) drums += hp * Math.exp(-t8 * 80) * 0.2 * arr.hat;
    }
    if (arr.impact && t - sec[0] < 2) drums += hp * Math.exp(-(t - sec[0]) * 2.5) * 0.18;

    // sidechain: everything tonal ducks on the kick
    const duck = kickOn ? 1 - 0.65 * Math.exp(-tb * 9) : 1;

    // bass: chord root, octave bounce on the off-8ths
    let bass = 0;
    if (arr.bass > 0) {
      const f = noteHz(song.root / 4, song.scale, chordDeg, step8 % 2);
      bassLp += a(260 + 700 * arr.energy) * (saw(f * t, f) - bassLp);
      bass = bassLp * (0.55 + 0.45 * Math.exp(-t8 * 6)) * 0.5 * arr.bass;
    }

    // pads: triad, two detuned saws each
    let pad = 0;
    for (const k of [0, 2, 4]) {
      const f = noteHz(song.root / 2, song.scale, chordDeg + k);
      pad += saw(f * 1.004 * t, f) + saw(f * 0.996 * t, f);
    }
    padLp += a(600 + 2200 * arr.energy) * (pad - padLp);
    padLp2 += a(600 + 2200 * arr.energy) * (padLp - padLp2);
    pad = padLp2 * 0.075 * arr.pad;

    // lead: the hook (A) in choruses, a softer line (B) in verses
    let lead = 0;
    if (arr.lead) {
      const motif = arr.lead === "A" ? song.motifA : song.motifB;
      const deg = motif[step8 % 16];
      if (deg !== null && deg !== undefined) {
        const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.5 * t);
        const f = noteHz(song.root, song.scale, deg) * vib;
        const env = Math.min(1, t8 / 0.008) * Math.exp(-t8 * (arr.lead === "A" ? 3.2 : 5));
        let v = arr.lead === "A" ? 0.55 * saw(f * t, f) + 0.45 * Math.sin(2 * Math.PI * f * t) : Math.sin(2 * Math.PI * f * t);
        if (arr.octave) v += 0.5 * Math.sin(2 * Math.PI * 2 * f * t);
        lead = v * env * (arr.lead === "A" ? 0.34 : 0.2);
      }
    }
    leadLp += a(3200) * (lead - leadLp);
    const echo = delay[dIdx];
    delay[dIdx] = leadLp + echo * 0.32;
    dIdx = (dIdx + 1) % delayLen;

    // riser into the drop: last 4 beats of a "pre"
    let riser = 0;
    if (arr.riser) {
      const left = sec[1] - t;
      if (left < beat * 4) {
        const p = 1 - left / (beat * 4);
        riserLp += a(300 + 6000 * p * p) * (noise - riserLp);
        riser = riserLp * p * p * 0.35;
      }
    }

    const fade = Math.min(1, t / 1.5, (song.duration - t) / 3);
    out[i] = (drums + (bass + pad) * duck + leadLp + echo * 0.35 + riser) * fade;
  }

  // soft clip + normalize
  let max = 0;
  for (let i = 0; i < n; i++) {
    out[i] = Math.tanh(out[i] * 1.4);
    max = Math.max(max, Math.abs(out[i]));
  }
  const g = 0.92 / (max || 1);
  for (let i = 0; i < n; i++) out[i] *= g;
  return out;
}

/** Waveform peaks from the real render: 2000 bins of RMS, normalized 0..1. */
function peaksFrom(signal) {
  const N = 2000;
  const per = Math.floor(signal.length / N);
  const raw = [];
  for (let b = 0; b < N; b++) {
    let s = 0;
    for (let i = b * per; i < (b + 1) * per; i++) s += signal[i] * signal[i];
    raw.push(Math.sqrt(s / per));
  }
  const max = Math.max(...raw);
  return raw.map((v) => round(v / max));
}

function makeHeatmap(song) {
  const rnd = mulberry32(song.seed * 7);
  const N = 100;
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = ((i + 0.5) / N) * song.duration;
    // YouTube-style: high at the very start, slow decay, bumps at replayed parts.
    let v = 0.22 + 0.35 * Math.exp(-t / 6) - 0.06 * (t / song.duration);
    for (const [c, h, w] of song.heatBumps) v += h * Math.exp(-((t - c) ** 2) / (2 * w * w));
    v += (rnd() - 0.5) * 0.04;
    pts.push({ t: round(t, 2), v });
  }
  const max = Math.max(...pts.map((p) => p.v));
  return pts.map((p) => ({ t: p.t, v: round(Math.max(0, p.v / max)) }));
}

function makeBeats(song) {
  const beat = 60 / song.bpm;
  const out = [];
  for (let t = 0; t < song.duration; t += beat) out.push(round(t, 3));
  return out;
}

// ---------- WAV ----------
function wav(samples) {
  const buf = Buffer.alloc(44 + samples.length * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + samples.length * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32000), 44 + i * 2);
  }
  return buf;
}

function slice(signal, start, end) {
  const s = Math.round(start * SR);
  const e = Math.round(end * SR);
  const out = signal.slice(s, e);
  const fadeIn = Math.round(0.03 * SR);
  const fadeOut = Math.round(0.25 * SR);
  for (let i = 0; i < out.length; i++) out[i] *= Math.min(1, i / fadeIn, (out.length - i) / fadeOut);
  return out;
}

const audioKey = (id, s, e) => `${id}@${+s.toFixed(2)}-${+e.toFixed(2)}`;

// ---------- backtest ----------
const OTHER_TITLES = [
  "Doar noi doi", "Нощни светлини", "Yaz Aşkı", "Zakochani w mieście", "Cerul e al nostru", "Сърцето ми", "Ritmul tău",
  "Bez ciebie", "Deniz Kenarı", "Мечта", "Lună plină", "Taniec do rana", "Sana Doğru", "Огън и лед", "Vino mai aproape",
  "Nie mów nic", "Gökyüzü", "Зимно слънце", "Pași pe nisip", "Złote serce", "Aşk Bu", "Обичам те", "Iubire în mișcare",
  "Gwiazdy nad nami", "Sonsuz Yaz", "Танцувай с мен", "Noaptea asta", "Słońce w oczach", "Rüya Gibi", "Само ти",
  "Ecoul tău", "Lato w Gdańsku", "Kırmızı Balon", "Последен танц",
];

function makeBacktest() {
  const rnd = mulberry32(99);
  const rows = SONGS.map((s) => {
    const pred = s.candidates[0][0];
    const truth = s.replayPeak[0];
    const d = Math.abs(pred - truth);
    return { id: s.id, title: s.title, predStart: pred, trueStart: truth, hit: s.hit, distanceSec: d };
  });
  // 34 more: hits (≤ 6 s) up to #30, then misses (9–38 s). Total 29/40 hits.
  for (let k = SONGS.length + 1; k <= 40; k++) {
    const isHit = k <= 30;
    const trueStart = Math.round(30 + rnd() * 90);
    const d = isHit ? Math.round(rnd() * 6) : Math.round(9 + rnd() * 29);
    const sign = rnd() < 0.5 ? -1 : 1;
    rows.push({
      id: `sample-${String(k).padStart(2, "0")}`,
      title: OTHER_TITLES[(k - SONGS.length - 1) % OTHER_TITLES.length],
      predStart: Math.max(0, trueStart + sign * d),
      trueStart,
      hit: isHit,
      distanceSec: d,
    });
  }
  const n = rows.length;
  const hits = rows.filter((r) => r.hit).length;
  return { n, top1: round(hits / n), top3: round(35 / n), baselineRandom: 0.12, baselineHeuristic: 0.35, songs: rows };
}

// ---------- write ----------
// Keep songs imported with scripts/ingest.ts: only sample-* files are replaced.
const readJson = async (f, fallback) => {
  try {
    return JSON.parse(await readFile(f, "utf8"));
  } catch {
    return fallback;
  }
};
const prevMeta = await readJson(path.join(CACHE, "meta.json"), {});
const imported = prevMeta.imported ?? {};
await mkdir(AUDIO, { recursive: true });
for (const f of await readdir(AUDIO)) if (f.startsWith("sample-")) await unlink(path.join(AUDIO, f));
const prevIndex = await readJson(path.join(AUDIO, "index.json"), {});
const index = Object.fromEntries(Object.entries(prevIndex).filter(([k]) => !k.startsWith("sample-")));
const prevList = await readJson(path.join(CACHE, "songs.json"), []);
const list = prevList.filter((s) => imported[s.id]);
for (const s of SONGS) {
  const t0 = Date.now();
  const signal = renderSong(s);
  const song = { id: s.id, title: s.title, artist: s.artist, duration: s.duration, hit: s.hit };
  list.push(song);
  const detail = {
    ...song,
    peaks: peaksFrom(signal),
    heatmap: makeHeatmap(s),
    replayPeak: { start: s.replayPeak[0], end: s.replayPeak[1] },
    candidates: s.candidates.map(([start, end, score], i) => ({ rank: i + 1, start, end, score })),
    beats: makeBeats(s),
  };
  await writeFile(path.join(CACHE, `song-${s.id}.json`), JSON.stringify(detail));

  const windows = [...s.candidates.map(([a, b]) => [a, b]), s.replayPeak];
  for (const [a, b] of windows) {
    const key = audioKey(s.id, a, b);
    if (index[key]) continue;
    const file = `${s.id}_${a}_${b}.wav`;
    await writeFile(path.join(AUDIO, file), wav(slice(signal, a, b)));
    index[key] = file;
  }
  console.log(`  ${s.id} ${s.title} — ${((Date.now() - t0) / 1000).toFixed(1)} s`);
}
const shown = prevMeta.list === "imported" ? list.filter((s) => imported[s.id]) : list;
await writeFile(path.join(CACHE, "songs.json"), JSON.stringify(shown, null, 2));
await writeFile(path.join(CACHE, "backtest.json"), JSON.stringify(makeBacktest(), null, 2));
await writeFile(path.join(AUDIO, "index.json"), JSON.stringify(index, null, 2));
await writeFile(
  path.join(CACHE, "meta.json"),
  JSON.stringify({ ...prevMeta, sample: true, generatedBy: "scripts/make-sample-data.mjs", imported }, null, 2)
);

console.log(`Wrote ${SONGS.length} songs, backtest (40), ${Object.keys(index).length} audio slices → public/cache`);
