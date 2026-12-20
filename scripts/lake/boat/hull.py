"""Hull, deck cap, cockpit liner and floor."""

STERN = -3.7  # foot of the transom
LENGTH = 7.65  # transom to the tip of the nose
NOSE = STERN + LENGTH
FLOOR_Z = 0.18
KEEL = -0.41
STEM_RAKE = 1.15  # rise over run of the stem: about 41 degrees off vertical, so the nose overhangs the forefoot
FOREFOOT = 0.1  # how round the turn from stem into keel is (larger is rounder)


def station_y(t):
    return STERN + LENGTH * t


def t_of(y):
    return (y - STERN) / LENGTH


def half_beam(t):
    """Half the width at the rub rail: full amidships, quarters that round
    in at the transom, and a full bow in plan, like a bullet: it holds its
    beam well forward of the windshield, then curves in ever faster to a
    fine stem, with no blunt face across the front. (A straight taper from
    amidships made a wedge, far narrower forward than a real bowrider; and
    photos from dead ahead show the real deck still close to full beam at
    the bow seats, so the curve is held late.)"""
    if t < 0.42:
        b = 1.295 - 0.095 * (1 - t / 0.42) ** 2
    elif t < 0.6:
        b = 1.295
    else:
        # Traced from a photo taken dead ahead: full beam is carried to
        # within about 3 m of the nose, then the shoulders round in.
        b = 1.295 * max(0.0, 1 - ((t - 0.6) / 0.4) ** 2.2)
    return b * (1 - 0.07 * (1 - smoothstep(0, 0.05, t)) ** 2)


def rail(t):
    """The sheer runs nearly level through the cockpit, then sweeps gently
    up over the forward third so the bow stands proud of the cockpit. The
    rub rail sits low on the side, under a deep white deck cap."""
    # Aft of amidships the sheer sweeps down to the stern: traced from a
    # side-on photo, the topsides are only 70% as tall at the transom.
    aft = 0.2 * (1 - smoothstep(0.0, 0.45, t)) ** 1.6
    return 0.8 - 0.02 * t + 0.16 * smoothstep(0.5, 1.0, t) ** 1.4 - aft


def centre(t):
    """Height of the hull's centreline: the keel aft, and at the bow a
    raked stem that runs down and aft from the nose and curves into the
    keel through a rounded forefoot."""
    stem = rail(t) - STEM_RAKE * LENGTH * (1 - t)
    # The keel lifts steadily over the forward two-thirds to a shallow
    # forefoot (fitted to traces of side-on and dead-ahead photos).
    keel = KEEL + 0.55 * smoothstep(0.3, 1.0, t) ** 1.3
    z = 0.5 * (keel + stem + math.sqrt((keel - stem) ** 2 + FOREFOOT))
    return min(z, rail(t) - 1e-4)


def stem_y(z):
    """Where the stem crosses height z."""
    lo, hi = 0.6, 1.0
    for _ in range(40):
        mid = (lo + hi) / 2
        lo, hi = (mid, hi) if centre(mid) < z else (lo, mid)
    return station_y(hi)


def chine_line(t):
    return -0.01 + 0.4 * smoothstep(0.3, 1.0, t)


def stem_fade(t):
    """1 along the hull, falling to 0 two-thirds of the way up the stem,
    where the chine and stripe run into it (read off both photos). The white bottom and the stripe both end
    there, so the topsides carry their colour right to the stem."""
    return clamp((0.69 - centre(t)) / 0.2, 0.0, 1.0)


def spline(t, pts):
    """A smooth curve through (t, value) pairs (Catmull-Rom)."""
    if t <= pts[0][0]:
        return pts[0][1]
    if t >= pts[-1][0]:
        return pts[-1][1]
    i = max(k for k in range(len(pts) - 1) if pts[k][0] <= t)
    (t1, v1), (t2, v2) = pts[i], pts[i + 1]
    t0, v0 = pts[i - 1] if i > 0 else (2 * t1 - t2, 2 * v1 - v2)
    t3, v3 = pts[i + 2] if i + 2 < len(pts) else (2 * t2 - t1, 2 * v2 - v1)
    m1, m2 = (v2 - v0) / (t2 - t0), (v3 - v1) / (t3 - t1)
    h = t2 - t1
    u = (t - t1) / h
    return (
        (2 * u**3 - 3 * u**2 + 1) * v1
        + (u**3 - 2 * u**2 + u) * h * m1
        + (-2 * u**3 + 3 * u**2) * v2
        + (u**3 - u**2) * h * m2
    )


