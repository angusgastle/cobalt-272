import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
	BufferAttribute,
	BufferGeometry,
	DataTexture,
	type Group,
	Matrix3,
	type Mesh,
	type MeshStandardMaterial,
	RepeatWrapping,
	SRGBColorSpace,
	type Texture,
	TextureLoader,
	Vector2,
	Vector3,
} from "three/webgpu";
import {
	createFirBoughTexture,
	createFirTreeTexture,
	createLeafAtlasTexture,
	createLeafClusterTexture,
} from "./foliage-textures";
import type { TreeMode } from "./types";

/*
 * Everything the lake downloads. All of it is CC0 from Poly Haven; the
 * models are built with scripts/lake/build-models.sh, and
 * public/lake/CREDITS.md lists each source.
 */

const BASE = "/lake";

export interface ModelSet {
	/** One geometry per variation, each centred on its own origin. */
	geometries: BufferGeometry[];
	map: Texture;
	normalMap: Texture | null;
	roughnessMap: Texture | null;
}

export interface ScanTree {
	/** Unit height, standing on the origin, with a `foliage` attribute. */
	geometry: BufferGeometry;
	leaves: Texture;
	/** Multiplier on the leaf photograph's colour. */
	tone: [number, number, number];
	/**
	 * Multiplier on the leaves' opacity. Fine, feathery leaves average
	 * out to mostly transparent at a distance and need help to stay visible.
	 */
	coverage: number;
}

export interface LakeAssets {
	rocks: ModelSet;
	ferns: ModelSet;
	groundForest: Texture;
	groundBed: Texture;
	groundRock: Texture;
	barkFir: Texture;
	barkBroadleaf: Texture;
	firBough: Texture;
	firTree: Texture;
	leafCluster: Texture;
	/** Sixteen scanned twigs and herb stems on one sheet, for the shrubs. */
	sprigs: Texture;
	/** A fallen trunk about 4 m long lying along x, a stump, and three dead branches. */
	log: ModelSet;
	stump: ModelSet;
	driftwood: ModelSet;
	/** The scanned trees, each with its own leaf sheet; only in `scan` mode. */
	scanTrees: ScanTree[];
	scanFirs: ScanTree[];
	/** The boat, bow toward -z, origin on the waterline amidships. */
	boat: Group;
	dispose: () => void;
}

/**
 * The models are stored compressed: positions, normals and texture
 * coordinates are small integers, with the scale that restores them kept
 * on the model's node and on its textures. Instancing uses the bare
 * geometry, so undo that here and hand back plain floating-point data.
 */
const unpack = (mesh: Mesh): BufferGeometry => {
	const source = mesh.geometry;
	const material = mesh.material as MeshStandardMaterial;
	mesh.updateWorldMatrix(true, false);
	const normalMatrix = new Matrix3().getNormalMatrix(mesh.matrixWorld);
	material.map?.updateMatrix();
	const uvMatrix = material.map?.matrix ?? new Matrix3();

	const position = source.getAttribute("position");
	const normal = source.getAttribute("normal");
	const coords = source.getAttribute("uv");
	const positions = new Float32Array(position.count * 3);
	const normals = new Float32Array(position.count * 3);
	const uvs = new Float32Array(position.count * 2);
	const v = new Vector3();
	const t = new Vector2();
	for (let i = 0; i < position.count; i++) {
		v.fromBufferAttribute(position, i)
			.applyMatrix4(mesh.matrixWorld)
			.toArray(positions, i * 3);
		v.fromBufferAttribute(normal, i)
			.applyMatrix3(normalMatrix)
			.normalize()
			.toArray(normals, i * 3);
		t.fromBufferAttribute(coords as BufferAttribute, i)
			.applyMatrix3(uvMatrix)
			.toArray(uvs, i * 2);
	}

	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(positions, 3));
	geometry.setAttribute("normal", new BufferAttribute(normals, 3));
	geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
	geometry.setIndex(source.index);
	return geometry;
};

