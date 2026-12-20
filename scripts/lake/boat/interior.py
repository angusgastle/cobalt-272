"""Consoles, helm, seats, lounge, bow cockpit and fittings."""

WALK = 0.3  # half the width of the walkway between the consoles
# The consoles run from here to here, and the windshield stands on their
# forward end, close to amidships, which leaves a long bow cockpit. They
# are shallow: photos from the cockpit put the wheel right under the
# glass, with open floor between the dash and the seats.
con_y0, con_y1 = 0.55, 1.1
CON_T = t_of((con_y0 + con_y1) / 2)
con_out = liner(CON_T)
con_top = coam(CON_T) + 0.06
con_w = con_out - WALK + 0.03
helm_x = WALK + (con_out - WALK) / 2
FL = FLOOR_Z

# ── Consoles ─────────────────────────────────────────────────────────

for side in (-1, 1):
    x = side * (WALK + con_w / 2)
    box(f"console-{side}", (x, (con_y0 + con_y1) / 2, (FL + con_top) / 2), (con_w, con_y1 - con_y0, con_top - FL), WHITE, 0.08, 4)
    # A padded brow along the aft edge.
    pillow(f"console-brow-{side}", (x, con_y0 + 0.14, con_top + 0.005), (con_w + 0.02, 0.36, 0.15), DASH, 0.55, 0.8)
    disc(f"cup-{side}", (side * (con_out - 0.09), con_y1 - 0.12, con_top + 0.001), 0.045, 0.01, RUBBER, "Z")
    torus(f"cup-ring-{side}", (side * (con_out - 0.09), con_y1 - 0.12, con_top + 0.006), 0.046, 0.006, CHROME, segments=18, sides=6)

# Helm: a raked wood panel under the brow, with gauges in chrome bezels.
PANEL_TILT = (math.radians(-24), 0, 0)
panel_m = Euler(PANEL_TILT).to_matrix()
panel_c = Vector((helm_x, con_y0 - 0.005, con_top - 0.2))


def on_panel(dx, dz, proud=0.02):
    return tuple(panel_c + panel_m @ Vector((dx, -proud, dz)))


box("dash-surround", tuple(panel_c + panel_m @ Vector((0, 0.01, 0))), (con_w - 0.02, 0.05, 0.34), DASH, 0.02, 2, PANEL_TILT)
box("dash-panel", on_panel(0, 0.01, 0.018), (con_w - 0.1, 0.012, 0.25), WOOD, 0.008, 2, PANEL_TILT)
gauges = [(-0.07, 0.045, 0.058), (0.07, 0.045, 0.058), (-0.2, 0.07, 0.03), (0.2, 0.07, 0.03), (-0.2, -0.0, 0.03), (0.2, -0.0, 0.03)]
for k, (dx, dz, r) in enumerate(gauges):
    disc(f"gauge-bezel-{k}", on_panel(dx, dz, 0.028), r, 0.014, CHROME, "Y", 20, PANEL_TILT)
    disc(f"gauge-face-{k}", on_panel(dx, dz, 0.034), r * 0.82, 0.006, RUBBER, "Y", 20, PANEL_TILT)
for k in range(7):
    box(f"switch-{k}", on_panel(-0.18 + k * 0.06, -0.085, 0.028), (0.03, 0.012, 0.02), RUBBER, 0.004, 1, PANEL_TILT)

WHEEL_TILT = (math.radians(66), 0, 0)
wheel_m = Euler(WHEEL_TILT).to_matrix()
# The wheel stands high, its rim just over the dash (measured from two
# photos taken from the aft cockpit).
wheel_c = Vector((helm_x, con_y0 - 0.15, con_top - 0.09))
torus("wheel-rim", tuple(wheel_c), 0.18, 0.017, RUBBER, rot=WHEEL_TILT, segments=36)
disc("wheel-hub", tuple(wheel_c), 0.05, 0.035, CHROME, "Z", 18, WHEEL_TILT)
for k in range(3):
    a = math.radians(90 + k * 120)
    tip = wheel_c + wheel_m @ Vector((math.cos(a) * 0.172, math.sin(a) * 0.172, 0))
    tube(f"wheel-spoke-{k}", [tuple(wheel_c), tuple(tip)], 0.01, CHROME, 8, 2.6)
