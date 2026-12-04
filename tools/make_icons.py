# Pure-Python icon generator for Absolute Cinema (no Pillow required).
# Renders the bold 'A' + play-triangle + film-frame mark with 4x4 supersampled AA
# into PWA icons, multi-size Windows ICO, Android launcher icons, and TV banner.
import math
import os
import struct
import sys
import zlib

ROOT = sys.argv[1] if len(sys.argv) > 1 else '.'

# --- PNG & ICO writers ---

def encode_png(w, h, rgba_bytes):
    # rgba_bytes is a bytes/bytearray of length w * h * 4
    rows = bytearray()
    stride = w * 4
    for y in range(h):
        rows.append(0)
        rows.extend(rgba_bytes[y * stride : (y + 1) * stride])

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(bytes(rows), 9))
        + chunk(b'IEND', b'')
    )


def write_file(path, data):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, 'wb') as f:
        f.write(data)


def encode_ico(png_entries):
    # png_entries: list of (size, png_bytes)
    n = len(png_entries)
    header = struct.pack('<HHH', 0, 1, n)
    offset = 6 + 16 * n
    dirs = bytearray()
    blobs = bytearray()
    for sz, blob in png_entries:
        b = 0 if sz >= 256 else sz
        dirs.extend(struct.pack('<BBBBHHII', b, b, 0, 0, 1, 32, len(blob), offset))
        blobs.extend(blob)
        offset += len(blob)
    return header + bytes(dirs) + bytes(blobs)


# --- Color & SDF primitives ---

def clamp01(x):
    return 0.0 if x < 0.0 else (1.0 if x > 1.0 else x)


def mix3(c0, c1, t):
    return (
        c0[0] + (c1[0] - c0[0]) * t,
        c0[1] + (c1[1] - c0[1]) * t,
        c0[2] + (c1[2] - c0[2]) * t,
    )


def sd_rounded_box_exact(px, py, cx, cy, hx, hy, r):
    qx = abs(px - cx) - (hx - r)
    qy = abs(py - cy) - (hy - r)
    ox = qx if qx > 0.0 else 0.0
    oy = qy if qy > 0.0 else 0.0
    m = qx if qx > qy else qy
    return math.hypot(ox, oy) + (m if m < 0.0 else 0.0) - r


def precompute_poly(pts):
    edges = []
    n = len(pts)
    for i in range(n):
        ax, ay = pts[i]
        bx, by = pts[(i + 1) % n]
        dx, dy = bx - ax, by - ay
        inv_l2 = 1.0 / (dx * dx + dy * dy)
        edges.append((ax, ay, bx, by, dx, dy, inv_l2))
    return edges


def sd_poly(px, py, edges):
    min_d2 = 1e18
    inside = False
    for ax, ay, bx, by, dx, dy, inv_l2 in edges:
        wx = px - ax
        wy = py - ay
        t = (wx * dx + wy * dy) * inv_l2
        if t < 0.0:
            t = 0.0
        elif t > 1.0:
            t = 1.0
        ex = wx - dx * t
        ey = wy - dy * t
        d2 = ex * ex + ey * ey
        if d2 < min_d2:
            min_d2 = d2
        if (ay > py) != (by > py):
            if px < ax + (py - ay) * dx / dy:
                inside = not inside
    d = math.sqrt(min_d2)
    return -d if inside else d


# Mark geometry in [0..100] x [0..100] (matches public/favicon.svg)
A_EDGES = precompute_poly([
    (44.8, 17.5),
    (55.2, 17.5),
    (81.3, 81.5),
    (72.0, 81.5),
    (50.0, 28.0),
    (28.0, 81.5),
    (18.7, 81.5),
])
A_RADIUS = 2.0

PLAY_EDGES = precompute_poly([
    (45.5, 62.5),
    (58.8, 70.0),
    (45.5, 77.5),
])
PLAY_RADIUS = 2.2

SPROCKETS = [
    (11.2, 33.0), (11.2, 50.0), (11.2, 67.0),
    (88.8, 33.0), (88.8, 50.0), (88.8, 67.0),
]
SPROCKET_HX, SPROCKET_HY, SPROCKET_R = 2.2, 3.7, 1.6

