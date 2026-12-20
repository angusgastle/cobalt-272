"""
Build the lake's boat in Blender and export it as a GLB.

    blender -b -P scripts/lake/build-boat.py -- <out.glb> [preview.png]

The site serves a meshopt-compressed copy. Keep every node, since the
engine finds parts by name:

    npx @gltf-transform/cli@4.5.1 optimize <out.glb> public/lake/models/boat.glb \
        --compress meshopt --join false --flatten false --instance false \
        --palette false --simplify false --texture-compress false

A 27-foot sterndrive bowrider in the style of a mid-2000s Cobalt 272:
white bottom, a red stripe low on black topsides, white deck cap, a long
raked tinted windshield, a forward-leaning wakeboard tower, an extended
swim platform, twin-propeller drive, and exhaust grilles let into the aft
quarters. Proportions and layout (stripe height, windshield, consoles,
tower) were fitted to a side-on photo of a 272 in another colourway.
The transom carries the model number, 272 (set in Arial Bold Italic
where macOS has it, else Blender's own font), but no maker's name or
logo.

The parts live in scripts/lake/boat/ and run in order in one namespace:
lib (materials and mesh helpers), hull, stern, interior, topsides, export.

Units are metres. In Blender the bow points along +Y and Z is up, with
the origin on the waterline amidships; the glTF exporter turns that into
a boat that faces -Z with Y up, which is how the scene expects it.
"""

import os
import sys

argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
HERE = os.path.dirname(os.path.abspath(__file__))
SPACE = {
    "__name__": "boat",
    "OUT": argv[0] if argv else "boat.glb",
    "PREVIEW": argv[1] if len(argv) > 1 else None,
}
for part in ("lib", "hull", "stern", "interior", "topsides", "export"):
    path = os.path.join(HERE, "boat", part + ".py")
    with open(path) as source:
        exec(compile(source.read(), path, "exec"), SPACE)
