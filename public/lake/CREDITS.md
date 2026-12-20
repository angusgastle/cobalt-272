# Lake assets and credits

The lake scene is drawn live with [Three.js](https://threejs.org) (MIT licence) using its WebGPU renderer.

## Third-party assets

All from [Poly Haven](https://polyhaven.com), released under CC0 (public domain). Credit is not required; it is given here anyway.

| File | Source asset | Authors | Changes made |
|---|---|---|---|
| `models/rocks.glb` | [Rock Moss Set 01](https://polyhaven.com/a/rock_moss_set_01) | Kless Gyzen | Six rocks simplified from 63,127 to 12,614 triangles, meshopt-compressed, 1k WebP textures |
| `models/ferns.glb` | [Fern 02](https://polyhaven.com/a/fern_02) | Rob Tuytel (scanning), Rico Cilliers (modelling) | Four ferns simplified from 6,232 to 4,672 triangles, meshopt-compressed, 1k WebP textures |
| `textures/fir-twig.jpg`, `textures/fir-twig-alpha.jpg`, `textures/fir-twig-rgba.webp`, `textures/bark-fir.jpg` | [Fir Tree 01](https://polyhaven.com/a/fir_tree_01) | Rob Tuytel (photography), Rico Cilliers (modelling) | Textures only, pre-cut into RGBA WebP with mipmap skirt; bark resized to 512 px |
| `models/tree-fir-a.glb`, `models/tree-fir-b.glb` | [Fir Tree 01](https://polyhaven.com/a/fir_tree_01) | Rob Tuytel (photography), Rico Cilliers (modelling) | Two of the three trees. Twigs thinned and crown exposure baked offline into ~28,500 and ~26,900 triangles (`meshopt`-compressed); model textures removed |
| `textures/leaves.jpg`, `textures/leaves-alpha.jpg`, `textures/leaves-rgba.webp`, `textures/bark-broadleaf.jpg` | [Tree Small 02](https://polyhaven.com/a/tree_small_02) | Rico Cilliers | Textures resized to 512 px and pre-cut into RGBA WebP |
| `models/tree-broadleaf.glb` | [Tree Small 02](https://polyhaven.com/a/tree_small_02) | Rico Cilliers | Leaves thinned and crown exposure baked offline into ~31,000 triangles (`meshopt`-compressed); textures removed |
| `models/tree-jacaranda.glb`, `textures/jacaranda-leaves.jpg`, `textures/jacaranda-leaves-alpha.jpg`, `textures/jacaranda-leaves-rgba.webp` | [Jacaranda Tree](https://polyhaven.com/a/jacaranda_tree) | Rico Cilliers (guidance: Rob Tuytel) | Leaves and twigs thinned and crown exposure baked offline into ~35,000 triangles (`meshopt`-compressed); model textures removed. Leaf sheet pre-cut at 1k RGBA WebP |
| `textures/sprigs-rgba.webp` | [Shrub 04](https://polyhaven.com/a/shrub_04), [Shrub 02](https://polyhaven.com/a/shrub_02), [Shrub 01](https://polyhaven.com/a/shrub_01), [Shrub 03](https://polyhaven.com/a/shrub_03), [Nettle Plant](https://polyhaven.com/a/nettle_plant), [Periwinkle Plant](https://polyhaven.com/a/periwinkle_plant) | Rico Cilliers (the four shrubs); Rob Tuytel (photography) and Rico Cilliers (modelling) for the nettle; Amal Kumar for the periwinkle | Sixteen sprigs drawn side-on, unlit, into one 1536 px RGBA sheet (`scripts/lake/bake-sprigs.py`); the scene hangs them on cards to build its shrubs and herbs |
| `models/log.glb` | [Dead Tree Trunk 02](https://polyhaven.com/a/dead_tree_trunk_02) | Jenelle van Heerden (photography), Rico Cilliers (processing) | Simplified from 83,128 to 2,898 triangles, meshopt-compressed, 1k WebP textures |
| `models/stump.glb` | [Tree Stump 01](https://polyhaven.com/a/tree_stump_01) | Rob Tuytel | Simplified from 41,046 to 2,460 triangles, meshopt-compressed, 512 px WebP textures |
| `models/driftwood.glb` | [Dry Branches Medium 01](https://polyhaven.com/a/dry_branches_medium_01) | Rico Cilliers | Three branches simplified from 16,803 to 2,749 triangles, meshopt-compressed, 512 px WebP textures |
| `textures/ground-forest.jpg` | [Forest Ground 01](https://polyhaven.com/a/forrest_ground_01) | Rob Tuytel | 1k colour map, recompressed |
| `textures/ground-bed.jpg` | [River Small Rocks](https://polyhaven.com/a/river_small_rocks) | Rob Tuytel (photography, processing), Rico Cilliers (minor adjustment) | 1k colour map, recompressed |
| `textures/ground-rock.jpg` | [Mossy Rock](https://polyhaven.com/a/mossy_rock) | Rob Tuytel | Colour map resized to 512 px |

The models are built with glTF-Transform; `scripts/lake/build-models.sh`, `scripts/lake/optimize-baked-trees.mjs`, and `scripts/lake/bake-foliage-textures.mjs` hold the offline build steps.

Reeds, birds and fish are generated in code and use no third-party assets. Opt-in ambient nature audio (`lib/lake/audio.ts`) layers procedural WebAudio wind and hull water-wash with CC0 nature recordings (`audio/ambient/CREDITS.md`: *Ambient Bird Sounds* by isaiah658 and *Beach Ocean Waves* by jasinski, CC0 1.0).

## Our own files

| File | Notes |
|---|---|
| `cards/*.png` | Placeholder badge cards drawn by `scripts/lake/render-cards.mjs`. |
| `poster.jpg` | Captured from our own render of the scene. Shown while loading and on browsers without WebGPU. |

## Audio by the author

| File | Notes |
|---|---|
| `audio/engine-idle.mp3` | Boat engine at idle, cut to loop (0.3 s lead-in and lead-out; see `ENGINE_PAD` in `lib/lake/audio.ts`) |
| `audio/engine-run.mp3` | Boat engine at speed, cut to loop the same way |
| `audio/loon-call.mp3` | Loon call, played at most once a minute from across the water |
| `audio/let-the-day-drift-in.mp3` | *Let the Day Drift In*, the music played from the boat's tower speakers |

Supplied by the author, Angus Gastle, and released with this repository.

## Boat

`models/boat.glb` is our own model, generated in Blender by `scripts/lake/build-boat.py` and the parts in `scripts/lake/boat/`, then compressed with glTF-Transform (`meshopt`). It is styled after a 27-foot sterndrive bowrider (black hull, red stripe, straight sheer and a steep stem) and carries the model number 272 on its transom but no maker's name or logo.
