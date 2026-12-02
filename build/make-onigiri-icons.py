#!/usr/bin/env python3
"""Ícones do Onigiri a partir de assets/onigiri.png (recorte transparente).

    python3 build/make-onigiri-icons.py   (precisa de Pillow)

Gera: public/mascot.png, public/logo.png, favicons, apple-touch-icon,
assets/app-icon.png e assets/icon.icns (ícone do app do Mac).
O recorte veio de um PNG com xadrez "desenhado"; build/cut-onigiri.py refaz se trocar a arte.
"""
import shutil, subprocess, tempfile
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
M = Image.open(ROOT / 'assets' / 'onigiri.png').convert('RGBA')
CREAM, BLUSH = (255, 248, 244), (247, 226, 230)

def fit(img, size, scale=1.0):
    s = int(size * scale)
    m = img.resize((s, s), Image.LANCZOS)
    c = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    c.alpha_composite(m, ((size - s) // 2, (size - s) // 2))
    return c

def tight(img):
    return img.crop(img.getchannel('A').point(lambda v: 255 if v > 10 else 0).getbbox())

def square(img):
    w, h = img.size; s = max(w, h)
    c = Image.new('RGBA', (s, s), (0, 0, 0, 0)); c.alpha_composite(img, ((s - w) // 2, (s - h) // 2)); return c

def gradient(size, top, bottom):
    g = Image.new('RGBA', (1, size))
    for y in range(size):
        t = y / (size - 1)
        g.putpixel((0, y), tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,))
    return g.resize((size, size))

def app_icon(size=1024):
    S = size * 2
    bg = gradient(S, CREAM, BLUSH)
    mask = Image.new('L', (S, S), 0)
    inset = int(S * 0.098)  # grade de ícone do macOS (824/1024)
    ImageDraw.Draw(mask).rounded_rectangle([inset, inset, S - inset, S - inset], radius=int(S * 0.185), fill=255)
    icon = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    shadow.putalpha(mask.filter(ImageFilter.GaussianBlur(S * 0.02)).point(lambda v: int(v * 0.35)))
    icon.alpha_composite(shadow, (0, int(S * 0.012)))
    tile = Image.new('RGBA', (S, S), (0, 0, 0, 0)); tile.paste(bg, (0, 0), mask)
    icon.alpha_composite(tile)
    m = square(tight(M))
    ms = int(S * 0.58); m = m.resize((ms, ms), Image.LANCZOS)
    icon.alpha_composite(m, ((S - ms) // 2, int(S * 0.215)))
    return icon.resize((size, size), Image.LANCZOS)

pub = ROOT / 'public'
mascot = fit(square(tight(M)), 512, 0.96)
mascot.save(pub / 'mascot.png'); mascot.save(pub / 'logo.png')
for n in (32, 64):
    fit(square(tight(M)), n, 1.0).save(pub / f'favicon-{n}.png')
touch = Image.new('RGBA', (180, 180), CREAM + (255,)); touch.alpha_composite(fit(square(tight(M)), 180, 0.78)); touch.convert('RGB').save(pub / 'apple-touch-icon.png')
icon = app_icon(1024); icon.save(ROOT / 'assets' / 'app-icon.png')

with tempfile.TemporaryDirectory() as d:
    iconset = Path(d) / 'icon.iconset'; iconset.mkdir()
    for base in (16, 32, 128, 256, 512):
        for k in (1, 2):
            icon.resize((base * k, base * k), Image.LANCZOS).save(iconset / (f'icon_{base}x{base}' + ('@2x' if k == 2 else '') + '.png'))
    if shutil.which('iconutil'):
        subprocess.run(['iconutil', '-c', 'icns', str(iconset), '-o', str(ROOT / 'assets' / 'icon.icns')], check=True)
print('ícones gerados')
