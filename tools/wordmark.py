"""DOPPEL wordmark: the word printed twice, blue then pink, slightly out of register,
with the overlap darkened as if the inks were overprinted. Run: python3 tools/wordmark.py icons/wordmark.png"""
import sys
from PIL import Image, ImageDraw, ImageFont, ImageChops
out = sys.argv[1] if len(sys.argv) > 1 else 'icons/wordmark.png'
W, H = 1200, 300
font = ImageFont.truetype('/usr/share/fonts/opentype/inter/InterDisplay-Black.otf' , 250) if __import__('os').path.exists('/usr/share/fonts/opentype/inter/InterDisplay-Black.otf') else ImageFont.truetype('/usr/share/fonts/opentype/inter/InterDisplay-Bold.otf', 250)
text = 'DOPPEL'
def mask(dx, dy):
    m = Image.new('L', (W, H), 0); d = ImageDraw.Draw(m)
    bb = d.textbbox((0, 0), text, font=font)
    x = (W - (bb[2] - bb[0])) / 2 - bb[0] + dx; y = (H - (bb[3] - bb[1])) / 2 - bb[1] + dy
    d.text((x, y), text, font=font, fill=255); return m
blue = (0, 120, 191); pink = (255, 72, 176)
mb = mask(-9, 5); mp = mask(9, -5)
ov = ImageChops.multiply(mb, mp)
img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
img.paste(blue + (255,), (0, 0), mb)
img.paste(pink + (255,), (0, 0), mp)
img.paste((tuple(a * b // 255 for a, b in zip(blue, pink))) + (255,), (0, 0), ov)
# a little riso grain: knock out a scatter of pixels
import random
random.seed(7); px = img.load()
for _ in range(W * H // 18):
    x, y = random.randrange(W), random.randrange(H)
    r, g, b, a = px[x, y]
    if a: px[x, y] = (r, g, b, int(a * 0.55))
img.save(out); print('wrote', out)