tube("wheel-column", [tuple(wheel_c), on_panel(0, 0.03, -0.02)], 0.032, RUBBER, 10)
# Throttle on the starboard coaming.
throttle_x = con_out - 0.05
THROTTLE_Y = -0.05  # within reach of the seat, not hung off the dash
pillow("throttle-base", (throttle_x + 0.03, THROTTLE_Y, con_top - 0.2), (0.06, 0.2, 0.12), RUBBER, 0.6)
tube("throttle-lever", [(throttle_x, THROTTLE_Y, con_top - 0.18), (throttle_x, THROTTLE_Y + 0.08, con_top - 0.01)], 0.013, CHROME, 8)
pillow("throttle-knob", (throttle_x, THROTTLE_Y + 0.085, con_top + 0.005), (0.04, 0.05, 0.06), RUBBER, 0.8)

# Passenger side: glovebox door and a grab handle.
box("glovebox", (-helm_x, con_y0 - 0.003, con_top - 0.3), (con_w - 0.16, 0.012, 0.2), DASH, 0.02, 2)
disc("glovebox-latch", (-helm_x, con_y0 - 0.012, con_top - 0.24), 0.018, 0.008, CHROME, "Y", 12)
tube(
    "grab-rail",
    smooth_path([(-helm_x - 0.16, con_y0 - 0.02, con_top - 0.12), (-helm_x - 0.14, con_y0 - 0.07, con_top - 0.11), (-helm_x + 0.14, con_y0 - 0.07, con_top - 0.11), (-helm_x + 0.16, con_y0 - 0.02, con_top - 0.12)], 4),
    0.011,
    CHROME,
    8,
)
# A locker hatch in the floor between the seats.
HATCH_Y = -0.95
for dx, dy, sx, sy in ((0, -0.45, 0.5, 0.012), (0, 0.45, 0.5, 0.012), (-0.25, 0, 0.012, 0.9), (0.25, 0, 0.012, 0.9)):
    box(f"hatch-{dx}-{dy}", (dx, HATCH_Y + dy, FL + 0.002), (sx, sy, 0.004), RUBBER, 0, 1)
disc("hatch-pull", (0, HATCH_Y + 0.35, FL + 0.003), 0.03, 0.006, CHROME, "Z", 14)

# ── Bucket seats ─────────────────────────────────────────────────────


def seat_back_ring(cx, y_back, z, width, wrap, thick):
    """One level of a wrap-around seat back: a C in plan, open forward."""
    outer, inner = [], []
    n = 12
    for k in range(n + 1):
        a = -math.pi / 2 + math.pi * k / n
        sx, cy = signed_power(math.sin(a), 0.75), signed_power(math.cos(a), 0.6)
        outer.append((cx + width * sx, y_back + wrap * (1 - cy), z))
        inner.append((cx + (width - thick) * sx, y_back + thick + (wrap - thick * 0.4) * (1 - cy), z))
    return outer + list(reversed(inner))


