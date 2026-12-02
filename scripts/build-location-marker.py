"""Build the mini-program's small, pixel-aligned location marker sprites."""
from pathlib import Path

from PIL import Image, ImageDraw


OUTPUT = Path(__file__).resolve().parents[1] / "assets" / "board-pieces"
INK = "#163549"
CREAM = "#fff9df"
OCEAN = "#0875a6"
TURQUOISE = "#32cbd6"


def marker(state):
    # The transparent margins are part of the map marker's 44px tap area.
    art = Image.new("RGBA", (44, 44))
    draw = ImageDraw.Draw(art)

    def octagon(box, corner, color):
        x0, y0, x1, y1 = box
        d = corner
        draw.polygon([(x0+d, y0), (x1-d, y0), (x1, y0+d), (x1, y1-d),
                      (x1-d, y1), (x0+d, y1), (x0, y1-d), (x0, y0+d)], fill=color)

    if state == "course":
        # The needle points up. The map rotates the whole sprite about the GPS fix.
        draw.polygon([(21,5),(22,5),(29,15),(14,15)], fill=INK)
        draw.polygon([(21,8),(22,8),(26,14),(17,14)], fill=CREAM)
        draw.rectangle((21,10,22,14), fill=TURQUOISE)
    octagon((13,13,30,30), 5, INK)
    octagon((14,14,29,29), 4, CREAM)
    if state == "cloak":
        octagon((16,16,27,27), 3, "#6755a1")
        draw.polygon([(18,19),(20,17),(23,17),(25,19),(25,25),(23,24),
                      (21,25),(20,24),(18,25)], fill="#fcf1ff")
        draw.point((20,21), fill=INK)
        draw.point((23,21), fill=INK)
    elif state == "out":
        octagon((16,16,27,27), 3, "#646979")
        draw.rectangle((18,21,25,22), fill=CREAM)
    elif state == "weak":
        octagon((16,16,27,27), 3, "#996324")
        draw.rectangle((21,18,22,22), fill=CREAM)
        draw.rectangle((21,24,22,25), fill=CREAM)
    else:
        octagon((16,16,27,27), 3, OCEAN)
        octagon((17,17,26,26), 3, TURQUOISE)
        draw.rectangle((20,20,23,23), fill="#f8fffb")
        draw.point((20,19), fill="#94edf1")
        draw.point((21,24), fill="#1ca5b6")
    return art


if __name__ == "__main__":
    for state in ["idle", "course", "weak", "out", "cloak"]:
        name = "fix.png" if state == "idle" else f"fix-{state}.png"
        marker(state).resize((132,132), Image.Resampling.NEAREST).save(OUTPUT / name, optimize=True)
