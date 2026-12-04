// The part of GTFS-Realtime that arrivals need: FeedMessage -> FeedEntity -> TripUpdate.
// Field numbers from gtfs-realtime.proto (https://gtfs.org/documentation/realtime/proto/).
// Everything else (vehicle positions, alerts, extensions) is skipped.
import { ProtoReader, ProtobufError, WIRE_LENGTH_DELIMITED, WIRE_VARINT } from "./protobuf";

/** TripDescriptor.ScheduleRelationship values whose trip will not run. */
export const TRIP_CANCELED = 3;
export const TRIP_DELETED = 7;
/** StopTimeUpdate.ScheduleRelationship values without a usable prediction. */
export const STOP_SKIPPED = 1;
export const STOP_NO_DATA = 2;

export interface StopTimeEvent {
  /** POSIX seconds, when the feed gives an absolute time. */
  time?: number;
  /** Seconds versus the timetable, when the feed gives it. */
  delay?: number;
}

export interface StopTimeUpdate {
  stopId?: string;
  stopSequence?: number;
  arrival?: StopTimeEvent;
  departure?: StopTimeEvent;
  scheduleRelationship: number;
}

export interface TripUpdate {
  tripId?: string;
  routeId?: string;
  directionId?: number;
  scheduleRelationship: number;
  /** TripUpdate.delay: the trip's current delay, for stops without their own. */
  delay?: number;
  stopTimeUpdates: StopTimeUpdate[];
}

export interface TripUpdatesFeed {
  /** FeedHeader.timestamp in POSIX seconds (0 when missing). */
  timestamp: number;
  tripUpdates: TripUpdate[];
}

/** Reads the field only if it has the expected wire type; a mismatch is a broken feed, not a value. */
function expectWire(actual: number, expected: number, what: string): void {
  if (actual !== expected) throw new ProtobufError(`${what} has wire type ${actual}, expected ${expected}`);
}

function readStopTimeEvent(r: ProtoReader): StopTimeEvent {
  const event: StopTimeEvent = {};
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 1 && wire === WIRE_VARINT) event.delay = r.int();
    else if (field === 2 && wire === WIRE_VARINT) event.time = r.int();
    else r.skip(wire);
  }
  return event;
}

function readStopTimeUpdate(r: ProtoReader): StopTimeUpdate {
  const update: StopTimeUpdate = { scheduleRelationship: 0 };
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 1 && wire === WIRE_VARINT) update.stopSequence = r.uint();
    else if (field === 2) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "StopTimeUpdate.arrival");
      update.arrival = readStopTimeEvent(r.message());
    } else if (field === 3) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "StopTimeUpdate.departure");
      update.departure = readStopTimeEvent(r.message());
    } else if (field === 4) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "StopTimeUpdate.stop_id");
      update.stopId = r.string();
    } else if (field === 5 && wire === WIRE_VARINT) update.scheduleRelationship = r.uint();
    else r.skip(wire);
  }
  return update;
}

function readTripDescriptor(r: ProtoReader, into: TripUpdate): void {
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 1 && wire === WIRE_LENGTH_DELIMITED) into.tripId = r.string();
    else if (field === 4 && wire === WIRE_VARINT) into.scheduleRelationship = r.uint();
    else if (field === 5 && wire === WIRE_LENGTH_DELIMITED) into.routeId = r.string();
    else if (field === 6 && wire === WIRE_VARINT) into.directionId = r.uint();
    else r.skip(wire);
  }
}

function readTripUpdate(r: ProtoReader): TripUpdate {
  const update: TripUpdate = { scheduleRelationship: 0, stopTimeUpdates: [] };
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 1) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "TripUpdate.trip");
      readTripDescriptor(r.message(), update);
    } else if (field === 2) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "TripUpdate.stop_time_update");
      update.stopTimeUpdates.push(readStopTimeUpdate(r.message()));
    } else if (field === 5 && wire === WIRE_VARINT) update.delay = r.int();
    else r.skip(wire);
  }
  return update;
}

/** The entity's trip update, or null for deleted entities and entities without one (positions, alerts). */
function readEntity(r: ProtoReader): TripUpdate | null {
  let deleted = false;
  let tripUpdate: TripUpdate | null = null;
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 2 && wire === WIRE_VARINT) deleted = r.bool();
    else if (field === 3) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "FeedEntity.trip_update");
      tripUpdate = readTripUpdate(r.message());
    } else r.skip(wire);
  }
  return deleted ? null : tripUpdate;
}

function readHeaderTimestamp(r: ProtoReader): number {
  let timestamp = 0;
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 3 && wire === WIRE_VARINT) timestamp = r.uint();
    else r.skip(wire);
  }
  return timestamp;
}

/**
 * Decodes a binary FeedMessage. Throws a `ProtobufError` for truncated or malformed input
 * (and for an empty body, which no real feed sends: it has at least a header).
 */
export function decodeTripUpdates(bytes: Uint8Array): TripUpdatesFeed {
  if (bytes.length === 0) throw new ProtobufError("empty feed");
  const r = new ProtoReader(bytes);
  const feed: TripUpdatesFeed = { timestamp: 0, tripUpdates: [] };
  let sawHeader = false;
  while (r.more()) {
    const { field, wire } = r.tag();
    if (field === 1) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "FeedMessage.header");
      feed.timestamp = readHeaderTimestamp(r.message());
      sawHeader = true;
    } else if (field === 2) {
      expectWire(wire, WIRE_LENGTH_DELIMITED, "FeedMessage.entity");
      const update = readEntity(r.message());
      if (update) feed.tripUpdates.push(update);
    } else r.skip(wire);
  }
  // The header is required by the spec; without it this is almost surely not a FeedMessage.
  if (!sawHeader) throw new ProtobufError("FeedMessage without header");
  return feed;
}
