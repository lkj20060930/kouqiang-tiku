"""生成 PWA 图标：蓝底白勾。运行后输出到 quiz-site/icons/。"""

import os

from PIL import Image, ImageDraw

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(BASE, "icons")

BLUE = (37, 99, 235)
WHITE = (255, 255, 255)
SIZE = 1024  # 超采样，最后再缩小，边缘更干净

CHECK_WIDTH = 92
# 起 -> 拐 -> 终，坐标按 1024 画布设计
CHECK_POINTS = [(270, 540), (460, 720), (760, 340)]


def draw_icon() -> Image.Image:
    img = Image.new("RGB", (SIZE, SIZE), BLUE)
    draw = ImageDraw.Draw(img)

    draw.line(CHECK_POINTS, fill=WHITE, width=CHECK_WIDTH, joint="curve")

    # line() 的端点是平头，补两个圆让端点变圆
    radius = CHECK_WIDTH // 2
    for x, y in (CHECK_POINTS[0], CHECK_POINTS[-1]):
        draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=WHITE)

    return img


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    icon = draw_icon()

    targets = [
        ("icon-512.png", 512),
        ("icon-192.png", 192),
        ("apple-touch-icon.png", 180),
    ]
    for name, size in targets:
        path = os.path.join(OUT_DIR, name)
        icon.resize((size, size), Image.LANCZOS).save(path, optimize=True)
        print(f"wrote {path} ({size}x{size})")


if __name__ == "__main__":
    main()
