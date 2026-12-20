"""
Bake the shoreline plants' twig sheet: one picture per scanned sprig.

    blender -b -P scripts/lake/bake-sprigs.py -- <folder-with-downloads> <output-folder>

The download folder holds one sub-folder per asset with the 1k glTF from
polyhaven.com (shrub_04, shrub_02, nettle_plant, shrub_01, shrub_03,
periwinkle_plant). Each sprig is drawn side-on, unlit, standing on the
bottom middle of its own square of the sheet, so the scene can hang it on
a card by its root. Writes sprigs-rgba.webp (needs cwebp on PATH) and
prints the table of sizes that lib/lake/shore-plants.ts carries as SPRIGS.

Transparent pixels are filled with the nearest leaf colour, darkened, so
the smaller mipmap levels never pick up a pale fringe.
"""

import os
import subprocess
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Vector

SRC, OUT = sys.argv[sys.argv.index("--") + 1 :][:2]
CELL = 384
GRID = 4

# (asset, how to find its plants, which to keep). "meshes": each named mesh
# is one plant. A number: one mesh holds several plants in a row along x,
# standing at least that far apart; keep the ones at these places in the row.
PLANTS = [
    ("shrub_04", 0.02, [0, 1, 2]),
    ("shrub_02", "meshes", ["shrub_02_a", "shrub_02_b", "shrub_02_c", "shrub_02_d"]),
    ("nettle_plant", "meshes", ["nettle_plant_tall_a_LOD0", "nettle_plant_tall_b_LOD0", "nettle_plant_medium_a_LOD0"]),
    ("shrub_01", 0.09, [0, 3, 6]),
    ("shrub_03", "meshes", ["shrub_03_a", "shrub_03_b"]),
    ("periwinkle_plant", "meshes", ["periwinkle_plant_01_LOD0"]),
]

CUT_BLACK = {"nettle_plant"}

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
for engine in ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT"):
    try:
        scene.render.engine = engine
        break
    except TypeError:
        continue
scene.render.film_transparent = True
scene.render.resolution_x = scene.render.resolution_y = CELL
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "PNG"
scene.render.image_settings.color_mode = "RGBA"
scene.view_settings.view_transform = "Standard"
scene.world = bpy.data.worlds.new("w")

camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
camera.data.type = "ORTHO"
camera.rotation_euler = (np.pi / 2, 0, 0)
scene.collection.objects.link(camera)
scene.camera = camera


def unlit(material):
    """Show the photograph as it is: no sun, no shading."""
    tree = material.node_tree
    image = next((n for n in tree.nodes if n.type == "TEX_IMAGE" and "diff" in n.image.name), None)
    out = next(n for n in tree.nodes if n.type == "OUTPUT_MATERIAL")
    glow = tree.nodes.new("ShaderNodeEmission")
    tree.links.new(image.outputs["Color"], glow.inputs["Color"])
    tree.links.new(glow.outputs["Emission"], out.inputs["Surface"])
    material.blend_method = "OPAQUE" if hasattr(material, "blend_method") else material.blend_method


def split_along_x(obj, apart):
    """One mesh holding several plants in a row: cut it at the gaps."""
    xs = sorted((obj.matrix_world @ v.co).x for v in obj.data.vertices)
    cuts = [xs[0] - 1]
    for a, b in zip(xs, xs[1:]):
        if b - a > apart:
            cuts.append((a + b) / 2)
    cuts.append(xs[-1] + 1)
    parts = []
    for low, high in zip(cuts, cuts[1:]):
        part = obj.copy()
        part.data = obj.data.copy()
        scene.collection.objects.link(part)
        mesh = bmesh.new()
        mesh.from_mesh(part.data)
        gone = [v for v in mesh.verts if not low < (part.matrix_world @ v.co).x < high]
        bmesh.ops.delete(mesh, geom=gone, context="VERTS")
        mesh.to_mesh(part.data)
        mesh.free()
        if len(part.data.vertices) > 200:
            parts.append(part)
        else:
            bpy.data.objects.remove(part)
    obj.hide_render = True
    return parts


