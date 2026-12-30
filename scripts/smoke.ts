// Smoke test of the production build in a real, headless Chrome: what the unit tests cannot see
// (service worker, Web Workers, WebGL2, the page as a whole).
//
//   npm run build && npm run smoke
//
// Uses its own `next start` and a throwaway Chrome profile. CHROME_PATH overrides where Chrome is;
// SMOKE_SHOTS=<dir> saves a screenshot per check. The night trips need the real AMBA feed.
//
// The checks of our own basemap need the files Worker running, and the same NEXT_PUBLIC_FILES_URL
// for the build and for this script (see "Archivos en Cloudflare R2" in docs/despliegue.md).

import { accessibilityChecks } from "./smoke/accessibility";
import { check, freePort, startApp, stop } from "./smoke/browser";
import { basemapChecks, offlineMapChecks } from "./smoke/basemap";
import { entranceChecks } from "./smoke/entrances";
import { nearbyChecks } from "./smoke/nearby";
import { plannerChecks } from "./smoke/planner";
import { serviceWorkerChecks } from "./smoke/service-worker";
import { failures, FILES_URL } from "./smoke/steps";

async function main() {
  if (FILES_URL) check(await fetch(FILES_URL).then((r) => r.status === 404, () => false), `no responde el Worker en ${FILES_URL}`);
  const [portA, portB] = [await freePort(), await freePort()];
  const apps = await Promise.all([startApp(portA), startApp(portB)]);
  try {
    // Separate servers and profiles: one check stops its server to go offline.
    await Promise.all([
      serviceWorkerChecks(`http://localhost:${portA}/`, () => stop(apps[0])),
      plannerChecks(`http://localhost:${portB}/`),
      entranceChecks(`http://localhost:${portB}/`),
      FILES_URL && offlineMapChecks(`http://localhost:${portB}/`),
      FILES_URL ? basemapChecks(`http://localhost:${portB}/`) : console.log("  SKIP  mapa propio: necesita NEXT_PUBLIC_FILES_URL"),
    ]);
    // Afterwards: more browsers at once, each drawing its map without a graphics card, and the waits run out.
    await nearbyChecks(`http://localhost:${portB}/`);
    await accessibilityChecks(`http://localhost:${portB}/`);
  } finally {
    await Promise.all(apps.map(stop));
  }
  console.log(failures.length === 0 ? "Smoke test: todo ok." : `Smoke test: ${failures.length} fallas.`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
