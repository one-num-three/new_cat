"""Pack the four ImageGen cutouts and their map-state layers onto a 24px grid."""
from math import cos, pi, sin
from pathlib import Path
from PIL import Image, ImageColor, ImageDraw, ImageFilter

HERE = Path(__file__).resolve().parent
OUTPUT = HERE.parents[1] / "assets" / "board-pieces"
INK = "#3a2415"
PAPER = "#fff0c7"
COLORS = [INK, "#784123", "#b56b32", "#dc9650", "#f3bc72", PAPER,
          "#ffdc91", "#ffbf30", "#df971c", "#a76514", "#4a4655",
          "#777889", "#999dae", "#b8bccc", "#e6909e", "#f5b3bb",
          "#2c7caa", "#55b6df", "#92dded", "#f08b32", "#c55529",
          "#ad354e", "#813144", "#e86b5b", "#fff8e4"]
RGB = [ImageColor.getrgb(c) for c in COLORS]
CHIPS = ["#2e7eae", "#edae48", "#8072b1", "#54a999"]
TINT = ["#493c35", "#67584b", "#8d7966", "#b39e86", "#dbcbb4", "#f6e7cf"]
H = {"self":21, "mouse":19, "cat":20, "flag":21}


def tile():
    return Image.new("RGBA", (24,24))


def nearest(color):
    r,g,b = color
    return min(RGB,key=lambda q:2*(r-q[0])**2+3*(g-q[1])**2+(b-q[2])**2)


def cutout(kind, far=False):
    original = Image.open(HERE / "masters" / (kind+".png")).convert("RGBA")
    h = H[kind] - (3 if far else 0)
    w = round(original.width * h/original.height)
    # Sample the original painted blocks, then restore one logical outline pixel.
    small = original.resize((w,h),Image.Resampling.NEAREST)
    mask = small.getchannel("A").point(lambda a:255 if a>=112 else 0)
    left = 8-round(w*.25) if kind=="flag" else (24-w)//2
    top = 21-h
    im = tile()
    for y in range(h):
        for x in range(w):
            if not mask.getpixel((x,y)):
                continue
            def inside(xx,yy):
                return 0<=xx<w and 0<=yy<h and mask.getpixel((xx,yy))
            edge = not all(inside(xx,yy) for xx,yy in [(x-1,y),(x+1,y),(x,y-1),(x,y+1)])
            c = RGB[0] if edge else nearest(small.getpixel((x,y))[:3])
            if not edge and kind in ("mouse","cat") and y<h*.80:
                if not all(inside(xx,yy) for xx,yy in [(x-2,y),(x+2,y),(x,y-2),(x,y+2)]):
                    c=ImageColor.getrgb(PAPER)
            im.putpixel((left+x,top+y),(*c,255))
    # Hint the original eye glints and nose where sub-pixel features would drop
    # out at this size. Coordinates are relative to the cutout, including far LOD.
    painter=ImageDraw.Draw(im)
    def dot(fx,fy,c):
        painter.point((left+round(fx*(w-1)),top+round(fy*(h-1))),fill=c)
    if kind=="mouse":
        for fx in (.37,.63):
            dot(fx,.53,PAPER);dot(fx,.59,INK)
        dot(.50,.66,"#80513e")
    elif kind=="cat":
        dot(.50,.56,"#b94f48")
        for fx in (.37,.63): dot(fx,.46,PAPER)
        dot(.50,.62,INK);dot(.50,.66,PAPER)
    elif kind=="flag":
        painter.line((8,11,8,18),fill="#dda058")
        painter.line((9,11,9,17),fill=INK)
    return im


def compass(body,direction):
    draw = ImageDraw.Draw(body)
    cx,cy = 11.5,9.5
    if direction is None:
        draw.polygon([(12,5),(13,8),(16,10),(13,11),(12,14),(11,11),(8,10),(11,8)],fill=INK)
        draw.rectangle((11,9,12,10),fill=PAPER)
        return
    angle = direction*pi/4
    def rotate(x,y):
        return (round(cx+x*cos(angle)-y*sin(angle)), round(cy+x*sin(angle)+y*cos(angle)))
    draw.polygon([rotate(0,-5),rotate(4,4),rotate(0,2),rotate(-4,4)],fill=INK)
    draw.polygon([rotate(0,-2),rotate(2,2),rotate(0,1),rotate(-2,2)],fill=PAPER)