# Height of the line where the black topsides end, and the width of the
# stripe under it, both read off a side-on photo station by station.
PAINT_LINE = [(0.0, 0.2), (0.1, 0.211), (0.3, 0.236), (0.4, 0.243), (0.5, 0.265), (0.6, 0.293), (0.7, 0.342), (0.8, 0.391), (0.85, 0.438), (0.9, 0.53), (0.93, 0.6), (0.96, 0.67), (1.0, 0.72)]
STRIPE_WIDTH = [(0.0, 0.095), (0.4, 0.088), (0.5, 0.078), (0.6, 0.055), (0.7, 0.038), (0.8, 0.022), (1.0, 0.018)]


def stripe(t):
    """Bottom and top of the red stripe. It runs low and wide aft, then
    sweeps up toward the bow in one curve, thinning as it goes, and meets the
    stem about two-thirds of the way up (the last stretch is read off a
    photo taken dead ahead)."""
    top = min(spline(t, PAINT_LINE), rail(t) - 0.05)
    width = curve_linear(t, STRIPE_WIDTH) * stem_fade(t)
    return top - width, top


def curve_linear(t, pts):
    for (t0, v0), (t1, v1) in zip(pts, pts[1:]):
        if t <= t1:
            return v0 + (v1 - v0) * clamp((t - t0) / (t1 - t0), 0, 1)
    return pts[-1][1]


def chine_z(t):
    zc = centre(t)
    # The chine climbs toward the bow, so from dead ahead the bottom is a
    # fine V under wide, flared shoulders (fitted to a traced photo); it
    # stays under the stripe, and rides just above the stem at the nose.
    line = min(chine_line(t), stripe(t)[0] - 0.02)
    return max(line, zc + (rail(t) - zc) * 0.06)


def chine_w(t):
    # The bottom narrows well ahead of the sheer, so the full bow flares
    # out above a fine entry instead of standing as a flat slab.
    return half_beam(t) * (0.9 - 0.54 * smoothstep(0.6, 0.97, t)) * (0.03 + 0.97 * stem_fade(t))


def topside_w(t, z):
    zch = chine_z(t)
    h = rail(t) - zch
    f = clamp((z - zch) / h, 0, 1) if h > 1e-6 else 1.0
    flare = smoothstep(0.45, 0.95, t)
    tumble = 1 - smoothstep(0.0, 0.35, t)
    wc = chine_w(t)
    # Convex and tucked in aft; forward the sides turn concave, flaring
    # out to the rail from a narrow chine.
    return wc + (half_beam(t) - wc) * f ** (0.75 + 0.8 * flare) - 0.05 * tumble * f**5


def hull_half(t):
    """Keel to rub rail on one side, as (half-width, height) pairs."""
    b, r, zc, zch, wc = half_beam(t), rail(t), centre(t), chine_z(t), chine_w(t)
    h = r - zch
    s0, s1 = stripe(t)
    s0 = clamp(s0, zch + 0.012 * min(1.0, h / 0.2), r - 0.12 * h)
    s1 = clamp(s1, s0 + 0.002, r - 0.06 * h)
    rows = [(zch + s0) / 2, s0, s1] + [s1 + (r - s1) * f for f in (0.2, 0.4, 0.6, 0.8, 1.0)]
    k = min(1.0, b / 0.12)
    wr = topside_w(t, r)
    flat = min(0.07, wc * 0.3)
    return (
        [(0.0, zc), (wc * 0.5, zc + (zch - zc) * 0.54), (wc - flat, zch - 0.012 * k), (wc, zch)]
        + [(topside_w(t, z), z) for z in rows]
        + [(wr + 0.022 * k, r - 0.025 * k), (wr + 0.03 * k, r + 0.003 * k), (wr + 0.018 * k, r + 0.03 * k)]
    )


HALF = 15  # points in hull_half


