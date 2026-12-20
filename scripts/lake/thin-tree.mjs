/**
 * Thin a scanned Poly Haven tree so it can be drawn in real time.
 *
 *   node scripts/lake/thin-tree.mjs <in.gltf> <out.gltf> <keepOneLeafIn> <keepOneBranchIn> [mesh]
 *
 * Some downloads hold several trees side by side; `mesh` picks one by
 * its index, and the output then holds that tree alone, on the origin.
 *
 * A scanned tree is mostly leaves: about two million triangles of them,
 * each leaf (or small spray) a separate island of geometry. Mesh
 * simplifiers cannot merge separate islands, so this keeps one island in
 * every N and enlarges the survivors about their own centres so the crown
 * stays as full. Twigs are thinned the same way, but boughs (islands of
 * 1,500 vertices or more) are always kept at their own size. The trunk is
 * left alone for glTF-Transform to simplify.
 * Output is a plain .gltf + .bin beside it, ready for build-models.sh.
 */
import fs from "node:fs";
import path from "node:path";

const [input, output, leafArg, branchArg, meshArg] = process.argv.slice(2);
if (!input || !output || !leafArg || !branchArg) {
	console.error("usage: thin-tree.mjs <in.gltf> <out.gltf> <keepOneLeafIn> <keepOneBranchIn>");
	process.exit(1);
}
const dir = path.dirname(input);
const gltf = JSON.parse(fs.readFileSync(input, "utf8"));
const bin = fs.readFileSync(path.join(dir, gltf.buffers[0].uri));

const SIZE = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const read = (index) => {
	const accessor = gltf.accessors[index];
	const view = gltf.bufferViews[accessor.bufferView];
	const Type = { 5126: Float32Array, 5123: Uint16Array, 5125: Uint32Array }[accessor.componentType];
	const offset = bin.byteOffset + (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
	const length = accessor.count * SIZE[accessor.type];
	// Copy, so the result is aligned whatever the source offset was.
	return new Type(bin.buffer.slice(offset, offset + length * Type.BYTES_PER_ELEMENT));
};

// Deterministic, so a rebuild gives the same tree.
let seed = 12345;
const random = () => {
	seed = (seed * 1664525 + 1013904223) >>> 0;
	return seed / 4294967296;
};

const chunks = [];
let byteLength = 0;
const out = { ...gltf, accessors: [], bufferViews: [], buffers: [], meshes: [] };
const addAccessor = (array, type, target, bounds) => {
	const bytes = Buffer.from(array.buffer, array.byteOffset, array.byteLength);
	const padded = Buffer.alloc(Math.ceil(bytes.length / 4) * 4);
	bytes.copy(padded);
	chunks.push(padded);
	out.bufferViews.push({ buffer: 0, byteOffset: byteLength, byteLength: bytes.length, target });
	byteLength += padded.length;
	const accessor = {
		bufferView: out.bufferViews.length - 1,
		componentType: array instanceof Float32Array ? 5126 : 5125,
		count: array.length / SIZE[type],
		type,
	};
	if (bounds) {
		const min = [Infinity, Infinity, Infinity];
		const max = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < array.length; i += 3) {
			for (let c = 0; c < 3; c++) {
				min[c] = Math.min(min[c], array[i + c]);
				max[c] = Math.max(max[c], array[i + c]);
			}
		}
		accessor.min = min;
		accessor.max = max;
	}
	out.accessors.push(accessor);
	return out.accessors.length - 1;
};

