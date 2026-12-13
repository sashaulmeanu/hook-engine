"""Edits the ~2 min product demo from the pitch video, real app captures and real clips.

    python3 pitch/demo/edit.py <shots_dir> <out.mp4>

Inputs: pitch/hook-engine-pitch.mp4 (pitch/record.mjs), <shots_dir> from pitch/demo/capture.mjs, clips from the
frontend's public/clips, music = the model's #1 window of each song, served by the API (organisers' audio only).
Needs ffmpeg and Pillow. Every screen shown is a real capture of the running app; nothing is mocked.
"""
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SHOTS = Path(sys.argv[1])
OUT = Path(sys.argv[2])
WORK = SHOTS / "edit"
WORK.mkdir(exist_ok=True)
PITCH = ROOT / "pitch" / "hook-engine-pitch.mp4"
CLIPS = Path(os.environ.get("CLIPS_DIR", ROOT / "frontend" / "public" / "clips"))
API = "http://localhost:8000"
W, H, FPS, XF = 1920, 1080, 30, 0.3
SERIF = "/System/Library/Fonts/Supplemental/Iowan Old Style.ttc"
MONO = "/System/Library/Fonts/Menlo.ttc"
SANS = "/System/Library/Fonts/Avenir Next.ttc"
RED, PAPER, INK = (228, 70, 43), (243, 234, 217), (11, 9, 8)


def ff(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *map(str, args)], check=True)


ENC = ["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-r", FPS,
       "-c:a", "pcm_s16le", "-ar", 48000, "-ac", 2]


def hook_audio(song):
    d = json.load(urllib.request.urlopen(f"{API}/songs/{song}"))
    c = d["candidates"][0]
    f = WORK / f"a-{song}.mp3"
    if not f.exists():
        urllib.request.urlretrieve(f"{API}/audio/{song}/window?start={c['start']}&end={c['end']}", f)
    return f


def caption(kicker, title, name):
    """Lower-third card: red mono kicker + serif title on a soft dark plate."""
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    k = ImageFont.truetype(MONO, 22)
    t = ImageFont.truetype(SERIF, 50)
    d = ImageDraw.Draw(im)
    tw = d.textlength(title, font=t)
    kw = d.textlength(kicker.upper(), font=k) + len(kicker) * 4
    pw, ph, x, y = int(max(tw, kw) + 88), 150, 72, H - 72 - 150
    plate = Image.new("RGBA", (pw, ph), (0, 0, 0, 0))
    ImageDraw.Draw(plate).rounded_rectangle([0, 0, pw - 1, ph - 1], 18, fill=INK + (248,))
    shadow = Image.new("RGBA", (pw + 80, ph + 80), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([40, 50, pw + 40, ph + 50], 18, fill=(0, 0, 0, 120))
    im.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(18)), (x - 40, y - 40))
    im.alpha_composite(plate, (x, y))
    d = ImageDraw.Draw(im)
    d.rectangle([x, y + 22, x + 5, y + ph - 22], fill=RED + (255,))
    cx = x + 44
    for ch in kicker.upper():                      # letter-spaced kicker
        d.text((cx, y + 30), ch, font=k, fill=RED + (255,))
        cx += d.textlength(ch, font=k) + 4
    d.text((x + 44, y + 64), title, font=t, fill=PAPER + (255,))
    p = WORK / f"cap-{name}.png"
    im.save(p)
    return p


def with_caption(src_args, dur, cap, audio, name, vf):
    """Render one segment: video from src_args through vf, caption fading in/out, audio looped and faded."""
    out = WORK / f"seg-{name}.mov"
    if os.environ.get("REUSE") and out.exists():
        return out, dur
    inputs = [*src_args]
    n = 1
    filt = f"[0:v]{vf},fps={FPS},format=rgba[base]"
    if cap:
        inputs += ["-loop", 1, "-framerate", FPS, "-t", dur, "-i", cap]
        filt += f";[{n}:v]format=rgba,fade=t=in:st=0.5:d=0.5:alpha=1,fade=t=out:st={dur - 0.9:.2f}:d=0.5:alpha=1[cap];[base][cap]overlay=0:0[v]"
        n += 1
    else:
        filt += ";[base]null[v]"
    if audio == "self":
        filt += f";[0:a]atrim=0:{dur},asetpts=N/SR/TB,afade=t=in:d=0.25,afade=t=out:st={dur - 0.4:.2f}:d=0.4[a]"
    else:
        inputs += ["-stream_loop", -1, "-i", audio]
        filt += f";[{n}:a]atrim=0:{dur},asetpts=N/SR/TB,aresample=48000,afade=t=in:d=0.6,afade=t=out:st={dur - 0.8:.2f}:d=0.8[a]"
    ff(*inputs, "-filter_complex", filt + ";[v]format=yuv420p[vo]", "-map", "[vo]", "-map", "[a]", "-t", dur, *ENC, out)
    return out, dur


