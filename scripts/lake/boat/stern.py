"""Swim platform, transom mouldings, sun pad and the twin-propeller drive."""


def transom_y(z):
    return hull_y(0, z)


# ── Swim platform ────────────────────────────────────────────────────

PLATFORM_Z = 0.3


def platform_outline(half, depth, radius, y_front):
    points = [(-half, y_front), (-half, y_front - depth + radius)]
    for k in range(1, 9):
        a = math.pi + (math.pi / 2) * k / 8
        points.append((-half + radius + radius * math.cos(a), y_front - depth + radius + radius * math.sin(a)))
    for k in range(0, 9):
        a = 1.5 * math.pi + (math.pi / 2) * k / 8
        points.append((half - radius + radius * math.cos(a), y_front - depth + radius + radius * math.sin(a)))
    points.append((half, y_front))
    return points


# About 0.9 m past the foot of the transom (matched to side-on and
# dead-astern photos), topped with a soft white pad and edged in stainless.
PLATFORM_DEPTH = 1.1
PAD = material("platform-pad", (0.74, 0.73, 0.69), 0.85)
slab("platform", platform_outline(1.1, PLATFORM_DEPTH, 0.38, STERN + 0.2), PLATFORM_Z, 0.1, WHITE, 0.035)
slab("platform-pad", platform_outline(1.0, PLATFORM_DEPTH - 0.14, 0.3, STERN + 0.03), PLATFORM_Z + 0.03, 0.03, PAD, 0.012)
tube(
    "platform-rail",
    [(x, y, PLATFORM_Z - 0.05) for x, y in platform_outline(1.105, PLATFORM_DEPTH + 0.005, 0.38, STERN + 0.2)],
    0.026,
    CHROME,
    8,
)

# ── Transom mouldings ────────────────────────────────────────────────
# A moulded shelf across the transom, and to starboard two steps that
# climb to the walk-through.

# From photos dead astern: one step shelf right across the transom above
# the platform, and over it a raised trunk on the centreline with a
# cushion on top, the model number on its aft face and a pop-up tow eye.
pillow("transom-shelf", (0, STERN + 0.16, 0.43), (2.02, 0.44, 0.24), WHITE, 0.3, 0.45)
pillow("transom-step-2", (0.8, STERN + 0.44, 0.6), (0.44, 0.3, 0.14), WHITE, 0.3, 0.45)
box("step-tread-1", (0.8, STERN + 0.14, 0.552), (0.36, 0.26, 0.004), NONSKID, 0, 1)
tube("grab-handle", smooth_path([(0.12, STERN - 0.05, 0.44), (0.12, STERN - 0.1, 0.44), (0.5, STERN - 0.1, 0.44), (0.5, STERN - 0.05, 0.44)], 3), 0.012, CHROME, 8)
TRUNK_Y = (STERN + 0.24, STERN + 0.78)
TRUNK_TOP = coam(0.1) + 0.07
box("transom-trunk", (0, sum(TRUNK_Y) / 2, (0.5 + TRUNK_TOP) / 2), (1.04, TRUNK_Y[1] - TRUNK_Y[0], TRUNK_TOP - 0.5), WHITE, 0.07, 4)
# A thick cushion covers the whole lid and runs right out to its aft edge,
# split there around the chrome tow fitting.
TRUNK_D = TRUNK_Y[1] - TRUNK_Y[0]
pillow("trunk-cushion", (0, TRUNK_Y[0] + 0.2 + (TRUNK_D - 0.2) / 2, TRUNK_TOP + 0.04), (1.07, TRUNK_D - 0.18, 0.13), CREAM, 0.3, 0.5)
for side in (-1, 1):
    pillow(f"trunk-cushion-aft-{side}", (side * 0.325, TRUNK_Y[0] + 0.1, TRUNK_TOP + 0.04), (0.42, 0.26, 0.13), CREAM, 0.35, 0.5)
