import {
	atomicAdd,
	atomicStore,
	Fn,
	If,
	instancedArray,
	instanceIndex,
	storage,
	uint,
	uniform,
	uniformArray,
	vec3,
} from "three/tsl";
import {
	BufferGeometry,
	type ComputeNode,
	Frustum,
	IndirectStorageBufferAttribute,
	type InstancedMesh,
	Matrix4,
	type Node,
	type PerspectiveCamera,
	type Sphere,
	StorageInstancedBufferAttribute,
	Vector3,
	Vector4,
	type WebGPURenderer,
} from "three/webgpu";
import type { Vec3Uniform } from "./types";

/**
 * Per-instance culling on the GPU, with indirect draws.
 *
 * The scene's instanced meshes are culled on the CPU only as whole sectors,
 * so a mesh that is partly in view draws every one of its instances. Each
 * frame a compute pass tests every instance's bounding sphere and copies the
 * ones that matter, packed together, into the buffers the mesh draws from;
 * an atomic counter becomes the instance count of an indirect draw, so the
 * CPU never reads anything back.
 *
 * An instance is kept if any pass can see it: the camera, the water's
 * mirror (the sphere reflected in the waterline), or, for shadow casters,
 * the sun (the sphere swept away from the sun by `shadowReach` metres, so a
 * tree out of frame still casts its shadow into it).
 *
 * The packing order changes from frame to frame, so a culled mesh's
 * material must not key anything on `instanceIndex` (the vegetation sways by
 * a hash of the instance colour instead), and must set `positionPrevious`
 * itself: three's motion vectors compare against a CPU copy of the matrices,
 * which the compute pass never writes. Vegetation never moves, so its
 * previous position is its current one.
 */
export interface InstanceCuller {
	/**
	 * Cull this mesh from now on. Its matrices and colours are taken over.
	 * With `within`, only instances that close to the camera (metres, over
	 * the ground) are drawn at all: for detail that something cheaper
	 * replaces further off.
	 */
	add: (mesh: InstancedMesh, shadowReach: number, within?: number) => boolean;
	/** Run the culling for the camera as it is about to be drawn. */
	update: (renderer: WebGPURenderer, camera: PerspectiveCamera) => void;
	dispose: () => void;
}

/** Height of the still water, which the mirror reflects in. */
const WATERLINE = 0;