def ease(d):
    return f"(1-cos(PI*min(t/{d}\\,1)))/2"


def deck(start, dur, name):
    return with_caption(["-ss", start, "-t", dur, "-i", PITCH], dur, None, "self", name, "null")


def scroll(png, dur, y0, y1, cap, song, name, hold=1.2):
    """Smooth eased scroll over a full-page capture (holds still for `hold` s first)."""
    img = Image.open(png)
    y1 = min(y1, img.height - H)
    d = dur - hold - 0.6
    vf = f"crop={W}:{H}:0:'{y0}+({y1}-{y0})*(1-cos(PI*clip((t-{hold})/{d},0,1)))/2'"
    return with_caption(["-loop", 1, "-framerate", FPS, "-t", dur, "-i", png], dur, cap, hook_audio(song), name, vf)


def still(png, dur, cap, song, name, zoom=0.05):
    """Slow push-in on a viewport capture."""
    vf = f"scale=w='trunc({W}*(1+{zoom}*t/{dur})/2)*2':h=-2:eval=frame:flags=lanczos,crop={W}:{H}"
    return with_caption(["-loop", 1, "-framerate", FPS, "-t", dur, "-i", png], dur, cap, hook_audio(song), name, vf)


def concat_stills(pngs, durs, name):
    """A few viewport captures in a row (a real flow), hard cuts, as one image sequence."""
    lst = WORK / f"{name}.txt"
    lst.write_text("".join(f"file '{p}'\nduration {d}\n" for p, d in zip(pngs, durs)) + f"file '{pngs[-1]}'\n")
    return ["-f", "concat", "-safe", 0, "-i", lst]


