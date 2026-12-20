import { positionLocal, positionWorld, smoothstep, texture, uniform, vec2, vec3 } from "three/tsl";
import {
	AdditiveBlending,
	BufferAttribute,
	BufferGeometry,
	Color,
	DoubleSide,
	type Group,
	Mesh,
	MeshBasicNodeMaterial,
	PlaneGeometry,
	PointLight,
	Raycaster,
	type Scene,
	SphereGeometry,
	type Texture,
	Vector3,
} from "three/webgpu";
import type { FloatUniform } from "./types";

export interface BoatLights {
	setOn: (on: boolean) => void;
	readonly on: boolean;
	/** Call each frame with the boat's place and heading. */
	update: (dt: number, position: Vector3, heading: number) => void;
	dispose: () => void;
}

/** The sheet of water the underwater glow is drawn on, in metres. */
const GLOW_WIDTH = 13;
const GLOW_LENGTH = 17;

/** The accent colour of the courtesy and underwater lights. */
const ACCENT = new Color(0.08, 1.0, 0.36);

/**
 * The boat's evening lights, in the style of a modern bowrider at dusk:
 * green underwater lights that set the water glowing behind the transom,
 * green courtesy lighting in the cockpit, a warm lamp over the swim
 * platform, and the navigation lights the rules ask for (red and green at
 * the bow, an all-round white on the stern pole).
 *
 * Positions are in the model's own space: bow toward -z, y up, origin on
 * the waterline amidships.
 */
