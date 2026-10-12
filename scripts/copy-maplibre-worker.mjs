// MapLibre locates its worker relative to its own module URL, which breaks
// once webpack bundles it. Serve the worker as a static file instead.
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("public/vendor", { recursive: true });
copyFileSync("node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs", "public/vendor/maplibre-gl-worker.mjs");
