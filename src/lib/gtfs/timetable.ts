// Compact storage for stop_times. A large feed has millions of rows, and one JS object
// (plus its strings) per row is what exhausts the heap; here every row is four integers in
// typed arrays, which live outside the V8 heap and weigh 16 bytes per row.
//
// Rows point at integers instead of strings: `trip` is an index into `trips`, `stop` is an
// index into the region's final stop list (or a negative number for a stop that is not in
// the network, see phantomStop).

import type { Departure, StopTime, Trip } from "@/lib/model/types";

export const DEFAULT_CHUNK_BITS = 20;

/**
 * Append-only Int32 column. It grows in fixed-size chunks instead of reallocating one big
 * array, so growing never copies millions of values and no single allocation has to hold
 * the whole column. The first chunk starts small so tiny feeds stay tiny.
 */
export class IntColumn {
  private readonly chunks: Int32Array[] = [];
  private readonly bits: number;
  private readonly mask: number;
  private readonly chunkSize: number;
  length = 0;

  constructor(chunkBits = DEFAULT_CHUNK_BITS) {
    this.bits = chunkBits;
    this.chunkSize = 1 << chunkBits;
    this.mask = this.chunkSize - 1;
  }

  push(value: number): void {
    const i = this.length;
    const slot = i & this.mask;
    let chunk = this.chunks[i >>> this.bits];
    if (chunk === undefined || slot >= chunk.length) chunk = this.grow(i);
    chunk[slot] = value;
    this.length = i + 1;
  }

  get(i: number): number {
    return this.chunks[i >>> this.bits][i & this.mask];
  }

  set(i: number, value: number): void {
    this.chunks[i >>> this.bits][i & this.mask] = value;
  }

  private grow(i: number): Int32Array {
    const k = i >>> this.bits;
    const old = this.chunks[k];
    const size = old === undefined ? (k === 0 ? Math.min(this.chunkSize, 256) : this.chunkSize) : Math.min(this.chunkSize, old.length * 2);
    const chunk = new Int32Array(size);
    if (old !== undefined) chunk.set(old);
    this.chunks[k] = chunk;
    return chunk;
  }
}

export interface TimetableOptions {
  /** log2 of the chunk size of the columns; tests use a tiny value to exercise chunk boundaries. */
  chunkBits?: number;
}

/** Largest value a column can hold: times and sequences must fit an Int32. */
export const MAX_COLUMN_VALUE = 2147483647;

/**
 * Trips and their timed calls. Shared by every feed of a region, so trip and stop indices
 * are region-wide and no merge step ever has to move rows around.
 */
export class Timetable {
  readonly trips: Trip[] = [];
  /** Per trip: highest stop_sequence among its calls. The call that has it is the terminus. */
  readonly lastSequence: number[] = [];
  /** Per trip: number of calls, including those at stops that are not in the network. */
  readonly calls: number[] = [];
  readonly rowTrip: IntColumn;
  readonly rowStop: IntColumn;
  readonly rowSequence: IntColumn;
  /** Departure, in seconds since service-day midnight. */
  readonly rowTime: IntColumn;
  /** Number of stops in the network so far; the next feed's stops start at this index. */
  stopCount = 0;
  private readonly phantomIds: string[] = [];
  private readonly phantomIndex = new Map<string, number>();

  constructor(options: TimetableOptions = {}) {
    const bits = options.chunkBits ?? DEFAULT_CHUNK_BITS;
    this.rowTrip = new IntColumn(bits);
    this.rowStop = new IntColumn(bits);
    this.rowSequence = new IntColumn(bits);
    this.rowTime = new IntColumn(bits);
  }

  get rowCount(): number {
    return this.rowTrip.length;
  }

  addTrip(trip: Trip): number {
    this.trips.push(trip);
    this.lastSequence.push(-MAX_COLUMN_VALUE - 1);
    this.calls.push(0);
    return this.trips.length - 1;
  }

  /**
   * A call at a stop that is not in the network (missing from stops.txt, or discarded for
   * bad coordinates) keeps its place in the trip, so the terminus is still the real one,
   * but produces no departures and no routing. Returns the negative index to store.
   */
  phantomStop(stopId: string): number {
    let k = this.phantomIndex.get(stopId);
    if (k === undefined) {
      k = this.phantomIds.push(stopId) - 1;
      this.phantomIndex.set(stopId, k);
    }
    return -1 - k;
  }

  /** Id of the stop a row points at, whether it is in the network or a phantom. */
  stopIdOf(stop: number, stopIds: (index: number) => string): string {
    return stop >= 0 ? stopIds(stop) : this.phantomIds[-1 - stop];
  }

  addRow(trip: number, stop: number, sequence: number, time: number): void {
    this.rowTrip.push(trip);
    this.rowStop.push(stop);
    this.rowSequence.push(sequence);
    this.rowTime.push(time);
    this.calls[trip]++;
    if (sequence > this.lastSequence[trip]) this.lastSequence[trip] = sequence;
  }
}