const thin = (primitive, keepOneIn, label, structureSize = Infinity) => {
	const position = read(primitive.attributes.POSITION);
	const normal = read(primitive.attributes.NORMAL);
	const uv = read(primitive.attributes.TEXCOORD_0);
	const index = read(primitive.indices);
	const count = position.length / 3;

	// Islands: vertices joined by any chain of triangles.
	const parent = new Uint32Array(count);
	for (let i = 0; i < count; i++) parent[i] = i;
	const find = (i) => {
		while (parent[i] !== i) {
			parent[i] = parent[parent[i]];
			i = parent[i];
		}
		return i;
	};
	for (let i = 0; i < index.length; i += 3) {
		const a = find(index[i]);
		const b = find(index[i + 1]);
		const c = find(index[i + 2]);
		parent[b] = a;
		parent[c] = a;
	}

	const sum = new Map();
	for (let i = 0; i < count; i++) {
		const root = find(i);
		let entry = sum.get(root);
		if (!entry) {
			entry = { x: 0, y: 0, z: 0, n: 0, keep: keepOneIn <= 1 || random() < 1 / keepOneIn };
			sum.set(root, entry);
		}
		entry.x += position[i * 3];
		entry.y += position[i * 3 + 1];
		entry.z += position[i * 3 + 2];
		entry.n++;
	}

	// Big islands are the tree's structure (boughs, not twigs): always kept.
	for (const entry of sum.values()) {
		if (entry.n >= structureSize) {
			entry.keep = true;
			entry.structure = true;
		}
	}

	// Survivors grow by the square root of the thinning, which keeps the
	// total leaf area, and so the fullness of the crown, the same.
	const grow = keepOneIn <= 1 ? 1 : Math.sqrt(keepOneIn) * 0.85;
	const remap = new Int32Array(count).fill(-1);
	const p = [];
	const n = [];
	const t = [];
	for (let i = 0; i < count; i++) {
		const entry = sum.get(find(i));
		if (!entry.keep) continue;
		remap[i] = p.length / 3;
		const scale = entry.structure ? 1 : grow;
		const cx = entry.x / entry.n;
		const cy = entry.y / entry.n;
		const cz = entry.z / entry.n;
		p.push(
			cx + (position[i * 3] - cx) * scale,
			cy + (position[i * 3 + 1] - cy) * scale,
			cz + (position[i * 3 + 2] - cz) * scale
		);
		n.push(normal[i * 3], normal[i * 3 + 1], normal[i * 3 + 2]);
		t.push(uv[i * 2], uv[i * 2 + 1]);
	}
	const kept = [];
	for (let i = 0; i < index.length; i += 3) {
		if (remap[index[i]] < 0) continue;
		kept.push(remap[index[i]], remap[index[i + 1]], remap[index[i + 2]]);
	}
	console.log(
		`${label}: ${sum.size} islands, ${index.length / 3} -> ${kept.length / 3} triangles (kept one in ${keepOneIn}, grown ${grow.toFixed(2)}x)`
	);
	return {
		attributes: {
			POSITION: addAccessor(new Float32Array(p), "VEC3", 34962, true),
			NORMAL: addAccessor(new Float32Array(n), "VEC3", 34962),
			TEXCOORD_0: addAccessor(new Float32Array(t), "VEC2", 34962),
		},
		indices: addAccessor(new Uint32Array(kept), "SCALAR", 34963),
		material: primitive.material,
	};
};

const chosen = meshArg === undefined ? gltf.meshes : [gltf.meshes[Number(meshArg)]];
for (const mesh of chosen) {
	const primitives = mesh.primitives.map((primitive) => {
		const name = gltf.materials[primitive.material].name ?? "";
		if (name.includes("leaves") || name.includes("twig")) {
			return thin(primitive, Number(leafArg), "leaves");
		}
		if (name.includes("branch") || name.includes("bark")) {
			return thin(primitive, Number(branchArg), "branches", 1500);
		}
		return thin(primitive, 1, "trunk");
	});
	out.meshes.push({ name: mesh.name, primitives });
}

// The scene supplies its own bark and leaf textures, so the model
// carries shapes only; the material names say which part is which.
// Each gets its own flat colour only so that the optimiser, which merges
// identical materials, keeps the three parts apart.
out.materials = gltf.materials.map((material, i) => ({
	name: material.name,
	doubleSided: true,
	pbrMetallicRoughness: { baseColorFactor: [0.2 + i * 0.3, 0.5, 0.2, 1], metallicFactor: 0 },
}));
delete out.textures;
delete out.images;
delete out.samplers;
if (meshArg !== undefined) {
	out.nodes = [{ name: chosen[0].name, mesh: 0 }];
	out.scenes = [{ nodes: [0] }];
	out.scene = 0;
}
delete out.extensionsUsed;
delete out.extensionsRequired;

const binName = `${path.basename(output, ".gltf")}.bin`;
out.buffers = [{ uri: binName, byteLength }];
fs.writeFileSync(path.join(path.dirname(output), binName), Buffer.concat(chunks));
fs.writeFileSync(output, JSON.stringify(out));
