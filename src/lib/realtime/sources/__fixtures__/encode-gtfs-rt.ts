// Test-only protobuf encoder: builds GTFS-Realtime messages field by field, so tests do not
// need binary fixtures or a protobuf dependency.

export function varint(value: number | bigint): number[] {
  let v = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  do {
    let b = Number(v & BigInt(0x7f));
    v >>= BigInt(7);
    if (v > BigInt(0)) b |= 0x80;
    out.push(b);
  } while (v > BigInt(0));
  return out;
}

const key = (field: number, wire: number) => varint(field * 8 + wire);

export const pb = {
  varint: (field: number, value: number | bigint) => [...key(field, 0), ...varint(value)],
  bytes: (field: number, data: number[]) => [...key(field, 2), ...varint(data.length), ...data],
  string: (field: number, text: string) => pb.bytes(field, [...new TextEncoder().encode(text)]),
  fixed32: (field: number) => [...key(field, 5), 1, 2, 3, 4],
  fixed64: (field: number) => [...key(field, 1), 1, 2, 3, 4, 5, 6, 7, 8],
};

export interface StopSpec {
  stopId?: string;
  sequence?: number;
  arrival?: { time?: number; delay?: number };
  departure?: { time?: number; delay?: number };
  relationship?: number;
}

export interface TripSpec {
  tripId?: string;
  routeId?: string;
  relationship?: number;
  delay?: number;
  stops: StopSpec[];
}

function event(e: { time?: number; delay?: number }): number[] {
  return [...(e.delay !== undefined ? pb.varint(1, e.delay) : []), ...(e.time !== undefined ? pb.varint(2, e.time) : [])];
}

function stopTimeUpdate(s: StopSpec): number[] {
  return [
    ...(s.sequence !== undefined ? pb.varint(1, s.sequence) : []),
    ...(s.arrival ? pb.bytes(2, event(s.arrival)) : []),
    ...(s.departure ? pb.bytes(3, event(s.departure)) : []),
    ...(s.stopId !== undefined ? pb.string(4, s.stopId) : []),
    ...(s.relationship !== undefined ? pb.varint(5, s.relationship) : []),
  ];
}

export function tripUpdateEntity(id: string, t: TripSpec): number[] {
  const trip = [
    ...(t.tripId ? pb.string(1, t.tripId) : []),
    ...(t.relationship !== undefined ? pb.varint(4, t.relationship) : []),
    ...(t.routeId ? pb.string(5, t.routeId) : []),
  ];
  const update = [
    ...pb.bytes(1, trip),
    ...t.stops.flatMap((s) => pb.bytes(2, stopTimeUpdate(s))),
    ...(t.delay !== undefined ? pb.varint(5, t.delay) : []),
  ];
  return pb.bytes(2, [...pb.string(1, id), ...pb.bytes(3, update)]);
}

export function header(timestamp: number): number[] {
  return pb.bytes(1, [...pb.string(1, "2.0"), ...pb.varint(3, timestamp)]);
}

/** A FeedMessage with one TripUpdate entity per trip. */
export function encodeFeed(timestamp: number, trips: TripSpec[]): Uint8Array {
  return Uint8Array.from([...header(timestamp), ...trips.flatMap((t, i) => tripUpdateEntity(`e${i}`, t))]);
}