const loadModelSet = async (loader: GLTFLoader, url: string): Promise<ModelSet> => {
	const gltf = await loader.loadAsync(url);
	const meshes: Mesh[] = [];
	gltf.scene.traverse((object) => {
		if ((object as Mesh).isMesh) meshes.push(object as Mesh);
	});
	const first = meshes[0]?.material as MeshStandardMaterial | undefined;
	if (!first?.map) throw new Error(`Unexpected model contents: ${url}`);
	const geometries = meshes.map(unpack);
	// The scale is baked into the coordinates now; clear it from the textures.
	for (const texture of [first.map, first.normalMap, first.roughnessMap]) {
		if (!texture) continue;
		texture.offset.set(0, 0);
		texture.repeat.set(1, 1);
		texture.updateMatrix();
	}
	return {
		geometries,
		map: first.map,
		normalMap: first.normalMap,
		roughnessMap: first.roughnessMap,
	};
};

/**
 * Load an offline-baked scanned tree (`scripts/lake/optimize-baked-trees.mjs`):
 * already merged into 1 primitive, trunk-centred on the origin, scaled to unit
 * height, with rounded crown normals and `_FOLIAGE` exposure pre-computed.
 * Only applies the quantization TRS node matrix so `InstancedMesh` receives
 * world-ready float coordinates without per-vertex crown math.
 */