export const createInstanceCuller = (sunDirection: Vec3Uniform): InstanceCuller => {
	const planeValues = Array.from({ length: 6 }, () => new Vector4());
	const planes = uniformArray(planeValues, "vec4");
	const eye = uniform(new Vector3());
	const frustum = new Frustum();
	const viewProjection = new Matrix4();
	const resets: ComputeNode[] = [];
	const culls: ComputeNode[] = [];
	const geometries: BufferGeometry[] = [];

	/** True when the sphere (centre, radius) is on the inside of all six planes. */
	const inside = (centre: Node<"vec3">, radius: Node<"float">) => {
		let all: Node<"bool"> | null = null;
		for (let i = 0; i < 6; i++) {
			const plane = planes.element(i) as unknown as Node<"vec4">;
			const ok = plane.xyz.dot(centre).add(plane.w).greaterThanEqual(radius.negate());
			all = all ? all.and(ok) : ok;
		}
		return all as Node<"bool">;
	};
	/** True when the sphere swept from `a` to `b` touches the frustum. */
	const sweptInside = (a: Node<"vec3">, b: Node<"vec3">, radius: Node<"float">) => {
		let all: Node<"bool"> | null = null;
		for (let i = 0; i < 6; i++) {
			const plane = planes.element(i) as unknown as Node<"vec4">;
			const nearest = plane.xyz.dot(a).max(plane.xyz.dot(b)).add(plane.w);
			const ok = nearest.greaterThanEqual(radius.negate());
			all = all ? all.and(ok) : ok;
		}
		return all as Node<"bool">;
	};

	const add = (mesh: InstancedMesh, shadowReach: number, within?: number) => {
		const n = mesh.count;
		const source = mesh.geometry;
		const colors = mesh.instanceColor;
		if (n === 0 || !colors || source.groups.length > 1) return false;
		if (!source.boundingSphere) source.computeBoundingSphere();
		const bounds = source.boundingSphere as Sphere;

		// A geometry of its own, sharing the vertex data, because the draw
		// arguments live on the geometry and meshes share geometries.
		const geometry = new BufferGeometry();
		for (const [name, attribute] of Object.entries(source.attributes))
			geometry.setAttribute(name, attribute);
		if (source.index) geometry.setIndex(source.index);
		geometry.boundingSphere = bounds.clone();
		const elements = source.index ? source.index.count : source.attributes.position.count;
		// drawIndexedIndirect: index count, instance count, first index, base
		// vertex, first instance. drawIndirect has no base vertex.
		const args = new IndirectStorageBufferAttribute(
			new Uint32Array(source.index ? [elements, 0, 0, 0, 0] : [elements, 0, 0, 0]),
			1
		);
		geometry.setIndirect(args);

		// Each instance's bounding sphere in world space (the mesh sits at
		// the origin, as all the vegetation does).
		const spheres = new Float32Array(n * 4);
		const matrix = new Matrix4();
		const centre = new Vector3();
		for (let i = 0; i < n; i++) {
			mesh.getMatrixAt(i, matrix);
			centre.copy(bounds.center).applyMatrix4(matrix);
			spheres.set(
				[centre.x, centre.y, centre.z, bounds.radius * matrix.getMaxScaleOnAxis()],
				i * 4
			);
		}

		const sphereData = instancedArray(spheres, "vec4");
		const allMatrices = storage(
			new StorageInstancedBufferAttribute(
				Float32Array.from(mesh.instanceMatrix.array.subarray(0, n * 16)),
				16
			),
			"mat4",
			n
		);
		const allColors = storage(
			new StorageInstancedBufferAttribute(Float32Array.from(colors.array.subarray(0, n * 3)), 3),
			"vec3",
			n
		);
		const drawnMatrices = new StorageInstancedBufferAttribute(n, 16);
		const drawnColors = new StorageInstancedBufferAttribute(n, 3);
		const outMatrices = storage(drawnMatrices, "mat4", n);
		const outColors = storage(drawnColors, "vec3", n);
		// The instance count, counted up atomically as instances are kept.
		const counter = storage(args, "uint", args.count).toAtomic() as unknown as {
			element: (index: number) => Node<"uint">;
		};

		resets.push(
			Fn(() => {
				atomicStore(counter.element(1), uint(0));
			})().compute(1)
		);
		culls.push(
			Fn(() => {
				const sphere = sphereData.element(instanceIndex);
				const at = sphere.xyz;
				const radius = sphere.w;
				let keep = inside(at, radius).or(
					inside(vec3(at.x, at.y.negate().add(2 * WATERLINE), at.z), radius)
				);
				if (shadowReach > 0 && mesh.castShadow) {
					keep = keep.or(sweptInside(at, at.sub(sunDirection.mul(shadowReach)), radius));
				}
				if (within) keep = keep.and(at.xz.distance(eye.xz).lessThan(within));
				If(keep, () => {
					const slot = atomicAdd(counter.element(1), uint(1)).toVar();
					outMatrices.element(slot).assign(allMatrices.element(instanceIndex));
					outColors.element(slot).assign(allColors.element(instanceIndex));
				});
			})().compute(n)
		);

		mesh.instanceMatrix = drawnMatrices;
		mesh.instanceColor = drawnColors;
		mesh.geometry = geometry;
		geometries.push(geometry);
		return true;
	};

	return {
		add,
		update: (renderer, camera) => {
			if (culls.length === 0) return;
			viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
			frustum.setFromProjectionMatrix(viewProjection, camera.coordinateSystem);
			frustum.planes.forEach((plane, i) => {
				planeValues[i].set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
			});
			eye.value.setFromMatrixPosition(camera.matrixWorld);
			renderer.compute([...resets, ...culls]);
		},
		dispose: () => {
			for (const pass of [...resets, ...culls]) pass.dispose();
			for (const geometry of geometries) geometry.dispose();
		},
	};
};
