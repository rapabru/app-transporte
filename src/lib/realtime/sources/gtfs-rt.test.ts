import { describe, expect, it } from "vitest";
import { encodeFeed, header, pb, tripUpdateEntity, varint } from "./__fixtures__/encode-gtfs-rt";
import { decodeTripUpdates, TRIP_CANCELED } from "./gtfs-rt";
import { ProtoReader, ProtobufError } from "./protobuf";

const TWO_TO_60 = BigInt("1152921504606846976");

describe("ProtoReader", () => {
  it("reads varints up to ten bytes, signed and unsigned", () => {
    const values = [0, 1, 127, 128, 300, 1_764_763_200, 2 ** 49, Number.MAX_SAFE_INTEGER];
    for (const v of values) expect(new ProtoReader(Uint8Array.from(varint(v))).uint()).toBe(v);
    // int32/int64 negatives travel as ten-byte two's complement.
    expect(varint(-1)).toHaveLength(10);
    for (const v of [-1, -90, -2_147_483_648, Number.MIN_SAFE_INTEGER]) {
      expect(new ProtoReader(Uint8Array.from(varint(v))).int()).toBe(v);
    }
  });

  it("refuses values a double cannot hold instead of rounding them", () => {
    expect(() => new ProtoReader(Uint8Array.from(varint(TWO_TO_60))).uint()).toThrow(/beyond 2\^53/);
    expect(() => new ProtoReader(Uint8Array.from(varint(-TWO_TO_60))).int()).toThrow(/beyond 2\^53/);
  });

  it("refuses a varint longer than ten bytes", () => {
    const bytes = Uint8Array.from([...Array(10).fill(0xff), 0x01]);
    expect(() => new ProtoReader(bytes).uint()).toThrow(ProtobufError);
    expect(() => new ProtoReader(bytes).uint()).toThrow(/longer than 10 bytes/);
  });

  it("skips every wire type it does not care about", () => {
    const bytes = Uint8Array.from([...pb.varint(9, 12345), ...pb.fixed32(10), ...pb.fixed64(11), ...pb.string(12, "x"), ...pb.varint(1, 7)]);
    const r = new ProtoReader(bytes);
    let found: number | undefined;
    while (r.more()) {
      const { field, wire } = r.tag();
      if (field === 1) found = r.uint();
      else r.skip(wire);
    }
    expect(found).toBe(7);
  });

  it("fails clearly on unsupported wire types and field number 0", () => {
    expect(() => new ProtoReader(Uint8Array.from([(1 << 3) | 3])).skip(3)).toThrow(/unsupported wire type 3/);
    expect(() => new ProtoReader(Uint8Array.from([0])).tag()).toThrow(/field number 0/);
  });
});

describe("decodeTripUpdates", () => {
  const T = 1_764_763_200;
  const feed = encodeFeed(T, [
    {
      tripId: "t1",
      routeId: "1234",
      delay: 45,
      stops: [
        { stopId: "691100952", sequence: 1, arrival: { time: T + 120, delay: -30 } },
        { stopId: "628117050", sequence: 2, departure: { time: T + 300 } },
      ],
    },
    { tripId: "t2", routeId: "1234", relationship: TRIP_CANCELED, stops: [{ stopId: "691100952", arrival: { time: T + 60 } }] },
  ]);

  it("reads header, trips and stop time updates", () => {
    const out = decodeTripUpdates(feed);
    expect(out.timestamp).toBe(T);
    expect(out.tripUpdates).toHaveLength(2);
    const [first, second] = out.tripUpdates;
    expect(first).toMatchObject({ tripId: "t1", routeId: "1234", delay: 45, scheduleRelationship: 0 });
    expect(first.stopTimeUpdates).toEqual([
      { stopId: "691100952", stopSequence: 1, arrival: { time: T + 120, delay: -30 }, scheduleRelationship: 0 },
      { stopId: "628117050", stopSequence: 2, departure: { time: T + 300 }, scheduleRelationship: 0 },
    ]);
    expect(second.scheduleRelationship).toBe(TRIP_CANCELED);
  });

  it("ignores unknown fields at every level and entities without a trip update", () => {
    const vehicleOnly = pb.bytes(2, [...pb.string(1, "v1"), ...pb.bytes(4, pb.string(1, "x"))]);
    const deleted = pb.bytes(2, [...pb.string(1, "d"), ...pb.varint(2, 1), ...pb.bytes(3, pb.bytes(1, pb.string(5, "9")))]);
    const extension = [...pb.varint(1000, 5), ...pb.fixed64(1001), ...pb.fixed32(1002), ...pb.string(1003, "ext")];
    const bytes = Uint8Array.from([
      ...extension,
      ...header(T),
      ...vehicleOnly,
      ...deleted,
      ...tripUpdateEntity("e", { routeId: "7", stops: [{ stopId: "1", arrival: { time: T } }] }),
    ]);
    const out = decodeTripUpdates(bytes);
    expect(out.tripUpdates).toHaveLength(1);
    expect(out.tripUpdates[0].routeId).toBe("7");
  });

  it("throws a clear error on a truncated message, wherever it is cut", () => {
    for (const cut of [1, 5, Math.floor(feed.length / 2), feed.length - 1]) {
      expect(() => decodeTripUpdates(feed.subarray(0, cut)), `cut at ${cut}`).toThrow(ProtobufError);
    }
    expect(() => decodeTripUpdates(feed.subarray(0, feed.length - 1))).toThrow(/truncated|runs past the end/);
  });

  it("refuses empty bodies, JSON and messages without a header", () => {
    expect(() => decodeTripUpdates(new Uint8Array())).toThrow(/empty feed/);
    expect(() => decodeTripUpdates(new TextEncoder().encode('{"Entity":[]}'))).toThrow(ProtobufError);
    expect(() => decodeTripUpdates(Uint8Array.from(pb.varint(9, 1)))).toThrow(/without header/);
  });
});