TRANSOM_LEAN = 0.41  # how far forward the transom's top stands of its foot
TRANSOM_LIP = 0.22  # the deck corner overhangs the top of the transom by this
TRANSOM_Z0 = 0.15  # upright below here, then leaning


def rake(t):
    """The transom leans forward as it rises."""
    return TRANSOM_LEAN * (1 - smoothstep(0.0, 0.1, t))


def hull_y(t, z):
    """Traced from a side-on photo: the hull runs furthest aft low down,
    at the stripe. Above that the side's aft edge cuts up and forward at
    about 45 degrees, and just under the rub rail it steps back aft, so
    the rail and deck corner overhang the notch."""
    k, r = rake(t), rail(t)
    lean = clamp((z - TRANSOM_Z0) / (r - 0.1 - TRANSOM_Z0), 0, 1)
    lip = smoothstep(r - 0.1, r - 0.02, z)
    return station_y(t) + k * lean - k * (TRANSOM_LIP / TRANSOM_LEAN) * lip


STATIONS = sorted(
    {round(i / 64, 5) for i in range(65)}
    | {0.008, 0.02, 0.035, 0.2, 0.62, 0.89, 0.895, 0.9, 0.97, 0.98, 0.985, 0.99, 0.995}
    # Close stations down the raked stem, so the paint lines cross it in
    # short steps instead of tall slivers.
    | {round(0.84 + i / 256, 5) for i in range(41)}
)


def hull_ring(t):
    half = hull_half(t)
    port = [(-x, hull_y(t, z), z) for x, z in reversed(half)]
    return port + [(x, hull_y(t, z), z) for x, z in half[1:]]


HULL_RINGS = [hull_ring(t) for t in STATIONS]


def hull_material(i, j):
    # Segment index counted from the keel outward, the same on both sides.
    k = (HALF - 2) - j if j < HALF - 1 else j - (HALF - 1)
    if k >= 11:
        return 3  # rub rail
    # Paint by row: the stripe is its own row of the mesh, so its edges
    # run clean along the hull right up to the stem.
    if k <= 4:
        return 1  # bottom and lower topsides: white
    if k == 5:
        return 2  # the stripe
    return 0  # black topsides


loft("hull", HULL_RINGS, [HULL, WHITE, STRIPE, CHROME], hull_material, flip=True)

# The transom is folded (upright, leaning, then the notch under the rail),
# so it is built as strips across the boat, not one flat face.
bm = bmesh.new()
half = hull_half(0)
rows = [(bm.verts.new((-x, hull_y(0, z), z)), bm.verts.new((x, hull_y(0, z), z))) if x > 1e-6 else (bm.verts.new((0.0, hull_y(0, z), z)),) for x, z in half]
for a, b in zip(rows, rows[1:]):
    face = bm.faces.new(list(a) + list(reversed(b)))
    face.normal_update()
    if face.normal.y > 0:
        face.normal_flip()
new_object("transom", bm, [WHITE])


def bottom_z(t, x):
    pts = hull_half(t)[:3]
    for (x0, z0), (x1, z1) in zip(pts, pts[1:]):
        if x <= x1:
            return z0 + (z1 - z0) * (x - x0) / max(x1 - x0, 1e-6)
    return pts[-1][1]


# Lifting strakes: two ridges a side along the bottom.
for side in (-1, 1):
    for frac in (0.36, 0.68):
        rings = []
        for i in range(41):
            t = 0.72 * i / 40
            fade = 1 - smoothstep(0.5, 0.72, t)
            x = chine_w(t) * frac
            ring = []
            for dx, drop in ((-0.05, 0.001), (0.0, 0.001 + 0.024 * fade), (0.006, 0.001)):
                z = bottom_z(t, x + dx) - drop
                ring.append((side * (x + dx), hull_y(t, z), z))
            rings.append(ring)
        loft(f"strake-{side}-{frac}", rings, [WHITE], flip=side < 0)

# ── Deck cap, liner and floor ────────────────────────────────────────

COCKPIT = (0.2, 0.915)  # open from here to here


