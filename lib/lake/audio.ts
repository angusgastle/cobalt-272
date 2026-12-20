/**
 * Opt-in spatial nature soundscape for the Lake Edition.
 *
 * Nothing is downloaded or played until the visitor turns sound on.
 * Combines CC0 forest-bird and shore-lap recordings (/lake/audio/ambient/*,
 * credited in public/lake/CREDITS.md) with real-time WebAudio procedural
 * wind-through-pines (driven by the same wind-gust curve as the lake),
 * hull water-wash, and one-shot cues for the boost and the hotspots.
 *
 * The engine is two recordings of real boats (/lake/audio/engine-*.mp3, see
 * public/lake/CREDITS.md): one idling at a dock, one running at speed. Each
 * is cut to loop without a seam; the two are crossfaded and re-pitched by
 * the boat's speed and throttle, the way a racing game drives its engines.
 *
 * Music is its own switch, independent of the soundscape: one track, streamed
 * and looped, played from the boat's two tower speakers. Each stereo channel
 * comes from its own speaker in the scene, heard from wherever the camera is,
 * and muffled with the camera under water.
 *
 * Two speakers a metre apart, heard from ten metres, sit within a few degrees
 * of each other: the stereo image would never move. So each channel is heard
 * from a point pushed out along the line through the two speakers, in
 * proportion to the camera's distance. From astern the image is wide and the
 * right way round, abeam the near speaker takes over, and from the bow left
 * and right swap. The speakers throw aft, so off their axis the sound dulls;
 * it reaches the ear a second time off the water, rings round the shore, and
 * loses its top end over distance. The engine is placed at the transom, where
 * its exhausts are.
 *
 * The weather is heard too: rain hissing on the water and roaring in a
 * downpour, the wind rising in a storm, and thunder arriving after each
 * flash of lightning, as late as the strike is far. Now and then, no more
 * than once a minute, a loon calls from across the water (a recording, see
 * public/lake/CREDITS.md); very rarely something less natural answers.
 */

export interface BoatSound {
	/** Metres per second. */
	speed: number;
	driving: boolean;
	/** -1..1 throttle position: the engine growls under load. */
	throttle: number;
	/** 0..1 boost and drift amounts. */
	boost: number;
	drift: number;
}

export type LakeCue = "boost" | "dock" | "card" | "leave" | "splash";

/** The weather, as the soundscape hears it. */
export interface SkySound {
	/** 0..1 rain falling. */
	rain: number;
	/** 0..1 how stormy (wind, and thunder about). */
	storm: number;
}

/** A point in the scene, in metres. */
export interface AudioPoint {
	x: number;
	y: number;
	z: number;
}

/** Where the soundscape is heard from, and where the boat's sounds come from. */
export interface SoundPlacement {
	/** The camera: its position, the way it faces, and its up. */
	ear: AudioPoint;
	forward: AudioPoint;
	up: AudioPoint;
	/** The port and starboard tower speakers, and the way they face. */
	speakers: [AudioPoint, AudioPoint];
	facing: AudioPoint;
	/** The transom, between the exhausts. */
	engine: AudioPoint;
	/** 0..1: how far the camera is under the water. */
	underwater: number;
}

const MUSIC_URL = "/lake/audio/let-the-day-drift-in.mp3";
const LOON_URL = "/lake/audio/loon-call.mp3";
const MUSIC_LEVEL = 0.9;

export interface LakeAudio {
	readonly enabled: boolean;
	setEnabled: (on: boolean) => Promise<boolean>;
	readonly music: boolean;
	/** Music from the boat's speakers, on its own switch; resolves to whether it plays. */
	setMusic: (on: boolean) => Promise<boolean>;
	/** Move the listener and the boat's sounds; call every frame while sound or music plays. */
	place: (placement: SoundPlacement) => void;
	update: (time: number, boat: BoatSound, sky?: SkySound) => void;
	/** A loon's call from across the water; `pan` is -1 (left) to 1 (right). */
	loon: (pan: number) => void;
	/** Something else out on the water: a rare, eerie synthetic wail. Same `pan`. */
	wail: (pan: number) => void;
	/** Thunder from a lightning strike this many metres away; it arrives at the speed of sound. */
	thunder: (metres: number) => void;
	/** A one-shot sound effect; silent while sound is off. */
	cue: (name: LakeCue) => void;
	dispose: () => void;
}

/**
 * In each engine file the loop sits between this many seconds of lead-in
 * and lead-out (see the loop tool's padding), so an MP3 decoder's start-up
 * silence never lands inside the loop.
 */
const ENGINE_PAD = 0.3;

