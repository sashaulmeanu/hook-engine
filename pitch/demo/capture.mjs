// Captures real screens of the running app (http://localhost:3000) for the demo video.
//   node pitch/demo/capture.mjs <out_dir>
// Full-page PNGs for scrolled shots, viewport PNGs otherwise; "Try a song" is a real upload of an organiser file.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(process.argv[2] ?? path.join(HERE, "shots"));
const UPLOAD = path.resolve(HERE, "../../backend/data/audio/gr-irina-rimes-beau.mp3");
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9334, APP = "http://localhost:3000";
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = spawn(CHROME, ["--headless=new", `--remote-debugging-port=${PORT}`, `--user-data-dir=${path.join(OUT, ".profile")}`,
  "--window-size=1920,1080", "--hide-scrollbars", "--mute-audio", "about:blank"], { stdio: "ignore" });
process.on("exit", () => chrome.kill());
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { await sleep(200); try { wsUrl = (await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()).find((t) => t.type === "page")?.webSocketDebuggerUrl; } catch {} }
const ws = new WebSocket(wsUrl); await new Promise((r) => (ws.onopen = r));
let id = 0; const pending = new Map();
ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (e) => (await send("Runtime.evaluate", { expression: e, awaitPromise: true, returnByValue: true })).result?.result?.value;

async function size(w, h, mobile = false) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
}
async function go(url, wait = 3500) { await send("Page.navigate", { url: APP + url }); await sleep(wait); await ev("document.fonts.ready.then(()=>1)"); }
async function shot(name, full = false) {
  let clip;
  if (full) {
    const h = await ev("Math.min(9000, Math.ceil(document.documentElement.scrollHeight * (parseFloat(document.documentElement.style.zoom)||1)))");
    const w = await ev("window.innerWidth");
    clip = { x: 0, y: 0, width: w, height: h, scale: 1 };
  }
  const r = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: !!full, ...(clip ? { clip } : {}) });
  writeFileSync(path.join(OUT, name + ".png"), Buffer.from(r.result.data, "base64"));
  console.log("[shot]", name, full ? "(full page)" : "");
}

await send("Page.enable"); await send("DOM.enable"); await send("Runtime.enable");
await size(1920, 1080);

await go("/"); await shot("catalogue", true);
await go("/song/gr-antonia-feat-erik-frank-matame", 4500); await shot("song", true);
await go("/backtest"); await shot("results", true);

// Try a song: a real upload
await go("/try"); await shot("try-0");
const doc = await send("DOM.getDocument", { depth: -1, pierce: true });
const q = await send("DOM.querySelector", { nodeId: doc.result.root.nodeId, selector: 'input[type="file"]' });
await send("DOM.setFileInputFiles", { nodeId: q.result.nodeId, files: [UPLOAD] });
await sleep(700); await shot("try-1");
for (let i = 0; i < 60; i++) { await sleep(1000); if (await ev("!/Analys|Analiz|Uploading|Se încarcă/i.test(document.body.innerText.slice(0,4000))")) break; }
await sleep(2500); await shot("try-2"); await shot("try-2-full", true);

await go("/vote/present?song=gr-antonia-feat-erik-frank-matame", 4000); await shot("vote-present");
await go("/clips?song=gr-carlas-dreams-feat-inna-p-o-h-u-i", 4500); await shot("clips");
await size(390, 844, true); await go("/vote", 3500); await shot("vote-phone");
ws.close(); chrome.kill();
