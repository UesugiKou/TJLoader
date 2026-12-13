#!/usr/bin/env python3
"""程序化生成 TJLoader 应用图标（v4 日历网格 TJ 版，亮/暗两版）并派生全平台。

设计（用户选定 v4）：日历边框风——浅色外圈、白日历页 + 蓝页眉装订环、
白格网格、彩色课程块拼 TJ、红色时间线穿过 T 横条中间、J 右下角留白格。
暗版：深海军蓝外圈、深灰日历页，彩色块不变（iOS 18 dark appearance）。

产物：
- assets/icon.png / assets/icon-dark.png   桌面 builder 源图（1024，圆角透明边）
- ios/.../AppIcon.appiconset/              亮/暗/tinted 三版（1024，背景填满无 alpha）
- android/.../mipmap-*/                    ic_launcher / _round / _foreground 各密度
- android/.../values/ic_launcher_background.xml  adaptive 背景色
- public/favicon.png / apple-touch-icon.png      Web 图标

在仓库根目录运行：python3 scripts/generate-app-icon.py
"""
import json
import os

from PIL import Image, ImageDraw

S = 1024
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PALETTES = {
    "light": {
        "outer": (232, 240, 248, 255),
        "shadow": (190, 205, 222, 255),
        "sheet": (255, 255, 255, 255),
        "sheet_outline": (176, 196, 216, 255),
        "header": (0, 91, 172, 255),
        "ring": (255, 255, 255, 255),
        "ring_hole": (0, 72, 140, 255),
        "grid": (203, 213, 225, 255),
        "redline": (220, 38, 38, 255),
    },
    "dark": {
        "outer": (11, 18, 32, 255),
        "shadow": (5, 8, 15, 255),
        "sheet": (28, 39, 51, 255),
        "sheet_outline": (51, 65, 85, 255),
        "header": (0, 69, 127, 255),
        "ring": (226, 232, 240, 255),
        "ring_hole": (11, 18, 32, 255),
        "grid": (51, 65, 85, 255),
        "redline": (239, 68, 68, 255),
    },
}


def draw_icon(palette):
    """v4 绘制逻辑（与选定稿像素一致，勿随意改几何）。"""
    p = palette
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, S, S], radius=225, fill=p["outer"])

    sx0, sy0, sx1, sy1 = 110, 120, 914, 904
    d.rounded_rectangle([sx0, sy0 + 10, sx1, sy1 + 10], radius=44, fill=p["shadow"])
    d.rounded_rectangle(
        [sx0, sy0, sx1, sy1], radius=44, fill=p["sheet"],
        outline=p["sheet_outline"], width=4,
    )

    header_h = 118
    d.rounded_rectangle([sx0, sy0, sx1, sy0 + header_h], radius=44, fill=p["header"])
    d.rectangle([sx0, sy0 + header_h - 44, sx1, sy0 + header_h], fill=p["header"])
    for fx in (0.25, 0.5, 0.75):
        cx = sx0 + (sx1 - sx0) * fx
        d.rounded_rectangle(
            [cx - 17, sy0 - 34, cx + 17, sy0 + 62], radius=17,
            fill=p["ring"], outline=p["sheet_outline"], width=4,
        )
        d.ellipse([cx - 15, sy0 + 58, cx + 15, sy0 + 88], fill=p["ring_hole"])

    cols, rows = 7, 6
    gx0, gy0, gx1, gy1 = sx0 + 40, sy0 + header_h + 34, sx1 - 40, sy1 - 40
    cw = (gx1 - gx0) / cols
    ch = (gy1 - gy0) / rows

    blocks = {}
    for c in range(3):
        blocks[(c, 1)] = (249, 168, 212)
    for r in range(2, 6):
        blocks[(1, r)] = (244, 114, 182) if r % 2 == 0 else (249, 168, 212)
    # J: stem col6, hook col4, bottom cols4-6（右下角 (6,5) 留白格）
    blocks[(6, 1)] = (253, 186, 116)
    blocks[(6, 2)] = (196, 181, 253)
    blocks[(6, 3)] = (167, 139, 250)
    blocks[(6, 4)] = (196, 181, 253)
    blocks[(4, 4)] = (253, 186, 116)
    blocks[(4, 5)] = (110, 231, 183)
    blocks[(5, 5)] = (110, 231, 183)

    for (c, r), fill in blocks.items():
        x0, y0 = gx0 + c * cw, gy0 + r * ch
        x1, y1 = x0 + cw, y0 + ch
        pad = 4
        d.rounded_rectangle(
            [x0 + pad, y0 + pad, x1 - pad, y1 - pad], radius=10, fill=fill + (255,)
        )

    for c in range(cols + 1):
        x = gx0 + c * cw
        d.line([x, gy0, x, gy1], fill=p["grid"], width=3)
    for r in range(rows + 1):
        y = gy0 + r * ch
        d.line([gx0, y, gx1, y], fill=p["grid"], width=3)

    ry = gy0 + ch * 1.5
    d.line([gx0 - 30, ry, gx1 + 30, ry], fill=p["redline"], width=11)
    d.ellipse([gx0 - 43, ry - 13, gx0 - 17, ry + 13], fill=p["redline"])
    return img