box("tow-plinth", (0, TRUNK_Y[0] + 0.1, TRUNK_TOP + 0.01), (0.22, 0.2, 0.06), WHITE, 0.02, 2)
disc("tow-eye", (0, TRUNK_Y[0] + 0.09, TRUNK_TOP + 0.045), 0.05, 0.014, CHROME, "Z", 18)
# The model number, in chrome italic on the port quarter of the transom,
# over a thin navy outline so it still reads against the white gelcoat.
# Arial Bold Italic (or Blender's built-in font, sheared), leaned back to
# the transom's rake. The bevel gives the chrome edges to catch the sky.
def lettering(name, body, x, z, size, mat, offset=0.0, bevel=0.0, proud=0.004, y=None, stretch=1.0):
    curve_data = bpy.data.curves.new(name, "FONT")
    # Upright, heavy and set wide, like the extended numerals on the boat.
    face = "/System/Library/Fonts/Supplemental/Arial Black.ttf"
    if os.path.exists(face):
        curve_data.font = bpy.data.fonts.load(face)
    curve_data.body = body
    curve_data.size = size
    curve_data.shear = 0.0
    curve_data.extrude = 0.0025
    curve_data.offset = offset
    curve_data.bevel_depth = bevel
    curve_data.bevel_resolution = 1
    curve_data.resolution_u = 5
    curve_data.align_x = "CENTER"
    curve_data.align_y = "CENTER"
    holder = bpy.data.objects.new(name + "-curve", curve_data)
    bpy.context.scene.collection.objects.link(holder)
    evaluated = holder.evaluated_get(bpy.context.evaluated_depsgraph_get())
    mesh = bpy.data.meshes.new_from_object(evaluated)
    bpy.data.objects.remove(holder)
    lean = math.atan(rake(0) / (rail(0) - 0.1 - TRANSOM_Z0)) if y is None else 0.0
    turn = Euler((math.pi / 2 - lean, 0, 0)).to_matrix()
    y = (transom_y(z) if y is None else y) - proud
    for v in mesh.vertices:
        v.co = Vector((x, y, z)) + turn @ Vector((v.co.x * stretch, v.co.y, v.co.z))
    mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


lettering("model-272-outline", "272", 0, 0.74, 0.075, SURROUND, offset=0.004, proud=0.002, y=TRUNK_Y[0], stretch=1.5)
lettering("model-272", "272", 0, 0.74, 0.075, CHROME, bevel=0.0015, proud=0.007, y=TRUNK_Y[0], stretch=1.5)

# ── Quarter exhausts ─────────────────────────────────────────────────
# The engine breathes out through the aft quarters, not the transom: a short
# triangle of sparkling stainless mesh let into each corner of the deck cap,
# broad aft and running forward to a point, in a thin dark glossy surround.


def deck_top(t, x):
    """Height of the aft deck cap's top surface at a half-width x."""
    profile = deck_half(t, "aft", False)[:4]
    for (x0, z0), (x1, z1) in zip(profile, profile[1:]):
        if x0 >= x >= x1:
            return z0 + (z1 - z0) * (x0 - x) / max(x0 - x1, 1e-6)
    return profile[-1][1] if x < profile[-1][0] else profile[0][1]


def quarter_inlay(name, side, grow, lift, mat):
    t0, t1 = 0.022 - grow * 0.4, 0.135 + grow * 1.2
    rows = []
    for i in range(17):
        u = i / 16
        t = t0 + (t1 - t0) * u
        w = topside_w(t, rail(t))
        outer = w - 0.02 + grow - 0.035 * u
        # The inboard edge bows outward as it runs to the point.
        inner = w - 0.2 - grow + (0.18 + 2 * grow) * (u ** 1.35)
        inner = min(inner, outer - 0.002)
        row = []
        for k in range(6):
            x = outer + (inner - outer) * k / 5
            z = deck_top(t, x) + lift
            row.append((side * x, hull_y(t, z), z))
        rows.append(row)
    return loft(name, rows, [mat], flip=side > 0, smooth_angle=60)


