"""Windshield and arch tower."""

# ── Windshield ───────────────────────────────────────────────────────
# A low, raked sweep of dark glass: a centre panel that opens across the
# walkway, a curved pane over each console, and wings along the coaming.

F = con_y1 + 0.03
E = topside_w(0.45, rail(0.45)) - 0.19  # the wings stand inboard of the tower's feet


def on_coaming(y):
    return coam(t_of(y)) + 0.004


SCREEN = [
    # x, y, base height, glass height, lean inward, lean aft
    (0.0, F + 0.06, con_top, 0.36, 0.0, -0.62),
    (0.3, F + 0.05, con_top, 0.36, 0.0, -0.62),
    (0.74, F - 0.03, con_top, 0.36, -0.03, -0.6),
    (1.05, F - 0.24, con_top - 0.012, 0.35, -0.1, -0.52),
    # The wings sweep a long way aft, dropping all the while, and die
    # into the coaming beside the tower's front feet.
    (E - 0.03, F - 0.6, on_coaming(F - 0.6), 0.34, -0.15, -0.33),
    (E, F - 1.2, on_coaming(F - 1.2), 0.26, -0.16, -0.23),
    (E + 0.005, F - 1.85, on_coaming(F - 1.85), 0.19, -0.13, -0.17),
    (E + 0.005, F - 2.55, on_coaming(F - 2.55), 0.06, -0.08, -0.1),
]
STEPS = 6
screen_base = smooth_path([(x, y, z) for x, y, z, *_ in SCREEN], STEPS)
screen_rise = smooth_path([(h, dx, dy) for *_, h, dx, dy in SCREEN], STEPS)
screen_top = [(b.x + r.y, b.y + r.z, b.z + r.x) for b, r in zip(screen_base, screen_rise)]
door = STEPS  # index of the walkway post
for side in (-1, 1):
    base = [(side * p.x, p.y, p.z) for p in screen_base]
    top = [(side * x, y, z) for x, y, z in screen_top]
    loft(f"glass-{side}", [base[door:], top[door:]], [GLASS], flip=side < 0, smooth_angle=70)
    tube(f"frame-top-{side}", top[door:], 0.013, CHROME, 8, 1.7)
    tube(f"frame-base-{side}", base[door:], 0.016, RUBBER, 8)
    # Posts: walkway, console corner, mid-wing and the wing's end.
    for k in (door, 3 * STEPS, 5 * STEPS, len(base) - 1):
        tube(f"frame-post-{side}-{k}", [base[k], top[k]], 0.012, CHROME, 8, 1.6)
# The centre panel is its own framed door, set a touch forward.
door_base = [(p.x, p.y + 0.012, p.z) for p in screen_base[: door + 1]]
door_top = [(x, y + 0.012, z) for x, y, z in screen_top[: door + 1]]
door_base = [(-x, y, z) for x, y, z in reversed(door_base[1:])] + door_base
door_top = [(-x, y, z) for x, y, z in reversed(door_top[1:])] + door_top
loft("glass-door", [door_base, door_top], [GLASS], smooth_angle=70)
tube("door-frame", door_base + list(reversed(door_top)) + [door_base[0]], 0.011, CHROME, 8)
box("door-latch", (0.26, door_top[-1][1] + 0.1, (door_base[-1][2] + door_top[-1][2]) / 2), (0.03, 0.02, 0.06), CHROME, 0.008, 2)

# ── Arch tower ───────────────────────────────────────────────────────
# A wakeboard tower measured from a side-on photo of the real boat: each
# side's two legs stand wide apart on the gunwale, the front pair beside
# the windshield's wing tips and the aft pair out on the aft deck by the
# sun pad, and both lean forward to meet in a pair of crossbars that sit
# over the helm seats. Flat-sided aluminium, a web near the top.

