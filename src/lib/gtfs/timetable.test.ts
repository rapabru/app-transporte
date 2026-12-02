import { describe, expect, it } from "vitest";
import type { Trip } from "@/lib/model/types";
import {
  groupRowsByTrip,
  IntColumn,
  iterateStopDepartures,
  Timetable,
  timetableFromObjects,
} from "./timetable";

const trip = (id: string, routeId = "R", serviceId = "S", headsign = "H"): Trip => ({
  id,
  routeId,
  serviceId,
  headsign,
  directionId: 0,
});

describe("IntColumn", () => {
  it("keeps every value across the growth of the first chunk and chunk boundaries", () => {
    for (const bits of [2, 4, 8, 12]) {
      const column = new IntColumn(bits);
      const n = 5000;
      for (let i = 0; i < n; i++) column.push(i % 2 === 0 ? i : -i);
      expect(column.length).toBe(n);
      for (let i = 0; i < n; i++) expect(column.get(i)).toBe(i % 2 === 0 ? i : -i);
    }
  });

  it("updates values in place, also in later chunks", () => {
    const column = new IntColumn(3);
    for (let i = 0; i < 40; i++) column.push(i);
    column.set(0, 100);
    column.set(9, 200);
    column.set(39, 300);
    expect([column.get(0), column.get(1), column.get(9), column.get(39)]).toEqual([100, 1, 200, 300]);
  });

  it("holds more than one default-sized chunk (over a million values)", () => {
    const column = new IntColumn();
    const n = (1 << 20) + 1000;
    for (let i = 0; i < n; i++) column.push(i);
    expect(column.length).toBe(n);
    expect([column.get(0), column.get((1 << 20) - 1), column.get(1 << 20), column.get(n - 1)]).toEqual([
      0,
      (1 << 20) - 1,
      1 << 20,
      n - 1,
    ]);
  });

  it("stores 32-bit integers", () => {
    const column = new IntColumn(2);
    for (const v of [2147483647, -2147483648, 0, 90600]) column.push(v);
    expect([0, 1, 2, 3].map((i) => column.get(i))).toEqual([2147483647, -2147483648, 0, 90600]);
  });
});

describe("Timetable", () => {
  it("tracks the terminus and the number of calls of each trip", () => {
    const tt = new Timetable({ chunkBits: 2 });
    const a = tt.addTrip(trip("a"));
    const b = tt.addTrip(trip("b"));
    tt.addRow(a, 0, 3, 300);
    tt.addRow(b, 1, 1, 100);
    tt.addRow(a, 1, 1, 100);
    tt.addRow(a, 2, 2, 200);
    expect(tt.rowCount).toBe(4);
    expect(tt.lastSequence).toEqual([3, 1]);
    expect(tt.calls).toEqual([3, 1]);
  });

  it("numbers phantom stops with stable negative indices", () => {
    const tt = new Timetable();
    const x = tt.phantomStop("x");
    const y = tt.phantomStop("y");
    expect(x).toBe(-1);
    expect(y).toBe(-2);
    expect(tt.phantomStop("x")).toBe(-1);
    expect(tt.stopIdOf(x, () => "never")).toBe("x");
    expect(tt.stopIdOf(y, () => "never")).toBe("y");
    expect(tt.stopIdOf(5, (i) => `real${i}`)).toBe("real5");
  });
});

describe("groupRowsByTrip", () => {
  it("lists each trip's rows in travel order, keeping file order for equal sequences", () => {
    const tt = new Timetable({ chunkBits: 2 });
    const a = tt.addTrip(trip("a"));
    const b = tt.addTrip(trip("b"));
    tt.addTrip(trip("empty"));
    tt.addRow(a, 0, 3, 0); // row 0
    tt.addRow(b, 1, 1, 0); // row 1
    tt.addRow(a, 1, 1, 0); // row 2
    tt.addRow(a, 2, 2, 0); // row 3
    tt.addRow(b, 2, 1, 0); // row 4: same sequence as row 1, later in the file
    tt.addRow(a, 3, 2, 0); // row 5: same sequence as row 3
    const { start, rows } = groupRowsByTrip(tt);
    expect(Array.from(start)).toEqual([0, 4, 6, 6]);
    expect(Array.from(rows.subarray(start[0], start[1]))).toEqual([2, 3, 5, 0]);
    expect(Array.from(rows.subarray(start[1], start[2]))).toEqual([1, 4]);
    expect(start[3] - start[2]).toBe(0);
  });
});