export const createBoatLights = (
	scene: Scene,
	model: Group,
	timeNode: FloatUniform,
	noiseTexture: Texture
): BoatLights => {
	const amount = uniform(0);
	let on = false;
	let level = 0;

	// ── Light cast on the boat itself ──
	const lamps: { light: PointLight; power: number }[] = [];
	const lamp = (
		colour: Color | number,
		power: number,
		reach: number,
		x: number,
		y: number,
		z: number
	) => {
		const light = new PointLight(colour, 0, reach, 2);
		light.position.set(x, y, z);
		model.add(light);
		lamps.push({ light, power });
	};
	lamp(ACCENT, 8, 5, 0, 0.5, 0.9); // cockpit sole
	lamp(ACCENT, 4.5, 4, 0, 0.55, -1.9); // bow seating
	lamp(0xffd2a0, 1.4, 3, 0, 0.6, 4.1); // swim platform

	// ── Courtesy strips: a line of green light at toe height round the
	// cockpit. Found by feeling outward from the centreline for the first
	// upright surface, so the strip follows the seat bases and side panels
	// of whatever hull is loaded.
	model.updateMatrixWorld(true);
	const caster = new Raycaster();
	caster.near = 0.2;
	caster.far = 1.3;
	const stripY = 0.34;
	const stripHalf = 0.014;
	const from = new Vector3();
	const along = new Vector3();
	const normal = new Vector3();
	const stripPositions: number[] = [];
	for (const side of [-1, 1]) {
		let last: Vector3 | null = null;
		for (let z = -3.3; z <= 2.95; z += 0.08) {
			model.localToWorld(from.set(0, stripY, z));
			model
				.localToWorld(along.set(side, stripY, z))
				.sub(from)
				.normalize();
			caster.set(from, along);
			const hit = caster.intersectObject(model, true).find((found) => {
				if (!found.face) return false;
				normal.copy(found.face.normal).transformDirection(found.object.matrixWorld);
				return normal.dot(along) < -0.35;
			});
			if (!hit) {
				last = null;
				continue;
			}
			// Stand the strip a hair off the surface, toward the centreline.
			const at = model.worldToLocal(hit.point.clone());
			at.x -= side * 0.006;
			if (last && Math.abs(at.x - last.x) < 0.14) {
				stripPositions.push(
					last.x,
					stripY - stripHalf,
					last.z,
					at.x,
					stripY - stripHalf,
					at.z,
					at.x,
					stripY + stripHalf,
					at.z,
					last.x,
					stripY - stripHalf,
					last.z,
					at.x,
					stripY + stripHalf,
					at.z,
					last.x,
					stripY + stripHalf,
					last.z
				);
			}
			last = at;
		}
	}
	const stripGeometry = new BufferGeometry();
	stripGeometry.setAttribute("position", new BufferAttribute(new Float32Array(stripPositions), 3));
	const stripMaterial = new MeshBasicNodeMaterial();
	stripMaterial.colorNode = vec3(ACCENT.r, ACCENT.g, ACCENT.b).mul(5).mul(amount);
	stripMaterial.side = DoubleSide;
	stripMaterial.fog = false;
	const strips = new Mesh(stripGeometry, stripMaterial);
	strips.visible = false;
	model.add(strips);

	// ── Lamps you can see: small bright beads that bloom ──
	const beads: Mesh[] = [];
	const beadGeometry = new SphereGeometry(1, 10, 8);
	const beadMaterials: MeshBasicNodeMaterial[] = [];
	const bead = (
		colour: [number, number, number],
		size: number,
		x: number,
		y: number,
		z: number
	) => {
		const material = new MeshBasicNodeMaterial();
		material.colorNode = vec3(...colour).mul(amount);
		material.fog = false;
		const mesh = new Mesh(beadGeometry, material);
		mesh.scale.setScalar(size);
		mesh.position.set(x, y, z);
		mesh.visible = false;
		model.add(mesh);
		beads.push(mesh);
		beadMaterials.push(material);
	};
	bead([16, 16, 14], 0.04, 0, 1.63, 3.37); // all-round white, on its pole in the trunk fitting
	bead([16, 0.7, 0.5], 0.028, -0.07, 1.07, -3.8); // port: red
	bead([0.6, 14, 2.4], 0.028, 0.07, 1.07, -3.8); // starboard: green
	for (const side of [-1, 1]) {
		bead([1, 11, 4], 0.03, side * 0.82, -0.12, 3.74); // underwater lights on the transom
		bead([9, 7, 4.5], 0.02, side * 0.55, 0.3, 4.6); // platform courtesy lights, at its aft edge
	}

	// ── The water lit from below ──
	const glowGeometry = new PlaneGeometry(GLOW_WIDTH, GLOW_LENGTH, 1, 1);
	glowGeometry.rotateX(-Math.PI / 2);
	const glowMaterial = new MeshBasicNodeMaterial();
	glowMaterial.transparent = true;
	glowMaterial.depthWrite = false;
	glowMaterial.blending = AdditiveBlending;
	glowMaterial.fog = false;
	const p = positionLocal.xz;
	// A pool behind the transom, where the lights point, and a faint halo
	// round the rest of the hull.
	const behind = p.sub(vec2(0, 4.7)).div(vec2(2.3, 2.6)).length();
	const pool = behind.mul(behind).mul(-1.5).exp();
	const round = p.div(vec2(2.6, 5.6)).length();
	const halo = round.pow(4).mul(-1.1).exp().mul(0.12);
	// The light must be gone before the sheet it is drawn on ends, or the
	// sheet's edge shows as a line across the water.
	const edge = smoothstep(1.0, 0.55, p.x.abs().div(GLOW_WIDTH / 2)).mul(
		smoothstep(1.0, 0.55, p.y.abs().div(GLOW_LENGTH / 2))
	);
	// Light through moving water is never even: break it with drifting noise.
	const shimmer = texture(
		noiseTexture,
		positionWorld.xz.div(2.6).add(vec2(timeNode.mul(0.05), timeNode.mul(-0.04)))
	);
	const caustic = texture(
		noiseTexture,
		positionWorld.xz.div(0.9).sub(vec2(timeNode.mul(0.08), timeNode.mul(0.06)))
	);
	const broken = shimmer.r.mul(0.7).add(caustic.g.oneMinus().mul(0.6)).add(0.25);
	glowMaterial.colorNode = vec3(ACCENT.r, ACCENT.g, ACCENT.b)
		.mul(pool.add(halo))
		.mul(edge)
		.mul(broken)
		.mul(amount)
		.mul(0.5);
	const glow = new Mesh(glowGeometry, glowMaterial);
	glow.frustumCulled = false;
	glow.renderOrder = 11;
	glow.visible = false;
	glow.userData.mainViewOnly = true;
	scene.add(glow);

	return {
		get on() {
			return on;
		},
		setOn: (value) => {
			on = value;
		},
		update: (dt, position, heading) => {
			level += ((on ? 1 : 0) - level) * (1 - Math.exp(-dt * 6));
			if (!on && level < 0.004) level = 0;
			amount.value = level;
			const lit = level > 0;
			glow.visible = lit;
			strips.visible = lit && stripPositions.length > 0;
			for (const mesh of beads) mesh.visible = lit;
			for (const { light, power } of lamps) light.intensity = power * level;
			if (lit) {
				glow.position.set(position.x, 0.045, position.z);
				glow.rotation.y = heading;
			}
		},
		dispose: () => {
			scene.remove(glow);
			glowGeometry.dispose();
			glowMaterial.dispose();
			model.remove(strips);
			stripGeometry.dispose();
			stripMaterial.dispose();
			beadGeometry.dispose();
			for (const material of beadMaterials) material.dispose();
			for (const mesh of beads) model.remove(mesh);
			for (const { light } of lamps) model.remove(light);
		},
	};
};