sprigs = []
for asset, mode, keep in PLANTS:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(SRC, asset, f"{asset}.gltf"))
    fresh = [o for o in bpy.data.objects if o not in before and o.type == "MESH"]
    for material in {slot.material for o in fresh for slot in o.material_slots}:
        unlit(material)
    bpy.context.view_layer.update()
    if mode != "meshes":
        parts = split_along_x(fresh[0], mode)
        print("PARTS", asset, len(parts))
        chosen = [parts[i] for i in keep]
        for part in parts:
            part.hide_render = True
    else:
        chosen = [next(o for o in fresh if o.name == name) for name in keep]
        for o in fresh:
            o.hide_render = True
    for o in chosen:
        sprigs.append((asset, o))

assert len(sprigs) <= GRID * GRID, len(sprigs)
sheet = np.zeros((GRID * CELL, GRID * CELL, 4), dtype=np.float32)
table = []
tmp = tempfile.mkdtemp()
for i, (asset, obj) in enumerate(sprigs):
    obj.hide_render = False
    points = np.array([obj.matrix_world @ v.co for v in obj.data.vertices])
    low, high = points[:, 2].min(), points[:, 2].max()
    # The root: the middle of the lowest twentieth of the plant.
    foot = points[points[:, 2] < low + (high - low) * 0.05]
    root = foot[:, 0].mean()
    reach = np.abs(points[:, 0] - root).max()
    side = max(high - low, reach * 2) * 1.05
    camera.data.ortho_scale = side
    camera.location = Vector((root, points[:, 1].min() - 5, low + side / 2 - side * 0.01))
    scene.render.filepath = os.path.join(tmp, f"{i}.png")
    bpy.ops.render.render(write_still=True)
    obj.hide_render = True
    picture = bpy.data.images.load(scene.render.filepath)
    pixels = np.array(picture.pixels[:], dtype=np.float32).reshape(CELL, CELL, 4)
    if asset in CUT_BLACK:
        # These leaves are squares of photograph on black; cut the black away,
        # and a pixel more, where the leaf's edge has blurred into it.
        black = pixels[:, :, :3].max(axis=2) < 0.07
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            black = black | (np.roll(black, (dy, dx), axis=(0, 1)) & (pixels[:, :, :3].max(axis=2) < 0.16))
        pixels[black] = 0
    col, row = i % GRID, i // GRID
    # Blender's rows run bottom-up, and so does the sheet until it is saved.
    y = (GRID - 1 - row) * CELL
    sheet[y : y + CELL, col * CELL : (col + 1) * CELL] = pixels
    table.append((asset, col, row, side, (high - low) / side, reach * 2 / side))

# Fill the empty parts of each square with its own leaves' colour, spread
# outwards a pixel at a time, then darken: mipmaps average across the cut.
alpha = sheet[:, :, 3]
colour = sheet[:, :, :3] / np.maximum(alpha[:, :, None], 1e-4)
colour[alpha < 0.02] = 0
known = alpha > 0.5
filled = np.where(known[:, :, None], colour, 0)
for _ in range(48):
    total = np.zeros_like(filled)
    count = np.zeros(known.shape, dtype=np.float32)
    for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        total += np.roll(filled * known[:, :, None], (dy, dx), axis=(0, 1))
        count += np.roll(known, (dy, dx), axis=(0, 1))
    grow = (~known) & (count > 0)
    filled[grow] = total[grow] / count[grow][:, None]
    known = known | grow
mean = colour[alpha > 0.5].mean(axis=0)
filled[~known] = mean
edge = np.clip(alpha / 0.5, 0, 1)[:, :, None]
sheet[:, :, :3] = colour * edge + filled * 0.8 * (1 - edge)

result = bpy.data.images.new("sprigs", GRID * CELL, GRID * CELL, alpha=True)
result.alpha_mode = "STRAIGHT"
result.pixels = sheet.ravel()
png = os.path.join(tmp, "sprigs.png")
result.filepath_raw = png
result.file_format = "PNG"
result.save()
webp = os.path.join(OUT, "sprigs-rgba.webp")
subprocess.run(["cwebp", "-q", "80", "-alpha_q", "90", "-exact", png, "-o", webp], check=True, capture_output=True)
print(f"SHEET {webp} {os.path.getsize(webp) / 1024:.0f} KB (png kept at {png})")
for asset, col, row, side, tall, wide in table:
    print(f"SPRIG {{ asset: \"{asset}\", col: {col}, row: {row}, side: {side:.3f}, tall: {tall:.2f}, wide: {wide:.2f} }},")
