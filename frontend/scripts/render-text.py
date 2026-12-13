#!/usr/bin/env python3
"""
Renders text to transparent PNGs for scripts/make-clip.ts.

Why: Homebrew's ffmpeg has no drawtext/libass, so text is drawn here (Pillow + Noto TTF)
and ffmpeg only overlays/animates the PNGs. Real font metrics also give correct wrapping.

stdin : {"outDir": str, "items": [{"key", "text", "font", "size", "color", "maxWidth",
          "split": bool, "box": null | {"color", "pad", "radius"}, "lineGap": float,
          "fx": {"stroke", "strokeColor", "shadow", "shadowAlpha", "glow", "glowColor"} (optional),
          "wordColors": [colour per word of "text"] (optional: keyword highlight / karaoke)}]}
stdout: {"<key>": [{"file": str, "w": int, "h": int}, ...]}   (one entry per line if split)
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFilter, ImageFont


def wrap(text: str, font: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    cur = ""
    for w in words:
        trial = f"{cur} {w}".strip()
        if cur and font.getlength(trial) > max_w:
            lines.append(cur)
            cur = w
        else:
            cur = trial
    if cur:
        lines.append(cur)
    return lines or [""]


def balanced_wrap(text: str, font: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    """Same number of lines as greedy wrapping, but as even as possible (no lonely last word)."""
    lines = wrap(text, font, max_w)
    if len(lines) < 2:
        return lines
    lo, hi = 1, max_w
    while lo < hi:  # smallest width that still gives the same line count
        mid = (lo + hi) // 2
        if len(wrap(text, font, mid)) <= len(lines):
            hi = mid
        else:
            lo = mid + 1
    return wrap(text, font, lo)


def fit_font(path: str, size: int, text: str, max_w: int, split: bool, index: int = 0) -> ImageFont.FreeTypeFont:
    """Shrink until the longest single word fits (a word can't be wrapped)."""
    longest = max(text.split(), key=len) if text.split() else text
    while size > 24:
        font = ImageFont.truetype(path, size, index=index)
        probe = longest if split else text
        if font.getlength(probe) <= max_w:
            return font
        size -= 6
    return ImageFont.truetype(path, size, index=index)


def render_line(line: str, font, color: str, box, fx=None, colors=None) -> Image.Image:
    """One line of text. fx adds a CapCut-style outline, soft drop shadow and/or glow; colors gives each word its own fill."""
    fx = fx or {}
    stroke = int(fx.get("stroke", 0))
    blur = int(max(fx.get("shadow", 0), fx.get("glow", 0)))
    ascent, descent = font.getmetrics()
    pad = (box["pad"] if box else 8) + stroke + 2 * blur
    w = int(font.getlength(line)) + 2 * pad
    h = ascent + descent + 2 * pad
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    words = line.split(" ")
    colors = colors or [color] * len(words)
    space = font.getlength(" ")

    def draw_words(d, fill_for, stroke_w=0, stroke_fill=None, dx=0, dy=0):
        x = pad + dx
        for i, wd in enumerate(words):
            d.text((x, pad + dy), wd, font=font, fill=fill_for(i), anchor="la", stroke_width=stroke_w, stroke_fill=stroke_fill)
            x += font.getlength(wd) + space

    if fx.get("shadow"):  # soft drop shadow, a little below
        sh = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        a = int(255 * float(fx.get("shadowAlpha", 0.7)))
        draw_words(ImageDraw.Draw(sh), lambda i: (0, 0, 0, a), stroke, (0, 0, 0, a), 0, max(3, blur // 3))
        img = Image.alpha_composite(img, sh.filter(ImageFilter.GaussianBlur(int(fx["shadow"]))))
    if fx.get("glow"):  # halo in the glow colour
        gl = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        draw_words(ImageDraw.Draw(gl), lambda i: fx.get("glowColor", "#ffffff"), stroke + 4, fx.get("glowColor", "#ffffff"))
        g = gl.filter(ImageFilter.GaussianBlur(int(fx["glow"])))
        g.putalpha(g.getchannel("A").point(lambda v: int(v * 0.55)))
        img = Image.alpha_composite(img, g)
    d = ImageDraw.Draw(img)
    if box:
        d.rounded_rectangle([0, 0, w - 1, h - 1], radius=box.get("radius", 18), fill=box["color"])
    draw_words(d, lambda i: colors[i] if i < len(colors) else color, stroke, fx.get("strokeColor", "#000000") if stroke else None)
    return img


def main() -> None:
    spec = json.load(sys.stdin)
    out_dir = spec["outDir"]
    os.makedirs(out_dir, exist_ok=True)
    result: dict[str, list[dict]] = {}
    for item in spec["items"]:
        font = fit_font(item["font"], item["size"], item["text"], item["maxWidth"], item.get("split", True), item.get("fontIndex", 0))
        lines = balanced_wrap(item["text"], font, item["maxWidth"]) if item.get("split", True) else [item["text"]]
        entries = []
        wc = item.get("wordColors")
        cursor = 0  # word index into wordColors across wrapped lines

        def line_colors(line):
            nonlocal cursor
            n = len(line.split(" "))
            out = wc[cursor:cursor + n] if wc else None
            cursor += n
            return out

        if item.get("split", True):
            for i, line in enumerate(lines):
                img = render_line(line, font, item["color"], item.get("box"), item.get("fx"), line_colors(line))
                path = os.path.join(out_dir, f"{item['key']}-{i}.png")
                img.save(path)
                entries.append({"file": path, "w": img.width, "h": img.height})
        else:
            img = render_line(lines[0], font, item["color"], item.get("box"), item.get("fx"), line_colors(lines[0]))
            path = os.path.join(out_dir, f"{item['key']}.png")
            img.save(path)
            entries.append({"file": path, "w": img.width, "h": img.height})
        result[item["key"]] = entries
    json.dump(result, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