describe("iterateStopDepartures", () => {
  const ids = ["s0", "s1", "s2", "s3"];

  it("skips the terminus, sorts by time with ties in file order, and carries the trip's data", () => {
    const tt = new Timetable({ chunkBits: 2 });
    const late = tt.addTrip(trip("late", "R1", "LAB", "Norte"));
    const early = tt.addTrip(trip("early", "R2", "FDS", "Sur"));
    const tie = tt.addTrip(trip("tie", "R3", "LAB", "Este"));
    tt.addRow(late, 0, 1, 9000);
    tt.addRow(late, 1, 2, 9100);
    tt.addRow(early, 0, 1, 5000);
    tt.addRow(early, 1, 2, 5100);
    tt.addRow(tie, 0, 1, 9000);
    tt.addRow(tie, 2, 2, 9500);
    const result = Object.fromEntries(iterateStopDepartures(tt, ids));
    expect(Object.keys(result).sort()).toEqual(["s0"]);
    expect(result.s0).toEqual([
      { routeId: "R2", headsign: "Sur", serviceId: "FDS", time: 5000 },
      { routeId: "R1", headsign: "Norte", serviceId: "LAB", time: 9000 },
      { routeId: "R3", headsign: "Este", serviceId: "LAB", time: 9000 },
    ]);
  });

  it("ignores calls at phantom stops but still honours the real terminus", () => {
    const tt = new Timetable();
    const t = tt.addTrip(trip("t"));
    tt.addRow(t, 0, 1, 100);
    tt.addRow(t, 1, 2, 200);
    tt.addRow(t, tt.phantomStop("ghost"), 3, 300); // the terminus is a stop outside the network
    const result = Object.fromEntries(iterateStopDepartures(tt, ids));
    expect(Object.keys(result).sort()).toEqual(["s0", "s1"]);
  });

  it("yields nothing for an empty timetable", () => {
    expect([...iterateStopDepartures(new Timetable(), ids)]).toEqual([]);
    expect([...iterateStopDepartures(new Timetable(), [])]).toEqual([]);
  });

  // A million rows and as many assertions: a few seconds alone, more while the suite runs in parallel.
  it("handles a timetable bigger than one default chunk", { timeout: 30_000 }, () => {
    const tt = new Timetable();
    const trips = 11_000;
    const callsPerTrip = 100;
    for (let i = 0; i < trips; i++) {
      const t = tt.addTrip(trip(`t${i}`));
      for (let k = 0; k < callsPerTrip; k++) tt.addRow(t, k % 50, k + 1, i * 10 + k);
    }
    expect(tt.rowCount).toBe(trips * callsPerTrip);
    expect(tt.rowCount).toBeGreaterThan(1 << 20);
    let departures = 0;
    for (const [, list] of iterateStopDepartures(tt, Array.from({ length: 50 }, (_, i) => `s${i}`))) {
      departures += list.length;
      for (let k = 1; k < list.length; k++) expect(list[k].time).toBeGreaterThanOrEqual(list[k - 1].time);
    }
    expect(departures).toBe(trips * (callsPerTrip - 1)); // every call but the terminus of each trip
  });
});

describe("timetableFromObjects", () => {
  it("skips rows of unknown trips and rows whose numbers do not fit, and maps unknown stops to phantoms", () => {
    const trips = [trip("t1")];
    const tt = timetableFromObjects(
      trips,
      [
        { tripId: "t1", stopId: "a", sequence: 1, departure: 100 },
        { tripId: "t1", stopId: "zzz", sequence: 2, departure: 200 },
        { tripId: "nope", stopId: "a", sequence: 1, departure: 100 },
        { tripId: "t1", stopId: "a", sequence: 1.5, departure: 100 },
        { tripId: "t1", stopId: "a", sequence: 3, departure: 3e10 },
        { tripId: "t1", stopId: "a", sequence: 4, departure: NaN },
      ],
      (id) => (id === "a" ? 0 : -1),
    );
    expect(tt.rowCount).toBe(2);
    expect(tt.rowStop.get(0)).toBe(0);
    expect(tt.rowStop.get(1)).toBe(-1);
    expect(tt.stopIdOf(tt.rowStop.get(1), () => "")).toBe("zzz");
  });
});
