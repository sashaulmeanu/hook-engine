#!/usr/bin/env python3
"""
Jury mockup video: the rendered clips playing inside phone frames, 1920x1080, ~37 s.

  python3 scripts/make-mockup.py [songId]        (default: public/cache/demo.json song)
  → out/hook-engine-mockup-<songId>.mp4

Segments: title (3.5 s) → the app's 6 screens in a browser window (15 s, needs the server on
http://localhost:3000, captured with headless Chrome) → 3 templates in one language (15 s) →
one template in 4 languages (15 s) → outro (4 s).
Needs the song's 12 clips (npm run clips -- <songId>). Pillow draws frames and text; ffmpeg composes.
Set MOCKUP_URL to capture from another server; MOCKUP_SKIP_SCREENS=1 leaves the screens out.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
FONTS = os.path.join(ROOT, "assets/fonts")
W, H, FPS = 1920, 1080, 30
HOOK = (255, 61, 129)
REPLAY = (54, 214, 255)
MUTED = (165, 165, 180)
GRADIENT = "nb_colors=3:c0=0x5c1236:c1=0x0a0a0d:c2=0x10303b"
LANG_NAME = {"ro": "Română", "pl": "Polski", "tr": "Türkçe", "bg": "Български"}
TEMPLATE_NAME = {"lyrics": "Lyrics", "pov": "POV", "beat": "Beat-cut"}


def font(name: str, size: int) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(os.path.join(FONTS, name), size)


DISPLAY = lambda s: font("NotoSansDisplay-ExtraBold.ttf", s)  # noqa: E731
BOLD = lambda s: font("NotoSans-Bold.ttf", s)  # noqa: E731
MEDIUM = lambda s: font("NotoSans-Medium.ttf", s)  # noqa: E731


def fmt(t: float) -> str:
    return f"{int(t // 60)}:{int(t % 60):02d}"


def text_center(d: ImageDraw.ImageDraw, cx: int, y: int, s: str, f, fill) -> None:
    w = d.textlength(s, font=f)
    d.text((cx - w / 2, y), s, font=f, fill=fill)


def pill(d: ImageDraw.ImageDraw, x: int, y: int, s: str, f, fg, bg, pad=(18, 8)) -> int:
    w = int(d.textlength(s, font=f))
    asc, desc = f.getmetrics()
    d.rounded_rectangle((x, y, x + w + 2 * pad[0], y + asc + desc + 2 * pad[1]), radius=12, fill=bg)
    d.text((x + pad[0], y + pad[1]), s, font=f, fill=fg)
    return x + w + 2 * pad[0]


# ---------------------------------------------------------------- phone layout

def phones_layout(n: int, screen_h: int, gap: int, top: int):
    screen_w = round(screen_h * 9 / 16)
    bezel = max(14, screen_h // 48)
    ow, oh = screen_w + 2 * bezel, screen_h + 2 * bezel
    x0 = (W - (n * ow + (n - 1) * gap)) // 2
    return [
        {"x": x0 + k * (ow + gap), "y": top, "ow": ow, "oh": oh, "bezel": bezel, "sw": screen_w, "sh": screen_h,
         "sx": x0 + k * (ow + gap) + bezel, "sy": top + bezel}
        for k in range(n)
    ]


def draw_overlay(phones, labels, header, sub, out: str, active: int | None = None, badge: str = "SAMPLE DATA") -> None:
    """Everything above the videos: glow, bezels (screens cut out), header, labels, sample note."""
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    for k, p in enumerate(phones):
        col = HOOK if active is None or k == active else REPLAY
        gd.rounded_rectangle((p["x"] - 6, p["y"] - 6, p["x"] + p["ow"] + 6, p["y"] + p["oh"] + 6), radius=p["ow"] // 6, fill=col + (150,))
    glow = glow.filter(ImageFilter.GaussianBlur(34))

    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    img.alpha_composite(glow)
    d = ImageDraw.Draw(img)
    for p in phones:
        r_out = p["ow"] // 7
        d.rounded_rectangle((p["x"], p["y"], p["x"] + p["ow"], p["y"] + p["oh"]), radius=r_out, fill=(14, 14, 18, 255), outline=(70, 70, 82, 255), width=3)
    # cut the screens
    mask = Image.new("L", (W, H), 255)
    md = ImageDraw.Draw(mask)
    for p in phones:
        md.rounded_rectangle((p["sx"], p["sy"], p["sx"] + p["sw"], p["sy"] + p["sh"]), radius=p["ow"] // 7 - p["bezel"], fill=0)
    alpha = img.getchannel("A")
    img.putalpha(Image.composite(alpha, Image.new("L", (W, H), 0), mask))
    d = ImageDraw.Draw(img)
    for p in phones:  # dynamic island, drawn over the video
        iw, ih = p["sw"] // 3, max(18, p["sh"] // 34)
        cx = p["sx"] + p["sw"] // 2
        d.rounded_rectangle((cx - iw // 2, p["sy"] + 14, cx + iw // 2, p["sy"] + 14 + ih), radius=ih // 2, fill=(0, 0, 0, 255))

    d.text((64, 34), header, font=DISPLAY(46), fill=(255, 255, 255, 255))
    d.text((64, 96), sub, font=MEDIUM(26), fill=MUTED + (255,))
    bw = int(d.textlength(badge, font=BOLD(24))) + 44
    pill(d, W - 64 - bw, 44, badge, BOLD(24), (0, 0, 0, 255), (251, 191, 36, 255))
    for p, (big, small) in zip(phones, labels):
        cx = p["x"] + p["ow"] // 2
        y = p["y"] + p["oh"] + 16
        text_center(d, cx, y, big, BOLD(30), (255, 255, 255, 255))
        if small:
            text_center(d, cx, y + 40, small, MEDIUM(22), MUTED + (255,))
    img.save(out)


def draw_card(lines, out: str) -> None:
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    total = sum(h for _, _, h, _ in lines)
    y = (H - total) // 2
    for parts, f, h, _ in lines:
        widths = [d.textlength(t, font=f) for t, _ in parts]
        x = (W - sum(widths)) / 2
        for (t, col), w in zip(parts, widths):
            d.text((x, y), t, font=f, fill=col + (255,))
            x += w
        y += h
    img.save(out)


# ---------------------------------------------------------------- app screens

CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
SHOT_W, SHOT_H, BAR = 1440, 810, 46


def song_caption(song: dict) -> str:
    """Honest one-liner for the song screen: hit, miss (with how far, and whether a runner-up found it), or estimate."""
    if song.get("hit"):
        return "A hit: our pick lands on the fans’ replay peak"
    peak = song.get("replayPeak")
    if song.get("hit") is False and peak:
        ranked = sorted(song["candidates"], key=lambda c: c["rank"])
        off = round(abs(ranked[0]["start"] - peak["start"]))
        near = next((c for c in ranked[1:] if abs(c["start"] - peak["start"]) <= 5), None)
        tail = f" · our #{near['rank']} finds it" if near else ""
        return f"A miss: our #1 is {off} s from the fans’ replay peak{tail}"
    return "Our pick: the 15 seconds to post (local estimate)"


def screens_for(song_id: str, song: dict):
    s = song_id
    scored = song.get("hit") is not None
    return [
        ("/", "Every song: the predicted 15 seconds, from audio alone"),
        (f"/song/{s}", song_caption(song)),
        ("/backtest", "Backtest on past songs, misses included"),
        (f"/vote/present?song={s}", "The room votes, then we reveal the engine’s pick"),
        (f"/clips?song={s}", "12 clips, ready to post, from one hook"),
        (f"/report/{s}", "One page for the label, exported for TikTok Smart+"),
    ]


def capture(base: str, path: str, out: str, profile: str) -> None:
    """Final state of the screen: reduced motion skips entrance animations and count-ups."""
    subprocess.run(
        [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--mute-audio", "--force-prefers-reduced-motion",
         f"--user-data-dir={profile}", f"--window-size={W},{H}",
         # The vote page keeps a live (SSE) connection open, which never lets virtual time settle.
         "--timeout=7000" if path.startswith("/vote") else "--virtual-time-budget=8000",
         f"--screenshot={out}", base + path],
        check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60,
    )
    if not os.path.exists(out):
        raise RuntimeError(f"no screenshot for {path}")


def draw_window(shot: str, url: str, out: str) -> None:
    """Browser window (title bar, traffic lights, address pill) around a screenshot, with a pink glow."""
    m = 60
    ww, wh = SHOT_W, SHOT_H + BAR
    img = Image.new("RGBA", (ww + 2 * m, wh + 2 * m), (0, 0, 0, 0))
    glow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow).rounded_rectangle((m - 8, m - 8, m + ww + 8, m + wh + 8), radius=30, fill=HOOK + (110,))
    img.alpha_composite(glow.filter(ImageFilter.GaussianBlur(30)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((m, m, m + ww, m + wh), radius=18, fill=(22, 22, 28, 255), outline=(70, 70, 82, 255), width=2)
    for k, col in enumerate([(255, 95, 87), (254, 188, 46), (40, 200, 64)]):
        cx, cy = m + 26 + k * 24, m + BAR // 2
        d.ellipse((cx - 7, cy - 7, cx + 7, cy + 7), fill=col + (255,))
    f = MEDIUM(20)
    tw = d.textlength(url, font=f)
    px = m + ww // 2 - tw / 2 - 26
    d.rounded_rectangle((px, m + 9, px + tw + 52, m + BAR - 9), radius=14, fill=(40, 40, 50, 255))
    d.text((px + 26, m + 11), url, font=f, fill=MUTED + (255,))
    sh = Image.open(shot).convert("RGBA").resize((SHOT_W, SHOT_H), Image.LANCZOS)
    mask = Image.new("L", sh.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, -20, SHOT_W, SHOT_H), radius=16, fill=255)
    img.paste(sh, (m, m + BAR), mask)
    img.save(out)


def draw_caption(n: int, total: int, text: str, out: str) -> None:
    img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    f = DISPLAY(44)
    num = f"{n}/{total}  "
    x = (W - d.textlength(num + text, font=f)) / 2
    d.text((x, 30), num, font=f, fill=HOOK + (255,))
    d.text((x + d.textlength(num, font=f), 30), text, font=f, fill=(255, 255, 255, 255))
    img.save(out)


# ---------------------------------------------------------------- ffmpeg

def run(args):
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", str(FPS),
       "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2"]


def bg(d: float) -> list[str]:
    return ["-f", "lavfi", "-i", f"gradients=s={W}x{H}:r={FPS}:d={d}:{GRADIENT}:x0=0:y0=0:x1={W}:y1={H}:speed=0.01"]


def card_segment(png: str, d: float, out: str) -> None:
    run([*bg(d), "-loop", "1", "-t", str(d), "-i", png, "-f", "lavfi", "-t", str(d), "-i", "anullsrc=r=44100:cl=stereo",
         "-filter_complex", f"[0:v][1:v]overlay=0:0,format=yuv420p,fade=in:st=0:d=0.5,fade=out:st={d - 0.5}:d=0.5[v]",
         "-map", "[v]", "-map", "2:a", "-t", str(d), *ENC, out])


def phones_segment(clips, phones, overlay: str, out: str) -> None:
    d = 15
    inputs = [*bg(d)]
    for c in clips:
        inputs += ["-i", c]
    inputs += ["-loop", "1", "-t", str(d), "-i", overlay]
    chain = []
    last = "0:v"
    for k, p in enumerate(phones):
        chain.append(f"[{k + 1}:v]scale={p['sw']}:{p['sh']},setsar=1[s{k}]")
        chain.append(f"[{last}][s{k}]overlay={p['sx']}:{p['sy']}:shortest=1[b{k}]")
        last = f"b{k}"
    ov = len(clips) + 1
    chain.append(f"[{last}][{ov}:v]overlay=0:0,format=yuv420p,fade=in:st=0:d=0.5,fade=out:st={d - 0.6}:d=0.6[v]")
    chain.append(f"[1:a]aresample=44100,afade=in:st=0:d=0.3,afade=out:st={d - 0.8}:d=0.8[a]")
    run([*inputs, "-filter_complex", ";".join(chain), "-map", "[v]", "-map", "[a]", "-t", str(d), *ENC, out])


def screen_shot_segment(window: str, caption: str, d: float, out: str) -> None:
    """One screen: the window slowly zooms in (0.92 → 0.96) under its caption. Silent."""
    z = f"(0.92+0.04*t/{d})"
    run([*bg(d), "-loop", "1", "-t", str(d), "-i", window, "-loop", "1", "-t", str(d), "-i", caption,
         "-filter_complex",
         f"[1:v]scale=w='trunc(iw*{z}/2)*2':h=-2:eval=frame[w];"
         f"[0:v][w]overlay=x='(W-w)/2':y='(H-h)/2+42'[a];[a][2:v]overlay=0:0,format=yuv420p,"
         f"fade=in:st=0:d=0.25,fade=out:st={d - 0.25}:d=0.25[v]",
         "-map", "[v]", "-an", "-t", str(d), "-c:v", "libx264", "-preset", "medium", "-crf", "20", "-pix_fmt", "yuv420p", "-r", str(FPS), out])


def screens_segment(song_id: str, song: dict, tmp: str, out: str) -> None:
    base = os.environ.get("MOCKUP_URL", "http://localhost:3000").rstrip("/")
    screens = screens_for(song_id, song)
    d = 15 / len(screens)
    parts = []
    for k, (path, cap) in enumerate(screens):
        shot, win, capf, part = (os.path.join(tmp, f"{n}{k}.png") for n in ("shot", "win", "cap", "part"))
        part = part.replace(".png", ".mp4")
        if path.startswith("/vote"):  # warm-up: the first load can miss the QR (join URL + SSE still connecting)
            capture(base, path, shot, os.path.join(tmp, "chrome-profile"))
        capture(base, path, shot, os.path.join(tmp, "chrome-profile"))
        draw_window(shot, "localhost:3000" + path.split("?")[0], win)
        draw_caption(k + 1, len(screens), cap, capf)
        screen_shot_segment(win, capf, d, part)
        parts.append(part)
    lst = os.path.join(tmp, "screens.txt")
    with open(lst, "w") as f:
        f.writelines(f"file '{x}'\n" for x in parts)
    silent = os.path.join(tmp, "screens_silent.mp4")
    run(["-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", silent])
    # Soundtrack: the song's #2 window (the hook itself plays in the phone segments next).
    index = json.load(open(os.path.join(ROOT, "public/cache/audio/index.json")))
    ranked = sorted(song["candidates"], key=lambda c: c["rank"])
    c = ranked[1] if len(ranked) > 1 else ranked[0]
    key = f"{song_id}@{float(c['start']):g}-{float(c['end']):g}"
    audio = os.path.join(ROOT, "public/cache/audio", index[key]) if key in index else None
    if audio:
        run(["-i", silent, "-i", audio, "-filter_complex", "[1:a]aresample=44100,volume=0.8,afade=in:st=0:d=0.5,afade=out:st=14:d=1[a]",
             "-map", "0:v", "-map", "[a]", "-t", "15", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-ar", "44100", "-ac", "2", out])
    else:
        run(["-i", silent, "-f", "lavfi", "-t", "15", "-i", "anullsrc=r=44100:cl=stereo", "-map", "0:v", "-map", "1:a",
             "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", out])


def main() -> None:
    song_id = sys.argv[1] if len(sys.argv) > 1 else json.load(open(os.path.join(ROOT, "public/cache/demo.json")))["song"]
    clip_dir = os.path.join(ROOT, "public/clips", song_id)
    manifest = json.load(open(os.path.join(clip_dir, "manifest.json")))
    song = json.load(open(os.path.join(ROOT, f"public/cache/song-{song_id}.json")))
    clip = {(c["template"], c["lang"]): os.path.join(ROOT, "public", c["file"].lstrip("/")) for c in manifest["clips"]}
    caption = {(c["template"], c["lang"]): c["caption"] for c in manifest["clips"]}
    missing = [f for f in clip.values() if not os.path.exists(f)]
    if len(clip) != 12 or missing:
        sys.exit(f"Need all 12 clips for {song_id}: npm run clips -- {song_id}")

    w = manifest["window"]
    title, artist = manifest["title"], manifest["artist"]
    rng = f"{fmt(w['start'])}–{fmt(w['end'])}"
    os.makedirs(os.path.join(ROOT, "out"), exist_ok=True)
    out = os.path.join(ROOT, "out", f"hook-engine-mockup-{song_id}.mp4")

    with tempfile.TemporaryDirectory() as tmp:
        p = lambda n: os.path.join(tmp, n)  # noqa: E731
        white, grey = (255, 255, 255), MUTED

        draw_card([
            ([("Hook ", white), ("Engine", HOOK)], DISPLAY(150), 190, None),
            ([("From audio alone: the ", grey), ("15 seconds", HOOK), (" most likely to become the TikTok sound", grey)], MEDIUM(40), 70, None),
            ([(f"{title} — {artist}", white)], BOLD(36), 60, None),
        ], p("intro.png"))
        card_segment(p("intro.png"), 3.5, p("s1.mp4"))
        segments = ["s1"]
        if os.environ.get("MOCKUP_SKIP_SCREENS") != "1":
            screens_segment(song_id, song, tmp, p("s1b.mp4"))
            segments.append("s1b")
        segments += ["s2", "s3", "s4"]

        real_song = not manifest.get("sampleData", True)
        sample_caps = manifest.get("captionSource") == "sample"
        meta = json.load(open(os.path.join(ROOT, "public/cache/meta.json")))
        local_est = song_id in (meta.get("imported") or {})
        if real_song:
            sample_note = "Real song · " + ("hook is a local estimate" if local_est else "hook predicted by the model") + (" · sample captions" if sample_caps else "")
        else:
            sample_note = "Sample song and captions, generated for this demo"
        badge = ("SAMPLE CAPTIONS" if sample_caps else "LOCAL ESTIMATE" if local_est else "REAL DATA") if real_song else "SAMPLE DATA"
        # CC BY needs visible credit (same list as lib/credits.ts).
        cc = {"kevin macleod": ("incompetech.com", "CC BY 4.0"), "josh woodward": ("joshwoodward.com", "CC BY 4.0"),
              "kellee maize": ("Free Music Archive", "CC BY 3.0"),
              **{a: ("Global Records", "used with permission") for a in
                 ("minelli", "inna x sean paul", "carla's dreams", "irina rimes", "antonia feat. erik frank", "dharia")}}.get(artist.strip().lower())
        credit = f"Music: “{title}” {artist} ({cc[0]}) · {cc[1]}" if cc else None
        lang = "ro"
        ph3 = phones_layout(3, 760, 120, 150)
        draw_overlay(ph3, [(TEMPLATE_NAME[t], f"“{caption[(t, lang)]}”") for t in ("lyrics", "pov", "beat")],
                     f"{title} · hook {rng}", "3 templates cut from the predicted 15 seconds · Romanian", p("ov3.png"), badge=badge)
        phones_segment([clip[(t, lang)] for t in ("lyrics", "pov", "beat")], ph3, p("ov3.png"), p("s2.mp4"))

        tmpl = "pov"
        ph4 = phones_layout(4, 690, 56, 150)
        draw_overlay(ph4, [(f"{lg.upper()} · {LANG_NAME[lg]}", f"“{caption[(tmpl, lg)]}”") for lg in ("ro", "pl", "tr", "bg")],
                     "Same hook · 4 markets", f"Captions written per language · {TEMPLATE_NAME[tmpl]} template", p("ov4.png"), badge=badge)
        phones_segment([clip[(tmpl, lg)] for lg in ("ro", "pl", "tr", "bg")], ph4, p("ov4.png"), p("s3.mp4"))

        draw_card([
            ([("12 clips", HOOK), (" · 3 templates × 4 languages", white)], DISPLAY(84), 120, None),
            ([("Exported for TikTok Smart+ as one zip per market", grey)], MEDIUM(40), 90, None),
            ([(sample_note, (251, 191, 36))], BOLD(30), 50, None),
            *([([(credit, grey)], MEDIUM(26), 44, None)] if credit else []),
        ], p("outro.png"))
        card_segment(p("outro.png"), 4, p("s4.mp4"))

        with open(p("list.txt"), "w") as f:
            for n in segments:
                f.write(f"file '{p(n + '.mp4')}'\n")
        run(["-f", "concat", "-safe", "0", "-i", p("list.txt"), "-c", "copy", "-movflags", "+faststart", out])
    print(out)


if __name__ == "__main__":
    main()
