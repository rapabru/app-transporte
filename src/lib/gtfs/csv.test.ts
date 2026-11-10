import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CsvParser,
  CsvRecordParser,
  formatGtfsTime,
  parseCsv,
  parseGtfsTime,
  toCsv,
} from "./csv";
import { forEachCsvRecord, forEachCsvRecordInFile } from "./csv-stream";

type Rec = Record<string, string>;

const encoder = new TextEncoder();

async function recordsOf(source: Parameters<typeof forEachCsvRecord>[0]): Promise<Rec[]> {
  const out: Rec[] = [];
  await forEachCsvRecord(source, (r) => out.push(r));
  return out;
}

function recordsOfChunks(chunks: string[]): Rec[] {
  const out: Rec[] = [];
  const parser = new CsvRecordParser((r) => out.push(r));
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return out;
}

function rowsOfChunks(chunks: string[]): string[][] {
  const rows: string[][] = [];
  const parser = new CsvParser((row) => rows.push(row));
  for (const chunk of chunks) parser.write(chunk);
  parser.end();
  return rows;
}

/** Tricky documents that every chunking strategy must parse like the whole text. */
const CORPUS: string[] = [
  "a,b\n1,2\n",
  "a,b\r\n1,2\r\n3,4\r\n",
  "a,b\r1,2\r3,4\r",
  "a,b\n1,2\n3,4",
  'a,b\n"x, y","say ""hi"""\n',
  'a,b\n"line one\nline two","crlf\r\ninside"\n',
  'a,b\n"",""\n"""",""""""\n',
  '﻿a,b\n1,2\n',
  "a,b\n\n\n1,2\n\n",
  "a,b\n  padded  ,\t tabs \t\n",
  "a,b,c\n1\n1,2,3,4\n",
  "nombre,dirección\nConstitución,Av. Brasil 1 € ñandú\nPlaza,😀 emoji\n",
  'a,b\n"unterminated, never closed',
  'a,b\n"x"y,z\n',
  "a,b\n1,\n,2\n,\n",
  'a\n"""',
  "a,b\n\"x\"\"\",y\n",
];

describe("parseCsv", () => {
  it("handles quoted commas, escaped quotes and a BOM", () => {
    expect(parseCsv('﻿a,b\n"x, y","say ""hi"""\n')).toEqual([{ a: "x, y", b: 'say "hi"' }]);
  });

  it("keeps line breaks inside quoted fields", () => {
    expect(parseCsv('a,b\n"one\ntwo","three\r\nfour"\n')).toEqual([{ a: "one\ntwo", b: "three\r\nfour" }]);
  });

  it("accepts CRLF, CR and LF row endings", () => {
    const expected = [
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ];
    expect(parseCsv("a,b\r\n1,2\r\n3,4\r\n")).toEqual(expected);
    expect(parseCsv("a,b\r1,2\r3,4\r")).toEqual(expected);
    expect(parseCsv("a,b\n1,2\r\n3,4\r")).toEqual(expected);
  });

  it("parses a last row without a line break", () => {
    expect(parseCsv("a,b\n1,2\n3,4")).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]);
    expect(parseCsv("a,b\n1,")).toEqual([{ a: "1", b: "" }]);
  });

  it("skips blank lines, including any before the header", () => {
    expect(parseCsv("\n\na,b\n\n1,2\n\n\n")).toEqual([{ a: "1", b: "2" }]);
  });

  it("returns nothing for empty text, a header only or a lone BOM", () => {
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("a,b\n")).toEqual([]);
    expect(parseCsv("a,b")).toEqual([]);
    expect(parseCsv("﻿")).toEqual([]);
  });

  it("trims names and values, pads short rows and ignores extra fields", () => {
    expect(parseCsv(" a , b \n  1 ,2\n3\n4,5,6\n")).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "" },
      { a: "4", b: "5" },
    ]);
  });

  it("returns what it has for a quote that never closes", () => {
    expect(parseCsv('a,b\n1,"never closed\nstill open')).toEqual([{ a: "1", b: "never closed\nstill open" }]);
  });
});

