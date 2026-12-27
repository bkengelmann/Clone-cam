"""Cut the Blender render into app icons. Run: python3 tools/icons.py tools/logo-render.png"""
import sys
from PIL import Image, ImageFilter
src = Image.open(sys.argv[1] if len(sys.argv) > 1 else 'tools/logo-render.png').convert('RGB')
W, H = src.size
# the figures sit a little low and wide; crop a centred square around them
side = int(W * 0.86); left = int(W * 0.05); top = int(H * 0.12)
box = (left, top, left + side, top + side)
sq = src.crop(box)
sq.resize((512, 512), Image.LANCZOS).save('icons/logo.jpg', quality=90)
sq.resize((512, 512), Image.LANCZOS).save('icons/icon-512.png')
sq.resize((192, 192), Image.LANCZOS).save('icons/icon-192.png')
sq.resize((180, 180), Image.LANCZOS).save('icons/apple-touch-icon.png')
print('icons written')
