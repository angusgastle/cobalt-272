"""Materials and mesh helpers shared by every part of the boat."""

import math
import os

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector

bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name, colour, roughness, metallic=0.0, alpha=1.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*colour, 1)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Alpha"].default_value = alpha
    if alpha < 1:
        mat.surface_render_method = "BLENDED"
    return mat


HULL = material("hull-black", (0.006, 0.006, 0.009), 0.08)
STRIPE = material("hull-stripe", (0.6, 0.01, 0.015), 0.12)
WHITE = material("gelcoat-white", (0.7, 0.7, 0.68), 0.2)
NONSKID = material("deck-nonskid", (0.6, 0.6, 0.58), 0.75)
CREAM = material("upholstery-cream", (0.84, 0.83, 0.79), 0.7)  # the photos show near-white vinyl
TAN = material("upholstery-tan", (0.5, 0.42, 0.33), 0.66)
FLOOR = material("floor-carpet", (0.3, 0.3, 0.29), 0.97)  # grey woven matting
DASH = material("dash-brown", (0.3, 0.22, 0.16), 0.5)
WOOD = material("dash-wood", (0.17, 0.065, 0.025), 0.18)
GLASS = material("glass", (0.01, 0.015, 0.02), 0.03, 0.0, 0.66)
CHROME = material("chrome", (0.86, 0.87, 0.89), 0.14, 1.0)
ALUMINIUM = material("aluminium", (0.78, 0.79, 0.8), 0.28, 1.0)
RUBBER = material("rubber-black", (0.018, 0.018, 0.018), 0.6)
CANVAS = material("canvas-black", (0.014, 0.015, 0.019), 0.88)
DRIVE = material("drive-grey", (0.06, 0.06, 0.065), 0.38, 0.5)
# The woven vinyl mat in the bow footwell.
WOVEN = material("floor-woven", (0.2, 0.19, 0.17), 0.95)
# The quarter exhaust grilles: a sparkling stainless mesh in a dark surround.
GRILLE = material("exhaust-grille", (0.46, 0.43, 0.46), 0.3, 0.85)
SURROUND = material("trim-navy", (0.008, 0.01, 0.022), 0.15)


def smoothstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def clamp(x, low, high):
    return max(low, min(high, x))


def curve(t, points):
    """Ease through (t, value) pairs."""
    if t <= points[0][0]:
        return points[0][1]
    for (t0, v0), (t1, v1) in zip(points, points[1:]):
        if t <= t1:
            return v0 + (v1 - v0) * smoothstep(t0, t1, t)
    return points[-1][1]


def signed_power(w, e):
    return math.copysign(abs(w) ** e, w)


def new_object(name, bm, materials, smooth_angle=38, solidify=0.0):
    mesh = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    for mat in materials:
        mesh.materials.append(mat)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    for poly in mesh.polygons:
        poly.use_smooth = True
    mesh.set_sharp_from_angle(angle=math.radians(smooth_angle))
    if solidify:
        mod = obj.modifiers.new("thickness", "SOLIDIFY")
        mod.thickness = solidify
        mod.offset = 0
    return obj


def loft(
    name,
    rings,
    materials,
    face_material=None,
    flip=False,
    smooth_angle=38,
    closed=False,
    caps=(False, False),
    solidify=0.0,
):
    """Skin a list of rings (equal-length lists of points) into a surface.
    `closed` joins each ring's last point back to its first."""
    bm = bmesh.new()
    verts = [[bm.verts.new(p) for p in ring] for ring in rings]
    count = len(rings[0])
    for i in range(len(rings) - 1):
        for j in range(count if closed else count - 1):
            k = (j + 1) % count
            quad = [verts[i][j], verts[i][k], verts[i + 1][k], verts[i + 1][j]]
            if flip:
                quad.reverse()
            try:
                face = bm.faces.new(quad)
            except ValueError:
                continue
            if face_material:
                face.material_index = face_material(i, j)
    for wanted, ring in zip(caps, (verts[0], verts[-1])):
        if wanted:
            try:
                bm.faces.new(ring)
            except ValueError:
                pass
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0004)
    if closed:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return new_object(name, bm, materials, smooth_angle, solidify)


