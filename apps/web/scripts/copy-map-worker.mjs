/* global console, process */
// MapLibre 6 loads its tile worker from a URL next to its own module, which bundling breaks.
// Copy the installed worker into public/ (gitignored) so it always matches the library version;
// MapCanvas points setWorkerUrl at it.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const src = require.resolve("maplibre-gl/dist/maplibre-gl-worker.mjs");
const dest = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../public/map/maplibre-gl-worker.mjs",
);
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.copyFileSync(src, dest);
console.log(`Copied MapLibre worker -> ${path.relative(process.cwd(), dest)}`);