# Brand colors
C_BG_TL = (19.0, 18.0, 27.0)   # #13121b
C_BG_BR = (9.0, 9.0, 14.0)     # #09090e
C_GLOW_IN = (255.0, 90.0, 42.0)
C_GLOW_MID = (255.0, 59.0, 59.0)
C_RED = (255.0, 59.0, 59.0)    # #ff3b3b
C_MID = (255.0, 107.0, 38.0)   # #ff6b26
C_AMB = (255.0, 159.0, 28.0)   # #ff9f1c
C_PLAY0 = (255.0, 90.0, 43.0)  # #ff5a2b
C_PLAY1 = (255.0, 179.0, 44.0) # #ffb32c


def grad_mark(u, v):
    # Matches SVG linearGradient x1=18 y1=16 x2=82 y2=84
    t = clamp01(((u - 18.0) * 64.0 + (v - 16.0) * 68.0) / (64.0 * 64.0 + 68.0 * 68.0))
    if t < 0.52:
        return mix3(C_RED, C_MID, t / 0.52)
    return mix3(C_MID, C_AMB, (t - 0.52) / 0.48)


def grad_play(u, v):
    # Matches SVG linearGradient x1=42 y1=58 x2=62 y2=76
    t = clamp01(((u - 42.0) * 20.0 + (v - 58.0) * 18.0) / (20.0 * 20.0 + 18.0 * 18.0))
    return mix3(C_PLAY0, C_PLAY1, t)


def sample_mark(u, v, shape='rounded', show_sprockets=True):
    """
    Evaluate RGBA (0..255 float, alpha 0..1) at normalized coords (u, v) in [0..100].
    shape: 'rounded' | 'square' | 'circle' | 'foreground' (transparent bg, no rim)
    Returns (r, g, b, a, min_edge_dist) where min_edge_dist is distance to nearest sharp edge.
    """
    transparent_bg = shape == 'foreground'
    d_bg = -100.0
    if shape == 'rounded':
        d_bg = sd_rounded_box_exact(u, v, 50.0, 50.0, 50.0, 50.0, 22.0)
        if d_bg > 0.0:
            return 0.0, 0.0, 0.0, 0.0, d_bg
    elif shape == 'circle':
        d_bg = math.hypot(u - 50.0, v - 50.0) - 50.0
        if d_bg > 0.0:
            return 0.0, 0.0, 0.0, 0.0, d_bg

    # Compute foreground mark distances
    d_a = sd_poly(u, v, A_EDGES) - A_RADIUS
    d_p = sd_poly(u, v, PLAY_EDGES) - PLAY_RADIUS
    d_sp = 100.0
    if show_sprockets:
        for sx, sy in SPROCKETS:
            ds = sd_rounded_box_exact(u, v, sx, sy, SPROCKET_HX, SPROCKET_HY, SPROCKET_R)
            if ds < d_sp:
                d_sp = ds

    min_edge = min(abs(d_bg), abs(d_a), abs(d_p), abs(d_sp))

    # Background base + warm inner glow + subtle inner rim
    if not transparent_bg:
        diag = clamp01((u + v) * 0.005)
        r, g, b = mix3(C_BG_TL, C_BG_BR, diag)

        # Radial inner glow centered at (50, 54), radius 48
        gr = math.hypot(u - 50.0, v - 54.0) / 48.0
        if gr < 1.0:
            if gr < 0.55:
                k = gr / 0.55
                gc = mix3(C_GLOW_IN, C_GLOW_MID, k)
                ga = 0.28 + (0.08 - 0.28) * k
            else:
                k = (gr - 0.55) / 0.45
                gc = C_GLOW_MID
                ga = 0.08 * (1.0 - k)
            r += (gc[0] - r) * ga
            g += (gc[1] - g) * ga
            b += (gc[2] - b) * ga

        # Subtle inner rim highlight for rounded/circle icons
        if shape in ('rounded', 'circle'):
            d_rim = abs(d_bg + 1.5) - 0.75
            if abs(d_rim) < min_edge:
                min_edge = abs(d_rim)
            if d_rim <= 0.0:
                rim_a = 0.18 + (0.05 - 0.18) * diag
                rim_c = mix3((255.0, 184.0, 140.0), C_RED, diag)
                r += (rim_c[0] - r) * rim_a
                g += (rim_c[1] - g) * rim_a
                b += (rim_c[2] - b) * rim_a
        a = 1.0
    else:
        # Subtle warm radial inner glow on adaptive foreground too (soft alpha fading to 0)
        gr = math.hypot(u - 50.0, v - 54.0) / 52.0
        if gr < 1.0:
            t_g = 1.0 - gr
            ga = t_g * t_g * 0.24
            gc = mix3(C_GLOW_IN, C_GLOW_MID, gr)
            r, g, b, a = gc[0], gc[1], gc[2], ga
        else:
            r = g = b = a = 0.0

    # Film-frame sprockets
    if show_sprockets and d_sp <= 0.0:
        diag = clamp01((u + v) * 0.005)
        sc = mix3(C_RED, C_AMB, diag)
        sa = 0.32
        if transparent_bg:
            # Porter-Duff source-over on top of subtle glow
            out_a = sa + a * (1.0 - sa)
            if out_a > 1e-6:
                r = (sc[0] * sa + r * a * (1.0 - sa)) / out_a
                g = (sc[1] * sa + g * a * (1.0 - sa)) / out_a
                b = (sc[2] * sa + b * a * (1.0 - sa)) / out_a
            a = out_a
        else:
            r += (sc[0] - r) * sa
            g += (sc[1] - g) * sa
            b += (sc[2] - b) * sa

    # Bold 'A'
    if d_a <= 0.0:
        r, g, b = grad_mark(u, v)
        a = 1.0

    # Play triangle
    if d_p <= 0.0:
        r, g, b = grad_play(u, v)
        a = 1.0

    return r, g, b, a, min_edge


