#!/bin/sh
# Rebuild the lake's GLB models from Poly Haven glTF downloads with
# glTF-Transform (simplify, meshopt compression, WebP textures).
#
#   sh scripts/lake/build-models.sh <folder-with-downloads> <output-folder>
#
# The download folder holds one sub-folder per asset, each containing the
# 1k glTF from polyhaven.com (rock_moss_set_01, fern_02, tree_small_02,
# jacaranda_tree, fir_tree_01, dead_tree_trunk_02, tree_stump_01,
# dry_branches_medium_01).
# Before running, remove the "translation" entries from each .gltf's
# nodes: Poly Haven lays variations out side by side, and the scene wants
# every variation centred on its own origin.
set -e
SRC="$1"
OUT="$2"
#   optimise <asset> <output> <simplify ratio> [simplify error] [texture size]
optimise() {
	npx --yes @gltf-transform/cli@latest optimize "$SRC/$1/$1.gltf" "$OUT/$2.glb" \
		--compress meshopt --texture-compress webp --texture-size "${5:-1024}" \
		--join false --flatten false --instance false --palette false \
		--simplify true --simplify-error "${4:-0.02}" --simplify-ratio "$3"
}
optimise rock_moss_set_01 rocks 0.2
optimise fern_02 ferns 0.75
# Fallen wood for the shoreline.
optimise dead_tree_trunk_02 log 0.035 0.03 1024
npx --yes @gltf-transform/cli@latest webp "$OUT/log.glb" "$OUT/log.glb" --quality 70
optimise tree_stump_01 stump 0.06 0.03 512
optimise dry_branches_medium_01 driftwood 0.14 0.03 512

# Scanned trees are thinned first (see thin-tree.mjs), and carry no
# textures: the scene supplies bark and leaf sheets itself.
#   tree <asset> <output> <keep one leaf in> <keep one twig in> <simplify ratio> <simplify error> [mesh]
tree() {
	node "$(dirname "$0")/thin-tree.mjs" "$SRC/$1/$1.gltf" "$SRC/$1/tree_thin.gltf" "$3" "$4" $7
	npx --yes @gltf-transform/cli@latest optimize "$SRC/$1/tree_thin.gltf" "$OUT/$2.glb" \
		--compress meshopt --join false --flatten false --instance false --palette false \
		--prune-attributes false \
		--simplify true --simplify-error "$6" --simplify-ratio "$5"
}
tree tree_small_02 tree-broadleaf 9 1 0.3 0.01
tree jacaranda_tree tree-jacaranda 5 8 0.1 0.03
# The fir download holds three trees; the seventh argument picks one.
tree fir_tree_01 tree-fir-a 30 1 0.35 0.02 0
tree fir_tree_01 tree-fir-b 18 1 0.35 0.02 1

# Bake hero crown exposure (_FOLIAGE), rounded normals, and RGBA WebP foliage atlases offline.
node "$(dirname "$0")/optimize-baked-trees.mjs"
node "$(dirname "$0")/bake-foliage-textures.mjs"

# The shrubs' twig sheet is baked in Blender from six more downloads
# (shrub_01 to shrub_04, nettle_plant, periwinkle_plant); these keep their
# "translation" entries:
#   blender -b -P scripts/lake/bake-sprigs.py -- "$SRC" public/lake/textures
