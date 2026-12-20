"use client";

import { Lightbulb, Music, SlidersHorizontal, Volume2, VolumeX, Waves, X } from "lucide-react";
import { useState } from "react";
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
import { cn } from "@/lib/utils";

interface GroupProps<T extends string> {
	label: string;
	options: Record<T, string>;
	value: T;
	onChange: (value: T) => void;
}

function Group<T extends string>({ label, options, value, onChange }: GroupProps<T>) {
	return (
		<fieldset className="flex items-center gap-1.5">
			<legend className="sr-only">{label}</legend>
			<span aria-hidden="true" className="text-[11px] uppercase tracking-[0.14em] text-white/55">
				{label}
			</span>
			<div className="flex rounded-full bg-white/10 p-0.5">
				{(Object.keys(options) as T[]).map((key) => (
					<button
						key={key}
						type="button"
						aria-pressed={value === key}
						onClick={() => onChange(key)}
						className={cn(
							"rounded-full px-2.5 py-1 text-xs font-medium transition-colors",
							"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
							value === key ? "bg-white text-neutral-900" : "text-white/80 hover:text-white"
						)}
					>
						{options[key]}
					</button>
				))}
			</div>
		</fieldset>
	);
}

interface LakeControlsProps {
	grade: GradePreset;
	light: LightPreset;
	water: WaterPreset;
	sound: boolean;
	onGrade: (preset: GradePreset) => void;
	weather: WeatherPreset;
	onWeather: (preset: WeatherPreset) => void;
	onLight: (preset: LightPreset) => void;
	onWater: (preset: WaterPreset) => void;
	onSound: (on: boolean) => void;
	driving: boolean;
	onDriving: (on: boolean) => void;
	/** How the boat is steered on this device. */
	driveHint: string;
	/** W on the keyboard takes the helm on this device. */
	driveKey?: boolean;
	/** The boat's evening lights; null when it is not dusk and they are unavailable. */
	boatLights: boolean | null;
	onBoatLights: (on: boolean) => void;
	/** Music from the boat's speakers. */
	music: boolean;
	onMusic: (on: boolean) => void;
	/** The ballast tanks: filling (or full) when on. */
	ballast: boolean;
	onBallast: (on: boolean) => void;
}

const PILL = cn(
	"inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
	"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
);
const PILL_OFF = "bg-white/10 text-white/85 hover:bg-white/20";

export default function LakeControls({
	grade,
	light,
	water,
	sound,
	onGrade,
	weather,
	onWeather,
	onLight,
	onWater,
	onSound,
	driving,
	onDriving,
	driveHint,
	driveKey = false,
	boatLights,
	onBoatLights,
	music,
	onMusic,
	ballast,
	onBallast,
}: LakeControlsProps) {
	// Compact by default: sound, music and the helm. The scene's settings
	// open out on demand.
	const [expanded, setExpanded] = useState(false);
	return (
		// Only ever as wide as what it holds: the settings sit in their own
		// rows above the buttons, two to a row, so the panel stays a small
		// card in the corner instead of a bar across the view.
		<div
			className={cn(
				"pointer-events-auto flex w-fit max-w-full flex-col items-end gap-2 bg-black/40 backdrop-blur-md",
				expanded ? "rounded-3xl p-2.5" : "rounded-full px-2 py-1.5"
			)}
		>
			{expanded && (
				<div
					id="lake-settings"
					className="grid grid-cols-1 justify-items-end gap-x-3 gap-y-1.5 sm:grid-cols-2"
				>
					<Group label="Grade" options={GRADE_LABELS} value={grade} onChange={onGrade} />
					<Group label="Light" options={LIGHT_LABELS} value={light} onChange={onLight} />
					<Group label="Water" options={WATER_LABELS} value={water} onChange={onWater} />
					<Group label="Sky" options={WEATHER_LABELS} value={weather} onChange={onWeather} />
				</div>
			)}
			{driving && expanded && (
				// w-0 min-w-full: the hint wraps to the panel's width, never widens it.
				<p className="w-0 min-w-full px-1 text-right text-[11px] leading-snug text-white/70">
					{driveHint}
				</p>
			)}
			<div className="flex flex-wrap items-center justify-end gap-2">
				<button
					type="button"
					aria-expanded={expanded}
					aria-controls="lake-settings"
					aria-label={expanded ? "Hide scene settings" : "Show scene settings"}
					title={expanded ? "Hide scene settings" : "Light, water, sky and grade"}
					onClick={() => setExpanded(!expanded)}
					className={cn(PILL, expanded ? "bg-white text-neutral-900" : PILL_OFF)}
				>
					{expanded ? (
						<X size={14} aria-hidden="true" />
					) : (
						<SlidersHorizontal size={14} aria-hidden="true" />
					)}
					<span className="hidden sm:inline">{expanded ? "Less" : "Scene"}</span>
				</button>
				<button
					type="button"
					aria-pressed={sound}
					aria-label={sound ? "Mute lake audio" : "Enable lake audio"}
					onClick={() => onSound(!sound)}
					className={cn(
						"inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
						"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
						sound ? "bg-white text-neutral-900" : "bg-white/10 text-white/85 hover:bg-white/20"
					)}
				>
					{sound ? (
						<Volume2 size={14} aria-hidden="true" />
					) : (
						<VolumeX size={14} aria-hidden="true" />
					)}
					<span className="hidden sm:inline">{sound ? "Sound on" : "Sound"}</span>
				</button>
				<button
					type="button"
					aria-pressed={music}
					aria-label={music ? "Stop the boat's music" : "Play music on the boat's speakers"}
					onClick={() => onMusic(!music)}
					className={cn(PILL, music ? "bg-white text-neutral-900" : PILL_OFF)}
				>
					<Music size={14} aria-hidden="true" />
					<span className="hidden sm:inline">Music</span>
				</button>
				{driving && (
					<button
						type="button"
						aria-pressed={ballast}
						aria-keyshortcuts="B"
						title={ballast ? "Pump the ballast out" : "Fill the ballast tanks for a surf wake"}
						onClick={() => onBallast(!ballast)}
						className={cn(PILL, ballast ? "bg-[#5ec8ff] text-neutral-900" : PILL_OFF)}
					>
						<Waves size={14} aria-hidden="true" />
						Ballast
						<kbd className="hidden font-sans text-[10px] opacity-60 md:inline">B</kbd>
					</button>
				)}
				{driving && boatLights !== null && (
					<button
						type="button"
						aria-pressed={boatLights}
						aria-keyshortcuts="L"
						onClick={() => onBoatLights(!boatLights)}
						className={cn(
							"inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors",
							"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
							boatLights
								? "bg-[#3dff7a] text-neutral-900"
								: "bg-white/10 text-white/85 hover:bg-white/20"
						)}
					>
						<Lightbulb size={14} aria-hidden="true" />
						Lights
						<kbd className="hidden font-sans text-[10px] opacity-60 md:inline">L</kbd>
					</button>
				)}
				<button
					type="button"
					aria-pressed={driving}
					onClick={() => onDriving(!driving)}
					className={cn(
						"rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors",
						"focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white",
						driving ? "bg-white text-neutral-900" : "bg-white/10 text-white hover:bg-white/20"
					)}
				>
					{driving ? "Back to shore" : "Drive the boat"}
					{!driving && driveKey && (
						<kbd className="ml-1.5 hidden font-sans text-[10px] opacity-60 md:inline">W</kbd>
					)}
				</button>
			</div>
		</div>
	);
}
