# Cobalt 272

A lake you can drive a boat around, drawn live in the browser with WebGPU and [Three.js](https://threejs.org). Find the five hotspots on the water, park on them, and collect their badges.

Built with Next.js, React and Tailwind CSS. All the copy is placeholder text, ready to be replaced with your own.

## Running it

```sh
npm install
npm run dev
```

Open http://localhost:3000 in a browser with WebGPU (current Chrome, Edge or Safari). Browsers without it see the poster image.

## Controls

- **Drive:** W A S D to steer, Space to drift, Shift to boost, B for ballast. On touch screens, use the on-screen pad.
- **Look:** drag to orbit, drag down to dive under the water, scroll to zoom.
- **Sound and music:** off until you switch them on in the controls.

## Where to change things

| What | Where |
|---|---|
| Headline and introduction | `components/lake/LakeHome.tsx` |
| About dialog | `components/lake/LakeAbout.tsx` |
| Hotspot positions and copy, badge names | `content/lake-hotspots.ts` |
| Badge artwork | `scripts/lake/render-cards.mjs` (run `npm run render-cards` on macOS after `npx playwright install chromium`) |
| Repository link | `content/site.ts` |
| The scene: water, terrain, sky, boat, wildlife | `lib/lake/` |

The scripts in `scripts/lake/` are the offline steps that built the models and textures in `public/lake/` (Blender, glTF-Transform). You do not need them to run the site.

## Credits

Models and textures are CC0 from [Poly Haven](https://polyhaven.com); ambient bird and wave recordings are CC0 from OpenGameArt. The boat model, engine sounds, loon call and music are by the author. See [`public/lake/CREDITS.md`](public/lake/CREDITS.md) for each file.

## Licence

[MIT](LICENSE) © Angus Gastle
