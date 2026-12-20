import { abs, cos, Fn, float, Loop, mod, sin, uniform, uv, vec2, vec4 } from "three/tsl";
import {
	LinearFilter,
	LinearMipmapLinearFilter,
	NodeMaterial,
	QuadMesh,
	RenderTarget,
	RepeatWrapping,
	type Texture,
	UnsignedByteType,
	type WebGPURenderer,
} from "three/webgpu";

/**
 * Live caustics: the net of light the waves focus onto the lake bed,
 * redrawn every frame into one small tile that the bed repeats.
 *
 * A baked net slid about under the bed only ever moved; real caustics
 * re-form as the waves pass, lines pinching into bright knots, splitting
 * and joining again. Here each texel follows a point through a few rounds
 * of a wave interference map and gathers light where the rounds crowd
 * together, which is how a wave surface focuses sunlight. Every term is
 * periodic over the tile, so it repeats without a seam.
 *
 * Drawn at a fixed small size, so it costs the same at any screen size.
 */
export interface Caustics {
	/** R: caustic intensity, 0..1, tiling. */
	texture: Texture;
	/** Advance the pattern to `time` seconds and redraw it. */
	update: (renderer: WebGPURenderer, time: number) => void;
	dispose: () => void;
}

const TAU = Math.PI * 2;
const ROUNDS = 5;

export const createCaustics = (size = 512): Caustics => {
	const time = uniform(0);

	const target = new RenderTarget(size, size, {
		type: UnsignedByteType,
		depthBuffer: false,
		generateMipmaps: true,
		minFilter: LinearMipmapLinearFilter,
		magFilter: LinearFilter,
	});
	target.texture.wrapS = RepeatWrapping;
	target.texture.wrapT = RepeatWrapping;
	target.texture.anisotropy = 8;

	const material = new NodeMaterial();
	material.fragmentNode = Fn(() => {
		const p = mod(uv().mul(TAU), TAU).sub(250).toVar();
		const i = p.toVar();
		const gathered = float(1).toVar();
		const sharpness = float(0.005);
		Loop(ROUNDS, ({ i: n }) => {
			// Each round runs at its own pace, so the rounds drift through
			// one another and the knots they make keep moving.
			const t = time.mul(float(1).sub(float(3.5).div(float(n).add(1))));
			i.assign(
				p.add(vec2(cos(t.sub(i.x)).add(sin(t.add(i.y))), sin(t.sub(i.y)).add(cos(t.add(i.x)))))
			);
			gathered.addAssign(
				float(1).div(
					vec2(
						p.x.div(sin(i.x.add(t)).div(sharpness)),
						p.y.div(cos(i.y.add(t)).div(sharpness))
					).length()
				)
			);
		});
		gathered.divAssign(ROUNDS);
		const line = float(1.17).sub(gathered.pow(1.4));
		// The threads, with the soft glow between them cut away: thin bright
		// lines on a dark ground. (A steeper power instead kept only the
		// knots and lost the threads joining them.)
		const light = abs(line).pow(8).sub(0.15).mul(1.6).clamp(0, 1);
		return vec4(light, light, light, 1);
	})();

	const quad = new QuadMesh(material);

	return {
		texture: target.texture,
		update: (renderer, seconds) => {
			time.value = seconds;
			const previous = renderer.getRenderTarget();
			renderer.setRenderTarget(target);
			quad.render(renderer);
			renderer.setRenderTarget(previous);
		},
		dispose: () => {
			target.dispose();
			material.dispose();
		},
	};
};