def box(name, centre, size, mat, bevel=0.03, segments=3, rot=None):
    """A hard-edged block with rounded-over edges."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0], v.co.y * size[1], v.co.z * size[2]))
    if bevel > 0:
        bmesh.ops.bevel(
            bm,
            geom=bm.edges[:],
            offset=min(bevel, min(size) * 0.49),
            segments=segments,
            profile=0.5,
            affect="EDGES",
        )
    m = Euler(rot).to_matrix() if rot else Matrix.Identity(3)
    for v in bm.verts:
        v.co = Vector(centre) + m @ v.co
    return new_object(name, bm, [mat], 50)


def pillow(name, centre, size, mat, e=0.35, ev=None, rot=None, nu=20, nv=12):
    """A cushion: a box whose faces swell and whose corners run soft.
    `e` near 0 is boxy, 1 is an ellipsoid; `ev` is the same top to bottom."""
    ev = e if ev is None else ev
    c = Vector(centre)
    m = Euler(rot).to_matrix() if rot else Matrix.Identity(3)
    rings = []
    for i in range(nv + 1):
        v = -math.pi / 2 + math.pi * i / nv
        cv, sv = signed_power(math.cos(v), ev), signed_power(math.sin(v), ev)
        ring = []
        for k in range(nu):
            u = 2 * math.pi * k / nu
            p = Vector(
                (
                    size[0] / 2 * cv * signed_power(math.cos(u), e),
                    size[1] / 2 * cv * signed_power(math.sin(u), e),
                    size[2] / 2 * sv,
                )
            )
            ring.append(tuple(c + m @ p))
        rings.append(ring)
    return loft(name, rings, [mat], closed=True, smooth_angle=75)


def slab(name, outline, z_top, thickness, mat, bevel=0.02):
    """A flat plate with the given outline of (x, y) points."""
    bm = bmesh.new()
    top = [bm.verts.new((x, y, z_top)) for x, y in outline]
    bottom = [bm.verts.new((x, y, z_top - thickness)) for x, y in outline]
    bm.faces.new(top)
    bm.faces.new(list(reversed(bottom)))
    count = len(outline)
    for i in range(count):
        k = (i + 1) % count
        bm.faces.new([top[i], bottom[i], bottom[k], top[k]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if bevel > 0:
        rim = [e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-6]
        bmesh.ops.bevel(bm, geom=rim, offset=bevel, segments=3, profile=0.5, affect="EDGES")
    return new_object(name, bm, [mat], 60)


def smooth_path(points, steps=4):
    """Catmull-Rom through the points, `steps` pieces per span."""
    pts = [Vector(p) for p in points]
    out = []
    for i in range(len(pts) - 1):
        p0 = pts[max(i - 1, 0)]
        p1, p2 = pts[i], pts[i + 1]
        p3 = pts[min(i + 2, len(pts) - 1)]
        for s in range(steps):
            t = s / steps
            out.append(
                0.5
                * (
                    2 * p1
                    + (p2 - p0) * t
                    + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                    + (3 * p1 - p0 - 3 * p2 + p3) * t**3
                )
            )
    out.append(pts[-1])
    return out


def tube(name, points, radius, mat, sides=10, squash=1.0, caps=True):
    """A round (or oval) tube along a polyline. `squash` widens it in the
    plane that holds the path and the vertical."""
    pts = [Vector(p) for p in points]
    rings = []
    normal = None
    for i, p in enumerate(pts):
        ahead = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
        if normal is None:
            normal = ahead.cross(Vector((0, 0, 1)))
            if normal.length < 0.1:
                normal = ahead.cross(Vector((1, 0, 0)))
        # Carry the frame along without twisting it.
        normal = (normal - ahead * normal.dot(ahead)).normalized()
        binormal = ahead.cross(normal)
        rings.append(
            [
                tuple(p + normal * math.cos(a) * radius + binormal * math.sin(a) * radius * squash)
                for a in [k * 2 * math.pi / sides for k in range(sides)]
            ]
        )
    return loft(name, rings, [mat], smooth_angle=60, closed=True, caps=(caps, caps))


AXES = {
    "Z": Matrix.Identity(3),
    "Y": Matrix.Rotation(-math.pi / 2, 3, "X"),
    "X": Matrix.Rotation(math.pi / 2, 3, "Y"),
}


def disc(name, centre, radius, depth, mat, axis="Y", segments=16, rot=None, radius2=None):
    """A short cylinder or cone along an axis; radius2 is the far end."""
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        segments=segments,
        radius1=radius,
        radius2=radius if radius2 is None else radius2,
        depth=depth,
    )
    m = AXES[axis]
    if rot:
        m = Euler(rot).to_matrix() @ m
    for v in bm.verts:
        v.co = Vector(centre) + m @ v.co
    return new_object(name, bm, [mat])


def torus(name, centre, major, minor, mat, axis="Z", rot=None, segments=28, sides=8):
    m = AXES[axis]
    if rot:
        m = Euler(rot).to_matrix() @ m
    rings = []
    for i in range(segments + 1):
        a = 2 * math.pi * i / segments
        ring = []
        for k in range(sides):
            b = 2 * math.pi * k / sides
            r = major + minor * math.cos(b)
            ring.append(tuple(Vector(centre) + m @ Vector((r * math.cos(a), r * math.sin(a), minor * math.sin(b)))))
        rings.append(ring)
    return loft(name, rings, [mat], closed=True, smooth_angle=70)


def sweep_points(path, inboard, up, side=1):
    """Offset a plan-view path sideways and upward."""
    pts = [Vector(p) for p in path]
    out = []
    for i, p in enumerate(pts):
        d = pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]
        d.z = 0
        d.normalize()
        out.append(p + Vector((-d.y, d.x, 0)) * side * inboard + Vector((0, 0, up)))
    return out


def sweep(name, path, profile, materials, face_material=None, side=1, smooth_angle=45):
    """Run a closed (inboard, up) profile along a plan-view path."""
    rails = [sweep_points(path, a, b, side) for a, b in profile]
    rings = [[tuple(rails[j][i]) for j in range(len(profile))] for i in range(len(path))]
    return loft(name, rings, materials, face_material, closed=True, caps=(True, True), smooth_angle=smooth_angle)
