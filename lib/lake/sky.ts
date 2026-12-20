import { SkyMesh } from "three/addons/objects/SkyMesh.js";
import { cameraPosition, fog, positionWorld, uniform } from "three/tsl";
import { Color, DirectionalLight, HemisphereLight, type Scene, Vector3 } from "three/webgpu";
import type { LightSettings } from "./presets";
import { FOCUS } from "./terrain";
import type { ColorUniform, FloatNode, FloatUniform, Vec3Uniform } from "./types";

export interface Atmosphere {
	/** The sun itself, for materials that light themselves by it alone. */
	sun: DirectionalLight;
	/** Haze colour and amount (0..1) at the point being shaded. */
	fogColor: ColorUniform;
	fogFactor: FloatNode;
	/** Unit vector pointing from the scene toward the sun. */
	sunDirection: Vec3Uniform;
	/** Sun colour multiplied by intensity, for unlit materials. */
	sunRadiance: ColorUniform;
	/** Rough ambient level (0..1.5), for unlit materials. */
	ambient: FloatUniform;
	apply: (settings: LightSettings) => void;
	/** Follow the active focus (bank or boat) snapped to shadow texels so shadows never swim or cut out. */
	setShadowFocus: (x: number, z: number) => void;
	dispose: () => void;
}

const DEG = Math.PI / 180;

export const createAtmosphere = (scene: Scene, shadowMapSize: number): Atmosphere => {
	const sky = new SkyMesh();
	sky.scale.setScalar(8000);
	sky.material.fog = false;
	// Smaller, lower cloud shapes than the default: separate cumulus
	// above the ridgelines rather than one sheet of overcast.
	sky.cloudScale.value = 0.00048;
	sky.cloudElevation.value = 0.62;
	// The sun itself is drawn as glitter on the water; the disc would only
	// add a second, blown-out blob to the reflection.
	sky.showSunDisc.value = 0;
	sky.name = "sky";
	scene.add(sky);

	const sun = new DirectionalLight(0xffffff, 3);
	sun.castShadow = true;
	sun.shadow.mapSize.set(shadowMapSize, shadowMapSize);
	sun.shadow.camera.left = -75;
	sun.shadow.camera.right = 75;
	sun.shadow.camera.top = 75;
	sun.shadow.camera.bottom = -75;
	sun.shadow.camera.near = 1;
	sun.shadow.camera.far = 700;
	sun.shadow.bias = -0.0004;
	sun.shadow.normalBias = 0.06;
	sun.target.position.set(FOCUS.x, 0, FOCUS.z - 12);
	scene.add(sun, sun.target);

	const hemi = new HemisphereLight(0xffffff, 0x444444, 1);
	scene.add(hemi);

	const fogColor = uniform(new Color());
	const fogDensity = uniform(0.0015);
	// Haze that thins with height, plus a denser valley-mist layer pooling
	// just above the lake surface (0..42 m) so distant headlands and the
	// island sit nested in pale morning fog while mountain crests stay visible.
	const fogHeight = positionWorld.y.add(cameraPosition.y).mul(0.5).max(0);
	const valleyMist = fogHeight.mul(-0.042).exp().mul(0.55).add(fogHeight.mul(-0.0095).exp());
	const fogFactor = positionWorld
		.distance(cameraPosition)
		.mul(fogDensity)
		.mul(valleyMist)
		.negate()
		.exp()
		.oneMinus();
	scene.fogNode = fog(fogColor, fogFactor);

	const sunDirection = uniform(new Vector3(0, 1, 0));
	const sunRadiance = uniform(new Color());
	const ambient = uniform(1);

	const dir = new Vector3(0, 1, 0);
	const shadowSpan = 150;
	const texelWorld = shadowSpan / shadowMapSize;
	// Snap granularity in world space (4 shadow texels) so shadows never shimmer when driving.
	const snapStep = Math.max(0.5, texelWorld * 4);
	let focusX = FOCUS.x;
	let focusZ = FOCUS.z - 12;

	const updateSunPosition = () => {
		sun.target.position.set(focusX, 0, focusZ);
		sun.target.updateMatrixWorld();
		sun.position.copy(sun.target.position).addScaledVector(dir, 320);
		sun.updateMatrixWorld();
	};

	const setShadowFocus = (x: number, z: number) => {
		const sx = Math.round(x / snapStep) * snapStep;
		const sz = Math.round(z / snapStep) * snapStep;
		if (sx === focusX && sz === focusZ) return;
		focusX = sx;
		focusZ = sz;
		updateSunPosition();
		sun.shadow.needsUpdate = true;
	};

	const apply = (s: LightSettings) => {
		const el = s.elevation * DEG;
		const az = s.azimuth * DEG;
		dir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el));

		sunDirection.value.copy(dir);
		sunRadiance.value
			.setRGB(s.sunColor[0], s.sunColor[1], s.sunColor[2])
			.multiplyScalar(s.sunIntensity);
		ambient.value = s.hemiIntensity;

		updateSunPosition();
		sun.color.setRGB(s.sunColor[0], s.sunColor[1], s.sunColor[2]);
		sun.intensity = s.sunIntensity;

		hemi.color.setRGB(s.skyColor[0], s.skyColor[1], s.skyColor[2]);
		hemi.groundColor.setRGB(s.groundColor[0], s.groundColor[1], s.groundColor[2]);
		hemi.intensity = s.hemiIntensity;

		fogColor.value.setRGB(s.fogColor[0], s.fogColor[1], s.fogColor[2]);
		fogDensity.value = s.fogDensity;

		sky.sunPosition.value.copy(dir);
		sky.turbidity.value = s.turbidity;
		sky.rayleigh.value = s.rayleigh;
		sky.mieCoefficient.value = s.mie;
		sky.mieDirectionalG.value = s.mieG;
		sky.cloudCoverage.value = s.cloudCoverage;
		sky.cloudDensity.value = s.cloudDensity;
	};

	return {
		sun,
		sunDirection,
		sunRadiance,
		ambient,
		fogColor,
		fogFactor,
		apply,
		setShadowFocus,
		dispose: () => {
			scene.remove(sky, sun, sun.target, hemi);
			sky.geometry.dispose();
			sky.material.dispose();
			sun.dispose();
			hemi.dispose();
		},
	};
};
