import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { crc32 as zlibCrc32, inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ICON_FILES,
  MASKABLE_SAFE_RADIUS,
  artReach,
  crc32,
  encodePng,
  parseIconSvg,
  renderIcon,
} from "../../../scripts/make-icons";

const root = process.cwd();
const svg = readFileSync(join(root, "public/icon.svg"), "utf8");
const design = parseIconSvg(svg);

const BLUE = [2, 132, 199, 255];
const WHITE = [255, 255, 255, 255];

interface DecodedPng {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  chunks: string[];
  rgba: Uint8Array;
}

/** Independent PNG reader: checks the signature, every chunk CRC and the IDAT stream. */
function decodePng(bytes: Buffer): DecodedPng {
  expect([...bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const chunks: string[] = [];
  const idat: Buffer[] = [];
  let header: Buffer | undefined;
  let offset = 8;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const crcOf = bytes.subarray(offset + 4, offset + 8 + length);
    expect(bytes.readUInt32BE(offset + 8 + length), `${type} CRC`).toBe(zlibCrc32(crcOf));
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    chunks.push(type);
    if (type === "IHDR") header = data;
    if (type === "IDAT") idat.push(data);
    offset += 12 + length;
  }
  expect(offset).toBe(bytes.length);
  expect(header?.length).toBe(13);
  const h = header!;
  const width = h.readUInt32BE(0);
  const height = h.readUInt32BE(4);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  expect(raw.length).toBe((stride + 1) * height);
  const rgba = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (stride + 1)], `filter of row ${y}`).toBe(0);
    rgba.set(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), y * stride);
  }
  return { width, height, bitDepth: h[8], colorType: h[9], interlace: h[12], chunks, rgba };
}

const pixel = (rgba: Uint8Array, size: number, x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)];

describe("icon.svg parsing", () => {
  it("reads the canvas, background and artwork", () => {
    expect(design.size).toBe(512);
    expect(design.background).toEqual([2, 132, 199]);
    expect(design.art).toHaveLength(6);
  });

  it("refuses anything it cannot draw faithfully", () => {
    const wrap = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#fff"/>${inner}</svg>`;
    expect(() => parseIconSvg(wrap('<path d="M0 0h10v10z" fill="#000"/>'))).toThrow(/<path> is not supported/);
    expect(() => parseIconSvg(wrap('<rect width="5" height="5" fill="#000" transform="rotate(5)"/>'))).toThrow(/transform/);
    expect(() => parseIconSvg(wrap('<circle cx="5" cy="5" r="2" fill="red"/>'))).toThrow(/color/);
    expect(() => parseIconSvg(wrap('<circle cx="5" cy="5" r="2px" fill="#000"/>'))).toThrow(/bad r/);
    expect(() => parseIconSvg('<svg viewBox="0 0 512 256"><rect width="512" height="256" fill="#fff"/></svg>')).toThrow(/square/);
    expect(() => parseIconSvg('<svg viewBox="0 0 512 512"><circle cx="5" cy="5" r="2" fill="#000"/></svg>')).toThrow(/background/);
  });
});

describe("rasterizer", () => {
  const any512 = renderIcon(design, { size: 512, artScale: 1 });

  it("draws each shape where the SVG places it", () => {
    const at = (x: number, y: number) => pixel(any512, 512, x, y);
    expect(at(2, 2)).toEqual(BLUE); // background corner
    expect(at(509, 509)).toEqual(BLUE);
    expect(at(150, 130)).toEqual(WHITE); // bus body
    expect(at(256, 200)).toEqual(BLUE); // windshield
    expect(at(256, 270)).toEqual(WHITE); // body between windshield and headlights
    expect(at(196, 290)).toEqual(BLUE); // left headlight
    expect(at(316, 290)).toEqual(BLUE); // right headlight
    expect(at(190, 380)).toEqual(WHITE); // left wheel
    expect(at(320, 380)).toEqual(WHITE); // right wheel
    expect(at(256, 450)).toEqual(BLUE); // below the wheels
    expect(at(125, 200)).toEqual(BLUE); // just left of the body
  });

  it("rounds the corners of the body", () => {
    // The sharp bounding corner (136,120) lies outside a radius-40 rounded corner.
    expect(pixel(any512, 512, 138, 122)).toEqual(BLUE);
    expect(pixel(any512, 512, 176, 122)).toEqual(WHITE);
  });

  it("antialiases curved edges with in-between colours", () => {
    const edge = pixel(any512, 512, 208, 302); // on the headlight circle, 45 degrees
    expect(edge[0]).toBeGreaterThan(2);
    expect(edge[0]).toBeLessThan(255);
    expect(edge[3]).toBe(255);
  });

  it("is fully opaque everywhere", () => {
    // One expect per pixel meant ~1M assertions, which blew vitest's 5 s timeout on a loaded machine.
    const translucent: number[] = [];
    for (let i = 3; i < any512.length; i += 4) if (any512[i] !== 255) translucent.push(i >> 2);
    expect(translucent).toEqual([]);
  });

  it("renders the maskable icon with a full-bleed background and the artwork pulled in", () => {
    const maskable = ICON_FILES.find((f) => f.file === "icon-maskable-512.png")!;
    const pixels = renderIcon(design, maskable);
    expect(maskable.artScale).toBeLessThan(1);
    expect(pixel(pixels, 512, 0, 0)).toEqual(BLUE);
    expect(pixel(pixels, 512, 511, 511)).toEqual(BLUE);
    // x=140 is inside the body at full scale but outside once the artwork shrinks around the centre.
    expect(pixel(any512, 512, 140, 200)).toEqual(WHITE);
    expect(pixel(pixels, 512, 140, 200)).toEqual(BLUE);
    expect(pixel(pixels, 512, 256, 270)).toEqual(WHITE);
  });

  it("keeps the maskable artwork inside the safe zone", () => {
    const maskable = ICON_FILES.find((f) => f.file === "icon-maskable-512.png")!;
    expect(MASKABLE_SAFE_RADIUS).toBe(0.4);
    expect(artReach(design, maskable.artScale)).toBeLessThanOrEqual(MASKABLE_SAFE_RADIUS);
    // Sanity: the reach is a real measurement (the body corner arcs reach about 32% at full scale).
    expect(artReach(design, 1)).toBeGreaterThan(0.3);
    expect(artReach(design, 1)).toBeLessThan(0.35);
  });
});

