// Node-only readers on top of the incremental CSV parser: rows are delivered one at a
// time as the file is read, so memory stays flat no matter how large the file is.
// Kept apart from csv.ts so that module stays free of `node:` imports.

import { createReadStream } from "node:fs";
import { CsvRecordParser } from "./csv";

/** Anything `for await` can read: a file stream, an array of chunks, an async generator... */
export type CsvSource = AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>;

/**
 * Parses a CSV delivered as chunks and calls `onRecord` for each data row. Bytes are
 * decoded as UTF-8 incrementally, so a multibyte character split between two chunks is
 * reassembled instead of turning into U+FFFD.
 */
export async function forEachCsvRecord(
  source: CsvSource,
  onRecord: (record: Record<string, string>) => void,
): Promise<void> {
  const decoder = new TextDecoder("utf-8");
  const parser = new CsvRecordParser(onRecord);
  for await (const chunk of source) {
    parser.write(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
  }
  parser.write(decoder.decode()); // an incomplete trailing sequence becomes U+FFFD
  parser.end();
}

/** Streams a CSV file from disk; see forEachCsvRecord. */
export function forEachCsvRecordInFile(
  path: string,
  onRecord: (record: Record<string, string>) => void,
  highWaterMark = 1 << 20,
): Promise<void> {
  return forEachCsvRecord(createReadStream(path, { highWaterMark }), onRecord);
}