def flatten(img, bg_rgba):
    """透明边角填满背景色，输出 RGB（iOS 图标禁止 alpha）。"""
    base = Image.new("RGBA", img.size, bg_rgba)
    base.alpha_composite(img)
    return base.convert("RGB")


def save(img, relpath):
    path = os.path.join(ROOT, relpath)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path)
    print(f"{relpath} {img.size[0]}x{img.size[1]} {img.mode}")


def main():
    light = draw_icon(PALETTES["light"])
    dark = draw_icon(PALETTES["dark"])
    light_flat = flatten(light, PALETTES["light"]["outer"])
    dark_flat = flatten(dark, PALETTES["dark"]["outer"])
    tinted = light_flat.convert("L").convert("RGB")

    # 桌面 builder 源图（亮版正式，暗版备用）
    save(light, "assets/icon.png")
    save(dark, "assets/icon-dark.png")

    # iOS AppIcon（iOS 18: 默认 / dark / tinted 三 appearance）
    appiconset = "ios/App/App/Assets.xcassets/AppIcon.appiconset"
    save(light_flat, f"{appiconset}/AppIcon-512@2x.png")
    save(dark_flat, f"{appiconset}/AppIcon-dark.png")
    save(tinted, f"{appiconset}/AppIcon-tinted.png")
    contents = {
        "images": [
            {
                "filename": "AppIcon-512@2x.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            },
            {
                "appearances": [{"appearance": "luminosity", "value": "dark"}],
                "filename": "AppIcon-dark.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            },
            {
                "appearances": [{"appearance": "luminosity", "value": "tinted"}],
                "filename": "AppIcon-tinted.png",
                "idiom": "universal",
                "platform": "ios",
                "size": "1024x1024",
            },
        ],
        "info": {"author": "xcode", "version": 1},
    }
    with open(os.path.join(ROOT, appiconset, "Contents.json"), "w") as f:
        json.dump(contents, f, indent=2)
        f.write("\n")
    print(f"{appiconset}/Contents.json written")

    # Android mipmap 各密度 + adaptive 前景（安全区内缩放）/背景色
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for name, px in densities.items():
        base = f"android/app/src/main/res/mipmap-{name}"
        save(light_flat.resize((px, px), Image.LANCZOS), f"{base}/ic_launcher.png")
        # round: 圆形遮罩
        round_img = light.resize((px, px), Image.LANCZOS)
        mask = Image.new("L", (px, px), 0)
        ImageDraw.Draw(mask).ellipse([0, 0, px, px], fill=255)
        bg = Image.new("RGBA", (px, px), PALETTES["light"]["outer"])
        bg.paste(round_img, (0, 0), round_img)
        out = Image.new("RGBA", (px, px), (0, 0, 0, 0))
        out.paste(bg, (0, 0), mask)
        save(out, f"{base}/ic_launcher_round.png")
        # adaptive foreground: 108dp 画布，图标缩至 72% 居中（安全区 66% 内主体完整）
        fg_px = px * 108 // 48
        inner = int(fg_px * 0.72)
        fg = Image.new("RGBA", (fg_px, fg_px), (0, 0, 0, 0))
        fg.paste(
            light.resize((inner, inner), Image.LANCZOS),
            ((fg_px - inner) // 2, (fg_px - inner) // 2),
            light.resize((inner, inner), Image.LANCZOS),
        )
        save(fg, f"{base}/ic_launcher_foreground.png")
    bg_xml = os.path.join(
        ROOT, "android/app/src/main/res/values/ic_launcher_background.xml"
    )
    with open(bg_xml, "w") as f:
        f.write(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<resources>\n"
            '    <color name="ic_launcher_background">#E8F0F8</color>\n'
            "</resources>\n"
        )
    print("android/app/src/main/res/values/ic_launcher_background.xml written")

    # Web favicon
    save(light.resize((64, 64), Image.LANCZOS), "public/favicon.png")
    save(light_flat.resize((180, 180), Image.LANCZOS), "public/apple-touch-icon.png")


if __name__ == "__main__":
    main()
