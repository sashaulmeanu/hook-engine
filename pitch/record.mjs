// Records the pitch deck to a smooth 1080p/30 fps MP4 with its music.
//   node pitch/record.mjs [out.mp4] [--seconds=N]   (--seconds: only the first N s, for a quick test)
// Needs: Google Chrome, ffmpeg, the deck server on :4000, the API on :8000 (music) and :3000 (clips slide).
//
// How: Chrome runs the deck in ?render mode on VIRTUAL time, advanced 1/30 s per frame, and every frame is a
// screenshot, so every animation is captured smooth whatever the machine's speed. The soundtrack is mixed
// from the same audio windows the deck plays (pitch/build_audio.py); the deck's background reacts to features
// computed from that exact mix. The 4 phone clips are overlaid by ffmpeg at the phones' positions.
import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const OUT = path.resolve(args.find((a) => !a.startsWith("--")) ?? path.join(HERE, "hook-engine-pitch.mp4"));
const LIMIT = +(args.find((a) => a.startsWith("--seconds="))?.split("=")[1] ?? 0);
const TMP = path.join(process.env.TMPDIR ?? "/tmp", "pitch-rec");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PY = path.resolve(HERE, "../backend/.venv/bin/python");
const PORT = 9333, W = 1920, H = 1080, FPS = 30;
const CLIPS = "http://localhost:3000/api/clips/file";

rmSync(TMP, { recursive: true, force: true });
mkdirSync(path.join(TMP, "f"), { recursive: true });
mkdirSync(path.join(HERE, ".render"), { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, [
  "--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(TMP, "profile")}`,
  `--window-size=${W},${H}`, "--force-device-scale-factor=1", "--hide-scrollbars", "--mute-audio", "about:blank",
], { stdio: "ignore" });
process.on("exit", () => chrome.kill());

let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) {
  await sleep(200);
  try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl; } catch {}
}
if (!wsUrl) throw new Error("Chrome did not start");
const ws = new WebSocket(wsUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map(); const waiters = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  for (let i = waiters.length - 1; i >= 0; i--) if (waiters[i].method === msg.method) { waiters[i].resolve(msg); waiters.splice(i, 1); }
};
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const once = (method) => new Promise((resolve) => waiters.push({ method, resolve }));
const evaluate = async (expr) => {
  const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
};

await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
await send("Page.navigate", { url: "http://localhost:4000/?render" });
await sleep(2500);
const plan = await evaluate("window.__plan");
const total = LIMIT ? Math.min(LIMIT, plan.total) : plan.total;

// ---- soundtrack + features ----
const segs = [];
plan.slides.forEach((s) => {
  const last = segs[segs.length - 1];
  if (last && last.song === s.song) last.end = s.end; else segs.push({ song: s.song, start: s.start, end: s.end });
});
const songs = await evaluate("PITCH.songs");
segs.forEach((g, k) => {
  const c = songs[g.song].candidates[0];
  g.file = path.join(TMP, `a${k}.mp3`);
  execFileSync("curl", ["-sf", "-o", g.file, `http://localhost:8000/audio/${g.song}/window?start=${c.start}&end=${c.end}`]);
});
writeFileSync(path.join(TMP, "plan.json"), JSON.stringify({ fps: FPS, total: plan.total, segments: segs }));
execFileSync(PY, [path.join(HERE, "build_audio.py"), path.join(TMP, "plan.json"), TMP], { stdio: "inherit" });
copyFileSync(path.join(TMP, "features.json"), path.join(HERE, ".render/features.json"));
await evaluate(`fetch('.render/features.json?'+Date.now()).then(r=>r.json()).then(j=>{window.__features=j;return 1})`);

// ---- frames on virtual time ----
await send("Emulation.setVirtualTimePolicy", { policy: "pause" });
await evaluate("window.__go().then(()=>1)");
const clipSlide = plan.slides.find((s) => s.clips);
let phones = null;
const n = Math.round(total * FPS);
const t0 = Date.now();
for (let i = 0; i < n; i++) {
  const done = once("Emulation.virtualTimeBudgetExpired");
  await send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: 1000 / FPS });
  await done;
  const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 92, captureBeyondViewport: false });
  writeFileSync(path.join(TMP, "f", `${String(i).padStart(6, "0")}.jpg`), Buffer.from(shot.result.data, "base64"));
  if (clipSlide && !phones && i / FPS >= clipSlide.start + 2.6) phones = await evaluate("window.__phones()");
  if (i % 150 === 0) console.log(`[rec] frame ${i}/${n} · ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
ws.close(); chrome.kill();

// ---- clips overlaid on the phones (rounded corners, fade in/out with the slide) ----
const inputs = ["-framerate", String(FPS), "-i", path.join(TMP, "f", "%06d.jpg"), "-i", path.join(TMP, "audio.wav")];
let chain = "[0:v]null[v0]", last = "v0";
if (clipSlide && phones && clipSlide.start < total) {
  const a = clipSlide.start + 1.5, b = clipSlide.end + 0.1;
  phones.forEach((p, k) => {
    const f = path.join(TMP, `clip${k}.mp4`);
    execFileSync("curl", ["-sf", "-o", f, `${CLIPS}/${clipSlide.clips}/${p.v}.mp4`]);
    if (!existsSync(f)) return;
    const w = Math.round(p.w), h = Math.round(p.h), r = Math.round(W * 0.016);
    const idx = 2 + k;
    inputs.push("-itsoffset", a.toFixed(3), "-i", f);
    // rounded-corner alpha mask
    const mask = `if(lt(X,${r})*lt(Y,${r}),if(lte(hypot(${r}-X,${r}-Y),${r}),255,0),if(gt(X,W-${r})*lt(Y,${r}),if(lte(hypot(X-(W-${r}),${r}-Y),${r}),255,0),if(lt(X,${r})*gt(Y,H-${r}),if(lte(hypot(${r}-X,Y-(H-${r})),${r}),255,0),if(gt(X,W-${r})*gt(Y,H-${r}),if(lte(hypot(X-(W-${r}),Y-(H-${r})),${r}),255,0),255))))`;
    chain += `;[${idx}:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='${mask}',fade=t=in:st=${a.toFixed(2)}:d=0.4:alpha=1,fade=t=out:st=${(b - 0.6).toFixed(2)}:d=0.6:alpha=1[c${k}]`;
    chain += `;[${last}][c${k}]overlay=${Math.round(p.x)}:${Math.round(p.y)}:enable='between(t,${a.toFixed(2)},${b.toFixed(2)})':eof_action=pass[v${k + 1}]`;
    last = `v${k + 1}`;
  });
}
chain += `;[${last}]format=yuv420p[vout]`;
execFileSync("ffmpeg", ["-y", "-v", "error", ...inputs, "-filter_complex", chain, "-map", "[vout]", "-map", "1:a",
  "-c:v", "libx264", "-preset", "slow", "-crf", "17", "-tune", "film", "-profile:v", "high", "-pix_fmt", "yuv420p", "-r", String(FPS),
  "-movflags", "+faststart", "-c:a", "aac", "-b:a", "256k", "-t", String(total), OUT], { stdio: "inherit" });
console.log(`[rec] wrote ${OUT} (${total}s, ${n} frames)`);