/**
 * Rows of every trip in travel order: `rows[start[t] .. start[t + 1])` are the row numbers
 * of trip `t`, sorted by stop_sequence (calls with equal sequence keep file order).
 */
export function groupRowsByTrip(tt: Timetable): { start: Int32Array; rows: Int32Array } {
  const tripCount = tt.trips.length;
  const rowCount = tt.rowCount;
  const start = new Int32Array(tripCount + 1);
  for (let r = 0; r < rowCount; r++) start[tt.rowTrip.get(r) + 1]++;
  for (let t = 0; t < tripCount; t++) start[t + 1] += start[t];
  const cursor = start.slice(0, tripCount);
  const rows = new Int32Array(rowCount);
  for (let r = 0; r < rowCount; r++) rows[cursor[tt.rowTrip.get(r)]++] = r;

  const sequence = tt.rowSequence;
  for (let t = 0; t < tripCount; t++) {
    const from = start[t];
    const to = start[t + 1];
    let sorted = true;
    for (let k = from + 1; k < to; k++) {
      if (sequence.get(rows[k]) < sequence.get(rows[k - 1])) {
        sorted = false;
        break;
      }
    }
    if (!sorted) rows.subarray(from, to).sort((a, b) => sequence.get(a) - sequence.get(b) || a - b);
  }
  return { start, rows };
}

/**
 * Departures of each stop, sorted by time (ties keep file order), one stop at a time so
 * only the busiest stop's list is ever materialized. Nobody boards at the terminus, and
 * calls at phantom stops are skipped.
 */
export function* iterateStopDepartures(
  tt: Timetable,
  stopIds: readonly string[],
): Generator<[stopId: string, departures: Departure[]]> {
  const stopCount = stopIds.length;
  const rowCount = tt.rowCount;
  const offsets = new Int32Array(stopCount + 1);
  let boardable = 0;
  for (let r = 0; r < rowCount; r++) {
    const stop = tt.rowStop.get(r);
    if (stop < 0 || stop >= stopCount) continue;
    if (tt.rowSequence.get(r) === tt.lastSequence[tt.rowTrip.get(r)]) continue;
    offsets[stop + 1]++;
    boardable++;
  }
  for (let s = 0; s < stopCount; s++) offsets[s + 1] += offsets[s];
  const cursor = offsets.slice(0, stopCount);
  const order = new Int32Array(boardable);
  for (let r = 0; r < rowCount; r++) {
    const stop = tt.rowStop.get(r);
    if (stop < 0 || stop >= stopCount) continue;
    if (tt.rowSequence.get(r) === tt.lastSequence[tt.rowTrip.get(r)]) continue;
    order[cursor[stop]++] = r;
  }

  const time = tt.rowTime;
  for (let s = 0; s < stopCount; s++) {
    const from = offsets[s];
    const to = offsets[s + 1];
    if (from === to) continue;
    const rows = order.subarray(from, to);
    let sorted = true;
    for (let k = 1; k < rows.length; k++) {
      if (time.get(rows[k]) < time.get(rows[k - 1])) {
        sorted = false;
        break;
      }
    }
    if (!sorted) rows.sort((a, b) => time.get(a) - time.get(b) || a - b);
    const list: Departure[] = new Array(rows.length);
    for (let k = 0; k < rows.length; k++) {
      const trip = tt.trips[tt.rowTrip.get(rows[k])];
      list[k] = { routeId: trip.routeId, headsign: trip.headsign, serviceId: trip.serviceId, time: time.get(rows[k]) };
    }
    yield [stopIds[s], list];
  }
}

/**
 * Builds a Timetable from plain objects, for the array-based APIs. `resolveStop` maps a
 * stop id to its index, or to a negative number when the stop is not in the network.
 * Rows of unknown trips and rows whose numbers do not fit the columns are skipped.
 */
export function timetableFromObjects(
  trips: readonly Trip[],
  stopTimes: readonly StopTime[],
  resolveStop: (stopId: string) => number,
  options?: TimetableOptions,
): Timetable {
  const tt = new Timetable(options);
  const tripIndex = new Map<string, number>();
  for (const trip of trips) tripIndex.set(trip.id, tt.addTrip(trip));
  const fits = (n: number) => Number.isInteger(n) && Math.abs(n) <= MAX_COLUMN_VALUE;
  for (const st of stopTimes) {
    const trip = tripIndex.get(st.tripId);
    if (trip === undefined || !fits(st.sequence) || !fits(st.departure)) continue;
    const stop = resolveStop(st.stopId);
    tt.addRow(trip, stop >= 0 ? stop : tt.phantomStop(st.stopId), st.sequence, st.departure);
  }
  return tt;
}
