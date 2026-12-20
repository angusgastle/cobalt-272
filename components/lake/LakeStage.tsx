"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LAKE_HOTSPOTS } from "@/content/lake-hotspots";
import type { LakeHandle } from "@/lib/lake/engine";
import {
	GRADE_LABELS,
	type GradePreset,
	LIGHT_LABELS,
	type LightPreset,
	WATER_LABELS,
	type WaterPreset,
	WEATHER_LABELS,
	type WeatherPreset,
} from "@/lib/lake/presets";
import { TREE_MODES, type TreeMode } from "@/lib/lake/types";
import LakeCards from "./LakeCards";
import LakeControls from "./LakeControls";
import LakeDriveButtons from "./LakeDriveButtons";
import LakeDrivePad from "./LakeDrivePad";
import LakeHotspotPanel from "./LakeHotspotPanel";
import LakeHud, { type LakeHudHandle } from "./LakeHud";
import LakeLoadingCover from "./LakeLoadingCover";
import "./lake.css";

/** Where the earned badges are remembered between visits. */
const BADGES_KEY = "cobalt-272-badges";

type Status = "checking" | "loading" | "ready" | "unsupported" | "error";

/** True only when the browser hands us a real WebGPU adapter. */
const hasWebGPU = async () => {
	const gpu = (navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } }).gpu;
	if (!gpu) return false;
	try {
		return (await gpu.requestAdapter()) !== null;
	} catch {
		return false;
	}
};

const isLiteDevice = () => {
	const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
	return (
		window.matchMedia("(pointer: coarse)").matches ||
		Math.min(window.innerWidth, window.innerHeight) < 600 ||
		(memory !== undefined && memory <= 4)
	);
};