describe("png encoder", () => {
  it("matches the standard CRC-32 check value and zlib's own implementation", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    const sample = Buffer.from("service worker offline icons");
    expect(crc32(sample)).toBe(zlibCrc32(sample));
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it("round-trips pixels through an independent decoder", () => {
    const size = 7;
    const rgba = new Uint8Array(size * size * 4).map((_, i) => (i * 37 + 11) % 256);
    const decoded = decodePng(encodePng(size, rgba));
    expect([decoded.width, decoded.height, decoded.bitDepth, decoded.colorType, decoded.interlace]).toEqual([size, size, 8, 6, 0]);
    expect(decoded.chunks).toEqual(["IHDR", "IDAT", "IEND"]);
    expect([...decoded.rgba]).toEqual([...rgba]);
  });

  it("rejects a buffer of the wrong length", () => {
    expect(() => encodePng(4, new Uint8Array(10))).toThrow(/expected 64 bytes/);
  });
});

describe("generated icon files", () => {
  it.each(ICON_FILES)("$file is a valid PNG of $size px that matches icon.svg", (icon) => {
    const path = join(root, "public/icons", icon.file);
    expect(existsSync(path), `${path} (run: node --import tsx scripts/make-icons.ts)`).toBe(true);
    const png = decodePng(readFileSync(path));
    expect([png.width, png.height]).toEqual([icon.size, icon.size]);
    expect([png.bitDepth, png.colorType, png.interlace]).toEqual([8, 6, 0]);
    expect(png.chunks).toEqual(["IHDR", "IDAT", "IEND"]);
    // The committed pixels are exactly what the current script and SVG produce.
    expect(Buffer.from(png.rgba).equals(Buffer.from(renderIcon(design, icon)))).toBe(true);
  });
});

describe("manifest and metadata", () => {
  const manifest = JSON.parse(readFileSync(join(root, "public/manifest.webmanifest"), "utf8")) as {
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };
  const pngs = manifest.icons.filter((i) => i.type === "image/png");

  it("points every PNG entry at a real file of the declared size", () => {
    expect(pngs.length).toBeGreaterThanOrEqual(3);
    for (const icon of pngs) {
      const path = join(root, "public", icon.src);
      expect(existsSync(path), icon.src).toBe(true);
      const { width, height } = decodePng(readFileSync(path));
      expect(icon.sizes).toBe(`${width}x${height}`);
    }
  });

  it("offers 192 and 512 icons for 'any' and a separate 512 'maskable' one", () => {
    const purposeOf = (i: { purpose?: string }) => i.purpose ?? "any";
    expect(pngs.every((i) => purposeOf(i).split(" ").length === 1)).toBe(true);
    const any = pngs.filter((i) => purposeOf(i) === "any").map((i) => i.sizes);
    expect(any).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    expect(pngs.filter((i) => purposeOf(i) === "maskable").map((i) => i.sizes)).toEqual(["512x512"]);
  });

  it("links the apple touch icon from the layout", () => {
    expect(readFileSync(join(root, "src/app/layout.tsx"), "utf8")).toContain("/icons/apple-touch-icon.png");
    const { width, height } = decodePng(readFileSync(join(root, "public/icons/apple-touch-icon.png")));
    expect([width, height]).toEqual([180, 180]);
  });
});