for side in (-1, 1):
    quarter_inlay(f"exhaust-surround-{side}", side, 0.008, 0.003, SURROUND)
    quarter_inlay(f"exhaust-grille-{side}", side, 0.0, 0.006, GRILLE)

# ── Sun pad ──────────────────────────────────────────────────────────

pad_z = coam(0.1) + 0.06
pad_x, pad_w = -0.2, 1.36
# One pleated pad between the trunk and the cockpit, with a tall padded
# backrest along its forward edge (the aft bench's back, flipped up).
PAD_Y = (TRUNK_Y[1] + 0.03, -2.3)
box("sun-pad-base", (pad_x, sum(PAD_Y) / 2 + 0.08, pad_z - 0.05), (pad_w + 0.06, PAD_Y[1] - PAD_Y[0] + 0.2, 0.06), WHITE, 0.02)
pillow("sun-pad-aft", (pad_x, sum(PAD_Y) / 2, pad_z + 0.02), (pad_w, PAD_Y[1] - PAD_Y[0], 0.13), CREAM, 0.3, 0.5)
for k in range(1, 9):
    x = pad_x - pad_w / 2 + pad_w * k / 9
    tube(f"sun-pad-seam-{k}", [(x, PAD_Y[0] + 0.06, pad_z + 0.083), (x, PAD_Y[1] - 0.06, pad_z + 0.083)], 0.005, TAN, 6)
pillow("sun-pad-roll", (pad_x, -2.2, pad_z + 0.13), (pad_w, 0.17, 0.3), CREAM, 0.6, 0.8, rot=(0.2, 0, 0))
# The all-round light stands on a pole plugged into the fitting on the
# trunk, on the centreline. (boat-lights.ts places its glow to match.)
LIGHT_Y = TRUNK_Y[0] + 0.09
tube("stern-light", [(0, LIGHT_Y, TRUNK_TOP + 0.045), (0, LIGHT_Y, TRUNK_TOP + 0.045 + 0.6)], 0.011, CHROME, 6)
pillow("stern-light-lamp", (0, LIGHT_Y, TRUNK_TOP + 0.045 + 0.62), (0.05, 0.05, 0.06), WHITE, 0.8)

# ── Sterndrive with twin counter-rotating propellers ─────────────────

DX = STERN  # the drive hangs off the foot of the transom
SHAFT_Z = -0.7


def oval(cy, z, half_length, half_width, n=18):
    """A teardrop section: blunt forward, finer aft."""
    ring = []
    for k in range(n):
        a = 2 * math.pi * k / n
        fine = 1.0 if math.cos(a) > 0 else 1.25
        ring.append((half_width * math.sin(a), cy + half_length * math.cos(a) * fine, z))
    return ring


pillow("drive-gimbal", (0, DX, -0.2), (0.44, 0.26, 0.42), DRIVE, 0.5)
loft(
    "drive-upper",
    [oval(DX - 0.28, 0.03, 0.14, 0.07), oval(DX - 0.28, 0.0, 0.22, 0.13), oval(DX - 0.29, -0.22, 0.24, 0.125), oval(DX - 0.3, -0.43, 0.22, 0.085)],
    [DRIVE],
    closed=True,
    caps=(True, True),
    smooth_angle=60,
)
pillow("drive-plate", (0, DX - 0.39, -0.44), (0.46, 0.64, 0.03), DRIVE, 0.6, 0.9)
loft(
    "drive-strut",
    [oval(DX - 0.31, -0.44, 0.19, 0.055), oval(DX - 0.32, -0.64, 0.17, 0.05)],
    [DRIVE],
    closed=True,
    smooth_angle=60,
)
pillow("drive-torpedo", (0, DX - 0.36, SHAFT_Z), (0.18, 0.56, 0.18), DRIVE, 1.0, 1.0, nu=16)
loft(
    "drive-skeg",
    [oval(DX - 0.35, -0.75, 0.14, 0.016, 12), oval(DX - 0.4, -0.9, 0.09, 0.01, 12), oval(DX - 0.45, -1.02, 0.035, 0.004, 12)],
    [DRIVE],
    closed=True,
    caps=(False, True),
    smooth_angle=60,
)
for side in (-1, 1):
    tube(f"trim-ram-{side}", [(side * 0.12, DX + 0.03, -0.27), (side * 0.1, DX - 0.3, -0.4)], 0.022, CHROME, 8)
    tube(f"trim-ram-body-{side}", [(side * 0.12, DX + 0.03, -0.27), (side * 0.11, DX - 0.14, -0.335)], 0.03, DRIVE, 8)