TOWER_TOP = 2.2
tx = topside_w(0.3, rail(0.3)) - 0.09  # out on the gunwale, clear of the glass
YA, YF = -1.28, -1.14  # where the aft and front hoops cross the top
FOOT_A, FOOT_F = -2.16, -1.82
# Each side stands on two feet about 0.35 m apart; both legs lean forward
# in one clean arc and close on each other until they run together under
# the top. Points are back-projected from a side-on photo (near side only:
# the far side's legs show through between them, shifted by perspective).
AFT = [
    (tx, FOOT_A, on_coaming(FOOT_A)),
    (1.12, -2.08, 1.31),
    (1.05, -1.94, 1.6),
    (0.98, -1.72, 1.9),
    (0.91, -1.46, 2.09),
    (0.84, YA, TOWER_TOP - 0.03),
]
FRONT = [
    (tx, FOOT_F, on_coaming(FOOT_F)),
    (1.14, -1.8, 1.31),
    (1.08, -1.74, 1.56),
    (1.02, -1.64, 1.79),
    (0.95, -1.5, 1.98),
    (0.89, -1.33, 2.11),
    (0.84, YF, TOWER_TOP - 0.03),
]
LEG_STEPS = 8


def hoop(name, leg, y, z):
    """Up one side, across the top and down the other in one piece, so
    the leg turns into the crossbar instead of butting against it."""
    across = [(-0.55, y + 0.03, z + 0.035), (0.0, y + 0.04, z + 0.05), (0.55, y + 0.03, z + 0.035)]
    path = smooth_path([(-x, py, pz) for x, py, pz in leg] + across + list(reversed(leg)), LEG_STEPS)
    tube(name, path, 0.024, ALUMINIUM, 12, 1.9)
    # The port leg's points, mirrored to starboard, for the web and brace.
    return [Vector((-p.x, p.y, p.z)) for p in path[: (len(leg) - 1) * LEG_STEPS + 1]]


def at_height(leg, z):
    return min(leg, key=lambda p: abs(p.z - z))


aft_leg = hoop("tower-aft", AFT, YA + 0.02, TOWER_TOP)
front_leg = hoop("tower-front", FRONT, YF + 0.02, TOWER_TOP - 0.01)
for side in (-1, 1):
    for label, leg in (("aft", aft_leg), ("front", front_leg)):
        pillow(f"tower-foot-{label}-{side}", (side * leg[0].x, leg[0].y, leg[0].z + 0.01), (0.1, 0.2, 0.05), ALUMINIUM, 0.6, 0.8)
    # Rungs tie the two legs together on the way up.
    for k, z in enumerate((1.3, 1.52, 1.74)):
        a, b = at_height(aft_leg, z + 0.02), at_height(front_leg, z)
        tube(f"tower-rung-{side}-{k}", [(side * a.x, a.y, a.z), (side * b.x, b.y, b.z)], 0.014, ALUMINIUM, 8, 1.8)
disc("tow-point", (0, YA + 0.04, TOWER_TOP + 0.1), 0.028, 0.07, ALUMINIUM, "Z", 14)
# Speaker cans hang under the aft crossbar, facing aft over the cockpit.
# (The engine plays the music from these two by name.)
for side in (-1, 1):
    pillow(f"tower-speaker-{side}", (side * 0.5, YA + 0.04, TOWER_TOP - 0.13), (0.2, 0.3, 0.2), RUBBER, 0.8, 0.8)
    torus(f"tower-speaker-ring-{side}", (side * 0.5, YA - 0.1, TOWER_TOP - 0.13), 0.075, 0.012, CHROME, "Y", segments=20, sides=6)
# The bimini, folded into its boot just ahead of the front crossbar.
boot = smooth_path([(-0.8, YF + 0.1, TOWER_TOP - 0.0), (0, YF + 0.12, TOWER_TOP + 0.05), (0.8, YF + 0.1, TOWER_TOP - 0.0)], 8)
tube("bimini-boot", boot, 0.075, CANVAS, 14, 0.75)
for k in (2, 8, 14):
    p = boot[k]
    torus(f"bimini-strap-{k}", (p.x, p.y, p.z), 0.068, 0.012, RUBBER, "X", segments=18, sides=6)
