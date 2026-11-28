from pathlib import Path

from PIL import Image, ImageDraw

assets = Path(__file__).resolve().parents[1] / "assets"
for size in (192, 512):
    icon = Image.new("RGB", (size, size), "#f0ebdf")
    draw = ImageDraw.Draw(icon)

    def polygon(points, color):
        draw.polygon([(x * size / 100, y * size / 100) for x, y in points], fill=color)

    polygon([(15, 29), (35, 22), (35, 71), (15, 78)], "#52716b")
    polygon([(39, 22), (61, 30), (61, 78), (39, 70)], "#a9bab0")
    polygon([(65, 30), (85, 22), (85, 70), (65, 78)], "#9f6048")
    icon.save(assets / f"icon-{size}.png")
