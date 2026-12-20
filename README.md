# Cobalt 272

**A lake you can drive a boat around, drawn live in your browser with WebGPU.**

### [▶ See the live demo at cobalt.phosphene.ca](https://cobalt.phosphene.ca)

![The boat turning across the lake, its wake spreading behind it](docs/images/turn.jpg)

Cobalt 272 is a real-time lake scene built with [Three.js](https://threejs.org)'s WebGPU renderer, Next.js and React. The water is simulated on the GPU: wind chop from a wave spectrum, a wake pushed out by the hull, ripples where you touch the surface, and caustics on the lake bed. Take the boat out, find the five hotspots on the water and collect their badges.

The live demo at **[cobalt.phosphene.ca](https://cobalt.phosphene.ca)** runs as part of the [Phosphene](https://phosphene.ca) website. This repository has the same lake with placeholder copy, ready for your own words.

---

## Gallery

| | |
|---|---|
| ![The landing view: the boat moored in a misty bay](docs/images/hero.jpg) | ![Driving out of the bay, the wake trailing behind](docs/images/drive.jpg) |
| **Landing view.** The boat waits in a misty bay. | **Under way.** The wake is simulated, not painted on. |
| ![Boosting across open water with motion blur](docs/images/boost.jpg) | ![A storm: rain and dark water](docs/images/storm.jpg) |
| **Boost.** Hold Shift for a burst of speed. | **Weather.** Clear, showers, or a storm with rain and thunder. |
| ![Under the water, light shafts falling on the weed bed below the hull](docs/images/underwater.jpg) | ![The badge collection, all five earned](docs/images/badges.jpg) |
| **Under the surface.** Drag down to dive. | **Badges.** Park on a hotspot to earn its card. |
| ![The lake in low evening light](docs/images/dusk.jpg) | ![The scene settings panel open](docs/images/settings.jpg) |
| **Light.** Morning, midday or dusk. | **Scene settings.** Grade, light, water and weather. |

---

## Features

**Water**
- Wind chop from a wave spectrum, summed by an inverse FFT on the GPU every frame (after Tessendorf), so sun glitter forms and breaks up the way it does on real water
- A simulated wake: the hull presses on the water as a moving pressure patch, and each wavelength spreads at its own deep-water speed
- Interactive ripples from a wave-equation height field run in a compute shader; move over the water to make them
- Spray thrown up by the hull
- Live caustics on the lake bed, re-formed every frame as the waves pass
- An underwater view with light shafts, haze and weed beds

**World**
- Terrain, fir, broadleaf and jacaranda trees, shrubs, ferns, reeds, rocks and driftwood
- Per-instance culling on the GPU with indirect draws, and impostors for distant trees
- Sunlight glowing through thin leaves and reeds
- Birds, fish, a loon and gulls
- Presets for light, water colour, weather and film grade, with rain and lightning
- Lens effects: bloom, motion blur, and smudges on the lens that light up against the sun

**Boat**
- A 27-foot bowrider modelled in Blender from a script (`scripts/lake/build-boat.py`)
- Throttle, steering, drift, boost and ballast, with a chase camera
- Evening lights at dusk (press L)

**Sound** (off until you turn it on)
- Spatial audio: engine recordings crossfaded and re-pitched by speed and throttle
- Procedural wind and water-wash in Web Audio, with recorded birds and waves on the shore
- Rain, thunder that arrives late when the strike is far away, and the occasional loon
- Music from the boat's tower speakers, placed in stereo in the scene

**Everything else**
- Five hotspots with collectible badge cards that flip over, remembered between visits
- On-screen steering pad and buttons on touch screens
- A lighter mode for phones and tablets
- A poster image for browsers without WebGPU

---

## Running it

You need Node.js 20.9 or later.

```sh
git clone https://github.com/angusgastle/cobalt-272.git
cd cobalt-272
npm install
npm run dev
```

Open http://localhost:3000 in a browser with WebGPU: current Chrome, Edge or Safari. Other browsers see the poster image.

To build for production:

```sh
npm run build
npm start
```

### Presets in the URL

You can pick each setting in the address bar, for example `/?light=dusk&weather=storm`.

| Parameter | Values |
|---|---|
| `light` | `morning`, `midday`, `dusk` |
| `water` | `basin`, `clear`, `deep` |
| `weather` | `clear`, `showers`, `storm` |

---

## Controls

| Action | Keyboard and mouse | Touch |
|---|---|---|
| Start driving | W, or **Drive the boat** | **Drive the boat** |
| Steer | W A S D | Steering pad |
| Drift | Space | Drift button |
| Boost | Shift | Boost button |
| Ballast | B, or **Ballast** | **Ballast** |
| Boat lights (at dusk) | L | — |
| Look around | Drag | Drag |
| Dive under the water | Drag down | Drag down |
| Zoom | Scroll or trackpad pinch | — |

---

## Making it your own

All the visible copy is placeholder text.

| What | Where |
|---|---|
| Headline and introduction | `components/lake/LakeHome.tsx` |
| About dialog | `components/lake/LakeAbout.tsx` |
| Hotspot positions, copy and badge names | `content/lake-hotspots.ts` |
| Badge artwork | `scripts/lake/render-cards.mjs` |
| Repository link | `content/site.ts` |
| Light, water and grade presets | `lib/lake/presets.ts` |
| The scene itself | `lib/lake/` |

To redraw the badge cards after changing their names, run this on macOS (the lettering uses fonts that ship with it):

```sh
npx playwright install chromium
npm run render-cards
```

### Project layout

```
app/                Next.js app: layout and the single page
components/lake/    The overlay: controls, HUD, hotspot panel, badges, loading cover
content/            Hotspot copy and site links
lib/lake/           The scene: engine, water, wake, terrain, sky, boat, wildlife, audio
public/lake/        Models, textures, audio, badge cards and the poster
scripts/lake/       Offline build steps for the models, textures and cards
docs/images/        Screenshots for this README
```

The scripts in `scripts/lake/` built the models and textures in `public/lake/` with Blender and glTF-Transform. You don't need them to run the site.

---

## Credits

- Models and textures: CC0 from [Poly Haven](https://polyhaven.com)
- Ambient bird and wave recordings: CC0 from [OpenGameArt](https://opengameart.org)
- Boat model, engine sounds, loon call and music: by the author

[`public/lake/CREDITS.md`](public/lake/CREDITS.md) lists every file and its source.

## Author

Made by **Angus Gastle**. See it live at **[cobalt.phosphene.ca](https://cobalt.phosphene.ca)**, part of [phosphene.ca](https://phosphene.ca).

## Licence

[MIT](LICENSE) © 2026 Angus Gastle