const loadTreeModel = async (loader: GLTFLoader, url: string): Promise<BufferGeometry> => {
	const gltf = await loader.loadAsync(url);
	let bakedMesh: Mesh | null = null;
	gltf.scene.traverse((object) => {
		const mesh = object as Mesh;
		if (mesh.isMesh && mesh.geometry.getAttribute("_foliage")) {
			bakedMesh = mesh;
		}
	});

	if (bakedMesh) {
		const mesh = bakedMesh as Mesh;
		const geometry = unpack(mesh);
		const foliageAttr = mesh.geometry.getAttribute("_foliage");
		// WebGPU requires 4-byte aligned vertex formats (float32); glTF quantized
		// _FOLIAGE is stored as 1-byte normalized Uint8, so widen the 1D array cleanly.
		const count = foliageAttr.count;
		const foliageFloats = new Float32Array(count);
		for (let i = 0; i < count; i++) {
			foliageFloats[i] = foliageAttr.getX(i);
		}
		geometry.setAttribute("foliage", new BufferAttribute(foliageFloats, 1));
		mesh.geometry.dispose();
		return geometry;
	}

	// Fallback for unbaked multi-part source GLBs
	const parts: { geometry: BufferGeometry; leaves: boolean; trunk: boolean }[] = [];
	gltf.scene.traverse((object) => {
		const mesh = object as Mesh;
		if (!mesh.isMesh) return;
		const name = (mesh.material as MeshStandardMaterial).name;
		parts.push({
			geometry: unpack(mesh),
			leaves: name.includes("leaves") || name.includes("twig"),
			trunk: name.includes("trunk"),
		});
		mesh.geometry.dispose();
	});
	const trunk = parts.find((part) => part.trunk);
	if (!trunk || !parts.some((part) => part.leaves)) {
		throw new Error(`Unexpected model contents: ${url}`);
	}

	let low = Infinity;
	let high = -Infinity;
	for (const part of parts) {
		const position = part.geometry.getAttribute("position");
		for (let i = 0; i < position.count; i++) {
			low = Math.min(low, position.getY(i));
			high = Math.max(high, position.getY(i));
		}
	}
	const foot = new Vector3();
	let footCount = 0;
	const trunkPosition = trunk.geometry.getAttribute("position");
	for (let i = 0; i < trunkPosition.count; i++) {
		if (trunkPosition.getY(i) > low + (high - low) * 0.04) continue;
		foot.x += trunkPosition.getX(i);
		foot.z += trunkPosition.getZ(i);
		footCount++;
	}
	foot.divideScalar(Math.max(1, footCount));
	foot.y = low;
	const shrink = 1 / (high - low);

	const total = parts.reduce((sum, part) => sum + part.geometry.getAttribute("position").count, 0);
	const positions = new Float32Array(total * 3);
	const normals = new Float32Array(total * 3);
	const uvs = new Float32Array(total * 2);
	const foliage = new Float32Array(total);
	const indices: number[] = [];
	const crown = new Vector3();
	let crownCount = 0;
	let offset = 0;
	for (const part of parts) {
		const position = part.geometry.getAttribute("position");
		const normal = part.geometry.getAttribute("normal");
		const coords = part.geometry.getAttribute("uv");
		for (let i = 0; i < position.count; i++) {
			const at = (offset + i) * 3;
			positions[at] = (position.getX(i) - foot.x) * shrink;
			positions[at + 1] = (position.getY(i) - foot.y) * shrink;
			positions[at + 2] = (position.getZ(i) - foot.z) * shrink;
			normals[at] = normal.getX(i);
			normals[at + 1] = normal.getY(i);
			normals[at + 2] = normal.getZ(i);
			uvs[(offset + i) * 2] = coords.getX(i);
			uvs[(offset + i) * 2 + 1] = coords.getY(i);
			if (part.leaves) {
				foliage[offset + i] = 1;
				crown.x += positions[at];
				crown.y += positions[at + 1];
				crown.z += positions[at + 2];
				crownCount++;
			}
		}
		const index = part.geometry.getIndex();
		if (index) for (let i = 0; i < index.count; i++) indices.push(offset + index.getX(i));
		offset += position.count;
		part.geometry.dispose();
	}
	crown.divideScalar(Math.max(1, crownCount));

	let reach = 0;
	for (let i = 0; i < total; i++) {
		if (foliage[i] === 0) continue;
		reach = Math.max(reach, Math.hypot(positions[i * 3] - crown.x, positions[i * 3 + 2] - crown.z));
	}
	const out = new Vector3();
	const n = new Vector3();
	for (let i = 0; i < total; i++) {
		if (foliage[i] === 0) continue;
		out.set(
			positions[i * 3] - crown.x,
			positions[i * 3 + 1] - crown.y,
			positions[i * 3 + 2] - crown.z
		);
		const exposure = out.length() / (reach * 1.15) + out.y / Math.max(0.2, 1 - crown.y) / 2;
		foliage[i] = Math.min(1, Math.max(0.3, 0.3 + exposure * 0.7));
		out.normalize();
		n.fromArray(normals, i * 3);
		if (n.dot(out) < 0) n.negate();
		n.multiplyScalar(0.45).addScaledVector(out, 0.55);
		n.y += 0.12;
		n.normalize().toArray(normals, i * 3);
	}

	const geometry = new BufferGeometry();
	geometry.setAttribute("position", new BufferAttribute(positions, 3));
	geometry.setAttribute("normal", new BufferAttribute(normals, 3));
	geometry.setAttribute("uv", new BufferAttribute(uvs, 2));
	geometry.setAttribute("foliage", new BufferAttribute(foliage, 1));
	geometry.setIndex(indices);
	return geometry;
};

const loadScanTree = async (
	loader: GLTFLoader,
	texLoader: TextureLoader,
	model: string,
	leaves: string,
	tone: [number, number, number],
	coverage: number
): Promise<ScanTree> => {
	const [geometry, sheet] = await Promise.all([
		loadTreeModel(loader, `${BASE}/models/${model}.glb`),
		createLeafAtlasTexture(texLoader, `${BASE}/textures/${leaves}-rgba.webp`),
	]);
	return { geometry, leaves: sheet, tone, coverage };
};

/** Promise.all for a fixed list, reporting each one as it settles. */
const countdown = <T extends readonly unknown[]>(
	onProgress: ((done: number, total: number) => void) | undefined,
	items: T
): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> => {
	let done = 0;
	return Promise.all(
		items.map((item) =>
			Promise.resolve(item).then((value) => {
				done += 1;
				onProgress?.(done, items.length);
				return value;
			})
		)
	) as Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }>;
};

const loadTiling = async (loader: TextureLoader, url: string) => {
	const texture = await loader.loadAsync(url);
	texture.colorSpace = SRGBColorSpace;
	texture.wrapS = RepeatWrapping;
	texture.wrapT = RepeatWrapping;
	return texture;
};