def muted(body):
    gray = body.copy()
    for y in range(24):
        for x in range(24):
            r,g,b,a = body.getpixel((x,y))
            if a:
                i=min(5,int((.30*r+.59*g+.11*b)/256*6))
                gray.putpixel((x,y),(*ImageColor.getrgb(TINT[i]),a))
    return gray


def badge(im,state):
    d=ImageDraw.Draw(im)
    x,y=17,2
    d.rectangle((x+1,y,x+5,y+6),fill=INK)
    d.rectangle((x,y+1,x+6,y+5),fill=INK)
    d.rectangle((x+1,y+1,x+5,y+5),fill=PAPER)
    if state=="seen":
        d.line((x+3,y+1,x+3,y+3),fill="#a82e46")
        d.point((x+3,y+5),fill="#a82e46")
    elif state=="out":
        d.line((x+1,y+1,x+5,y+5),fill=INK)
        d.line((x+5,y+1,x+1,y+5),fill=INK)
    else:
        # Opposed, broken cable ends on a cream badge.
        d.line([(x+1,y+2),(x+2,y+2),(x+2,y+1)],fill=INK)
        d.line([(x+4,y+5),(x+4,y+4),(x+5,y+4)],fill=INK)
        d.line((x+1,y+5,x+5,y+1),fill="#a64735")


def save(im,stem):
    # Emit only used palette entries and alpha values. The runtime bitmap is
    # already at its display size, so native maps need no bitmap interpolation.
    im = im.resize((48,48),Image.Resampling.NEAREST)
    colors=sorted(set(im.getdata()),key=lambda c:c[3])
    lookup={color:i for i,color in enumerate(colors)}
    indexed=Image.new("P",im.size)
    indexed.putpalette([n for c in colors for n in c[:3]])
    indexed.putdata([lookup[c] for c in im.getdata()])
    alpha=bytes(c[3] for c in colors).rstrip(b"\xff")
    indexed.save(OUTPUT/(stem+".png"),optimize=True,transparency=alpha)


def render(kind,state="",chip=None,direction=None,pulse=False,flash=False,far=False,shared=False):
    body=cutout(kind,far)
    if state in ("out","weak"):
        body=muted(body)
    if kind=="self":
        compass(body,direction)
    if chip is not None:
        d=ImageDraw.Draw(body)
        d.rectangle((10,18,13,19),fill=INK)
        d.line((10,18,12,18),fill=CHIPS[chip])
    im=tile(); d=ImageDraw.Draw(im)
    foot=8 if kind=="flag" else 12
    radius=4 if kind=="flag" else 6 if far else 8
    d.ellipse((foot-radius+2,19,foot+radius+2,22),fill=(58,36,21,78))
    if pulse:
        d.ellipse((1,17,22,23),outline=(248,193,69,185))
    if flash:
        d.ellipse((0,0,23,23),outline=ImageColor.getrgb("#fff0c7")+(230,))
    # A one-pixel cream keyline separates the pawn from trees, roofs and night fog.
    outline=Image.new("RGBA",body.size,PAPER)
    outline.putalpha(body.getchannel("A").filter(ImageFilter.MaxFilter(3)))
    im.alpha_composite(outline,(0,-1 if pulse else 0))
    im.alpha_composite(body,(0,-1 if pulse else 0))
    if state: badge(im,state)
    if shared:
        d=ImageDraw.Draw(im)
        d.rectangle((15,1,23,8),fill=INK)
        d.rectangle((16,2,22,7),fill=PAPER)
        d.rectangle((16,4,19,6),outline="#48407d")
        d.rectangle((19,3,22,5),outline="#48407d")
    parts=[kind]
    if state: parts.append(state)
    if chip is not None: parts.append(str(chip))
    if direction is not None: parts.append(str(direction))
    if pulse: parts.append("pulse")
    if flash: parts.append("flash")
    if shared: parts.append("shared")
    if far: parts.append("far")
    save(im,"-".join(parts))


if __name__ == "__main__":
    OUTPUT.mkdir(parents=True,exist_ok=True)
    for role in ("mouse","cat"):
        for far in (False,True):
            render(role,far=far)
            for chip in range(4): render(role,chip=chip,far=far)
            for state in ("seen","weak","out"): render(role,state=state,far=far)
            render(role,state="seen",flash=True,far=far)
            for flash in (False,True): render(role,state="seen",flash=flash,far=far,shared=True)
    for direction in [None,*range(8)]:
        for pulse in (False,True): render("self",direction=direction,pulse=pulse)
    for state in ("weak","out"): render("self",state=state)
    render("flag")
