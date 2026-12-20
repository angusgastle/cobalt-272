/** Light, water and film-grade presets for the lake. Colours are linear RGB. */

export type LightPreset = "morning" | "midday" | "dusk";
export type WaterPreset = "basin" | "clear" | "deep";
export type GradePreset = "storm" | "natural";
export type WeatherPreset = "clear" | "showers" | "storm";

type RGB = [number, number, number];

export interface LightSettings {
	/** Sun elevation above the horizon, degrees. */
	elevation: number;
	/** Sun azimuth, degrees; 0 is straight ahead of the camera, positive is right. */
	azimuth: number;
	sunColor: RGB;
	sunIntensity: number;
	skyColor: RGB;
	groundColor: RGB;
	hemiIntensity: number;
	fogColor: RGB;
	fogDensity: number;
	turbidity: number;
	rayleigh: number;
	mie: number;
	mieG: number;
	cloudCoverage: number;
	cloudDensity: number;
	exposure: number;
}

export interface WaterSettings {
	/** Light absorbed per metre of water, per channel. */
	absorption: RGB;
	/** Colour the water body scatters back when it is deep. */
	scatter: RGB;
}

export const LIGHT_PRESETS: Record<LightPreset, LightSettings> = {
	morning: {
		elevation: 21.5,
		azimuth: 18,
		sunColor: [1.0, 0.94, 0.84],
		// A touch less haze and glare than it had: the low sun's glow and the
		// glitter path were washing out the right half of the opening view.
		sunIntensity: 9.6,
		skyColor: [0.64, 0.74, 0.84],
		groundColor: [0.17, 0.21, 0.14],
		hemiIntensity: 1.65,
		fogColor: [0.74, 0.79, 0.8],
		fogDensity: 0.0025,
		turbidity: 2.9,
		rayleigh: 1.5,
		mie: 0.0046,
		mieG: 0.86,
		cloudCoverage: 0.42,
		cloudDensity: 0.62,
		exposure: 0.42,
	},
	midday: {
		elevation: 50,
		azimuth: 36,
		sunColor: [1.0, 0.98, 0.94],
		sunIntensity: 10.8,
		skyColor: [0.52, 0.69, 0.92],
		groundColor: [0.2, 0.25, 0.15],
		hemiIntensity: 1.9,
		fogColor: [0.6, 0.71, 0.82],
		fogDensity: 0.0018,
		turbidity: 2.5,
		rayleigh: 1.05,
		mie: 0.0042,
		mieG: 0.82,
		cloudCoverage: 0.38,
		cloudDensity: 0.45,
		exposure: 0.39,
	},
	dusk: {
		elevation: 6,
		azimuth: -16,
		sunColor: [1.0, 0.62, 0.36],
		sunIntensity: 7.5,
		skyColor: [0.52, 0.48, 0.6],
		groundColor: [0.14, 0.13, 0.11],
		hemiIntensity: 1.25,
		fogColor: [0.66, 0.51, 0.43],
		fogDensity: 0.0029,
		turbidity: 5.2,
		rayleigh: 2.6,
		mie: 0.0065,
		mieG: 0.9,
		cloudCoverage: 0.52,
		cloudDensity: 0.52,
		exposure: 0.46,
	},
};

export const WATER_PRESETS: Record<WaterPreset, WaterSettings> = {
	// Olive-pine "Green basin": clear mossy shallows rapidly deepening to near-black pine water.
	basin: { absorption: [0.64, 0.28, 0.76], scatter: [0.011, 0.029, 0.012] },
	clear: { absorption: [0.42, 0.16, 0.26], scatter: [0.01, 0.042, 0.034] },
	deep: { absorption: [1.38, 0.72, 1.15], scatter: [0.005, 0.014, 0.008] },
};

export const LIGHT_LABELS: Record<LightPreset, string> = {
	morning: "Morning",
	midday: "Midday",
	dusk: "Dusk",
};

export const WATER_LABELS: Record<WaterPreset, string> = {
	basin: "Green basin",
	clear: "Clear",
	deep: "Deep",
};

export const GRADE_LABELS: Record<GradePreset, string> = {
	storm: "Storm film",
	natural: "Natural",
};

export const WEATHER_LABELS: Record<WeatherPreset, string> = {
	clear: "Clear",
	showers: "Showers",
	storm: "Storm",
};