def bucket_seat(name, cx, cy):
    tube(f"{name}-post", [(cx, cy, FL), (cx, cy, FL + 0.3)], 0.05, CHROME, 12)
    disc(f"{name}-foot", (cx, cy, FL + 0.01), 0.15, 0.02, CHROME, "Z", 20)
    pillow(f"{name}-pan", (cx, cy + 0.01, FL + 0.35), (0.58, 0.56, 0.13), CREAM, 0.5, 0.7)
    pillow(f"{name}-cushion", (cx, cy + 0.0, FL + 0.44), (0.4, 0.46, 0.13), CREAM, 0.4, 0.6)
    for wing in (-1, 1):
        pillow(f"{name}-side-{wing}", (cx + wing * 0.235, cy - 0.01, FL + 0.47), (0.12, 0.5, 0.18), CREAM, 0.6, 0.8)
    pillow(f"{name}-bolster", (cx, cy + 0.25, FL + 0.48), (0.54, 0.17, 0.15), CREAM, 0.7, 0.9)
    # The back: a shell that wraps the sitter and leans aft as it rises.
    levels = [
        # height, half-width, wrap forward, thickness
        (0.4, 0.27, 0.3, 0.085),
        (0.55, 0.29, 0.3, 0.09),
        (0.72, 0.29, 0.24, 0.09),
        (0.9, 0.27, 0.16, 0.085),
        (1.04, 0.24, 0.1, 0.08),
        (1.12, 0.2, 0.075, 0.07),
        (1.15, 0.15, 0.06, 0.05),
    ]
    rings = [seat_back_ring(cx, cy - 0.3 - (h - 0.4) * 0.2, FL + h, w, d, th) for h, w, d, th in levels]
    loft(f"{name}-back", rings, [TAN, CREAM], lambda i, j: 0 if (j < 12 and i < 4) else 1, closed=True, caps=(True, True), smooth_angle=65)
    pillow(f"{name}-head", (cx, cy - 0.34, FL + 1.0), (0.3, 0.07, 0.2), CREAM, 0.7, 0.8, rot=(-0.2, 0, 0))
    # A chrome grab handle across the back of the tan shell.
    gy, gz = cy - 0.3 - 0.5 * 0.2 - 0.085, FL + 0.9
    tube(f"{name}-grab", smooth_path([(cx - 0.11, gy + 0.03, gz), (cx - 0.09, gy - 0.02, gz), (cx + 0.09, gy - 0.02, gz), (cx + 0.11, gy + 0.03, gz)], 4), 0.011, CHROME, 8)
    for k in (-1, 1):
        tube(f"{name}-seam-{k}", [(cx + k * 0.07, cy - 0.2, FL + 0.51), (cx + k * 0.07, cy + 0.17, FL + 0.51)], 0.005, TAN, 6)


seat_y = -0.52  # the dash stands well forward of it
bucket_seat("helm-seat", helm_x, seat_y)
bucket_seat("mate-seat", -helm_x, seat_y)

# ── Aft seating ──────────────────────────────────────────────────────
# Laid out from a photo looking forward over the aft bench: a deep bench
# down the port wall from just behind the mate's chair, turning the
# corner into a bench across the stern that stops at the starboard
# walk-through; and facing it a shorter seat on the starboard wall
# behind the helm chair. Flat, thick cushions on white moulded bases,
# with pleated backrests leaning on the walls.

aft_wall = station_y(COCKPIT[0])
port_wall = -liner(0.3)
star_wall = liner(0.3)
BENCH_D = 0.52  # wall to the cushion's inboard edge
BENCH_F = seat_y - 0.42  # forward ends, clear of the chairs' backs
BENCH_Z = FL + 0.31  # top of the moulded base
AFT_END = 0.42  # the stern bench stops here; the walk-through is beyond
STAR_AFT = aft_wall + 0.5  # the starboard seat's aft end


def bench_block(name, x0, x1, y0, y1, pleats=None):
    """Base and cushion over a plan rectangle. `pleats` is the wall the
    backrest leans on: "port", "star" or "aft"."""
    cx, cy, w, d = (x0 + x1) / 2, (y0 + y1) / 2, abs(x1 - x0), abs(y1 - y0)
    box(f"{name}-base", (cx, cy, (FL + BENCH_Z) / 2), (w - 0.05, d - 0.05, BENCH_Z - FL), WHITE, 0.03, 3)
    pillow(f"{name}-cushion", (cx, cy, BENCH_Z + 0.06), (w, d, 0.15), CREAM, 0.22, 0.5)


