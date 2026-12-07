"""Cut the subject of a painting (plain background) out to a trimmed, transparent PNG with rembg, like MindNest.

  python scripts/cutout.py in.jpg out.png
Exits non-zero when nothing sizeable is left (the caller then keeps the framed painting).
"""
import sys

from PIL import Image
from rembg import new_session, remove

src, dst = sys.argv[1], sys.argv[2]
img = Image.open(src).convert("RGBA")
cut = remove(img, session=new_session("isnet-general-use"))
box = cut.getchannel("A").point(lambda a: 255 if a > 20 else 0).getbbox()
if not box:
    sys.exit("cutout: nothing left after background removal")
cut = cut.crop(box)
if cut.width * cut.height < 0.15 * img.width * img.height:
    sys.exit(f"cutout: subject too small ({cut.width}x{cut.height} of {img.width}x{img.height})")
cut.save(dst, "PNG")
print(f"{cut.width}x{cut.height}")