export default function LakeStage() {
	const mountRef = useRef<HTMLDivElement>(null);
	const statsRef = useRef<HTMLOutputElement>(null);
	const handleRef = useRef<LakeHandle | null>(null);
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const hudRef = useRef<LakeHudHandle>(null);
	const collectedRef = useRef<string[]>([]);
	const [collected, setCollected] = useState<string[]>([]);
	// The hotspot the boat is parked on, and whether its badge was just won.
	const [hotspot, setHotspot] = useState<string | null>(null);
	const [fresh, setFresh] = useState(false);
	const [cardsOpen, setCardsOpen] = useState(false);
	const drivingRef = useRef(false);
	const [boatLights, setBoatLights] = useState(false);
	const [status, setStatus] = useState<Status>("checking");
	const [slow, setSlow] = useState(false);
	// Start-up progress, 0-100, as the engine reports it.
	const [progress, setProgress] = useState(0);
	const [grade, setGrade] = useState<GradePreset>("storm");
	const [weather, setWeather] = useState<WeatherPreset>("clear");
	const [light, setLight] = useState<LightPreset>("morning");
	const [water, setWater] = useState<WaterPreset>("basin");
	const [sound, setSound] = useState(false);
	const [music, setMusic] = useState(false);
	const [ballast, setBallast] = useState(false);
	const [driving, setDriving] = useState(false);
	// With a keyboard the boat is steered by keys; without, by a thumb pad.
	const [canDrive, setCanDrive] = useState(false);

	useEffect(() => {
		const mount = mountRef.current;
		if (!mount) return;

		let cancelled = false;
		let handle: LakeHandle | null = null;
		// A fresh canvas per mount: a WebGPU context cannot be shared between
		// two renderers, and React runs effects twice in development.
		const canvas = document.createElement("canvas");
		canvasRef.current = canvas;
		try {
			const saved: unknown = JSON.parse(window.localStorage.getItem(BADGES_KEY) ?? "[]");
			if (Array.isArray(saved)) {
				const known = saved.filter((id) => LAKE_HOTSPOTS.some((spot) => spot.id === id));
				collectedRef.current = known;
				setCollected(known);
			}
		} catch {
			// Private browsing or a mangled value: start with no badges.
		}
		canvas.className = "block h-full w-full touch-none outline-none";
		canvas.tabIndex = 0;
		canvas.setAttribute("role", "img");
		canvas.setAttribute(
			"aria-label",
			"A calm lake at the edge of a forest, rendered live. Drag or use the arrow keys to look around, scroll to zoom, and move over the water to make ripples."
		);

		const slowTimer = window.setTimeout(() => setSlow(true), 12000);
		// The loading screen stays long enough to be read, however fast the load.
		const shownAt = performance.now();
		const MIN_LOADING_MS = 2200;
		// ?stats shows frame time; ?light= and ?water= pick the starting
		// presets; ?trees= picks how the broadleaf trees are made.
		const params = new URLSearchParams(window.location.search);
		const showStats = params.has("stats");
		const gradeParam = params.get("grade") ?? "";
		const lightParam = params.get("light") ?? "";
		const waterParam = params.get("water") ?? "";
		const weatherParam = params.get("weather") ?? "";
		const treesParam = params.get("trees") as TreeMode | null;
		const trees: TreeMode = treesParam && TREE_MODES.includes(treesParam) ? treesParam : "scan";
		const startGrade: GradePreset =
			gradeParam in GRADE_LABELS ? (gradeParam as GradePreset) : "storm";
		const startLight: LightPreset =
			lightParam in LIGHT_LABELS ? (lightParam as LightPreset) : "morning";
		const startWater: WaterPreset =
			waterParam in WATER_LABELS ? (waterParam as WaterPreset) : "basin";
		const startWeather: WeatherPreset =
			weatherParam in WEATHER_LABELS ? (weatherParam as WeatherPreset) : "clear";

		(async () => {
			if (!(await hasWebGPU())) {
				if (!cancelled) setStatus("unsupported");
				return;
			}
			if (cancelled) return;
			// Only now: without WebGPU there should be no empty canvas for
			// assistive technology to announce.
			mount.appendChild(canvas);
			setStatus("loading");
			setProgress(2);
			try {
				// Loaded on demand so browsers without WebGPU never download it.
				const { createLake } = await import("@/lib/lake/engine");
				if (!cancelled) setProgress((value) => Math.max(value, 4));
				// Building the scene stalls the page for a moment. Let the loading
				// words finish arriving first, so the stall lands on a still screen.
				const settleIn = 900 - (performance.now() - shownAt);
				if (settleIn > 0) await new Promise((resolve) => window.setTimeout(resolve, settleIn));
				if (cancelled) return;
				const created = await createLake(canvas, {
					lite: isLiteDevice(),
					reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
					grade: startGrade,
					light: startLight,
					water: startWater,
					weather: startWeather,
					trees,
					hotspots: LAKE_HOTSPOTS.map((spot) => ({
						id: spot.id,
						x: spot.x,
						z: spot.z,
						eyebrow: spot.eyebrow,
						headline: spot.headline,
						body: spot.body,
						image: spot.card.image,
					})),
					onHud: (hud) => hudRef.current?.update(hud),
					onBoatLights: setBoatLights,
					onBallast: setBallast,
					onProgress: (fraction) => {
						if (!cancelled) setProgress((value) => Math.max(value, 4 + fraction * 96));
					},
					onHotspot: (id) => {
						if (id) {
							const isNew = !collectedRef.current.includes(id);
							if (isNew) {
								collectedRef.current = [...collectedRef.current, id];
								setCollected(collectedRef.current);
								handleRef.current?.setCollected(collectedRef.current);
								handleRef.current?.cue("card");
								try {
									window.localStorage.setItem(BADGES_KEY, JSON.stringify(collectedRef.current));
								} catch {
									// Storage is unavailable: the badges last for this visit only.
								}
							}
							setFresh(isNew);
						}
						// The logo and About button step aside for the cinema bars.
						document.documentElement.toggleAttribute("data-lake-docked", id !== null);
						setHotspot(id);
					},
					onStats: showStats
						? (ms, ratio) => {
								if (statsRef.current) {
									statsRef.current.textContent = `${ms.toFixed(1)} ms · ${(1000 / ms).toFixed(0)} fps · ${ratio.toFixed(2)}x`;
								}
							}
						: undefined,
				});
				if (cancelled) {
					created.dispose();
					return;
				}
				const wait = MIN_LOADING_MS - (performance.now() - shownAt);
				if (wait > 0) await new Promise((resolve) => window.setTimeout(resolve, wait));
				if (cancelled) {
					created.dispose();
					return;
				}
				handle = created;
				handleRef.current = created;
				created.setCollected(collectedRef.current);
				setCanDrive(window.matchMedia("(hover: hover) and (pointer: fine)").matches);
				setGrade(startGrade);
				setLight(startLight);
				setWater(startWater);
				setWeather(startWeather);
				setStatus("ready");
			} catch (error) {
				if (cancelled) return;
				const unsupported = error instanceof Error && error.name === "LakeUnsupportedError";
				if (!unsupported) console.error("Lake failed to start", error);
				setStatus(unsupported ? "unsupported" : "error");
			}
		})();

		return () => {
			cancelled = true;
			window.clearTimeout(slowTimer);
			handle?.dispose();
			handleRef.current = null;
			document.documentElement.removeAttribute("data-lake-driving");
			document.documentElement.removeAttribute("data-lake-docked");
			canvas.remove();
		};
	}, []);

	const onWeather = useCallback((preset: WeatherPreset) => {
		setWeather(preset);
		handleRef.current?.setWeather(preset);
	}, []);

	const onGrade = useCallback((preset: GradePreset) => {
		setGrade(preset);
		handleRef.current?.setGrade(preset);
	}, []);
	const onLight = useCallback((preset: LightPreset) => {
		setLight(preset);
		handleRef.current?.setLight(preset);
	}, []);
	const onSound = useCallback(async (on: boolean) => {
		const active = (await handleRef.current?.setSound(on)) ?? false;
		setSound(active);
	}, []);
	const onMusic = useCallback(async (on: boolean) => {
		const handle = handleRef.current;
		if (!on) {
			setMusic((await handle?.setMusic(false)) ?? false);
			return;
		}
		// Music brings the lake's own sound up with it (the reverse is not
		// true). Both start inside this click, while the browser allows audio.
		const [playing, active] = await Promise.all([
			handle?.setMusic(true) ?? false,
			handle?.setSound(true) ?? false,
		]);
		setMusic(playing);
		setSound(active);
	}, []);
	const onBallast = useCallback((on: boolean) => {
		handleRef.current?.setBallast(on);
		canvasRef.current?.focus({ preventScroll: true });
	}, []);
	const onDriving = useCallback((on: boolean, held?: string) => {
		setDriving(on);
		drivingRef.current = on;
		// The headline steps aside while the boat is being driven.
		document.documentElement.toggleAttribute("data-lake-driving", on);
		handleRef.current?.setDriving(on, held);
		// Keys go to the boat, not to whichever button was last pressed.
		if (on) canvasRef.current?.focus({ preventScroll: true });
	}, []);
	const onDriveAssist = useCallback((drift: boolean, boost: boolean) => {
		handleRef.current?.setDriveAssist(drift, boost);
	}, []);
	const onLeaveHotspot = useCallback(() => {
		handleRef.current?.releaseHotspot();
		canvasRef.current?.focus({ preventScroll: true });
	}, []);
	const onBoatLights = useCallback((on: boolean) => {
		handleRef.current?.setBoatLights(on);
		canvasRef.current?.focus({ preventScroll: true });
	}, []);
	const onOpenCards = useCallback(() => setCardsOpen(true), []);
	const onCloseCards = useCallback(() => {
		setCardsOpen(false);
		canvasRef.current?.focus({ preventScroll: true });
	}, []);
	const onDriveInput = useCallback((throttle: number, helm: number) => {
		handleRef.current?.setDriveInput(throttle, helm);
	}, []);
	const onWater = useCallback((preset: WaterPreset) => {
		setWater(preset);
		handleRef.current?.setWater(preset);
	}, []);

	// W on the bank takes the helm: the camera cranes
	// round behind the boat and the key keeps driving it.
	useEffect(() => {
		if (status !== "ready" || !canDrive) return;
		const onKey = (e: KeyboardEvent) => {
			if (drivingRef.current || hotspot || cardsOpen) return;
			if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
			const key = e.key.toLowerCase();
			// (The arrow keys still look around on the bank.)
			if (key !== "w") return;
			const target = e.target as HTMLElement | null;
			if (target?.closest("input, textarea, select, [contenteditable], dialog")) return;
			e.preventDefault();
			onDriving(true, key);
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [status, canDrive, hotspot, cardsOpen, onDriving]);

	const ready = status === "ready";
	const failed = status === "unsupported" || status === "error";
	const activeHotspot = LAKE_HOTSPOTS.find((spot) => spot.id === hotspot);

	return (
		<LakeLoadingCover
			loading={status === "checking" || status === "loading"}
			loadingText={slow ? "Still filling the lake" : "Filling the lake"}
			ariaLabel="Loading the lake"
			progress={progress}
			exitDuration={1250}
			zIndex={40}
			// The scene draws behind the cover while it loads (it is opaque),
			// so the canvas is composited from its first frame.
			className="lake-preloader absolute inset-0"
		>
			{/* Poster: shown while loading and whenever the scene cannot run. */}
			<div
				aria-hidden="true"
				className="absolute inset-0 bg-cover bg-center"
				style={{
					backgroundImage:
						"url(/lake/poster.jpg), linear-gradient(180deg, #b9cbd0 0%, #9fb7b4 38%, #2f4a3a 52%, #14261d 100%)",
				}}
			/>
			{/* Shown (under the opaque cover) from the start: a canvas is only
			    presented once it is visible, and that first presentation is a
			    GPU stall best paid while the cover is still up. */}
			<div ref={mountRef} className="absolute inset-0" style={{ opacity: failed ? 0 : 1 }} />

			{failed && (
				<div
					role="status"
					className="absolute right-4 top-20 max-w-xs rounded-2xl bg-black/50 px-4 py-3 text-sm leading-snug text-white/90 backdrop-blur-md sm:right-8"
				>
					{status === "unsupported" ? (
						<>
							<strong className="font-semibold text-white">This is a still image.</strong> The live
							lake needs WebGPU. Open this page in a current version of Chrome, Edge or Safari to
							see it move.
						</>
					) : (
						<>
							<strong className="font-semibold text-white">The lake did not load.</strong> Reload
							the page to try again.
						</>
					)}
				</div>
			)}

			{ready && activeHotspot && (
				<LakeHotspotPanel
					hotspot={activeHotspot}
					progress={LAKE_HOTSPOTS.map((spot) => collected.includes(spot.id))}
					fresh={fresh}
					onClose={onLeaveHotspot}
				/>
			)}

			{ready && driving && !activeHotspot && (
				<LakeHud
					ref={hudRef}
					found={collected.length}
					total={LAKE_HOTSPOTS.length}
					onOpenCards={onOpenCards}
				/>
			)}
			<LakeCards collected={collected} open={cardsOpen} onClose={onCloseCards} />

			{ready && !activeHotspot && (
				// biome-ignore lint/a11y/noStaticElementInteractions: only hands focus back to the canvas after a mouse click
				// biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users keep their focus where it is
				<div
					className="pointer-events-none absolute inset-x-4 bottom-4 flex flex-col items-end gap-3 sm:inset-x-8 sm:bottom-8"
					onClick={(event) => {
						// While driving, a clicked control must not keep the keyboard:
						// Space is the drift key, and would press that control again.
						// (A click made from the keyboard has detail 0, and is left alone.)
						if (drivingRef.current && event.detail > 0) {
							canvasRef.current?.focus({ preventScroll: true });
						}
					}}
				>
					{driving && !canDrive && (
						<div className="flex w-full items-end justify-between">
							<LakeDrivePad onInput={onDriveInput} />
							<LakeDriveButtons onAssist={onDriveAssist} />
						</div>
					)}
					<LakeControls
						grade={grade}
						light={light}
						water={water}
						sound={sound}
						onGrade={onGrade}
						weather={weather}
						onWeather={onWeather}
						onLight={onLight}
						onWater={onWater}
						onSound={onSound}
						driving={driving}
						onDriving={onDriving}
						boatLights={light === "dusk" ? boatLights : null}
						onBoatLights={onBoatLights}
						music={music}
						onMusic={onMusic}
						ballast={ballast}
						onBallast={onBallast}
						driveKey={canDrive}
						driveHint={
							canDrive
								? "W A S D to steer · Space to drift · Shift to boost · B for ballast · Drag down to dive · Scroll to zoom"
								: "Steer with the pad"
						}
					/>
				</div>
			)}

			<output
				ref={statsRef}
				className="pointer-events-none absolute left-1/2 top-0 -translate-x-1/2 font-mono text-[11px] text-white/80"
			/>
		</LakeLoadingCover>
	);
}