describe("CsvParser", () => {
  it("emits each row as soon as it is complete", () => {
    const rows: string[][] = [];
    const parser = new CsvParser((row) => rows.push(row));
    parser.write("a,b\n1,2\n3");
    expect(rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    parser.write(",4");
    expect(rows).toHaveLength(2);
    parser.end();
    expect(rows[2]).toEqual(["3", "4"]);
  });

  it("joins a field split across chunks, quoted or not", () => {
    expect(rowsOfChunks(["abc,de", "f\n", '"qu', 'oted, ', 'text"\n'])).toEqual([["abc", "def"], ["quoted, text"]]);
  });

  it("reads an escaped quote split between its two quote characters", () => {
    expect(recordsOfChunks(['a\n"x"', '"y"\n'])).toEqual([{ a: 'x"y' }]);
    expect(recordsOfChunks(['a\n"x""', 'y"\n'])).toEqual([{ a: 'x"y' }]);
    expect(recordsOfChunks(['a\n"', '""', '"\n'])).toEqual([{ a: '"' }]);
  });

  it("reads a closing quote at the end of a chunk", () => {
    expect(recordsOfChunks(['a,b\n"x"', ",y\n"])).toEqual([{ a: "x", b: "y" }]);
    expect(recordsOfChunks(['a,b\n"x"', "\n1,2\n"])).toEqual([
      { a: "x", b: "" },
      { a: "1", b: "2" },
    ]);
    expect(recordsOfChunks(['a\n"x"'])).toEqual([{ a: "x" }]);
    expect(recordsOfChunks(['a\n"x', '"'])).toEqual([{ a: "x" }]);
  });

  it("treats CR+LF as one line ending even when the chunk boundary falls between them", () => {
    expect(recordsOfChunks(["a,b\r", "\n1,2\r", "\n"])).toEqual([{ a: "1", b: "2" }]);
    expect(recordsOfChunks(["a,b\r", "1,2\r", "3,4"])).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]);
    expect(rowsOfChunks(["a\r", "\n", "\r", "\nb"])).toEqual([["a"], [""], ["b"]]);
  });

  it("handles a BOM alone in the first chunk and ignores empty chunks", () => {
    expect(recordsOfChunks(["﻿", "", "a,b\n", "", "1,2\n"])).toEqual([{ a: "1", b: "2" }]);
  });

  it.each(CORPUS)("gives the same records for every split of %j", (text) => {
    const whole = parseCsv(text);
    for (let cut = 1; cut < text.length; cut++) {
      expect(recordsOfChunks([text.slice(0, cut), text.slice(cut)])).toEqual(whole);
    }
    expect(recordsOfChunks(Array.from(text))).toEqual(whole); // one character at a time
    for (let cut = 1; cut + 1 < text.length; cut++) {
      expect(recordsOfChunks([text.slice(0, cut), text.slice(cut, cut + 1), text.slice(cut + 1)])).toEqual(whole);
    }
  });

  it("refuses a runaway field instead of buffering the rest of the file", () => {
    const parser = new CsvParser(() => {}, 100);
    parser.write('a\n"');
    expect(() => parser.write("x".repeat(500))).toThrow(/comilla sin cerrar/);
  });
});

