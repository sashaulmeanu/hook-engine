"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/press/Button";
import { TEMPLATE_LABEL, type ClipManifest } from "@/lib/clips";
import { apiUrl } from "@/lib/api";
import { fmtRange } from "@/lib/format";

export type Proposal = { rank: number; start: number; end: number };

type Kind = "upload" | "catalogue";
type Status = {
  state: "none" | "running" | "done" | "error";
  done?: number;
  total?: number;
  secs?: number;
  footage?: Kind | null;
  available?: Kind | null;
  ai?: boolean;
  material?: { bytes: number; ext: string } | null;
  log?: string[];
  error?: string;
};

const FROM: Record<Kind, string> = { upload: "din videoclipul încărcat", catalogue: "pe videoclipul oficial" };

/**
 * New generation of all 12 UGC clips (lyrics, POV, beat-cut × RO/PL/TR/BG) via POST /api/clips: every click gets new
 * captions and a new edit format (AI with a key, random without one). Polls progress, then reloads the manifest.
 */
export function MakeClips({
  songId,
  onDone,
  hasClips,
  proposals = [],
  defaultRank = 1,
}: {
  songId: string;
  onDone: () => void;
  hasClips: boolean;
  /** The engine's 3 proposals: the clips are cut from the chosen one's 15 s. */
  proposals?: Proposal[];
  /** Preselected proposal: the one that hit the fans' peak, else #1. */
  defaultRank?: number;
}) {
  const [st, setSt] = useState<Status>({ state: "none" });
  const [rank, setRank] = useState(defaultRank);
  const props3 = [...proposals].sort((a, b) => a.rank - b.rank).slice(0, 3);
  const [fresh, setFresh] = useState(false); // material just uploaded: highlight the generate button

  // Learn whether footage / an AI key exist, and pick up a render already running (e.g. after a reload).
  const refresh = () =>
    fetch(`/api/clips?id=${encodeURIComponent(songId)}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<Status>)
      .then(setSt)
      .catch(() => {});
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [songId]);

  useEffect(() => {
    if (st.state !== "running") return;
    const t = window.setInterval(async () => {
      try {
        const s = (await (await fetch(`/api/clips?id=${encodeURIComponent(songId)}`, { cache: "no-store" })).json()) as Status;
        setSt(s);
        if (s.state === "done") onDone();
      } catch {
        /* keep polling */
      }
    }, 1500);
    return () => window.clearInterval(t);
  }, [st.state, songId, onDone]);

  const start = async () => {
    setFresh(false);
    setSt((s) => ({ ...s, state: "running", done: 0, total: 12, secs: 0 }));
    try {
      const r = await fetch("/api/clips", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: songId, rank }) });
      const s = (await r.json()) as Status;
      if (!r.ok) throw new Error(s.error ?? r.statusText);
      setSt(s);
    } catch (e) {
      setSt((s) => ({ ...s, state: "error", error: e instanceof Error ? e.message : String(e) }));
    }
  };

  const bg = st.footage ?? st.available ?? null;
  if (st.state === "running")
    return (
      <div className="mk-empty mk-running" role="status" aria-live="polite">
        Generez clipuri noi din propunerea #{rank} (12 clipuri: lyrics, POV, beat-cut × RO/PL/TR/BG{bg ? `, ${FROM[bg]}` : ", fundal gradient"}) · {st.done ?? 0}/{st.total ?? 12} gata · {st.secs ?? 0} s{" "}
        <span>· durează câteva minute</span>
      </div>
    );
  return (
    <div className={hasClips ? "mk-redo" : "mk-empty"}>
      {!hasClips && <p>Nu există încă clipuri pentru piesa asta.</p>}
      {props3.length > 1 && (
        <div className="mk-rank" role="radiogroup" aria-label="Din ce propunere fac clipurile">
          <span>Clipuri din:</span>
          {props3.map((p) => (
            <button key={p.rank} type="button" role="radio" aria-checked={rank === p.rank} onClick={() => setRank(p.rank)}>
              #{p.rank} <small>{fmtRange(p.start, p.end)}</small>
              {p.rank === defaultRank && defaultRank > 1 && <em> · a nimerit</em>}
            </button>
          ))}
        </div>
      )}
      <div className="mk-actions">
        <Button variant={hasClips && !fresh ? "default" : "primary"} className={fresh ? "mk-fresh" : undefined} onClick={() => void start()}>
          {fresh ? "Generează clipuri noi din material" : st.ai === false ? "Generează clipuri noi (format aleator)" : "Generează clipuri noi cu AI"}
        </Button>
        <MaterialUpload
          songId={songId}
          material={st.material ?? null}
          onUploaded={() => {
            setFresh(true);
            void refresh();
          }}
        />
      </div>
      <LyricsBox songId={songId} />
      {fresh && st.ai === false && <p className="mk-note">Format aleator (fără cheie AI), imagini din materialul tău.</p>}
      {st.ai === false && !fresh && <p className="mk-note">Fără cheie AI (ANTHROPIC_API_KEY în .env.local): formatul e ales aleator, textele sunt cele salvate.</p>}
      {st.available ? (
        <p className="mk-note">Imagini {st.available === "upload" ? "din materialul încărcat" : FROM[st.available]}.</p>
      ) : (
        <p className="mk-note">Fără videoclip: fundal gradient. Încarcă MP4-ul piesei pe Try a song pentru imagini reale.</p>
      )}
      {hasClips && <p className="mk-note">Clipurile noi le înlocuiesc pe cele de acum (toate limbile).</p>}
      {st.state === "error" && (
        <p className="warn-line" role="alert">
          Nu am putut genera clipurile: {st.error ?? st.log?.slice(-2).join(" · ") ?? "eroare necunoscută"}
        </p>
      )}
    </div>
  );
}

const ACCENT: Record<string, string> = { yellow: "#ffd400", pink: "#ff4fa3", cyan: "#21d4fd", lime: "#a6ff3a" };

const CHIP = (f: Record<string, unknown>): string[] => {
  const c: string[] = [];
  const tiktok = f.textStyle === "tiktok"; // the reference look: plain white text, no reveal, no accent
  if (tiktok) c.push("aspect referință");
  if (f.cutEveryBeats === "0") c.push("un singur cadru");
  else if (f.cutEveryBeats) c.push(`cut ${f.cutEveryBeats} beat${f.cutEveryBeats === "1" ? "" : "s"}`);
  if (typeof f.grade === "string") c.push(f.grade);
  if (f.frame === "letterbox") c.push("letterbox");
  if (!tiktok && typeof f.textReveal === "string") c.push(f.textReveal);
  if (f.flashOnBeat) c.push("flashes");
  if (f.punchIn) c.push("punch-in");
  if (f.pushIn) c.push("push-in");
  if (f.mirrorAlternate) c.push("mirror");
  if (f.progressBar) c.push("progress bar");
  if (!tiktok && typeof f.textStyle === "string" && !f.textStyle.includes("box")) c.push(f.textStyle); // old box styles are gone
  if (typeof f.textPosition === "string") c.push(f.textPosition);
  return c;
};

/** How each clip was edited (manifest.edit), labelled honestly: AI only when Claude chose it. */
export function EditNotes({ manifest }: { manifest: ClipManifest }) {
  const e = manifest.edit;
  if (!e) return null;
  return (
    <div className="edit-notes">
      <p className={`edit-badge ${e.source}`}>
        {e.source === "claude"
          ? `Editat de AI (${e.model ?? "Claude"})`
          : e.source === "manual"
            ? "Format manual (test)"
            : "Format aleator: fără cheie AI (ANTHROPIC_API_KEY în .env.local)"}
      </p>
      <ul>
        {(["lyrics", "pov", "beat"] as const).map((t) => {
          const f = e.formats[t];
          if (!f) return null;
          return (
            <li key={t}>
              <b>{TEMPLATE_LABEL[t]}</b>
              <span className="edit-concept">
                {e.openers?.[t]?.ro && <span className="edit-opener">„{e.openers[t].ro}”</span>}
                {e.source !== "random" && f.concept}
              </span>
              <span className="edit-chips">
                {f.textStyle !== "tiktok" && typeof f.accent === "string" && ACCENT[f.accent] && (
                  <span className="edit-accent" style={{ background: ACCENT[f.accent] }} title={`accent ${f.accent}`} aria-label={`accent ${f.accent}`} />
                )}
                {CHIP(f as Record<string, unknown>).join(" · ")}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

const MB = (b: number) => `${(b / 1024 / 1024).toFixed(1)} MB`;
const VIDEO_ACCEPT = "video/*,.mp4,.mov,.m4v,.webm,.mkv";
const MAX_BYTES = 300 * 1024 * 1024;

/**
 * Upload the user's own video material (concert, backstage, music video…) for this song: POST <backend>/songs/{id}/footage.
 * XHR so the upload shows progress. Replaces earlier material; the next generation cuts its shots from it.
 */
function MaterialUpload({ songId, material, onUploaded }: { songId: string; material: { bytes: number; ext: string } | null; onUploaded: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [up, setUp] = useState<{ k: "idle" } | { k: "busy"; name: string; pct: number } | { k: "done"; name: string; bytes: number } | { k: "error"; msg: string }>({ k: "idle" });
  const [over, setOver] = useState(false);

  const send = (file: File | undefined) => {
    if (!file || up.k === "busy") return;
    if (!(file.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name))) return setUp({ k: "error", msg: "Doar video: MP4, MOV, M4V, WEBM, MKV" });
    if (file.size > MAX_BYTES) return setUp({ k: "error", msg: "Materialul are peste 300 MB" });
    const api = apiUrl();
    if (!api) return setUp({ k: "error", msg: "Backend-ul nu e pornit (NEXT_PUBLIC_API_URL)" });
    const form = new FormData();
    form.append("video", file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${api}/songs/${encodeURIComponent(songId)}/footage`);
    xhr.upload.onprogress = (e) => e.lengthComputable && setUp({ k: "busy", name: file.name, pct: Math.round((e.loaded / e.total) * 100) });
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        setUp({ k: "done", name: file.name, bytes: file.size });
        onUploaded();
      } else {
        let msg = xhr.statusText || `HTTP ${xhr.status}`;
        try {
          msg = String((JSON.parse(xhr.responseText) as { detail?: unknown }).detail ?? msg);
        } catch {
          /* keep status text */
        }
        setUp({ k: "error", msg });
      }
    };
    xhr.onerror = () => setUp({ k: "error", msg: "Conexiunea cu backend-ul a căzut" });
    setUp({ k: "busy", name: file.name, pct: 0 });
    xhr.send(form);
  };

  return (
    <div
      className={`mk-material${over ? " over" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        send(e.dataTransfer.files[0]);
      }}
    >
      <input ref={input} type="file" accept={VIDEO_ACCEPT} className="sr" onChange={(e) => send(e.target.files?.[0])} />
      {up.k === "busy" ? (
        <div role="status" aria-live="polite">
          <p className="mk-note">
            Urc {up.name} · {up.pct}%
          </p>
          <progress max={100} value={up.pct} />
        </div>
      ) : (
        <>
          <p className="mk-note">
            {up.k === "done"
              ? `Material primit: ${up.name} · ${MB(up.bytes)}`
              : material
                ? `Material încărcat (${material.ext.toUpperCase()} · ${MB(material.bytes)})`
                : "Urcă material video pentru clipuri (concert, backstage, videoclip…)"}
          </p>
          <Button onClick={() => input.current?.click()}>{up.k === "done" || material ? "Înlocuiește" : "Alege video"}</Button>
          {up.k === "error" && (
            <p className="warn-line" role="alert">
              {up.msg}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** The label's official lyrics, pasted by the user (never fetched): the Lyrics clip becomes a karaoke video synced to the hook. */
function LyricsBox({ songId }: { songId: string }) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/lyrics?id=${encodeURIComponent(songId)}`, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ text?: string }>)
      .then((j) => {
        setText(j.text ?? "");
        setSaved(j.text ?? "");
      })
      .catch(() => {});
  }, [songId]);

  const save = async () => {
    setMsg(null);
    try {
      const r = await fetch("/api/lyrics", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: songId, text }) });
      const j = (await r.json()) as { text?: string; lines?: number; error?: string };
      if (!r.ok) throw new Error(j.error ?? r.statusText);
      setText(j.text ?? "");
      setSaved(j.text ?? "");
      setMsg(j.lines ? `Salvat · ${j.lines} versuri. Apasă Generează.` : "Versurile au fost șterse.");
    } catch (e) {
      setMsg(`Nu am putut salva: ${e instanceof Error ? e.message : e}`);
    }
  };

  return (
    <details className="mk-lyrics" open={!!saved}>
      <summary>Versuri (opțional)</summary>
      <p className="mk-note">Lipește versurile oficiale; clipul Lyrics arată versul cântat, rând cu rând.</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={6} maxLength={20000} placeholder="Un vers pe rând" />
      <div className="mk-lyrics-row">
        <Button onClick={() => void save()} disabled={text === saved}>
          Salvează versurile
        </Button>
        {msg && <span className="mk-note">{msg}</span>}
      </div>
    </details>
  );
}

/** "Propunerea #2 · 1:27–1:42": which proposal a set of clips was cut from. */
export function ClipSource({ manifest }: { manifest: ClipManifest }) {
  return (
    <p className="mk-source">
      Propunerea #{manifest.rank ?? 1} · {fmtRange(manifest.window.start, manifest.window.end)}
    </p>
  );
}