const makeEmptyTexture = () => {
	const tex = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
	tex.needsUpdate = true;
	return tex;
};

/** `onProgress` hears how many of the downloads have finished, out of how many. */
export const loadLakeAssets = async (
	trees: TreeMode,
	onProgress?: (done: number, total: number) => void
): Promise<LakeAssets> => {
	const models = new GLTFLoader();
	models.setMeshoptDecoder(MeshoptDecoder);
	const textures = new TextureLoader();
	const needProceduralCards = trees !== "scan";
	const [
		rocks,
		ferns,
		groundForest,
		groundBed,
		groundRock,
		barkFir,
		barkBroadleaf,
		firBough,
		firTree,
		leafCluster,
		sprigs,
		log,
		stump,
		driftwood,
		scanTrees,
		scanFirs,
		boat,
	] = await countdown(onProgress, [
		loadModelSet(models, `${BASE}/models/rocks.glb`),
		loadModelSet(models, `${BASE}/models/ferns.glb`),
		loadTiling(textures, `${BASE}/textures/ground-forest.jpg`),
		loadTiling(textures, `${BASE}/textures/ground-bed.jpg`),
		loadTiling(textures, `${BASE}/textures/ground-rock.jpg`),
		loadTiling(textures, `${BASE}/textures/bark-fir.jpg`),
		loadTiling(textures, `${BASE}/textures/bark-broadleaf.jpg`),
		needProceduralCards
			? createFirBoughTexture(`${BASE}/textures/fir-twig-rgba.webp`)
			: Promise.resolve(makeEmptyTexture()),
		needProceduralCards
			? createFirTreeTexture(`${BASE}/textures/fir-twig-rgba.webp`)
			: Promise.resolve(makeEmptyTexture()),
		// Bushes in scan mode still use leafCluster, so build it from the pre-cut RGBA WebP.
		createLeafClusterTexture(`${BASE}/textures/leaves-rgba.webp`),
		createLeafAtlasTexture(textures, `${BASE}/textures/sprigs-rgba.webp`),
		loadModelSet(models, `${BASE}/models/log.glb`),
		loadModelSet(models, `${BASE}/models/stump.glb`),
		loadModelSet(models, `${BASE}/models/driftwood.glb`),
		trees === "scan"
			? Promise.all([
					loadScanTree(models, textures, "tree-broadleaf", "leaves", [0.64, 0.92, 0.44], 1.15),
					loadScanTree(
						models,
						textures,
						"tree-jacaranda",
						"jacaranda-leaves",
						[0.76, 0.96, 0.48],
						2.8
					),
				])
			: [],
		trees === "scan"
			? Promise.all([
					loadScanTree(models, textures, "tree-fir-a", "fir-twig", [0.36, 0.56, 0.34], 4.6),
					loadScanTree(models, textures, "tree-fir-b", "fir-twig", [0.36, 0.56, 0.34], 4.6),
				])
			: [],
		models.loadAsync(`${BASE}/models/boat.glb`).then((gltf) => gltf.scene),
	]);

	return {
		rocks,
		ferns,
		groundForest,
		groundBed,
		groundRock,
		barkFir,
		barkBroadleaf,
		firBough,
		firTree,
		leafCluster,
		sprigs,
		log,
		stump,
		driftwood,
		scanTrees,
		scanFirs,
		boat,
		dispose: () => {
			for (const tree of [...scanTrees, ...scanFirs]) {
				tree.geometry.dispose();
				tree.leaves.dispose();
			}
			for (const set of [rocks, ferns, log, stump, driftwood]) {
				for (const geometry of set.geometries) geometry.dispose();
				set.map.dispose();
				set.normalMap?.dispose();
				set.roughnessMap?.dispose();
			}
			groundForest.dispose();
			groundBed.dispose();
			groundRock.dispose();
			barkFir.dispose();
			barkBroadleaf.dispose();
			firBough.dispose();
			firTree.dispose();
			leafCluster.dispose();
			sprigs.dispose();
		},
	};
};