def propeller(name, y, radius, blades, turn, phase):
    """Hub and twisted blades. `turn` is +1 or -1: the two propellers
    are pitched opposite ways because they spin against each other."""
    hub = 0.062
    disc(f"{name}-hub", (0, y, SHAFT_Z), hub, 0.1, CHROME, "Y", 14)
    for b in range(blades):
        base = phase + 2 * math.pi * b / blades
        rings = []
        for s in range(8):
            f = s / 7
            r = hub * 0.7 + (radius - hub * 0.7) * f
            # Narrow at the root, widest at two-thirds, rounded at the tip.
            # Broad, rounded ears: narrow at the root, swelling to nearly the
            # radius in width, and round at the tip.
            chord = radius * (0.34 + 1.0 * math.sin(math.pi * f**1.1 * 0.8)) * (1 - 0.6 * f**5)
            pitch = math.atan(0.46 / (2 * math.pi * max(r, 0.06)))
            ring = []
            for q in (-0.5, -0.25, 0.0, 0.25, 0.5):
                around = chord * q * math.cos(pitch)
                along = chord * q * math.sin(pitch) * turn
                angle = base + around / max(r, 0.06) + turn * 0.2 * f
                ring.append((r * math.cos(angle), y + along - 0.015 * f, SHAFT_Z + r * math.sin(angle)))
            rings.append(ring)
        loft(f"{name}-blade-{b}", rings, [CHROME], smooth_angle=80, solidify=0.007)


# Two propellers on one shaft line, turning against each other, three
# broad blades each (the photo from astern shows all six).
propeller("prop-front", DX - 0.7, 0.225, 3, 1, 0.3)
propeller("prop-rear", DX - 0.85, 0.205, 3, -1, 0.3 + math.pi / 3)
# The hub ends flat and open: a ring round a small boss, with three
# bean-shaped exhaust ports between them. (Named for the engine, which
# trims this piece with the drive.)
HUB_END = DX - 0.915
torus("prop-cone", (0, HUB_END, SHAFT_Z), 0.058, 0.014, CHROME, "Y", segments=20, sides=6)
disc("prop-hub-boss", (0, HUB_END + 0.01, SHAFT_Z), 0.022, 0.03, CHROME, "Y", 12)
disc("prop-hub-back", (0, HUB_END + 0.03, SHAFT_Z), 0.058, 0.004, RUBBER, "Y", 16)
for k in range(3):
    a = 2 * math.pi * k / 3
    tube(f"prop-hub-web-{k}", [(0.022 * math.cos(a), HUB_END + 0.012, SHAFT_Z + 0.022 * math.sin(a)), (0.056 * math.cos(a), HUB_END + 0.012, SHAFT_Z + 0.056 * math.sin(a))], 0.007, CHROME, 6)
# Trim tabs: a plate hinged off the bottom of the transom each side of
# the drive, lying along the deadrise, with its ram up to the transom.
deadrise = math.atan2(bottom_z(0, 0.75) - bottom_z(0, 0.35), 0.4)
for side in (-1, 1):
    z = bottom_z(0, 0.55)
    box(f"tab-{side}", (side * 0.55, STERN - 0.13, z + 0.005), (0.36, 0.26, 0.012), CHROME, 0.004, 1, rot=(0.12, -side * deadrise, 0))
    tube(f"tab-ram-{side}", [(side * 0.55, STERN + 0.005, z + 0.2), (side * 0.55, STERN - 0.17, z + 0.02)], 0.02, DRIVE, 8)
