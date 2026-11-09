// Generates the PNG app icons from the same vector design as public/icon.svg, with no dependencies:
// the shapes are rasterized by supersampling into an RGBA buffer and encoded as PNG with node:zlib
// and a hand-written CRC32. iOS ignores SVG icons and Android installs expect PNG 192/512.
//
//   node --import tsx scripts/make-icons.ts
//
// public/icon.svg is the single source: it may only use <rect> and <circle> with plain attributes,
// and the first shape must be the full-canvas background. Anything else makes the script fail
// loudly instead of silently drawing something different.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

export type Rgb = readonly [number, number, number];

export type Shape =
  | { kind: "rect"; x: number; y: number; width: number; height: number; radius: number; fill: Rgb }
  | { kind: "circle"; cx: number; cy: number; radius: number; fill: Rgb };

export interface IconDesign {
  /** Side of the square canvas, in design units (the SVG viewBox). */
  size: number;
  background: Rgb;
  /** Painted back to front over the background. */
  art: Shape[];
}

export interface IconFile {
  file: string;
  /** Pixels per side. */
  size: number;
  /** Scale of the artwork around the canvas centre; the background always fills the whole canvas. */
  artScale: number;
}

/** Maskable icons are cropped by the OS: everything that matters must sit in a circle of 40% of the side. */
export const MASKABLE_SAFE_RADIUS = 0.4;
const MASKABLE_ART_SCALE = 0.9;

export const ICON_FILES: IconFile[] = [
  { file: "icon-192.png", size: 192, artScale: 1 },
  { file: "icon-512.png", size: 512, artScale: 1 },
  { file: "icon-maskable-512.png", size: 512, artScale: MASKABLE_ART_SCALE },
  // iOS draws its own rounded corners and fills transparency with black: opaque, full-bleed.
  { file: "apple-touch-icon.png", size: 180, artScale: 1 },
];

// --- SVG subset -------------------------------------------------------------------------------

const ALLOWED_ATTRIBUTES: Record<string, readonly string[]> = {
  svg: ["xmlns", "viewBox"],
  rect: ["x", "y", "width", "height", "rx", "fill"],
  circle: ["cx", "cy", "r", "fill"],
};

function parseNumber(value: string | undefined, name: string, fallback?: number): number {
  if (value === undefined && fallback !== undefined) return fallback;
  const n = Number(value);
  if (value === undefined || value.trim() === "" || !Number.isFinite(n)) throw new Error(`icon.svg: bad ${name} "${value}"`);
  return n;
}

function parseColor(value: string | undefined): Rgb {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value ?? "")?.[1];
  if (!hex) throw new Error(`icon.svg: fill "${value}" is not a #rgb or #rrggbb color`);
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
}

export function parseIconSvg(svg: string): IconDesign {
  let size = 0;
  const shapes: Shape[] = [];
  for (const [, tag, attributeText] of svg.matchAll(/<(\w+)([^>]*?)\/?>/g)) {
    const allowed = ALLOWED_ATTRIBUTES[tag];
    if (!allowed) throw new Error(`icon.svg: <${tag}> is not supported (only rect and circle)`);
    const attrs: Record<string, string> = {};
    for (const [, name, value] of attributeText.matchAll(/([\w:-]+)="([^"]*)"/g)) {
      if (!allowed.includes(name)) throw new Error(`icon.svg: attribute ${name} on <${tag}> is not supported`);
      attrs[name] = value;
    }
    if (tag === "svg") {
      const viewBox = /^0 0 (\d+) (\d+)$/.exec(attrs.viewBox ?? "");
      if (!viewBox || viewBox[1] !== viewBox[2]) throw new Error("icon.svg: viewBox must be a square starting at 0 0");
      size = Number(viewBox[1]);
    } else if (tag === "rect") {
      const width = parseNumber(attrs.width, "width");
      const height = parseNumber(attrs.height, "height");
      const radius = Math.min(parseNumber(attrs.rx, "rx", 0), width / 2, height / 2);
      shapes.push({
        kind: "rect",
        x: parseNumber(attrs.x, "x", 0),
        y: parseNumber(attrs.y, "y", 0),
        width,
        height,
        radius,
        fill: parseColor(attrs.fill),
      });
    } else {
      shapes.push({
        kind: "circle",
        cx: parseNumber(attrs.cx, "cx", 0),
        cy: parseNumber(attrs.cy, "cy", 0),
        radius: parseNumber(attrs.r, "r"),
        fill: parseColor(attrs.fill),
      });
    }
  }
  if (!size) throw new Error("icon.svg: missing <svg viewBox>");
  const [first, ...art] = shapes;
  if (first?.kind !== "rect" || first.x !== 0 || first.y !== 0 || first.width !== size || first.height !== size) {
    throw new Error("icon.svg: the first shape must be a rect covering the whole canvas (the background)");
  }
  return { size, background: first.fill, art };
}