def backrest(name, wall, a0, a1, lean=0.14):
    """A pleated pad from seat height up the wall, between a0 and a1
    along it. `wall` is ("x", wall_x, inboard_sign) or ("y", wall_y, 1)."""
    axis, at, sign = wall
    mid, span = (a0 + a1) / 2, abs(a1 - a0)
    z0, z1 = BENCH_Z + 0.13, FL + 0.84
    zc, h = (z0 + z1) / 2, z1 - z0
    off = 0.085
    if axis == "x":
        pillow(name, (at + sign * off, mid, zc), (0.13, span, h), CREAM, 0.3, 0.45, rot=(0, -sign * lean, 0))
    else:
        pillow(name, (mid, at + off, zc), (span, 0.13, h), CREAM, 0.3, 0.45, rot=(lean, 0, 0))
    n = max(2, round(span / 0.1))
    for k in range(1, n):
        u = min(a0, a1) + span * k / n
        foot, head = off + 0.068 + lean * h / 2, off + 0.068 - lean * h / 2
        if axis == "x":
            line = [(at + sign * foot, u, z0 + 0.04), (at + sign * head, u, z1 - 0.04)]
        else:
            line = [(u, at + foot, z0 + 0.04), (u, at + head, z1 - 0.04)]
        tube(f"{name}-pleat-{k}", line, 0.004, TAN, 5)


# Port bench: two cushions, then the corner.
port_mid = (aft_wall + BENCH_D + BENCH_F) / 2
bench_block("port-bench-fwd", port_wall, port_wall + BENCH_D, port_mid, BENCH_F)
bench_block("port-bench-aft", port_wall, port_wall + BENCH_D, aft_wall + BENCH_D, port_mid)
bench_block("bench-corner", port_wall, port_wall + BENCH_D, aft_wall, aft_wall + BENCH_D)
backrest("port-bench-back", ("x", port_wall, 1), aft_wall + 0.25, BENCH_F - 0.02)
# Stern bench, across to the walk-through.
bench_block("aft-bench", port_wall + BENCH_D, AFT_END, aft_wall, aft_wall + BENCH_D)
backrest("aft-bench-back", ("y", aft_wall, 1), port_wall + 0.25, AFT_END - 0.02)
pillow("aft-bench-arm", (AFT_END + 0.03, aft_wall + BENCH_D / 2, BENCH_Z + 0.16), (0.09, BENCH_D, 0.3), CREAM, 0.5, 0.6)
# Starboard seat, with a cup holder in the ledge at its aft end.
bench_block("star-seat", star_wall - BENCH_D, star_wall, STAR_AFT, BENCH_F)
backrest("star-seat-back", ("x", star_wall, -1), STAR_AFT + 0.22, BENCH_F - 0.02)
box("star-seat-ledge", (star_wall - 0.09, STAR_AFT + 0.1, BENCH_Z + 0.17), (0.16, 0.18, 0.08), DASH, 0.02, 2)
disc("star-seat-cup", (star_wall - 0.1, STAR_AFT + 0.1, BENCH_Z + 0.215), 0.04, 0.012, CHROME, "Z", 16)

# The walk-through starts in the cockpit: a moulded step against the aft
# wall on the starboard side, up to the trench beside the sun pad.
box("walk-step", (0.78, aft_wall + 0.17, FL + 0.14), (0.44, 0.34, 0.28), WHITE, 0.04, 3)
box("walk-step-tread", (0.78, aft_wall + 0.17, FL + 0.282), (0.34, 0.24, 0.004), NONSKID, 0, 1)

