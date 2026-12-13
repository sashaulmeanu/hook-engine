"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { analyzeUpload, canAnalyze } from "@/lib/api";
import { Button } from "@/components/press/Button";
import { PencilCircle } from "@/components/press/PencilCircle";

type Phase =
  | { k: "idle" }
  | { k: "busy"; name: string; t0: number; video: boolean }
  | { k: "recognised"; artist: string; title: string }
  | { k: "error"; message: string };

const STEPS = ["Listening to the whole track", "Finding the beat and the bars", "Comparing every part with the rest of the song", "Scoring each 15 s window"];
const ACCEPT = "audio/*,video/*,.mp3,.wav,.flac,.ogg,.m4a,.aac,.mp4,.mov,.m4v,.webm,.mkv";
const VIDEO_RE = /\.(mp4|mov|m4v|webm|mkv)$/i;
const isVideo = (f: File) => f.type.startsWith("video/") || VIDEO_RE.test(f.name);
const MAX_MB = { audio: 40, video: 300 };

/** "Bring us a song": a juror's track, analysed live on stage, then straight to its report. */
export default function TryPage() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [over, setOver] = useState(false);
  const [now, setNow] = useState(0);
  const [ready, setReady] = useState<boolean | null>(null);

  useEffect(() => setReady(canAnalyze()), []);
  useEffect(() => {
    document.title = "Try a song — Hook Engine";
  }, []);
  useEffect(() => {
    if (phase.k !== "busy") return;
    const t = window.setInterval(() => setNow(Date.now()), 200);
    return () => window.clearInterval(t);
  }, [phase.k]);

  const run = async (file: File | undefined) => {
    if (!file || phase.k === "busy") return;
    const video = isVideo(file);
    const max = video ? MAX_MB.video : MAX_MB.audio;
    if (file.size > max * 1024 * 1024) {
      setPhase({ k: "error", message: `${video ? "Videoclipul" : "Fișierul audio"} are peste ${max} MB` });
      return;
    }
    const t0 = Date.now();
    setNow(t0);
    setPhase({ k: "busy", name: file.name, t0, video });
    try {
      const song = await analyzeUpload(file);
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      const rec = song.recognised;
      if (rec) {
        // A catalogue song: say so for a moment, then open its full report (fan data, hit, clips).
        setPhase({ k: "recognised", artist: rec.artist, title: rec.title });
        await new Promise((r) => setTimeout(r, 1100));
        router.push(`/song/${encodeURIComponent(song.id)}?recognised=${rec.score.toFixed(2)}${video ? "&video=1" : ""}`);
        return;
      }
      router.push(`/song/${encodeURIComponent(song.id)}?analysed=${secs}${video ? "&video=1" : ""}`);
    } catch (e) {
      setPhase({ k: "error", message: e instanceof Error ? e.message : String(e) });
    }
  };

  const elapsed = phase.k === "busy" ? (now - phase.t0) / 1000 : 0;
  const step = Math.min(STEPS.length - 1, Math.floor(elapsed / 2.2));

  return (
    <main className="wrap try">
      <p className="eyebrow">Live · nothing pre-computed</p>
      <h1>
        Bring us <PencilCircle delay="400ms">a song</PencilCircle>
      </h1>
      <p className="lede">Drop any track. The engine listens to the audio alone and circles the 15 seconds most likely to become its TikTok sound.</p>

      {ready === false ? (
        <p className="warn-line">
          Live analysis needs the backend on this laptop (<code>make serve</code>, and <code>NEXT_PUBLIC_API_URL</code> set). The catalogue still works offline.
        </p>
      ) : phase.k === "recognised" ? (
        <div className="drop busy" role="status" aria-live="polite">
          <p className="drop-big">
            Recunoscut: {phase.artist} – {phase.title}
          </p>
          <p className="drop-small">Din catalogul Global Records · deschid raportul…</p>
        </div>
      ) : phase.k === "busy" ? (
        <div className="drop busy" role="status" aria-live="polite">
          <p className="drop-file">{phase.name}</p>
          {phase.video && <p className="drop-small">Extrag sunetul din videoclip…</p>}
          <p className="drop-time">{elapsed.toFixed(1)} s</p>
          <ol className="drop-steps">
            {STEPS.map((s, i) => (
              <li key={s} data-state={i < step ? "done" : i === step ? "now" : "todo"}>
                {s}
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <label
          className={`drop${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            void run(e.dataTransfer.files[0]);
          }}
        >
          <input ref={input} type="file" accept={ACCEPT} className="sr" onChange={(e) => void run(e.target.files?.[0])} />
          <span className="drop-big">Drop an MP3 or MP4 here</span>
          <span className="drop-small">MP3 sau MP4 (videoclipul oficial → clipurile se fac din el) · audio până la 40 MB, video până la 300 MB</span>
          <Button variant="primary" onClick={() => input.current?.click()}>
            Choose a file
          </Button>
        </label>
      )}
      {phase.k === "error" && (
        <p className="warn-line" role="alert">
          Couldn’t analyse that file: {phase.message}
        </p>
      )}
      <p className="proof-note">Uploads stay on this laptop. There is no fan data for a new track, so its picks are shown ungraded.</p>
    </main>
  );
}