def render_icon(size, shape='rounded', scale=1.0, show_sprockets=True):
    """
    Render a size x size RGBA icon with 4x4 supersampling at all edges
    (and unconditionally for size <= 64).
    scale < 1.0 shrinks the 0..100 mark centered in the canvas (used for Android adaptive foreground).
    """
    out = bytearray(size * size * 4)
    inv_s = 100.0 / (size * scale)
    offset = 50.0 * (1.0 - 1.0 / scale)
    # Margin in 0..100 units within which a pixel might straddle an edge
    edge_margin = 1.15 * inv_s
    always_ss = size <= 64
    sub_offsets = (0.125, 0.375, 0.625, 0.875)

    idx = 0
    for y in range(size):
        vc = (y + 0.5) * inv_s + offset
        for x in range(size):
            uc = (x + 0.5) * inv_s + offset
            if not always_ss:
                r, g, b, a, medge = sample_mark(uc, vc, shape, show_sprockets)
                if medge > edge_margin:
                    if a <= 0.0:
                        idx += 4
                        continue
                    out[idx] = int(r + 0.5)
                    out[idx + 1] = int(g + 0.5)
                    out[idx + 2] = int(b + 0.5)
                    out[idx + 3] = int(a * 255.0 + 0.5)
                    idx += 4
                    continue

            # 4x4 supersampling with premultiplied alpha averaging
            sr = sg = sb = sa = 0.0
            for oy in sub_offsets:
                v = (y + oy) * inv_s + offset
                for ox in sub_offsets:
                    u = (x + ox) * inv_s + offset
                    pr, pg, pb, pa, _ = sample_mark(u, v, shape, show_sprockets)
                    sr += pr * pa
                    sg += pg * pa
                    sb += pb * pa
                    sa += pa
            if sa > 1e-6:
                inv_a = 1.0 / sa
                out[idx] = int(sr * inv_a + 0.5)
                out[idx + 1] = int(sg * inv_a + 0.5)
                out[idx + 2] = int(sb * inv_a + 0.5)
                out[idx + 3] = int((sa / 16.0) * 255.0 + 0.5)
            idx += 4
    return encode_png(size, size, out)


# --- Geometric vector font for TV Banner ("Absolute Cinema") ---

TAU = 2.0 * math.pi