# Padded coaming along the starboard side, with a speaker each side.
star_path = [(liner(t_of(y)) - 0.012, y, FL) for y in [aft_wall + 0.1 + (con_y0 - 0.15 - aft_wall) * k / 16 for k in range(17)]]
sweep("coaming-pad", star_path, [(0.0, 0.4), (0.04, 0.42), (0.048, 0.58), (0.04, 0.74), (0.0, 0.76)], [CREAM], side=1)
for side, y in ((1, -1.2), (-1, con_y0 - 0.5)):
    # On the liner wall, which leans in toward the sole.
    t = t_of(y)
    foot = max(min(liner(t) - 0.015, chine_w(t) - 0.03), 0.0)
    x = side * (foot + (liner(t) - foot) * 0.2 / (coam(t) - 0.03 - FL) - 0.012)
    disc(f"speaker-{side}", (x, y, FL + 0.2), 0.085, 0.02, RUBBER, "X", 20)
    torus(f"speaker-ring-{side}", (x - side * 0.01, y, FL + 0.2), 0.088, 0.008, CHROME, "X", segments=22, sides=6)

# ── Bow cockpit ──────────────────────────────────────────────────────
# A deep footwell with a woven mat, ringed by seating: a lounger in each
# aft corner with its back against the console, running forward into a
# bench down each side that wraps round the front in a U. The cushions
# sit on tall white mouldings and lean on upholstered hull sides.

BOW = (t_of(con_y1) + 0.004, COCKPIT[1])
bow_seat = FL + 0.38
SEAT_DEPTH = 0.36
# The aisle runs most of the way forward, to a cross bench under the nose
# (from a photo looking forward out of the walk-through).
WELL_END = station_y(COCKPIT[1]) - 0.85  # the front bench's leading edge
FRONT_BACK = WELL_END + 0.46  # where its backrest rises


def well(t):
    """Half-width of the footwell: no wider than the walkway, narrowing
    with the hull, its forward corners rounded where the front bench
    crosses."""
    hw = max(0.0, min(WALK - 0.02, liner(t) - 0.01 - SEAT_DEPTH))
    r = 0.16
    over = (station_y(t) - (WELL_END - r)) / r
    if over > 0:
        hw = max(0.0, hw - r + r * math.sqrt(max(0.0, 1 - over * over))) if over < 1 else 0.0
    return hw


bow_stations = [BOW[0] + (BOW[1] - BOW[0]) * i / 36 for i in range(37)]
for side in (-1, 1):
    rings = []
    for t in bow_stations:
        outer = max(liner(t) - 0.01, 0.0)
        hw = min(well(t), outer)
        y = station_y(t)
        top = coam(t)
        base = floor(t)
        # Forward of the front bench the seat climbs into its backrest.
        rise = smoothstep(FRONT_BACK - 0.02, FRONT_BACK + 0.14, y) * max(0.0, top - 0.09 - bow_seat - 0.075)
        seat_x = min(outer - 0.1, max(hw + 0.05, outer * 0.5))
        # A thick backrest pad lines the hull side above the cushion.
        pad = min(0.09, max(0.0, (outer - hw) * 0.25))
        xs = [outer, outer - 0.04 - pad, outer - 0.07 - pad, outer - 0.1 - pad, seat_x, hw + 0.005, hw, hw + 0.012, hw + 0.012, outer]
        xs[4] = min(xs[4], xs[3] - 0.01) if xs[3] - 0.01 > hw + 0.05 else xs[4]
        zs = [top - 0.03, top - 0.07, bow_seat + 0.16 + rise, bow_seat + 0.075 + rise, bow_seat + 0.075 + rise, bow_seat + 0.04 + rise * 0.98, bow_seat - 0.02, bow_seat - 0.035, base, base]
        # The flared hull is much narrower low down than at the rail: keep
        # the moulding inside the skin all the way to the sole.
        xs = [min(x, topside_w(t, z) - 0.035) for x, z in zip(xs, zs)]
        rings.append([(side * max(x, 0.0), y, z) for x, z in zip(xs, zs)])
    loft(f"bow-seat-{side}", rings, [CREAM, TAN, WHITE], lambda i, j: 1 if j == 5 else (2 if j >= 6 else 0), flip=side > 0, caps=(True, False))
    # Seams where one cushion meets the next.
    for y in (con_y1 + 0.62, WELL_END - 0.04):
        t = t_of(y)
        outer, hw = liner(t) - 0.01, well(t)
        if outer - 0.1 > hw + 0.06:
            tube(f"bow-seam-{side}-{y:.2f}", [(side * (outer - 0.1), y, bow_seat + 0.078), (side * (hw + 0.04), y, bow_seat + 0.078)], 0.006, TAN, 6)
    # The lounger: a reclined back against the console, and a bolster on
    # its walkway side.
    t = t_of(con_y1 + 0.1)
    inner, outer = well(t), liner(t) - 0.01
    x = side * (inner + outer - 0.07) / 2
    width = outer - inner - 0.1
    pillow(f"bow-back-{side}", (x, con_y1 + 0.09, bow_seat + 0.29), (width, 0.14, 0.44), CREAM, 0.45, 0.6, rot=(0.24, 0, 0))
    pillow(f"bow-head-{side}", (x, con_y1 + 0.04, bow_seat + 0.5), (width - 0.04, 0.1, 0.12), TAN, 0.7, 0.9, rot=(0.24, 0, 0))
    pillow(f"bow-arm-{side}", (side * (inner + 0.04), con_y1 + 0.27, bow_seat + 0.13), (0.08, 0.42, 0.13), CREAM, 0.7, 0.9)