describe("forEachCsvRecord", () => {
  const text = "nombre,dirección\nConstitución,Av. Brasil 1 € ñandú\nPlaza,😀 emoji\n\"Línea, 60\",\"dos\nlíneas\"\n";
  const bytes = encoder.encode(text);
  const expected = parseCsv(text);

  it("reassembles a multibyte character split between chunks, at every byte offset", async () => {
    expect(bytes.length).toBeGreaterThan(text.length); // the sample really has multibyte characters
    for (let cut = 1; cut < bytes.length; cut++) {
      const got = await recordsOf([bytes.subarray(0, cut), bytes.subarray(cut)]);
      expect(got).toEqual(expected);
    }
    expect(JSON.stringify(expected)).not.toContain("�");
  });

  it("works one byte at a time", async () => {
    const got = await recordsOf(Array.from(bytes, (b) => Uint8Array.of(b)));
    expect(got).toEqual(expected);
  });

  it("splits inside a four-byte emoji and inside an escaped quote at the same time", async () => {
    const doc = encoder.encode('k,v\n"😀 ""así"" 😀",x\n');
    const want = parseCsv('k,v\n"😀 ""así"" 😀",x\n');
    for (let a = 1; a < doc.length - 1; a++) {
      for (let b = a + 1; b < doc.length; b++) {
        expect(await recordsOf([doc.subarray(0, a), doc.subarray(a, b), doc.subarray(b)])).toEqual(want);
      }
    }
  });

  it("strips a BOM given as bytes, even when its three bytes arrive separately", async () => {
    const doc = encoder.encode("﻿a,b\n1,2\n");
    expect(await recordsOf([doc])).toEqual([{ a: "1", b: "2" }]);
    expect(await recordsOf([doc.subarray(0, 1), doc.subarray(1, 2), doc.subarray(2)])).toEqual([{ a: "1", b: "2" }]);
  });

  it("replaces a truncated trailing sequence with U+FFFD instead of failing", async () => {
    const doc = encoder.encode("a\nñ");
    const got = await recordsOf([doc.subarray(0, doc.length - 1)]);
    expect(got).toEqual([{ a: "�" }]);
  });

  it("accepts strings, Node streams and async generators", async () => {
    const want = [{ a: "1", b: "2" }];
    expect(await recordsOf(["a,b\n1,", "2\n"])).toEqual(want);
    expect(await recordsOf(Readable.from([Buffer.from("a,b\r"), Buffer.from("\n1,2\n")]))).toEqual(want);
    async function* source() {
      yield encoder.encode("a,b\n1");
      yield encoder.encode(",2\n");
    }
    expect(await recordsOf(source())).toEqual(want);
  });

  it("delivers rows while the source is still being read", async () => {
    let produced = 0;
    async function* source() {
      for (let i = 0; i < 5; i++) {
        produced++;
        yield i === 0 ? "id,v\n1,a\n2,b\n" : `${i + 2},x\n`;
      }
    }
    const producedAtFirstRow: number[] = [];
    await forEachCsvRecord(source(), () => producedAtFirstRow.push(produced));
    expect(producedAtFirstRow).toHaveLength(6);
    expect(producedAtFirstRow[0]).toBe(1); // first record arrives after the first chunk only
    expect(producedAtFirstRow[5]).toBe(5);
  });

  it("streams a large file in small chunks without holding it", async () => {
    const rows = 150_000;
    function* source() {
      yield "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n";
      let chunk = "";
      for (let i = 0; i < rows; i++) {
        chunk += `T${i},08:00:00,08:00:00,S${i % 500},${(i % 40) + 1}\n`;
        if (chunk.length > 4096) {
          yield chunk;
          chunk = "";
        }
      }
      yield chunk;
    }
    let count = 0;
    let last: Rec | undefined;
    await forEachCsvRecord(source(), (r) => {
      count++;
      last = r;
    });
    expect(count).toBe(rows);
    expect(last).toEqual({
      trip_id: `T${rows - 1}`,
      arrival_time: "08:00:00",
      departure_time: "08:00:00",
      stop_id: `S${(rows - 1) % 500}`,
      stop_sequence: String(((rows - 1) % 40) + 1),
    });
  });

  it("reads a file from disk exactly like parseCsv reads its text", async () => {
    const path = fileURLToPath(new URL("../../../data/gtfs/laplata/sample/stop_times.txt", import.meta.url));
    const out: Rec[] = [];
    await forEachCsvRecordInFile(path, (r) => out.push(r), 4096); // small buffer: many chunk boundaries
    expect(out.length).toBeGreaterThan(100);
    expect(out).toEqual(parseCsv(readFileSync(path, "utf8")));
  });

  it("rejects when the file does not exist", async () => {
    await expect(forEachCsvRecordInFile("/no/existe/stops.txt", () => {})).rejects.toThrow(/ENOENT/);
  });
});

describe("toCsv", () => {
  it("quotes only what needs it and round-trips through parseCsv", () => {
    const rows = [
      ["plain", 1],
      ["a, b", 'say "hi"'],
      ["two\nlines", "cr\rhere"],
    ];
    const text = toCsv(["x", "y"], rows);
    expect(text.startsWith('x,y\nplain,1\n"a, b","say ""hi"""\n')).toBe(true);
    expect(parseCsv(text)).toEqual([
      { x: "plain", y: "1" },
      { x: "a, b", y: 'say "hi"' },
      { x: "two\nlines", y: "cr\rhere" },
    ]);
  });
});

describe("parseGtfsTime", () => {
  it("parses HH:MM:SS, including hours past midnight", () => {
    expect(parseGtfsTime("00:00:00")).toBe(0);
    expect(parseGtfsTime("08:05:09")).toBe(8 * 3600 + 5 * 60 + 9);
    expect(parseGtfsTime("8:05:09")).toBe(8 * 3600 + 5 * 60 + 9);
    expect(parseGtfsTime("25:10:00")).toBe(90600);
    expect(parseGtfsTime("  24:30:00  ")).toBe(88200);
    expect(parseGtfsTime("100:00:00")).toBe(360000);
  });

  it("returns NaN for anything else, including a missing value", () => {
    for (const bad of ["", " ", "08:00", "08:0:00", "08:00:0", "08:00:000", "a8:00:00", "08.00.00", "-1:00:00", "08:00:00x", ":00:00", "08::00"]) {
      expect(Number.isNaN(parseGtfsTime(bad))).toBe(true);
    }
    expect(Number.isNaN(parseGtfsTime(undefined as unknown as string))).toBe(true);
  });

  it("round-trips with formatGtfsTime", () => {
    for (const seconds of [0, 59, 3600, 45296, 86399, 90600]) {
      expect(parseGtfsTime(formatGtfsTime(seconds))).toBe(seconds);
    }
    expect(formatGtfsTime(90600)).toBe("25:10:00");
  });
});
