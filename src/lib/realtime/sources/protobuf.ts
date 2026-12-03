// Minimal protocol buffers reader: enough to walk a GTFS-Realtime feed without a dependency.
// Wire format: https://protobuf.dev/programming-guides/encoding/

export const WIRE_VARINT = 0;
export const WIRE_FIXED64 = 1;
export const WIRE_LENGTH_DELIMITED = 2;
export const WIRE_FIXED32 = 5;

/** A malformed or truncated message. The message says where, never what the bytes were. */
export class ProtobufError extends Error {
  constructor(message: string) {
    super(`protobuf: ${message}`);
    this.name = "ProtobufError";
  }
}

class ProtobufErrorAt extends ProtobufError {
  constructor(message: string, offset: number) {
    super(`${message} at byte ${offset}`);
  }
}

const MAX_VARINT_BYTES = 10;
const utf8 = new TextDecoder("utf-8");

/** Reads one message (or a sub-message) field by field. */
export class ProtoReader {
  private pos: number;
  private readonly end: number;

  constructor(
    private readonly bytes: Uint8Array,
    start = 0,
    end = bytes.length,
  ) {
    this.pos = start;
    this.end = end;
  }

  /** True while there are fields left in this message. */
  more(): boolean {
    return this.pos < this.end;
  }

  /** Next field's number and wire type. */
  tag(): { field: number; wire: number } {
    const key = this.uint();
    const field = Math.floor(key / 8);
    if (field === 0) throw new ProtobufErrorAt("field number 0", this.pos);
    return { field, wire: key % 8 };
  }

  /** Raw varint as a 64-bit unsigned BigInt; only reached for values past 2^49. */
  private varintBig(): bigint {
    let result = BigInt(0);
    for (let i = 0; i < MAX_VARINT_BYTES; i++) {
      const b = this.byte();
      result |= BigInt(b & 0x7f) << BigInt(7 * i);
      if (b < 0x80) return BigInt.asUintN(64, result);
    }
    throw new ProtobufErrorAt("varint longer than 10 bytes", this.pos);
  }

  /** Varint as a number, or a BigInt when it does not fit in 49 bits. */
  private varint(): number | bigint {
    const start = this.pos;
    let result = 0;
    // 7 bytes = 49 bits: always exact as a double, and the common case (ids, times, enums).
    for (let i = 0; i < 7; i++) {
      const b = this.byte();
      result += (b & 0x7f) * 2 ** (7 * i);
      if (b < 0x80) return result;
    }
    this.pos = start;
    return this.varintBig();
  }

  /** uint32/uint64/enum/bool. Values beyond Number.MAX_SAFE_INTEGER are refused rather than rounded. */
  uint(): number {
    const v = this.varint();
    if (typeof v === "number") return v;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProtobufErrorAt("unsigned varint beyond 2^53", this.pos);
    return Number(v);
  }

  /** int32/int64: negative values come as ten-byte two's complement varints. */
  int(): number {
    const v = this.varint();
    if (typeof v === "number") return v;
    const signed = BigInt.asIntN(64, v);
    if (signed > BigInt(Number.MAX_SAFE_INTEGER) || signed < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new ProtobufErrorAt("signed varint beyond 2^53", this.pos);
    }
    return Number(signed);
  }

  bool(): boolean {
    return this.uint() !== 0;
  }

  /** The bounds of a length-delimited field (string, bytes or sub-message), skipping past it. */
  private span(): [number, number] {
    const length = this.uint();
    const start = this.pos;
    if (length > this.end - start) throw new ProtobufErrorAt(`length ${length} runs past the end of the message`, start);
    this.pos = start + length;
    return [start, start + length];
  }

  string(): string {
    const [start, end] = this.span();
    return utf8.decode(this.bytes.subarray(start, end));
  }

  /** A reader over an embedded message. */
  message(): ProtoReader {
    const [start, end] = this.span();
    return new ProtoReader(this.bytes, start, end);
  }

  /** Skips a field this decoder does not care about. */
  skip(wire: number): void {
    switch (wire) {
      case WIRE_VARINT:
        this.varint();
        return;
      case WIRE_FIXED64:
        this.advance(8);
        return;
      case WIRE_LENGTH_DELIMITED:
        this.span();
        return;
      case WIRE_FIXED32:
        this.advance(4);
        return;
      default:
        // 3/4 are the deprecated groups, which GTFS-Realtime does not use; 6/7 do not exist.
        throw new ProtobufErrorAt(`unsupported wire type ${wire}`, this.pos);
    }
  }

  private advance(n: number): void {
    if (n > this.end - this.pos) throw new ProtobufErrorAt(`truncated message (needs ${n} more bytes)`, this.pos);
    this.pos += n;
  }

  private byte(): number {
    if (this.pos >= this.end) throw new ProtobufErrorAt("truncated message (varint cut short)", this.pos);
    return this.bytes[this.pos++];
  }
}