def vote_card():
    bg = Image.open(SHOTS / "vote-present.png").convert("RGBA")
    ph = Image.open(SHOTS / "vote-phone.png").convert("RGBA")
    ph = ph.resize((int(ph.width * 780 / ph.height), 780), Image.LANCZOS)
    frame = Image.new("RGBA", (ph.width + 28, ph.height + 28), (0, 0, 0, 0))
    ImageDraw.Draw(frame).rounded_rectangle([0, 0, frame.width - 1, frame.height - 1], 46, fill=(20, 18, 16, 255))
    mask = Image.new("L", ph.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, ph.width - 1, ph.height - 1], 34, fill=255)
    frame.paste(ph, (14, 14), mask)
    sh = Image.new("RGBA", (frame.width + 120, frame.height + 120), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([60, 80, frame.width + 60, frame.height + 80], 46, fill=(0, 0, 0, 140))
    x, y = W - frame.width - 120, 60
    bg.alpha_composite(sh.filter(ImageFilter.GaussianBlur(30)), (x - 60, y - 60))
    bg.alpha_composite(frame, (x, y))
    p = WORK / "vote-card.png"
    bg.convert("RGB").save(p)
    return p


def clips_wall(song, files, dur, cap, name):
    """The 4 real clips side by side, playing, with the first clip's sound."""
    inputs = []
    for f in files:
        inputs += ["-t", dur, "-i", CLIPS / song / f"{f}.mp4"]
    cap_in = ["-loop", 1, "-framerate", FPS, "-t", dur, "-i", cap]
    bg = WORK / "clips-bg.png"
    g = Image.new("RGB", (W, H), INK)
    gd = ImageDraw.Draw(g)
    for r in range(900, 0, -6):                     # warm radial glow
        a = int(46 * (1 - r / 900))
        gd.ellipse([W // 2 - r * 1.4, H // 2 - r, W // 2 + r * 1.4, H // 2 + r], fill=(INK[0] + a, INK[1] + a // 3, INK[2] + a // 5))
    g.save(bg)
    pw, phh, gap = 380, 676, 46
    x0 = (W - (4 * pw + 3 * gap)) // 2
    y0 = (H - phh) // 2 - 70
    labels = ["RO · Lyrics", "PL · Lyrics", "TR · POV", "BG · Beat-cut"]
    lab = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ld = ImageDraw.Draw(lab)
    lf = ImageFont.truetype(MONO, 22)
    mask = Image.new("L", (pw, phh), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, pw - 1, phh - 1], 30, fill=255)
    mask.save(WORK / "clipmask.png")
    for i, t in enumerate(labels):
        x = x0 + i * (pw + gap)
        ld.text((x + 4, y0 + phh + 20), t, font=lf, fill=PAPER + (220,))
    lab.save(WORK / "clip-labels.png")
    n = len(files)
    filt = f"[{n}:v]format=rgba[bg0]"
    inputs += ["-loop", 1, "-framerate", FPS, "-t", dur, "-i", bg]
    inputs += ["-loop", 1, "-framerate", FPS, "-t", dur, "-i", WORK / "clipmask.png"]
    inputs += ["-loop", 1, "-framerate", FPS, "-t", dur, "-i", WORK / "clip-labels.png"]
    inputs += cap_in
    m, lb, cp = n + 1, n + 2, n + 3
    filt += f";[{m}:v]format=gray,split={n}" + "".join(f"[m{i}]" for i in range(n))
    last = "bg0"
    for i in range(n):
        x = x0 + i * (pw + gap)
        filt += (f";[{i}:v]scale={pw}:{phh}:force_original_aspect_ratio=increase,crop={pw}:{phh},format=rgba[c{i}r]"
                 f";[c{i}r][m{i}]alphamerge,fade=t=in:st={0.15 * i:.2f}:d=0.5:alpha=1[c{i}]"
                 f";[{last}][c{i}]overlay={x}:{y0}[b{i}]")
        last = f"b{i}"
    filt += f";[{lb}:v]format=rgba[lab];[{last}][lab]overlay=0:0[bl]"
    filt += f";[{cp}:v]format=rgba,fade=t=in:st=0.5:d=0.5:alpha=1,fade=t=out:st={dur - 0.9:.2f}:d=0.5:alpha=1[cap];[bl][cap]overlay=0:0,fps={FPS},format=yuv420p[vo]"
    filt += f";[0:a]atrim=0:{dur},asetpts=N/SR/TB,afade=t=in:d=0.3,afade=t=out:st={dur - 0.6:.2f}:d=0.6[a]"
    out = WORK / f"seg-{name}.mov"
    if not (os.environ.get("REUSE") and out.exists()):
        ff(*inputs, "-filter_complex", filt, "-map", "[vo]", "-map", "[a]", "-t", dur, *ENC, out)
    return out, dur


def clips_card():
    """Full-screen statement before the clips: the viral moment becomes ready-to-post clips in 4 languages."""
    g = Image.new("RGB", (W, H), INK)
    gd = ImageDraw.Draw(g)
    for r in range(1000, 0, -6):
        a = int(60 * (1 - r / 1000))
        gd.ellipse([W * 0.3 - r * 1.3, H * 0.45 - r, W * 0.3 + r * 1.3, H * 0.45 + r], fill=(INK[0] + a, INK[1] + a // 3, INK[2] + a // 6))
    d = ImageDraw.Draw(g)
    k = ImageFont.truetype(MONO, 26)
    big = ImageFont.truetype(SERIF, 104)
    ital = ImageFont.truetype(SERIF, 104, index=2)
    chip = ImageFont.truetype(MONO, 40)
    small = ImageFont.truetype(SANS, 36)
    x, y = 150, 230
    cx = x
    for ch in "DIN MOMENTUL VIRAL, ÎN CLIPURI":
        d.text((cx, y), ch, font=k, fill=RED)
        cx += d.textlength(ch, font=k) + 6
    d.text((x, y + 70), "Momentul viral", font=big, fill=PAPER)
    d.text((x, y + 190), "devine clipuri gata de postat.", font=big, fill=PAPER)
    d.text((x, y + 310), "În 4 limbi.", font=ital, fill=RED)
    cy = y + 490
    cx = x
    for lang in ["RO", "PL", "TR", "BG"]:
        tw = d.textlength(lang, font=chip)
        d.rounded_rectangle([cx, cy, cx + tw + 56, cy + 78], 14, outline=PAPER, width=3)
        d.text((cx + 28, cy + 14), lang, font=chip, fill=PAPER)
        cx += tw + 56 + 26
    d.text((cx + 20, cy + 18), "Lyrics · POV · Beat-cut", font=small, fill=(207, 195, 173))
    p = WORK / "clips-card3.png"
    g.save(p)
    return p


segs = []
# fast cut: short beats, punchy captions
segs.append(deck(0.6, 2.6, "v3-cover"))
segs.append(deck(6.8, 4.6, "v3-problem"))
segs.append(deck(14.6, 4.2, "v3-key"))
segs.append(deck(30.4, 5.6, "v3-proof"))                  # picks drop, fans' peak, HIT #1
segs.append(scroll(SHOTS / "catalogue.png", 4.6, 0, 1250, caption("Catalog", "253 de piese. Fiecare: HIT sau MISS.", "v3cat"),
                   "gr-inna-x-sean-paul-up", "v3-cat", hold=0.5))
segs.append(scroll(SHOTS / "song.png", 5.2, 0, 1000, caption("O piesă", "3 propuneri vs. ce redau fanii", "v3song"),
                   "gr-antonia-feat-erik-frank-matame", "v3-song", hold=0.5))
seq = concat_stills([SHOTS / "try-0.png", SHOTS / "try-1.png", SHOTS / "try-2.png"], [1.2, 1.2, 3.4], "try3")
segs.append(with_caption(seq, 5.8, caption("Live", "Urci piesa. 0,6 s. Momentul.", "v3try"),
                         hook_audio("gr-irina-rimes-beau"), "v3-try", "null"))
segs.append(deck(39.2, 5.2, "v3-numbers"))
segs.append(still(clips_card(), 3.4, None, "gr-carlas-dreams-feat-inna-p-o-h-u-i", "v3-card", zoom=0.06))
segs.append(clips_wall("gr-carlas-dreams-feat-inna-p-o-h-u-i", ["lyrics-ro", "lyrics-pl", "pov-tr", "beat-bg"], 9.0,
                       caption("Gata de postat", "Un moment viral. 4 limbi. 12 clipuri.", "v3clips"), "v3-wall"))
segs.append(deck(78.0, 4.0, "v3-close"))

# ---- join with 0.5 s crossfades ----
inputs, vf, af, t = [], "", "", 0.0
for i, (p, d) in enumerate(segs):
    inputs += ["-i", p]
for i in range(1, len(segs)):
    t += segs[i - 1][1] - XF
    a = "0:v" if i == 1 else f"x{i - 1}"
    b = "0:a" if i == 1 else f"y{i - 1}"
    tr = ["slideleft", "smoothup", "slideleft", "fadeblack", "smoothleft"][i % 5]
    vf += f"[{a}][{i}:v]xfade=transition={tr}:duration={XF}:offset={t:.3f}[x{i}];"
    af += f"[{b}][{i}:a]acrossfade=d={XF}:c1=tri:c2=tri[y{i}];"
n = len(segs) - 1
filt = vf + af + f"[y{n}]loudnorm=I=-14:TP=-1.5:LRA=11[aout]"
ff(*inputs, "-filter_complex", filt, "-map", f"[x{n}]", "-map", "[aout]",
   "-c:v", "libx264", "-preset", "slow", "-crf", "21", "-tune", "film", "-profile:v", "high", "-pix_fmt", "yuv420p",
   "-r", FPS, "-movflags", "+faststart", "-c:a", "aac", "-b:a", "192k", "-ar", 48000, OUT)
print(f"[demo] wrote {OUT} ({sum(d for _, d in segs) - XF * n:.1f} s)")