def seg_dist(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    l2 = dx * dx + dy * dy
    if l2 <= 1e-12:
        return math.hypot(px - ax, py - ay)
    t = ((px - ax) * dx + (py - ay) * dy) / l2
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return math.hypot(px - (ax + dx * t), py - (ay + dy * t))


def arc_dist(px, py, cx, cy, r, a0_deg, a1_deg):
    # Angles in degrees, clockwise in screen coords (+y down): 0=right, 90=down, 180=left, 270=up
    dx, dy = px - cx, py - cy
    if a1_deg - a0_deg >= 359.9:
        return abs(math.hypot(dx, dy) - r)
    ang = math.degrees(math.atan2(dy, dx))
    # Shift ang into [a0_deg, a0_deg + 360)
    while ang < a0_deg:
        ang += 360.0
    while ang >= a0_deg + 360.0:
        ang -= 360.0
    if ang <= a1_deg:
        return abs(math.hypot(dx, dy) - r)
    r0 = math.radians(a0_deg)
    r1 = math.radians(a1_deg)
    d0 = math.hypot(px - (cx + r * math.cos(r0)), py - (cy + r * math.sin(r0)))
    d1 = math.hypot(px - (cx + r * math.cos(r1)), py - (cy + r * math.sin(r1)))
    return d0 if d0 < d1 else d1


# Glyphs defined in [0..w] x [0..1] (cap-height 0.07..0.93, x-height 0.39..0.93)
GLYPHS = {
    'A': (0.78, [
        ('L', 0.08, 0.93, 0.39, 0.07),
        ('L', 0.39, 0.07, 0.70, 0.93),
        ('L', 0.20, 0.66, 0.58, 0.66),
    ]),
    'b': (0.66, [
        ('L', 0.09, 0.07, 0.09, 0.93),
        ('A', 0.36, 0.66, 0.27, 0.0, 360.0),
    ]),
    's': (0.60, [
        ('A', 0.27, 0.525, 0.135, 95.0, 335.0),
        ('L', 0.26, 0.660, 0.32, 0.665),
        ('A', 0.31, 0.795, 0.135, 275.0, 515.0),
    ]),
    'o': (0.66, [
        ('A', 0.33, 0.66, 0.27, 0.0, 360.0),
    ]),
    'l': (0.22, [
        ('L', 0.11, 0.07, 0.11, 0.93),
    ]),
    'u': (0.62, [
        ('L', 0.10, 0.39, 0.10, 0.72),
        ('A', 0.31, 0.72, 0.21, 0.0, 180.0),
        ('L', 0.52, 0.39, 0.52, 0.93),
    ]),
    't': (0.42, [
        ('L', 0.18, 0.19, 0.18, 0.80),
        ('A', 0.31, 0.80, 0.13, 90.0, 180.0),
        ('L', 0.06, 0.39, 0.35, 0.39),
    ]),
    'e': (0.64, [
        ('A', 0.32, 0.66, 0.27, 38.0, 360.0),
        ('L', 0.06, 0.66, 0.59, 0.66),
    ]),
    'C': (0.82, [
        ('A', 0.48, 0.50, 0.43, 42.0, 318.0),
    ]),
    'i': (0.22, [
        ('L', 0.11, 0.39, 0.11, 0.93),
        ('D', 0.11, 0.16, 0.015),
    ]),
    'n': (0.62, [
        ('L', 0.10, 0.39, 0.10, 0.93),
        ('A', 0.31, 0.60, 0.21, 180.0, 360.0),
        ('L', 0.52, 0.60, 0.52, 0.93),
    ]),
    'm': (0.96, [
        ('L', 0.10, 0.39, 0.10, 0.93),
        ('A', 0.29, 0.58, 0.19, 180.0, 360.0),
        ('L', 0.48, 0.58, 0.48, 0.93),
        ('A', 0.67, 0.58, 0.19, 180.0, 360.0),
        ('L', 0.86, 0.58, 0.86, 0.93),
    ]),
    'a': (0.66, [
        ('A', 0.30, 0.66, 0.27, 0.0, 360.0),
        ('L', 0.57, 0.39, 0.57, 0.93),
    ]),
}


def layout_word(word, x0, y0, height, tracking=0.07):
    # Pre-transforms each glyph into pixel-space primitives with bounding box
    items = []
    cursor = x0
    for ch in word:
        w, prims = GLYPHS[ch]
        gx0 = cursor
        gx1 = cursor + w * height
        t_prims = []
        for p in prims:
            kind = p[0]
            if kind == 'L':
                t_prims.append(('L', cursor + p[1] * height, y0 + p[2] * height, cursor + p[3] * height, y0 + p[4] * height))
            elif kind == 'A':
                t_prims.append(('A', cursor + p[1] * height, y0 + p[2] * height, p[3] * height, p[4], p[5]))
            elif kind == 'D':
                t_prims.append(('D', cursor + p[1] * height, y0 + p[2] * height, p[3] * height))
        items.append((gx0 - height * 0.18, gx1 + height * 0.18, y0 - height * 0.15, y0 + height * 1.15, t_prims))
        cursor += (w + tracking) * height
    return items, cursor - tracking * height


def word_dist(px, py, items):
    best = 1e9
    for bx0, bx1, by0, by1, prims in items:
        if px < bx0 or px > bx1 or py < by0 or py > by1:
            continue
        for p in prims:
            kind = p[0]
            if kind == 'L':
                d = seg_dist(px, py, p[1], p[2], p[3], p[4])
            elif kind == 'A':
                d = arc_dist(px, py, p[1], p[2], p[3], p[4], p[5])
            else:
                d = math.hypot(px - p[1], py - p[2]) - p[3]
            if d < best:
                best = d
    return best


def render_tv_banner():
    w, h = 320, 180
    out = bytearray(w * h * 4)

    # Icon mark placement on left
    icon_sz = 104.0
    ix0, iy0 = 26.0, 38.0
    inv_icon = 100.0 / icon_sz

    # Two-line wordmark on right
    tx = 148.0
    line1_h = 26.0
    line2_h = 26.0
    word1, w1_end = layout_word('Absolute', tx, 52.0, line1_h, tracking=0.065)
    word2, w2_end = layout_word('Cinema', tx, 90.0, line2_h, tracking=0.075)
    stroke1 = line1_h * 0.078  # half-stroke radius
    stroke2 = line2_h * 0.078

    # Subtle accent bar below "Cinema"
    bar_x0, bar_x1, bar_y0, bar_y1 = tx + 2.0, tx + 64.0, 124.0, 127.0
    bar_cx, bar_cy = (bar_x0 + bar_x1) * 0.5, (bar_y0 + bar_y1) * 0.5
    bar_hx, bar_hy = (bar_x1 - bar_x0) * 0.5, (bar_y1 - bar_y0) * 0.5

    sub_offsets = (0.125, 0.375, 0.625, 0.875)

    def sample_banner(px, py):
        # Rich dark cinema backdrop with warm spotlight behind the icon
        t_bg = clamp01((px / w) * 0.75 + (py / h) * 0.25)
        r, g, b = mix3((22.0, 16.0, 26.0), (8.0, 8.0, 13.0), t_bg)

        # Warm cinematic spotlight behind left icon mark
        dist_spot = math.hypot((px - 80.0) * 0.85, py - 92.0) / 115.0
        if dist_spot < 1.0:
            ga = (1.0 - dist_spot) * (1.0 - dist_spot) * 0.24
            r += (255.0 - r) * ga
            g += (78.0 - g) * ga
            b += (42.0 - b) * ga

        # Subtle film-edge vignette top/bottom
        vy = abs(py - 90.0) / 90.0
        if vy > 0.72:
            vg = ((vy - 0.72) / 0.28) * 0.28
            r *= 1.0 - vg
            g *= 1.0 - vg
            b *= 1.0 - vg

        # Composite left icon mark
        if ix0 - 1.0 <= px <= ix0 + icon_sz + 1.0 and iy0 - 1.0 <= py <= iy0 + icon_sz + 1.0:
            u = (px - ix0) * inv_icon
            v = (py - iy0) * inv_icon
            mr, mg, mb, ma, _ = sample_mark(u, v, shape='rounded', show_sprockets=True)
            if ma > 0.0:
                r += (mr - r) * ma
                g += (mg - g) * ma
                b += (mb - b) * ma

        # Word 1: "Absolute" in crisp bright white
        d1 = word_dist(px, py, word1) - stroke1
        if d1 <= 0.0:
            r, g, b = 247.0, 247.0, 252.0

        # Word 2: "Cinema" in warm brand gradient
        d2 = word_dist(px, py, word2) - stroke2
        if d2 <= 0.0:
            tg = clamp01((px - tx) / max(1.0, w2_end - tx))
            r, g, b = mix3(C_RED, C_AMB, tg)

        # Accent bar below "Cinema"
        db = sd_rounded_box_exact(px, py, bar_cx, bar_cy, bar_hx, bar_hy, 1.4)
        if db <= 0.0:
            tb = clamp01((px - bar_x0) / (bar_x1 - bar_x0))
            bc = mix3(C_RED, C_AMB, tb)
            ba = 0.85
            r += (bc[0] - r) * ba
            g += (bc[1] - g) * ba
            b += (bc[2] - b) * ba

        return r, g, b

    idx = 0
    for y in range(h):
        for x in range(w):
            # Fast-path check: only supersample inside icon, text, or bar regions
            in_icon = (ix0 - 2.0 <= x <= ix0 + icon_sz + 2.0 and iy0 - 2.0 <= y <= iy0 + icon_sz + 2.0)
            in_text = (tx - 6.0 <= x <= max(w1_end, w2_end) + 6.0 and 48.0 <= y <= 134.0)
            if not (in_icon or in_text):
                r, g, b = sample_banner(x + 0.5, y + 0.5)
                out[idx] = int(r + 0.5)
                out[idx + 1] = int(g + 0.5)
                out[idx + 2] = int(b + 0.5)
                out[idx + 3] = 255
                idx += 4
                continue

            sr = sg = sb = 0.0
            for oy in sub_offsets:
                py = y + oy
                for ox in sub_offsets:
                    pr, pg, pb = sample_banner(x + ox, py)
                    sr += pr
                    sg += pg
                    sb += pb
            out[idx] = int(sr / 16.0 + 0.5)
            out[idx + 1] = int(sg / 16.0 + 0.5)
            out[idx + 2] = int(sb / 16.0 + 0.5)
            out[idx + 3] = 255
            idx += 4

    return encode_png(w, h, out)


# --- Generate all targets ---

def main():
    cache = {}

    def get_icon(size, shape='rounded', scale=1.0, show_sprockets=True):
        key = (size, shape, scale, show_sprockets)
        if key not in cache:
            cache[key] = render_icon(size, shape=shape, scale=scale, show_sprockets=show_sprockets)
        return cache[key]

    # 1. Windows multi-size ICO (16, 24, 32, 48, 64, 128, 256) built from PNGs
    ico_sizes = (16, 24, 32, 48, 64, 128, 256)
    ico_entries = [
        (sz, get_icon(sz, shape='rounded', show_sprockets=(sz >= 24)))
        for sz in ico_sizes
    ]
    write_file(os.path.join(ROOT, 'tools', 'absolute-cinema.ico'), encode_ico(ico_entries))

    # 2. Android launcher icons (standard, round, adaptive foreground inside 66% safe zone)
    res = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')
    for folder, size in [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]:
        write_file(os.path.join(res, f'mipmap-{folder}', 'ic_launcher.png'), get_icon(size, shape='rounded'))
        write_file(os.path.join(res, f'mipmap-{folder}', 'ic_launcher_round.png'), get_icon(size, shape='circle'))
        fg = int(size * 108 / 48)
        # 66dp safe zone out of 108dp = 61.1%; scale=0.60 keeps entire mark + sprockets strictly inside
        write_file(
            os.path.join(res, f'mipmap-{folder}', 'ic_launcher_foreground.png'),
            get_icon(fg, shape='foreground', scale=0.60),
        )

    # 3. Android TV banner (320x180)
    write_file(os.path.join(res, 'drawable', 'tv_banner.png'), render_tv_banner())

    # 4. PWA & Apple touch icons (as referenced in public/manifest.webmanifest & index.html)
    pub = os.path.join(ROOT, 'public')
    write_file(os.path.join(pub, 'icon-180.png'), get_icon(180, shape='square'))
    write_file(os.path.join(pub, 'icon-192.png'), get_icon(192, shape='rounded'))
    # icon-512.png is also declared purpose="maskable" in manifest.webmanifest:
    # full-bleed square with mark scaled slightly (0.86) so maskable crops never clip it
    write_file(os.path.join(pub, 'icon-512.png'), get_icon(512, shape='square', scale=0.88))

    print('Absolute Cinema icons generated successfully.')


if __name__ == '__main__':
    main()
