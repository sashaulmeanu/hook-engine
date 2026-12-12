#!/usr/bin/env python3
"""
Renders text to transparent PNGs for scripts/make-clip.ts.

Why: Homebrew's ffmpeg has no drawtext/libass, so text is drawn here (Pillow + Noto TTF)
and ffmpeg only overlays/animates the PNGs. Real font metrics also give correct wrapping.

stdin : {"outDir": str, "items": [{"key", "text", "font", "size", "color", "maxWidth",
          "split": bool, "box": null | {"color", "pad", "radius"}, "lineGap": float}]}
stdout: {"<key>": [{"file": str, "w": int, "h": int}, ...]}   (one entry per line if split)
"""
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont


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


def fit_font(path: str, size: int, text: str, max_w: int, split: bool) -> ImageFont.FreeTypeFont:
    """Shrink until the longest single word fits (a word can't be wrapped)."""
    longest = max(text.split(), key=len) if text.split() else text
    while size > 24:
        font = ImageFont.truetype(path, size)
        probe = longest if split else text
        if font.getlength(probe) <= max_w:
            return font
        size -= 6
    return ImageFont.truetype(path, size)


def render_line(line: str, font, color: str, box) -> Image.Image:
    ascent, descent = font.getmetrics()
    pad = box["pad"] if box else 8
    w = int(font.getlength(line)) + 2 * pad
    h = ascent + descent + 2 * pad
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if box:
        d.rounded_rectangle([0, 0, w - 1, h - 1], radius=box.get("radius", 18), fill=box["color"])
    d.text((pad, pad), line, font=font, fill=color, anchor="la")
    return img


def main() -> None:
    spec = json.load(sys.stdin)
    out_dir = spec["outDir"]
    os.makedirs(out_dir, exist_ok=True)
    result: dict[str, list[dict]] = {}
    for item in spec["items"]:
        font = fit_font(item["font"], item["size"], item["text"], item["maxWidth"], item.get("split", True))
        lines = balanced_wrap(item["text"], font, item["maxWidth"]) if item.get("split", True) else [item["text"]]
        entries = []
        if item.get("split", True):
            for i, line in enumerate(lines):
                img = render_line(line, font, item["color"], item.get("box"))
                path = os.path.join(out_dir, f"{item['key']}-{i}.png")
                img.save(path)
                entries.append({"file": path, "w": img.width, "h": img.height})
        else:
            img = render_line(lines[0], font, item["color"], item.get("box"))
            path = os.path.join(out_dir, f"{item['key']}.png")
            img.save(path)
            entries.append({"file": path, "w": img.width, "h": img.height})
        result[item["key"]] = entries
    json.dump(result, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
