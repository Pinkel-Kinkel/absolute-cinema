# Draws the Marquee logo (gradient "M" on a dark rounded square) into every icon size the apps need.
import struct, zlib, math, os, sys

ROOT = sys.argv[1]

def png(path, w, h, pixel):
    rows = bytearray()
    for y in range(h):
        rows.append(0)
        for x in range(w):
            rows += bytes(pixel(x, y))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(rows), 9)) + chunk(b'IEND', b'')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'wb').write(data)

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))
BG = (11, 11, 16)
A, B = (255, 90, 95), (255, 179, 71)

def seg(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0, min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))

def logo(size, rounded=True, pad=0.0, transparent=False):
    s = size
    r = s * 0.22
    inset = s * pad
    def m_points(cx, cy, k):
        return [(cx - 0.5 * k, cy + 0.44 * k), (cx - 0.5 * k, cy - 0.44 * k), (cx, cy + 0.06 * k), (cx + 0.5 * k, cy - 0.44 * k), (cx + 0.5 * k, cy + 0.44 * k)]
    k = (s - 2 * inset) * 0.5
    pts = m_points(s / 2, s / 2, k)
    stroke = k * 0.2
    def pixel(x, y):
        px, py = x + 0.5, y + 0.5
        inside = True
        if rounded:
            cx = min(max(px, r), s - r); cy = min(max(py, r), s - r)
            inside = (px - cx) ** 2 + (py - cy) ** 2 <= r * r
        if not inside:
            return (0, 0, 0, 0)
        d = min(seg(px, py, *pts[i], *pts[i + 1]) for i in range(4))
        if d <= stroke / 2 + 0.7:
            a = max(0.0, min(1.0, stroke / 2 + 0.7 - d))
            c = lerp(A, B, (px + py) / (2 * s))
            if transparent:
                return (*c, int(255 * a))
            return (*lerp(BG, c, a), 255)
        return (0, 0, 0, 0) if transparent else (*BG, 255)
    return pixel

res = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')
for folder, size in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
    png(os.path.join(res, f'mipmap-{folder}', 'ic_launcher.png'), size, size, logo(size))
    png(os.path.join(res, f'mipmap-{folder}', 'ic_launcher_round.png'), size, size, logo(size))
    fg = int(size * 108 / 48)
    png(os.path.join(res, f'mipmap-{folder}', 'ic_launcher_foreground.png'), fg, fg, logo(fg, rounded=False, pad=0.27, transparent=True))
# adaptive icon background colour
open(os.path.join(res, 'values', 'ic_launcher_background.xml'), 'w').write('<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#0B0B10</color>\n</resources>\n')

# Android TV banner 320x180: dark gradient with the logo
def banner(x, y):
    w, h = 320, 180
    base = lerp((22, 14, 20), (8, 8, 12), x / w)
    s = 120; ox, oy = (w - s) / 2, (h - s) / 2
    if ox <= x < ox + s and oy <= y < oy + s:
        p = logo(s, rounded=False, transparent=True)(int(x - ox), int(y - oy))
        if p[3]:
            a = p[3] / 255
            return (*lerp(base, p[:3], a), 255)
    return (*base, 255)
png(os.path.join(res, 'drawable', 'tv_banner.png'), 320, 180, banner)

# web app (iPhone home screen, PWA)
pub = os.path.join(ROOT, 'public')
for n in (180, 192, 512):
    png(os.path.join(pub, f'icon-{n}.png'), n, n, logo(n, rounded=(n != 180)))
print('icons done')
