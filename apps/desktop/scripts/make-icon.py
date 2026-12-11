"""Generates the original placeholder app icon source (white page with a folded
corner on a neutral rounded square). Run, then `pnpm tauri icon <out>`."""
import sys
from PIL import Image, ImageDraw

S = 1024
im = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(im)
d.rounded_rectangle((0, 0, S - 1, S - 1), 180, fill=(60, 64, 72, 255))
l, t, r, b, f = 272, 176, 752, 848, 170
d.polygon([(l, t), (r - f, t), (r, t + f), (r, b), (l, b)], fill=(255, 255, 255, 255))
d.polygon([(r - f, t), (r, t + f), (r - f, t + f)], fill=(206, 210, 218, 255))
im.save(sys.argv[1] if len(sys.argv) > 1 else "icon-source.png")