export const createLakeAudio = (): LakeAudio => {
	let ctx: AudioContext | null = null;
	let master: GainNode | null = null;
	let windGain: GainNode | null = null;
	let windFilter: BiquadFilterNode | null = null;
	let wavesGain: GainNode | null = null;
	let birdsGain: GainNode | null = null;
	let engineGain: GainNode | null = null;
	let idleLayer: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
	let runLayer: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
	let runTone: BiquadFilterNode | null = null;
	let noise: AudioBuffer | null = null;
	let loonCall: AudioBuffer | null = null;
	let boostWas = false;
	let wakeWashGain: GainNode | null = null;
	let wakeWashFilter: BiquadFilterNode | null = null;
	let rainGain: GainNode | null = null;
	let rainBody: GainNode | null = null;
	let enabled = false;
	let disposed = false;
	let comp: DynamicsCompressorNode | null = null;
	/** The lake's own echo: a shared reverb the boat's sounds send into. */
	let lake: ConvolverNode | null = null;
	let enginePanner: PannerNode | null = null;
	let engineSend: GainNode | null = null;
	let natureReady = false;
	let music: {
		element: HTMLAudioElement;
		gain: GainNode;
		tone: BiquadFilterNode;
		panners: [PannerNode, PannerNode];
		/** Per speaker: dulls the sound off the speaker's axis. */
		axis: [BiquadFilterNode, BiquadFilterNode];
		bounce: DelayNode;
		send: GainNode;
	} | null = null;
	let musicAxis = 0;
	let musicAir = 0;
	let musicBounce = 0;
	let musicWet = 0;
	let musicOn = false;
	let musicUnder = 0;
	let musicStop: ReturnType<typeof setTimeout> | null = null;

	/** The audio context and the output stage everything shares. */
	const ensureContext = () => {
		if (ctx) return ctx;
		const AudioCtor =
			window.AudioContext ||
			(window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
		if (!AudioCtor) return null;
		const c = new AudioCtor();
		ctx = c;
		comp = c.createDynamicsCompressor();
		comp.threshold.value = -14;
		comp.ratio.value = 4;
		comp.connect(c.destination);
		lake = c.createConvolver();
		lake.buffer = lakeEcho(c);
		lake.connect(comp);
		return c;
	};

	/**
	 * An open lake's impulse response: a little pre-delay, then the shore
	 * answering from a few directions, over a soft tail that darkens as it
	 * dies. Different in each ear so the echo has width.
	 */
	const lakeEcho = (c: AudioContext) => {
		const seconds = 2.6;
		const length = Math.floor(c.sampleRate * seconds);
		const buffer = c.createBuffer(2, length, c.sampleRate);
		for (let ch = 0; ch < 2; ch++) {
			const d = buffer.getChannelData(ch);
			let low = 0;
			for (let i = 0; i < length; i++) {
				const t = i / c.sampleRate;
				if (t < 0.025) continue;
				// One-pole low-pass whose cut-off falls as the tail ages.
				const k = 0.5 * Math.exp(-t * 1.6) + 0.04;
				low += k * (Math.random() * 2 - 1 - low);
				d[i] = low * Math.exp(-t / 0.75) * 0.5;
			}
			const echoes = [0.13, 0.21, 0.29, 0.41, 0.58, 0.8];
			echoes.forEach((at, n) => {
				const start = Math.floor((at + (ch ? 0.017 : 0) + Math.random() * 0.02) * c.sampleRate);
				const level = 0.55 * 0.72 ** n;
				// A short smeared tap rather than a click.
				for (let i = 0; i < 900 && start + i < length; i++) {
					d[start + i] += (Math.random() * 2 - 1) * level * Math.exp(-i / 220);
				}
			});
		}
		return buffer;
	};

	const ensureMusic = (c: AudioContext) => {
		if (music || !comp) return music;
		const element = new Audio();
		element.src = MUSIC_URL;
		element.loop = true;
		element.preload = "auto";
		const source = c.createMediaElementSource(element);
		// Voiced like marine speakers on a tower: no deep bass, a forward
		// upper midrange.
		const lowCut = c.createBiquadFilter();
		lowCut.type = "highpass";
		lowCut.frequency.value = 95;
		lowCut.Q.value = 0.8;
		const presence = c.createBiquadFilter();
		presence.type = "peaking";
		presence.frequency.value = 2800;
		presence.Q.value = 0.9;
		presence.gain.value = 2.5;
		const split = c.createChannelSplitter(2);
		const bus = c.createGain();
		const tone = c.createBiquadFilter();
		tone.type = "lowpass";
		tone.frequency.value = c.sampleRate * 0.45;
		tone.Q.value = 0.5;
		const gain = c.createGain();
		gain.gain.value = 0;
		source.connect(lowCut);
		lowCut.connect(presence);
		presence.connect(split);
		const speaker = (channel: number) => {
			const axis = c.createBiquadFilter();
			axis.type = "lowpass";
			axis.frequency.value = c.sampleRate * 0.45;
			axis.Q.value = 0.4;
			const panner = c.createPanner();
			panner.panningModel = "HRTF";
			panner.distanceModel = "inverse";
			panner.refDistance = 5;
			panner.rolloffFactor = 1.1;
			panner.maxDistance = 400;
			// Marine speakers throw their sound aft, over the cockpit.
			panner.coneInnerAngle = 150;
			panner.coneOuterAngle = 300;
			panner.coneOuterGain = 0.45;
			split.connect(axis, channel);
			axis.connect(panner);
			panner.connect(bus);
			return { axis, panner };
		};
		const port = speaker(0);
		const starboard = speaker(1);
		const panners: [PannerNode, PannerNode] = [port.panner, starboard.panner];
		const axis: [BiquadFilterNode, BiquadFilterNode] = [port.axis, starboard.axis];
		bus.connect(tone);
		// The same sound a moment later off the water, duller and softer.
		const bounce = c.createDelay(0.05);
		bounce.delayTime.value = 0.004;
		const bounceTone = c.createBiquadFilter();
		bounceTone.type = "lowpass";
		bounceTone.frequency.value = 4200;
		const bounceGain = c.createGain();
		bounceGain.gain.value = 0.32;
		bus.connect(bounce);
		bounce.connect(bounceTone);
		bounceTone.connect(bounceGain);
		bounceGain.connect(tone);
		tone.connect(gain);
		gain.connect(comp);
		const send = c.createGain();
		send.gain.value = 0.12;
		gain.connect(send);
		if (lake) send.connect(lake);
		music = { element, gain, tone, panners, axis, bounce, send };
		return music;
	};

	const loadLoop = async (
		audioCtx: AudioContext,
		target: GainNode,
		url: string,
		gainValue: number,
		rate = 1,
		offset = 0
	) => {
		try {
			const res = await fetch(url);
			if (!res.ok || disposed) return;
			const buf = await audioCtx.decodeAudioData(await res.arrayBuffer());
			if (disposed) return;
			const src = audioCtx.createBufferSource();
			const g = audioCtx.createGain();
			src.buffer = buf;
			src.loop = true;
			src.playbackRate.value = rate;
			g.gain.value = gainValue;
			src.connect(g);
			g.connect(target);
			src.start(0, Math.min(offset, Math.max(0, buf.duration - 0.1)));
		} catch {
			// Offline or blocked decode: procedural wind/water still works cleanly.
		}
	};

	const init = async () => {
		const c = ensureContext();
		if (!c || !comp) return false;
		if (natureReady) return true;
		natureReady = true;

		master = c.createGain();
		master.gain.value = 0;
		master.connect(comp);

		// Shared 6-second stereo pink-ish noise buffer for wind & hull wake hiss
		const noiseLen = c.sampleRate * 6;
		const noiseBuf = c.createBuffer(2, noiseLen, c.sampleRate);
		for (let ch = 0; ch < 2; ch++) {
			const d = noiseBuf.getChannelData(ch);
			let b0 = 0;
			let b1 = 0;
			let b2 = 0;
			for (let i = 0; i < noiseLen; i++) {
				const white = Math.random() * 2 - 1;
				b0 = 0.99765 * b0 + white * 0.099046;
				b1 = 0.963 * b1 + white * 0.2965164;
				b2 = 0.57 * b2 + white * 1.0526913;
				d[i] = (b0 + b1 + b2 + white * 0.1848) * 0.09;
			}
		}

		// 1. Wind through pines
		const windSrc = c.createBufferSource();
		windSrc.buffer = noiseBuf;
		windSrc.loop = true;
		windFilter = c.createBiquadFilter();
		windFilter.type = "bandpass";
		windFilter.frequency.value = 380;
		windFilter.Q.value = 0.75;
		windGain = c.createGain();
		windGain.gain.value = 0.18;
		windSrc.connect(windFilter);
		windFilter.connect(windGain);
		windGain.connect(master);
		windSrc.start();

		// 2. Hull water spray / wake wash
		const washSrc = c.createBufferSource();
		washSrc.buffer = noiseBuf;
		washSrc.loop = true;
		washSrc.playbackRate.value = 1.15;
		wakeWashFilter = c.createBiquadFilter();
		wakeWashFilter.type = "bandpass";
		wakeWashFilter.frequency.value = 850;
		wakeWashFilter.Q.value = 0.65;
		wakeWashGain = c.createGain();
		wakeWashGain.gain.value = 0;
		washSrc.connect(wakeWashFilter);
		wakeWashFilter.connect(wakeWashGain);
		wakeWashGain.connect(master);
		washSrc.start(0, 1.7);

		noise = noiseBuf;

		// 2b. Rain: a bright hiss of drops on the water, and the duller roar
		// of a downpour under it. Silent until it rains.
		const rainSrc = c.createBufferSource();
		rainSrc.buffer = noiseBuf;
		rainSrc.loop = true;
		rainSrc.playbackRate.value = 0.93;
		const hiss = c.createBiquadFilter();
		hiss.type = "highpass";
		hiss.frequency.value = 1500;
		const sparkle = c.createBiquadFilter();
		sparkle.type = "peaking";
		sparkle.frequency.value = 5200;
		sparkle.gain.value = 4;
		rainGain = c.createGain();
		rainGain.gain.value = 0;
		rainSrc.connect(hiss);
		hiss.connect(sparkle);
		sparkle.connect(rainGain);
		rainGain.connect(master);
		const roar = c.createBiquadFilter();
		roar.type = "lowpass";
		roar.frequency.value = 700;
		rainBody = c.createGain();
		rainBody.gain.value = 0;
		rainSrc.connect(roar);
		roar.connect(rainBody);
		rainBody.connect(master);
		rainSrc.start(0, 3.3);

		// 3. The engine: recorded idle and at-speed loops (only while driving),
		// through a low shelf for chest and a gentle limiter-free mix.
		const chest = c.createBiquadFilter();
		chest.type = "lowshelf";
		chest.frequency.value = 140;
		chest.gain.value = 5;
		engineGain = c.createGain();
		engineGain.gain.value = 0;
		chest.connect(engineGain);
		// Heard from the transom, wherever the camera is.
		enginePanner = c.createPanner();
		enginePanner.panningModel = "HRTF";
		enginePanner.distanceModel = "inverse";
		enginePanner.refDistance = 12;
		enginePanner.rolloffFactor = 0.9;
		enginePanner.maxDistance = 500;
		enginePanner.positionZ.value = -9;
		engineGain.connect(enginePanner);
		enginePanner.connect(master);
		engineSend = c.createGain();
		engineSend.gain.value = 0;
		enginePanner.connect(engineSend);
		if (lake) engineSend.connect(lake);
		// The at-speed recording carries spray and wind; close it down at low
		// revs so only the engine's body comes through, and open it with speed.
		runTone = c.createBiquadFilter();
		runTone.type = "lowpass";
		runTone.frequency.value = 900;
		runTone.Q.value = 0.5;
		runTone.connect(chest);

		const engineLayer = async (url: string, into: AudioNode) => {
			try {
				const res = await fetch(url);
				if (!res.ok || disposed) return null;
				const buffer = await c.decodeAudioData(await res.arrayBuffer());
				if (disposed) return null;
				const source = c.createBufferSource();
				source.buffer = buffer;
				source.loop = true;
				source.loopStart = ENGINE_PAD;
				source.loopEnd = buffer.duration - ENGINE_PAD;
				const gain = c.createGain();
				gain.gain.value = 0;
				source.connect(gain);
				gain.connect(into);
				source.start(0, ENGINE_PAD);
				return { source, gain };
			} catch {
				// Offline or a blocked decode: the boat runs silent, the lake does not.
				return null;
			}
		};
		void engineLayer("/lake/audio/engine-idle.mp3", chest).then((layer) => {
			idleLayer = layer;
		});
		void engineLayer("/lake/audio/engine-run.mp3", runTone).then((layer) => {
			runLayer = layer;
		});

		// 4. CC0 recorded shore water & forest birds
		wavesGain = c.createGain();
		wavesGain.gain.value = 0.34;
		wavesGain.connect(master);

		birdsGain = c.createGain();
		birdsGain.gain.value = 0.28;
		birdsGain.connect(master);

		void Promise.allSettled([
			loadLoop(c, birdsGain, "/lake/audio/ambient/forest-birds.mp3", 0.72, 1.0),
			loadLoop(c, wavesGain, "/lake/audio/ambient/wave-one.mp3", 0.42, 0.78, 0.4),
			loadLoop(c, wavesGain, "/lake/audio/ambient/wave-two.mp3", 0.28, 0.72, 1.9),
			fetch(LOON_URL)
				.then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(res.status)))
				.then((data) => c.decodeAudioData(data))
				.then((buffer) => {
					if (!disposed) loonCall = buffer;
				}),
		]);

		return true;
	};

	/** A filtered noise sweep: the rush of the boost, or water closing in. */
	const whoosh = (from: number, to: number, seconds: number, level: number) => {
		if (!ctx || !master || !noise) return;
		const now = ctx.currentTime;
		const src = ctx.createBufferSource();
		src.buffer = noise;
		const band = ctx.createBiquadFilter();
		band.type = "bandpass";
		band.Q.value = 1.4;
		band.frequency.setValueAtTime(from, now);
		band.frequency.exponentialRampToValueAtTime(to, now + seconds * 0.7);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, now);
		g.gain.exponentialRampToValueAtTime(level, now + seconds * 0.18);
		g.gain.exponentialRampToValueAtTime(0.0001, now + seconds);
		src.connect(band);
		band.connect(g);
		g.connect(master);
		src.start(now, Math.random() * 4);
		src.stop(now + seconds + 0.05);
	};

	/** One plucked note. */
	const note = (
		hz: number,
		at: number,
		seconds: number,
		level: number,
		type: OscillatorType = "triangle",
		slideTo?: number
	) => {
		if (!ctx || !master) return;
		const start = ctx.currentTime + at;
		const osc = ctx.createOscillator();
		osc.type = type;
		osc.frequency.setValueAtTime(hz, start);
		if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, start + seconds);
		const g = ctx.createGain();
		g.gain.setValueAtTime(0.0001, start);
		g.gain.exponentialRampToValueAtTime(level, start + 0.012);
		g.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
		osc.connect(g);
		g.connect(master);
		osc.start(start);
		osc.stop(start + seconds + 0.05);
	};

	/** A recorded loon calling from somewhere across the water, echoing off the shore. */
	const loon = (side: number) => {
		const c = ctx;
		if (!enabled || !c || !master || !loonCall) return;
		const now = c.currentTime;
		const src = c.createBufferSource();
		src.buffer = loonCall;
		// A slightly different bird each time.
		src.playbackRate.value = 0.94 + Math.random() * 0.1;
		// Far off: the air takes the top end.
		const air = c.createBiquadFilter();
		air.type = "lowpass";
		air.frequency.value = 3800 + Math.random() * 1400;
		const pan = c.createStereoPanner();
		pan.pan.value = Math.max(-1, Math.min(1, side)) * 0.8;
		const g = c.createGain();
		g.gain.value = 0.34 + Math.random() * 0.12;
		src.connect(air);
		air.connect(g);
		g.connect(pan);
		pan.connect(master);
		// Half of it heard as its echo off the far shore.
		if (lake) {
			const send = c.createGain();
			send.gain.value = 0.9;
			g.connect(send);
			send.connect(lake);
		}
		src.start(now);
	};

	/**
	 * Not a loon, whatever it once claimed: a synthetic two-note wail from
	 * across the water, kept as a rare and slightly eerie surprise.
	 */
	const wail = (side: number) => {
		const c = ctx;
		if (!enabled || !c || !master) return;
		const now = c.currentTime;
		const pan = c.createStereoPanner();
		pan.pan.value = Math.max(-1, Math.min(1, side)) * 0.85;
		const body = c.createBiquadFilter();
		body.type = "bandpass";
		body.frequency.value = 1100;
		body.Q.value = 0.7;
		const g = c.createGain();
		g.gain.value = 0;
		const level = 0.05 + Math.random() * 0.03;
		const root = 480 + Math.random() * 90;
		// Two notes and a rise: low, up a sixth, held with a waver, and
		// falling away at the end.
		const shape: Array<[number, number]> = [
			[0, root],
			[0.9, root * 1.02],
			[1.25, root * 1.62],
			[2.6, root * 1.58],
			[3.0, root * 1.34],
		];
		const voice = (ratio: number, amount: number, type: OscillatorType) => {
			const osc = c.createOscillator();
			osc.type = type;
			osc.frequency.setValueAtTime(shape[0][1] * ratio, now);
			for (const [at, hz] of shape.slice(1)) {
				osc.frequency.linearRampToValueAtTime(hz * ratio, now + at);
			}
			const vibrato = c.createOscillator();
			vibrato.frequency.value = 5.5;
			const depth = c.createGain();
			depth.gain.value = 6 * ratio;
			vibrato.connect(depth);
			depth.connect(osc.frequency);
			const mixer = c.createGain();
			mixer.gain.value = amount;
			osc.connect(mixer);
			mixer.connect(body);
			osc.start(now);
			vibrato.start(now);
			osc.stop(now + 3.4);
			vibrato.stop(now + 3.4);
		};
		voice(1, 1, "sine");
		voice(2, 0.25, "triangle");
		g.gain.setValueAtTime(0, now);
		g.gain.linearRampToValueAtTime(level, now + 0.25);
		g.gain.setValueAtTime(level * 0.8, now + 0.9);
		g.gain.linearRampToValueAtTime(level, now + 1.3);
		g.gain.setValueAtTime(level, now + 2.5);
		g.gain.linearRampToValueAtTime(0, now + 3.3);
		body.connect(g);
		g.connect(pan);
		pan.connect(master);
		// Mostly heard as its echo: it is far off.
		if (lake) {
			const send = c.createGain();
			send.gain.value = 1.6;
			g.connect(send);
			send.connect(lake);
		}
	};

	const thunder = (metres: number) => {
		if (!enabled || !ctx || !master || !noise) return;
		const start = ctx.currentTime + metres / 343;
		const near = Math.max(0, 1 - metres / 1400);
		const seconds = 4 + Math.random() * 3;
		const src = ctx.createBufferSource();
		src.buffer = noise;
		src.loop = true;
		src.playbackRate.value = 0.5;
		const low = ctx.createBiquadFilter();
		low.type = "lowpass";
		low.Q.value = 0.6;
		low.frequency.setValueAtTime(300 + near * 2200, start);
		low.frequency.exponentialRampToValueAtTime(90, start + seconds);
		const g = ctx.createGain();
		const peak = 0.5 + near * 0.6;
		g.gain.setValueAtTime(0.0001, start);
		// A crack when it is close, then the roll: swells that fade unevenly.
		g.gain.exponentialRampToValueAtTime(peak, start + 0.04 + (1 - near) * 0.5);
		let at = 0.5;
		let level = peak * 0.7;
		while (at < seconds - 0.6) {
			g.gain.exponentialRampToValueAtTime(level * (0.45 + Math.random() * 0.3), start + at);
			at += 0.25 + Math.random() * 0.5;
			g.gain.exponentialRampToValueAtTime(level, start + at);
			at += 0.2 + Math.random() * 0.5;
			level *= 0.72;
		}
		g.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
		src.connect(low);
		low.connect(g);
		g.connect(master);
		if (lake) {
			const send = ctx.createGain();
			send.gain.value = 0.8;
			g.connect(send);
			send.connect(lake);
		}
		src.start(start, Math.random() * 4);
		src.stop(start + seconds + 0.1);
	};

	const cue = (name: LakeCue) => {
		if (!enabled || !ctx) return;
		if (name === "boost") {
			// A thump in the chest, then the rush of air and water.
			note(90, 0, 0.5, 0.4, "sine", 38);
			whoosh(300, 2200, 1.0, 0.42);
		} else if (name === "dock") {
			whoosh(1400, 260, 1.3, 0.16);
			note(196, 0.05, 1.6, 0.12, "sine");
			note(293.66, 0.22, 1.7, 0.09, "sine");
		} else if (name === "card") {
			// A camp-bell fanfare.
			[523.25, 659.25, 783.99, 1046.5].forEach((hz, i) => {
				note(hz, 0.5 + i * 0.09, 0.9, 0.16);
				note(hz * 2.01, 0.5 + i * 0.09, 0.5, 0.05, "sine");
			});
		} else if (name === "splash") {
			// A fish going in: a bright slap of water and a hollow plop.
			whoosh(2600, 900, 0.35, 0.05);
			note(420, 0.02, 0.18, 0.05, "sine", 160);
		} else {
			whoosh(300, 1100, 0.6, 0.1);
		}
	};

	return {
		get enabled() {
			return enabled;
		},
		cue,
		loon,
		wail,
		thunder,
		setEnabled: async (on: boolean) => {
			if (disposed) return false;
			if (on && !natureReady) {
				const ok = await init();
				if (!ok) return false;
			}
			if (!ctx || !master) return false;
			if (on) {
				await ctx.resume();
				enabled = true;
				master.gain.setTargetAtTime(0.42, ctx.currentTime, 0.45);
			} else {
				enabled = false;
				master.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
				engineSend?.gain.setTargetAtTime(0, ctx.currentTime, 0.25);
			}
			return enabled;
		},
		get music() {
			return musicOn;
		},
		setMusic: async (on: boolean) => {
			if (disposed) return false;
			const c = on ? ensureContext() : ctx;
			if (!c) return false;
			const m = on ? ensureMusic(c) : music;
			if (!m) return false;
			if (musicStop) {
				clearTimeout(musicStop);
				musicStop = null;
			}
			if (on) {
				try {
					await c.resume();
					await m.element.play();
				} catch {
					// Autoplay refused or the file is missing: stay off.
					musicOn = false;
					return false;
				}
				musicOn = true;
				m.gain.gain.setTargetAtTime(MUSIC_LEVEL, c.currentTime, 0.6);
			} else {
				musicOn = false;
				m.gain.gain.setTargetAtTime(0, c.currentTime, 0.3);
				// Pause once faded, so the stream stops decoding.
				musicStop = setTimeout(() => {
					if (!musicOn) m.element.pause();
				}, 1600);
			}
			return musicOn;
		},
		place: (p: SoundPlacement) => {
			if (!ctx || (!musicOn && !enabled)) return;
			// Plain values, not scheduled ramps: sixty ramps a second on
			// eighteen parameters piled up automation events in the browser.
			const l = ctx.listener;
			if (l.positionX) {
				l.positionX.value = p.ear.x;
				l.positionY.value = p.ear.y;
				l.positionZ.value = p.ear.z;
				l.forwardX.value = p.forward.x;
				l.forwardY.value = p.forward.y;
				l.forwardZ.value = p.forward.z;
				l.upX.value = p.up.x;
				l.upY.value = p.up.y;
				l.upZ.value = p.up.z;
			} else {
				l.setPosition(p.ear.x, p.ear.y, p.ear.z);
				l.setOrientation(p.forward.x, p.forward.y, p.forward.z, p.up.x, p.up.y, p.up.z);
			}
			if (enginePanner) {
				enginePanner.positionX.value = p.engine.x;
				enginePanner.positionY.value = p.engine.y;
				enginePanner.positionZ.value = p.engine.z;
			}
			const now = ctx.currentTime;
			/** Retarget a parameter only when it has moved enough to hear. */
			const steer = (param: AudioParam, value: number, was: number, by: number, lag: number) => {
				if (Math.abs(value - was) <= Math.abs(was) * by) return was;
				param.cancelScheduledValues(now);
				param.setTargetAtTime(value, now, lag);
				return value;
			};
			const [a, b] = p.speakers;
			const cx = (a.x + b.x) / 2;
			const cy = (a.y + b.y) / 2;
			const cz = (a.z + b.z) / 2;
			const dx = p.ear.x - cx;
			const dy = p.ear.y - cy;
			const dz = p.ear.z - cz;
			const distance = Math.max(0.5, Math.hypot(dx, dy, dz));
			if (enabled && engineSend) {
				// Farther off, more of what reaches you is the lake's echo.
				engineSend.gain.setTargetAtTime(Math.min(0.5, 0.06 + distance / 140), now, 0.3);
			}
			if (!musicOn || !music) return;
			// The line through the two speakers, and how far out along it
			// each channel is heard from.
			let lx = b.x - a.x;
			let ly = b.y - a.y;
			let lz = b.z - a.z;
			const span = Math.hypot(lx, ly, lz) || 1;
			lx /= span;
			ly /= span;
			lz /= span;
			const spread = Math.min(7, Math.max(span / 2, distance * 0.35));
			music.panners.forEach((panner, i) => {
				const out = i === 0 ? -spread : spread;
				panner.positionX.value = cx + lx * out;
				panner.positionY.value = cy + ly * out;
				panner.positionZ.value = cz + lz * out;
				panner.orientationX.value = p.facing.x;
				panner.orientationY.value = p.facing.y;
				panner.orientationZ.value = p.facing.z;
			});
			const open = ctx.sampleRate * 0.45;
			// Behind the speakers' throw the treble falls away.
			const along = (dx * p.facing.x + dy * p.facing.y + dz * p.facing.z) / distance;
			const onAxis = (Math.max(-1, Math.min(1, along)) + 1) / 2;
			const axisHz = Math.min(open, 1900 + 17000 * onAxis * onAxis);
			if (Math.abs(axisHz - musicAxis) > musicAxis * 0.06) {
				musicAxis = axisHz;
				for (const filter of music.axis) filter.frequency.setTargetAtTime(axisHz, now, 0.15);
			}
			// The bounce off the water: the extra path length of sound that
			// reflects off the surface on its way to the ear.
			if (p.ear.y > 0.05) {
				const across = Math.hypot(dx, dz);
				const extra = Math.hypot(across, cy + p.ear.y) - Math.hypot(across, cy - p.ear.y);
				musicBounce = steer(
					music.bounce.delayTime,
					Math.min(0.045, extra / 343),
					musicBounce,
					0.08,
					0.08
				);
			}
			musicWet = steer(music.send.gain, Math.min(0.55, 0.1 + distance / 110), musicWet, 0.05, 0.3);
			// Air takes the top end off over distance; under the surface only
			// the low end gets through at all.
			const under = Math.min(1, Math.max(0, p.underwater));
			const air = Math.min(open, 19000 / (1 + distance / 35));
			const toneHz = air * (1 - under) + 520 * under;
			if (Math.abs(toneHz - musicAir) > musicAir * 0.04 || (under === 0) !== (musicUnder === 0)) {
				musicAir = toneHz;
				musicUnder = under;
				music.tone.frequency.setTargetAtTime(toneHz, now, 0.12);
			}
		},
		update: (time: number, boat: BoatSound, sky: SkySound = { rain: 0, storm: 0 }) => {
			const boosting = boat.boost > 0.35;
			if (boosting && !boostWas) cue("boost");
			boostWas = boosting;
			if (!enabled || !ctx) return;
			const now = ctx.currentTime;
			const { driving } = boat;
			const pace = Math.min(1, Math.abs(boat.speed) / 13.5);
			const load = Math.max(0, boat.throttle);
			// Gust modulation matching the visual gust wave
			const gust = 0.5 + 0.5 * Math.sin(time * 0.23) * Math.cos(time * 0.14 + 0.8);

			if (windGain && windFilter) {
				windGain.gain.setTargetAtTime(
					0.11 + gust * (0.12 + sky.storm * 0.22) + pace * 0.16 + sky.storm * 0.12,
					now,
					0.35
				);
				windFilter.frequency.setTargetAtTime(
					320 + gust * 190 + pace * 340 + sky.storm * 160,
					now,
					0.35
				);
			}
			if (rainGain && rainBody) {
				rainGain.gain.setTargetAtTime(sky.rain * 0.42, now, 0.6);
				rainBody.gain.setTargetAtTime(sky.rain * sky.rain * 0.5, now, 0.6);
			}
			if (birdsGain) {
				// Birds recede slightly as you motor out into open deep water at speed
				// and fall quiet in the rain.
				birdsGain.gain.setTargetAtTime(
					(driving ? Math.max(0.08, 0.26 - pace * 0.18) : 0.3) * (1 - sky.rain * 0.85),
					now,
					0.5
				);
			}
			if (wakeWashGain && wakeWashFilter) {
				// A drifting hull throws a sheet of water: louder, brighter wash.
				wakeWashGain.gain.setTargetAtTime(pace * (0.36 + boat.drift * 0.4), now, 0.18);
				wakeWashFilter.frequency.setTargetAtTime(620 + pace * 950 + boat.drift * 700, now, 0.18);
			}
			if (engineGain) {
				// How far up the rev range the engine is: mostly hull speed, led
				// by the throttle so it answers before the boat does.
				// Closing the throttle drops the revs at once, as an engine does;
				// what is left winds down with the hull as it comes off the plane.
				const revs = Math.min(1.25, pace * 0.45 + load * (0.3 + pace * 0.25) + boat.boost * 0.22);
				// Idle hands over to the at-speed recording between a fast idle
				// and about a third throttle, at equal power so neither dips.
				const mix = Math.min(1, Math.max(0, (revs - 0.06) / 0.34));
				const blend = mix * mix * (3 - 2 * mix);
				const level = driving ? 1 : 0;
				engineGain.gain.setTargetAtTime(level * (0.5 + load * 0.16 + boat.boost * 0.1), now, 0.2);
				if (idleLayer) {
					idleLayer.gain.gain.setTargetAtTime(Math.cos((blend * Math.PI) / 2), now, 0.3);
					// Blipping the throttle raises the idle before it gives way.
					idleLayer.source.playbackRate.setTargetAtTime(0.94 + revs * 1.1, now, 0.3);
				}
				if (runLayer) {
					runLayer.gain.gain.setTargetAtTime(Math.sin((blend * Math.PI) / 2) * 1.1, now, 0.3);
					// Recorded near full speed: slowed for the low revs, true at the top.
					runLayer.source.playbackRate.setTargetAtTime(0.56 + revs * 0.46, now, 0.38);
				}
				runTone?.frequency.setTargetAtTime(700 + revs * 4200 + load * 1200, now, 0.2);
			}
		},
		dispose: () => {
			disposed = true;
			enabled = false;
			musicOn = false;
			if (musicStop) clearTimeout(musicStop);
			if (music) {
				music.element.pause();
				music.element.removeAttribute("src");
				music.element.load();
				music = null;
			}
			if (ctx) {
				void ctx.close().catch(() => {});
				ctx = null;
			}
		},
	};
};