// --- Rasterizer -------------------------------------------------------------------------------

/** Point-in-shape test; a rounded rect is its inner rectangle grown by the corner radius. */
function covers(shape: Shape, x: number, y: number): boolean {
  if (shape.kind === "circle") {
    return (x - shape.cx) ** 2 + (y - shape.cy) ** 2 <= shape.radius ** 2;
  }
  const { x: left, y: top, width, height, radius } = shape;
  if (x < left || x > left + width || y < top || y > top + height) return false;
  const nearestX = Math.min(Math.max(x, left + radius), left + width - radius);
  const nearestY = Math.min(Math.max(y, top + radius), top + height - radius);
  return (x - nearestX) ** 2 + (y - nearestY) ** 2 <= radius ** 2;
}

/** Distance from (cx, cy) to the farthest point of the shape. */
function farthest(shape: Shape, cx: number, cy: number): number {
  if (shape.kind === "circle") return Math.hypot(shape.cx - cx, shape.cy - cy) + shape.radius;
  // The farthest point lies on the corner arc whose centre is farthest from the point.
  let far = 0;
  for (const ax of [shape.x + shape.radius, shape.x + shape.width - shape.radius]) {
    for (const ay of [shape.y + shape.radius, shape.y + shape.height - shape.radius]) {
      far = Math.max(far, Math.hypot(ax - cx, ay - cy) + shape.radius);
    }
  }
  return far;
}

/** Farthest reach of the artwork from the canvas centre, as a fraction of the canvas side. */
export function artReach(design: IconDesign, artScale: number): number {
  const centre = design.size / 2;
  return (Math.max(0, ...design.art.map((s) => farthest(s, centre, centre))) * artScale) / design.size;
}

const SAMPLES = 4; // 4x4 samples per pixel

/** Renders the design as straight-alpha RGBA, `size * size * 4` bytes, fully opaque. */
export function renderIcon(design: IconDesign, { size, artScale }: Pick<IconFile, "size" | "artScale">): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  const centre = design.size / 2;
  const unit = design.size / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let sy = 0; sy < SAMPLES; sy++) {
        for (let sx = 0; sx < SAMPLES; sx++) {
          const u = (px + (sx + 0.5) / SAMPLES) * unit;
          const v = (py + (sy + 0.5) / SAMPLES) * unit;
          // Undo the artwork scale instead of scaling shapes, so edges stay exact.
          const au = centre + (u - centre) / artScale;
          const av = centre + (v - centre) / artScale;
          let color = design.background;
          for (const shape of design.art) if (covers(shape, au, av)) color = shape.fill;
          r += color[0];
          g += color[1];
          b += color[2];
        }
      }
      const n = SAMPLES * SAMPLES;
      const i = (py * size + px) * 4;
      rgba[i] = Math.round(r / n);
      rgba[i + 1] = Math.round(g / n);
      rgba[i + 2] = Math.round(b / n);
      rgba[i + 3] = 255;
    }
  }
  return rgba;
}

// --- PNG encoder ------------------------------------------------------------------------------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** length | type | data | CRC32(type + data) */
function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** 8-bit RGBA, non-interlaced, every scanline stored with filter 0 ("None"). */
export function encodePng(size: number, rgba: Uint8Array): Buffer {
  const stride = size * 4;
  if (rgba.length !== stride * size) throw new Error(`encodePng: expected ${stride * size} bytes, got ${rgba.length}`);
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); // width
  header.writeUInt32BE(size, 4); // height
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: RGBA
  // compression, filter method and interlace stay 0
  return Buffer.concat([
    PNG_SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- CLI --------------------------------------------------------------------------------------

function main() {
  const design = parseIconSvg(readFileSync(join(process.cwd(), "public", "icon.svg"), "utf8"));
  const outDir = join(process.cwd(), "public", "icons");
  mkdirSync(outDir, { recursive: true });

  for (const icon of ICON_FILES) {
    if (icon.file.includes("maskable") && artReach(design, icon.artScale) > MASKABLE_SAFE_RADIUS) {
      throw new Error(`${icon.file}: artwork leaves the safe zone; lower MASKABLE_ART_SCALE`);
    }
    const png = encodePng(icon.size, renderIcon(design, icon));
    writeFileSync(join(outDir, icon.file), png);
    console.log(`${icon.file}: ${icon.size}x${icon.size}, ${(png.length / 1024).toFixed(1)} KB`);
  }
}

// Only when run directly: tests import this file for the functions above.
if (/make-icons\.ts$/.test(process.argv[1] ?? "")) main();