def cap(t):
    """How far the white deck stands above the rub rail."""
    c = curve(t, [(0.0, 0.27), (0.2, 0.29), (0.62, 0.29), (0.82, 0.23), (0.95, 0.15), (1.0, 0.08)])
    # Over the last metre and a bit the aft deck rolls down in an arc to
    # the stern corner.
    u = clamp(t / 0.16, 0, 1)
    return c * max(0.08, math.sqrt(1 - (1 - u) ** 2))


def coam(t):
    return rail(t) + cap(t)


def gunwale_w(t):
    return 0.26 - 0.06 * smoothstep(0.6, 0.8, t)


def liner(t):
    """Half-width of the cockpit opening; its forward end is rounded."""
    w = half_beam(t) - gunwale_w(t)
    end = COCKPIT[1] - 0.003
    if t > 0.8:
        w0 = half_beam(0.8) - gunwale_w(0.8)
        w = min(w, w0 * math.sqrt(max(0.0, 1 - ((t - 0.8) / (end - 0.8)) ** 2)))
    return max(w, 0.0)


def floor(t):
    """Level aft; rising in the bow, where the hull's bottom comes up."""
    return max(FLOOR_Z, chine_z(t) + 0.06)


def deck_half(t, kind, starboard):
    b, r, c = half_beam(t), rail(t), cap(t)
    k = min(1.0, b / 0.12)
    w = topside_w(t, r)
    # A deep cap that stands nearly upright off the rub rail, then rolls in.
    edge = [(w, r + 0.035 * k), (w - 0.02 * k, r + 0.62 * c + 0.02 * k), (w - 0.09 * k, r + 0.94 * c + 0.005 * k)]
    top = r + c
    if kind == "open":
        inner = liner(t)
        foot = max(min(inner - 0.015, chine_w(t) - 0.03), 0.0)
        return edge + [
            (inner + 0.04, top),
            (inner, top - 0.03),
            (foot, floor(t)),
            (foot * 0.5, floor(t)),
            (0.0, floor(t)),
        ]
    if kind == "aft" and starboard:
        # The walk-through: a step let into the deck beside the sun pad.
        step = min(r + 0.02, top - 0.004)
        return edge + [(w - 0.19, top), (w - 0.21, step), (0.56, step), (0.53, top), (0.0, top)]
    if kind == "aft":
        return edge + [(w - 0.2, top), (w - 0.26, top), (w - 0.3, top), (w * 0.4, top), (0.0, top)]
    # Foredeck: closed and gently crowned.
    return [
        (w * f, r + 0.035 * k + c * g + 0.025 * k * (1 - f * f))
        for f, g in zip((1, 0.96, 0.86, 0.7, 0.5, 0.3, 0.15, 0), (0, 0.55, 0.9, 1, 1, 1, 1, 1))
    ]


def deck_ring(t, kind):
    port = deck_half(t, kind, False)
    starboard = deck_half(t, kind, True)
    return [(-x, hull_y(t, z), z) for x, z in port] + [(x, hull_y(t, z), z) for x, z in reversed(starboard[:-1])]


deck_rings, deck_kinds = [], []
for t in STATIONS:
    if t < COCKPIT[0] - 1e-6:
        kinds = ["aft"]
    elif abs(t - COCKPIT[0]) < 1e-6:
        kinds = ["aft", "open"]
    elif t < COCKPIT[1] - 1e-6:
        kinds = ["open"]
    elif abs(t - COCKPIT[1]) < 1e-6:
        kinds = ["open", "fore"]
    else:
        kinds = ["fore"]
    for kind in kinds:
        deck_rings.append(deck_ring(t, kind))
        deck_kinds.append(kind)


def deck_material(i, j):
    k = j if j < 7 else 13 - j
    both = (deck_kinds[i], deck_kinds[i + 1])
    if both == ("open", "open") and k in (5, 6):
        return 1
    if both == ("aft", "aft") and j >= 7 and k == 4:
        return 2
    return 0


loft("deck", deck_rings, [WHITE, FLOOR, NONSKID], deck_material)

# Close the deck cap above the transom.
bm = bmesh.new()
face = bm.faces.new([bm.verts.new(p) for p in deck_ring(0, "aft")])
face.normal_update()
if face.normal.y > 0:
    face.normal_flip()
new_object("transom-cap", bm, [WHITE])
