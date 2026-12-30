from PIL import Image, ImageDraw
import os

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "icons")
os.makedirs(OUT, exist_ok=True)

S = 512
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# rounded tile
d.rounded_rectangle([16, 16, S - 16, S - 16], radius=112,
                    fill=(24, 29, 17, 255), outline=(46, 58, 32, 255), width=10)

# isometric cube
top = [(256, 52), (444, 152), (256, 252), (68, 152)]
left = [(68, 152), (256, 252), (256, 468), (68, 368)]
right = [(444, 152), (256, 252), (256, 468), (444, 368)]

d.polygon(top, fill=(182, 255, 110, 255))
d.polygon(left, fill=(111, 191, 60, 255))
d.polygon(right, fill=(78, 154, 42, 255))
for poly in (top, left, right):
    d.line(poly + [poly[0]], fill=(16, 22, 10, 255), width=16, joint="curve")

for size in (16, 32, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, f"icon{size}.png"))

print("icons written to", os.path.abspath(OUT))
