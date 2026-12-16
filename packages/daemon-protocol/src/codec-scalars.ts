import { ScalarType, type DescField } from "@bufbuild/protobuf";
import { type BinaryReader, type BinaryWriter, WireType } from "@bufbuild/protobuf/wire";

import {
  decodeFixed64,
  decodeZigZag64,
  encodeFixed64,
  encodeVarint64,
  encodeZigZag64,
  joinSignedInt64,
  joinUnsignedInt64,
  readVarint64,
  splitSafeInt64,
} from "./codec-int64.ts";

const JS_NUMBER = 2;

const INT64_SCALARS: ReadonlySet<ScalarType> = new Set([
  ScalarType.INT64,
  ScalarType.UINT64,
  ScalarType.SINT64,
  ScalarType.FIXED64,
  ScalarType.SFIXED64,
]);

export function isJsNumberField(field: DescField): boolean {
  return (
    (field.fieldKind === "scalar" || (field.fieldKind === "list" && field.listKind === "scalar")) &&
    INT64_SCALARS.has(field.scalar) &&
    Number(field.proto.options?.jstype) === JS_NUMBER
  );
}

export function scalarDefault(field: Extract<DescField, { fieldKind: "scalar" }>): unknown {
  if (isJsNumberField(field)) return 0;
  switch (field.scalar) {
    case ScalarType.STRING:
      return "";
    case ScalarType.BOOL:
      return false;
    case ScalarType.BYTES:
      return new Uint8Array(0);
    case ScalarType.INT64:
    case ScalarType.UINT64:
    case ScalarType.SINT64:
    case ScalarType.FIXED64:
    case ScalarType.SFIXED64:
      return field.longAsString ? "0" : 0n;
    default:
      return 0;
  }
}

export function scalarWireType(scalar: ScalarType): WireType {
  switch (scalar) {
    case ScalarType.DOUBLE:
    case ScalarType.FIXED64:
    case ScalarType.SFIXED64:
      return WireType.Bit64;
    case ScalarType.FLOAT:
    case ScalarType.FIXED32:
    case ScalarType.SFIXED32:
      return WireType.Bit32;
    case ScalarType.STRING:
    case ScalarType.BYTES:
      return WireType.LengthDelimited;
    default:
      return WireType.Varint;
  }
}

export function isZeroScalar(value: unknown): boolean {
  if (value === 0 || value === 0n || value === "" || value === false || value === undefined)
    return true;
  if (value instanceof Uint8Array) return value.byteLength === 0;
  return false;
}

export function writeJsNumberScalar(writer: BinaryWriter, scalar: ScalarType, value: number): void {
  switch (scalar) {
    case ScalarType.INT64: {
      const { lo, hi } = splitSafeInt64(value, false);
      writer.raw(encodeVarint64(lo, hi));
      return;
    }
    case ScalarType.UINT64: {
      const { lo, hi } = splitSafeInt64(value, true);
      writer.raw(encodeVarint64(lo, hi));
      return;
    }
    case ScalarType.SINT64: {
      const { lo, hi } = encodeZigZag64(value);
      writer.raw(encodeVarint64(lo, hi));
      return;
    }
    case ScalarType.FIXED64:
      writer.raw(encodeFixed64(value, true));
      return;
    case ScalarType.SFIXED64:
      writer.raw(encodeFixed64(value, false));
      return;
    default:
      throw new Error(`Unexpected JS_NUMBER scalar type ${String(scalar)}.`);
  }
}

export function readJsNumberScalar(
  reader: BinaryReader,
  buf: Uint8Array,
  scalar: ScalarType,
): number {
  switch (scalar) {
    case ScalarType.INT64: {
      const { lo, hi, next } = readVarint64(buf, reader.pos, reader.len);
      reader.pos = next;
      return joinSignedInt64(lo, hi);
    }
    case ScalarType.UINT64: {
      const { lo, hi, next } = readVarint64(buf, reader.pos, reader.len);
      reader.pos = next;
      return joinUnsignedInt64(lo, hi);
    }
    case ScalarType.SINT64: {
      const { lo, hi, next } = readVarint64(buf, reader.pos, reader.len);
      reader.pos = next;
      return decodeZigZag64(lo, hi);
    }
    case ScalarType.FIXED64: {
      const value = decodeFixed64(buf, reader.pos, true);
      reader.pos += 8;
      return value;
    }
    case ScalarType.SFIXED64: {
      const value = decodeFixed64(buf, reader.pos, false);
      reader.pos += 8;
      return value;
    }
    default:
      throw new Error(`Unexpected JS_NUMBER scalar type ${String(scalar)}.`);
  }
}

export function writeStandardScalar(
  writer: BinaryWriter,
  scalar: ScalarType,
  value: unknown,
): void {
  switch (scalar) {
    case ScalarType.DOUBLE:
      writer.double(value as number);
      return;
    case ScalarType.FLOAT:
      writer.float(value as number);
      return;
    case ScalarType.INT64:
      writer.int64(value as bigint | string);
      return;
    case ScalarType.UINT64:
      writer.uint64(value as bigint | string);
      return;
    case ScalarType.INT32:
      writer.int32(value as number);
      return;
    case ScalarType.FIXED64:
      writer.fixed64(value as bigint | string);
      return;
    case ScalarType.FIXED32:
      writer.fixed32(value as number);
      return;
    case ScalarType.BOOL:
      writer.bool(value as boolean);
      return;
    case ScalarType.STRING:
      writer.string(value as string);
      return;
    case ScalarType.BYTES:
      writer.bytes(value as Uint8Array);
      return;
    case ScalarType.UINT32:
      writer.uint32(value as number);
      return;
    case ScalarType.SFIXED32:
      writer.sfixed32(value as number);
      return;
    case ScalarType.SFIXED64:
      writer.sfixed64(value as bigint | string);
      return;
    case ScalarType.SINT32:
      writer.sint32(value as number);
      return;
    case ScalarType.SINT64:
      writer.sint64(value as bigint | string);
      return;
  }
}

export function readStandardScalar(
  reader: BinaryReader,
  scalar: ScalarType,
  longAsString: boolean,
): unknown {
  switch (scalar) {
    case ScalarType.DOUBLE:
      return reader.double();
    case ScalarType.FLOAT:
      return reader.float();
    case ScalarType.INT64:
      return longAsString ? String(reader.int64()) : reader.int64();
    case ScalarType.UINT64:
      return longAsString ? String(reader.uint64()) : reader.uint64();
    case ScalarType.INT32:
      return reader.int32();
    case ScalarType.FIXED64:
      return longAsString ? String(reader.fixed64()) : reader.fixed64();
    case ScalarType.FIXED32:
      return reader.fixed32();
    case ScalarType.BOOL:
      return reader.bool();
    case ScalarType.STRING:
      return reader.string();
    case ScalarType.BYTES:
      return reader.bytes();
    case ScalarType.UINT32:
      return reader.uint32();
    case ScalarType.SFIXED32:
      return reader.sfixed32();
    case ScalarType.SFIXED64:
      return longAsString ? String(reader.sfixed64()) : reader.sfixed64();
    case ScalarType.SINT32:
      return reader.sint32();
    case ScalarType.SINT64:
      return longAsString ? String(reader.sint64()) : reader.sint64();
  }
}