# The cross bench is three cushions wide.
for side in (-1, 1):
    tube(f"bow-bench-seam-{side}", [(side * 0.17, WELL_END + 0.03, bow_seat + 0.08), (side * 0.17, FRONT_BACK - 0.02, bow_seat + 0.08)], 0.006, TAN, 6)

# The woven mat over the footwell sole, with a seam down the middle.
mat_edge = [(well(t) + 0.004, station_y(t)) for t in bow_stations if well(t) > 0.006]
mat_z = max(floor(t) for t in bow_stations[: len(mat_edge)]) + 0.008
slab("bow-mat", [(x, y) for x, y in mat_edge] + [(-x, y) for x, y in reversed(mat_edge)], mat_z, 0.01, WOVEN, 0.004)
box("bow-mat-seam", (0, (mat_edge[0][1] + mat_edge[-1][1]) / 2, mat_z + 0.001), (0.014, mat_edge[-1][1] - mat_edge[0][1] - 0.06, 0.003), RUBBER, 0, 1)
for side in (-1, 1):
    # Grab rails on the coaming.
    rail_points = []
    for i in range(13):
        t = 0.7 + 0.12 * i / 12
        lift = 0.06 * math.sin(math.pi * i / 12) ** 0.4
        rail_points.append((side * (liner(t) + 0.1), station_y(t), coam(t) + 0.004 + lift))
    tube(f"bow-rail-{side}", rail_points, 0.011, CHROME, 8)

# Foredeck: nose light, stem guard and bow eye. (An anchor-locker lid here
# was wider than the narrow foredeck and stuck out past its edges.)
pillow("nose-light", (0, NOSE - 0.2, coam(0.975) + 0.045), (0.07, 0.16, 0.05), CHROME, 0.9, 0.9)
tube("stem-guard", [(0, stem_y(rail(1) - d) + 0.008, rail(1) - d + 0.004) for d in (0.01, 0.06, 0.12, 0.18, 0.24)], 0.014, CHROME, 8)
torus("bow-eye", (0, stem_y(0.45) + 0.012, 0.45), 0.03, 0.009, CHROME, "X", segments=16, sides=6)

# Cleats: stern, midships and bow.
for t in (0.1, 0.47, 0.86):
    for side in (-1, 1):
        x = side * (topside_w(t, rail(t)) - 0.08)
        z = rail(t) + 0.55 * cap(t) + 0.03
        pillow(f"cleat-{t}-{side}", (x, hull_y(t, z), z + 0.012), (0.035, 0.2, 0.03), CHROME, 0.85, 0.9)
