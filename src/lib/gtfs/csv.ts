// Minimal RFC 4180 CSV parser. GTFS files are plain CSV with optional quoting
// and an optional UTF-8 BOM; this avoids a dependency for the ingest scripts.
//
// CsvParser is incremental: feed it text in any number of pieces and it emits rows as
// soon as they are complete, so a multi-gigabyte stop_times.txt never has to exist as a
// single string. parseCsv() is the one-shot convenience on top of it.

const BOM = 0xfeff;
const QUOTE = 34; // "
const COMMA = 44;
const LF = 10;
const CR = 13;

/** A single field larger than this almost certainly means a quote that never closes. */
export const DEFAULT_MAX_FIELD_LENGTH = 1 << 20;

export type CsvRowHandler = (fields: string[]) => void;

/**
 * Splits CSV text into rows of fields. Handles quoted fields (commas and line breaks
 * inside, "" for a literal quote), CRLF, CR and LF row endings, a leading BOM, and a last
 * row without a line break. Chunk boundaries may fall anywhere: inside a field, between
 * the two quotes of "", or between the CR and the LF of a CRLF.
 */
export class CsvParser {
  private row: string[] = [];
  private field = "";
  private inQuotes = false;
  /** The previous chunk ended with a quote inside a quoted field: it is either "" or the closing quote. */
  private quotePending = false;
  /** The previous chunk ended with CR; a LF right after it belongs to the same row ending. */
  private skipLf = false;
  private atStart = true;

  constructor(
    private readonly onRow: CsvRowHandler,
    private readonly maxFieldLength = DEFAULT_MAX_FIELD_LENGTH,
  ) {}

  write(chunk: string): void {
    const n = chunk.length;
    if (n === 0) return;
    let i = 0;
    if (this.atStart) {
      this.atStart = false;
      if (chunk.charCodeAt(0) === BOM) i = 1;
    }
    if (this.skipLf) {
      this.skipLf = false;
      if (chunk.charCodeAt(i) === LF) i++;
    }
    if (this.quotePending) {
      this.quotePending = false;
      if (chunk.charCodeAt(i) === QUOTE) {
        this.field += '"';
        i++;
      } else {
        this.inQuotes = false;
      }
    }

    let start = i; // first character of the literal run not yet appended to `field`
    while (i < n) {
      if (this.inQuotes) {
        const q = chunk.indexOf('"', i);
        if (q === -1) {
          i = n; // the rest of the chunk is literal text inside the quotes
          break;
        }
        this.field += chunk.slice(start, q);
        i = q + 1;
        if (i === n) {
          this.quotePending = true;
          start = n;
          break;
        }
        if (chunk.charCodeAt(i) === QUOTE) {
          this.field += '"';
          i++;
        } else {
          this.inQuotes = false;
        }
        start = i;
        continue;
      }

      const c = chunk.charCodeAt(i);
      if (c === COMMA) {
        this.row.push(this.field + chunk.slice(start, i));
        this.field = "";
        start = ++i;
      } else if (c === LF || c === CR) {
        this.row.push(this.field + chunk.slice(start, i));
        this.field = "";
        const row = this.row;
        this.row = [];
        i++;
        if (c === CR) {
          if (i < n) {
            if (chunk.charCodeAt(i) === LF) i++;
          } else {
            this.skipLf = true;
          }
        }
        start = i;
        this.onRow(row);
      } else if (c === QUOTE) {
        this.field += chunk.slice(start, i);
        this.inQuotes = true;
        start = ++i;
      } else {
        i++;
      }
    }

    if (start < n) this.field += chunk.slice(start);
    if (this.field.length > this.maxFieldLength) {
      throw new Error(
        `Campo CSV de más de ${this.maxFieldLength} caracteres: ¿hay una comilla sin cerrar?`,
      );
    }
  }

  /** Flushes the last row, which has no line break after it. */
  end(): void {
    if (this.quotePending) {
      this.quotePending = false;
      this.inQuotes = false;
    }
    this.skipLf = false;
    if (this.field !== "" || this.row.length > 0) {
      this.row.push(this.field);
      const row = this.row;
      this.row = [];
      this.field = "";
      this.inQuotes = false;
      this.onRow(row);
    }
  }
}

/**
 * Like CsvParser, but turns rows into records keyed by the header (the first non-blank
 * row). Names and values are trimmed, blank lines are skipped, missing trailing fields
 * become "" and extra ones are ignored.
 */
export class CsvRecordParser {
  private header: string[] | null = null;
  private readonly parser: CsvParser;

  constructor(onRecord: (record: Record<string, string>) => void, maxFieldLength?: number) {
    this.parser = new CsvParser((row) => {
      if (row.length === 1 && row[0] === "") return;
      const header = this.header;
      if (header === null) {
        this.header = row.map((h) => h.trim());
        return;
      }
      const record: Record<string, string> = {};
      for (let j = 0; j < header.length; j++) record[header[j]] = (row[j] ?? "").trim();
      onRecord(record);
    }, maxFieldLength);
  }

  write(chunk: string): void {
    this.parser.write(chunk);
  }

  end(): void {
    this.parser.end();
  }
}

export function parseCsv(text: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  const parser = new CsvRecordParser((record) => out.push(record));
  parser.write(text);
  parser.end();
  return out;
}

export function toCsv(header: string[], rows: (string | number)[][]): string {
  const escape = (v: string | number) => {
    const s = String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(escape).join(",")).join("\n") + "\n";
}

/** "25:10:00" -> 90600. Returns NaN for empty/invalid values (including a missing column). */
export function parseGtfsTime(value: string): number {
  if (typeof value !== "string") return NaN;
  const s = value.trim();
  const n = s.length;
  // Same grammar as /^(\d+):(\d{2}):(\d{2})$/, without allocating a match per stop_times row.
  let i = 0;
  let hours = 0;
  while (i < n) {
    const d = s.charCodeAt(i) - 48;
    if (d < 0 || d > 9) break;
    hours = hours * 10 + d;
    i++;
  }
  if (i === 0 || i + 6 !== n || s.charCodeAt(i) !== 58 || s.charCodeAt(i + 3) !== 58) return NaN;
  const m1 = s.charCodeAt(i + 1) - 48;
  const m2 = s.charCodeAt(i + 2) - 48;
  const s1 = s.charCodeAt(i + 4) - 48;
  const s2 = s.charCodeAt(i + 5) - 48;
  if (!(m1 >= 0 && m1 <= 9 && m2 >= 0 && m2 <= 9 && s1 >= 0 && s1 <= 9 && s2 >= 0 && s2 <= 9)) return NaN;
  return hours * 3600 + (m1 * 10 + m2) * 60 + (s1 * 10 + s2);
}

export function formatGtfsTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}
