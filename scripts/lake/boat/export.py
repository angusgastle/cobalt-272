"""Write the GLB and, when asked, render preview stills."""

for obj in bpy.context.scene.collection.objects:
    obj.select_set(True)
bpy.ops.export_scene.gltf(
    filepath=OUT,
    export_format="GLB",
    export_apply=True,
    export_yup=True,
    export_normals=True,
    export_materials="EXPORT",
)
depsgraph = bpy.context.evaluated_depsgraph_get()
triangles = 0
for o in bpy.context.scene.collection.objects:
    if o.type == "MESH":
        mesh = o.evaluated_get(depsgraph).to_mesh()
        triangles += sum(len(p.vertices) - 2 for p in mesh.polygons)
print(f"BOAT: {len(bpy.context.scene.collection.objects)} objects, {triangles} triangles -> {OUT}")

if PREVIEW:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 24
    scene.cycles.device = "CPU"
    scene.render.resolution_x = 1100
    scene.render.resolution_y = 640
    world = bpy.data.worlds.new("world")
    world.use_nodes = True
    nodes = world.node_tree.nodes
    sky = nodes.new("ShaderNodeTexSky")
    world.node_tree.links.new(sky.outputs[0], nodes["Background"].inputs[0])
    nodes["Background"].inputs[1].default_value = 0.35
    scene.world = world
    scene.view_settings.exposure = -1.2
    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    # name: position, target, lens. Each matches one of the reference photos.
    views = {
        "profile": ((30.0, -0.2, 1.2), (0, -0.2, 0.8), 95),
        "trailer": ((7.5, 8.5, 1.5), (0, 0.4, 0.5), 45),
        "stern": ((-4.2, -9.5, 1.9), (0, -2.6, 0.4), 45),
        "cockpit": ((-0.9, -4.6, 3.4), (0, 0.3, 0.6), 30),
        "bow": ((0.0, 6.6, 3.0), (0, 1.8, 0.6), 35),
        "drive": ((-2.0, -6.6, -0.25), (0, -4.25, -0.5), 50),
        "helm": ((0.1, -2.2, 2.0), (0.45, 0.2, 0.85), 30),
        "top": ((0.01, 0.2, 15.5), (0, 0.2, 0), 45),
        "nose": ((4.2, 8.6, 0.9), (0, 2.6, 0.35), 45),
        "bowseat": ((-0.95, 1.55, 2.0), (0.45, 2.35, 0.45), 16),
        "quarter": ((-3.4, -6.2, 2.7), (-0.7, -2.8, 0.85), 40),
    }
    wanted = os.environ.get("BOAT_VIEWS")
    for label, (position, target, lens) in views.items():
        if wanted and label not in wanted.split(","):
            continue
        camera.data.lens = lens
        camera.location = position
        direction = Vector(target) - Vector(position)
        camera.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = PREVIEW.replace(".png", f"-{label}.png")
        bpy.ops.render.render(write_still=True)
