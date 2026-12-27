// Cuts the basemap out of the daily OpenStreetMap build that Protomaps publishes: the AMBA with
// La Plata, and Córdoba, up to zoom 15 (about 73 MB). The result is not committed.
//
//   npm run map:build                       from the latest build
//   npm run map:build -- --build=20261222   from that day's (Protomaps keeps about a week of them)
//   npm run map:build -- --dry-run          only say how large it would be
//
// Leaves data/maps/transito-<build>-<hash>.pmtiles, named after its content: a published map is
// never overwritten, so browsers can keep it forever. `npm run map:upload` publishes it.
//
// Uses the `pmtiles` command line tool, downloaded once at a fixed version and checked against the
// SHA-256 that its GitHub release lists.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const TOOL_VERSION = "1.31.2";
/** Release asset and its SHA-256, by `${process.platform}-${process.arch}`. */
const TOOL: Record<string, [string, string] | undefined> = {
  "darwin-arm64": ["go-pmtiles-1.31.2_Darwin_arm64.zip", "40528f7f616fcbf91207cd48c8fc023d213f6d86c0cbf1f748732803d1880f3d"],
  "darwin-x64": ["go-pmtiles-1.31.2_Darwin_x86_64.zip", "1f0dc02eee6c58312dd6c509faee1b5c32f0596568af1bf51f1b034e7a88a65b"],
  "linux-arm64": ["go-pmtiles_1.31.2_Linux_arm64.tar.gz", "f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1"],
  "linux-x64": ["go-pmtiles_1.31.2_Linux_x86_64.tar.gz", "3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f"],
  "win32-arm64": ["go-pmtiles_1.31.2_Windows_arm64.zip", "8780a17453c63af757917a694cbbb50b943db89cc3f1b07e6fd62c1ff8e6963b"],
  "win32-x64": ["go-pmtiles_1.31.2_Windows_x86_64.zip", "a658baa4d7e55020aef6ca17bd9ff9faa1582671266b36f58c52db0ac8e785a1"],
};

const BUILDS = "https://build-metadata.protomaps.dev/builds.json";
const MAX_ZOOM = 15;
/** [west, south, east, north] */
const AREAS: [number, number, number, number][] = [
  [-59.35, -35.35, -57.7, -34.05], // AMBA + La Plata
  [-64.6, -31.6, -63.95, -31.15], // Córdoba
];

const mapsDir = join(process.cwd(), "data", "maps");
const toolDir = join(mapsDir, "_herramienta", TOOL_VERSION);

async function sha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Path of the tool, downloading and checking it the first time. */
async function tool(): Promise<string> {
  const path = join(toolDir, process.platform === "win32" ? "pmtiles.exe" : "pmtiles");
  if (existsSync(path)) return path;
  const release = TOOL[`${process.platform}-${process.arch}`];
  if (!release) throw new Error(`No hay una versión de pmtiles para ${process.platform}-${process.arch}`);
  const [asset, expected] = release;
  console.log(`Bajando pmtiles ${TOOL_VERSION}…`);
  const res = await fetch(`https://github.com/protomaps/go-pmtiles/releases/download/v${TOOL_VERSION}/${asset}`);
  if (!res.ok) throw new Error(`Bajar ${asset}: HTTP ${res.status}`);
  const content = Buffer.from(await res.arrayBuffer());
  const actual = createHash("sha256").update(content).digest("hex");
  if (actual !== expected) throw new Error(`${asset} no es el archivo esperado: su SHA-256 es ${actual}`);
  mkdirSync(toolDir, { recursive: true });
  const archive = join(toolDir, asset);
  writeFileSync(archive, content);
  // The tar of macOS and Windows opens zips too; the Linux assets are tarballs.
  execFileSync("tar", ["-xf", archive, "-C", toolDir]);
  rmSync(archive);
  return path;
}

async function latestBuild(): Promise<string> {
  const res = await fetch(BUILDS);
  if (!res.ok) throw new Error(`Lista de mapas de Protomaps: HTTP ${res.status}`);
  const dates = ((await res.json()) as { key: string }[]).map(({ key }) => /^(\d{8})\.pmtiles$/.exec(key)?.[1] ?? "");
  const latest = dates.sort().at(-1);
  if (!latest) throw new Error("La lista de mapas de Protomaps vino vacía");
  return latest;
}

async function main() {
  const args = process.argv.slice(2);
  const build = args.find((arg) => arg.startsWith("--build="))?.slice("--build=".length) ?? (await latestBuild());
  if (!/^\d{8}$/.test(build)) throw new Error(`--build=${build}: tiene que ser una fecha como 20261222`);
  const done = existsSync(mapsDir) && readdirSync(mapsDir).find((name) => name.startsWith(`transito-${build}-`));
  if (done) {
    console.log(`Ya está: data/maps/${done} (borralo para armarlo de nuevo)`);
    return;
  }

  const pmtiles = await tool();
  const run = (...command: string[]) => execFileSync(pmtiles, command, { stdio: "inherit" });
  const area = join(mapsDir, "area.geojson");
  const partial = join(mapsDir, `${build}.parcial`);
  const ring = ([w, s, e, n]: (typeof AREAS)[number]) => [[w, s], [e, s], [e, n], [w, n], [w, s]];
  writeFileSync(area, JSON.stringify({ type: "MultiPolygon", coordinates: AREAS.map((box) => [ring(box)]) }));
  const dryRun = args.includes("--dry-run");
  try {
    run(
      "extract",
      `https://build.protomaps.com/${build}.pmtiles`,
      partial,
      `--region=${area}`,
      `--maxzoom=${MAX_ZOOM}`,
      ...(dryRun ? ["--dry-run"] : []),
    );
    if (dryRun) return;
    run("verify", partial);
    const name = `transito-${build}-${(await sha256(partial)).slice(0, 8)}.pmtiles`;
    renameSync(partial, join(mapsDir, name));
    console.log(`\ndata/maps/${name}: ${(statSync(join(mapsDir, name)).size / 1e6).toFixed(1).replace(".", ",")} MB`);
    console.log("Para publicarlo: npm run map:upload");
  } finally {
    rmSync(partial, { force: true });
    rmSync(area, { force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
