import {
  create,
  fromBinary,
  ScalarType,
  toBinary,
  type DescField,
  type DescMessage,
  type Message,
} from "@bufbuild/protobuf";
import { BinaryReader, BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { FeatureSet_FieldPresence } from "@bufbuild/protobuf/wkt";

import {
  isJsNumberField,
  isZeroScalar,
  readJsNumberScalar,
  readStandardScalar,
  scalarDefault,
  scalarWireType,
  writeJsNumberScalar,
  writeStandardScalar,
} from "./codec-scalars.ts";
import type { MessageInit, ProtoMessageSchema } from "./schema-types.ts";

const needsCustomCache = new WeakMap<DescMessage, boolean>();

function usesJsNumberCodec(desc: DescMessage, visiting = new Set<DescMessage>()): boolean {
  const cached = needsCustomCache.get(desc);
  if (cached !== undefined) return cached;
  if (visiting.has(desc)) return false;
  visiting.add(desc);
  let hit = false;
  for (const field of desc.fields) {
    if (isJsNumberField(field)) {
      hit = true;
      break;
    }
    if (
      (field.fieldKind === "message" ||
        (field.fieldKind === "list" && field.listKind === "message") ||
        (field.fieldKind === "map" && field.mapKind === "message")) &&
      usesJsNumberCodec(field.message, visiting)
    ) {
      hit = true;
      break;
    }
  }
  needsCustomCache.set(desc, hit);
  return hit;
}

function createEmptyRecord(desc: DescMessage): Record<string, unknown> {
  const target: Record<string, unknown> = { $typeName: desc.typeName };
  for (const field of desc.fields) {
    if (field.oneof) {
      if (!(field.oneof.localName in target)) {
        target[field.oneof.localName] = { case: undefined };
      }
      continue;
    }
    switch (field.fieldKind) {
      case "list":
        target[field.localName] = [];
        break;
      case "map":
        target[field.localName] = {};
        break;
      case "message":
        target[field.localName] = undefined;
        break;
      case "enum":
        target[field.localName] =
          field.presence === FeatureSet_FieldPresence.EXPLICIT ? undefined : 0;
        break;
      case "scalar":
        target[field.localName] =
          field.presence === FeatureSet_FieldPresence.EXPLICIT ? undefined : scalarDefault(field);
        break;
    }
  }
  return target;
}

function hydrateRecord(
  desc: DescMessage,
  init: Record<string, unknown> | undefined,
): Record<string, unknown> {
  const target = createEmptyRecord(desc);
  if (!init) return target;
  for (const field of desc.fields) {
    if (field.oneof) {
      const group = init[field.oneof.localName] as
        | { readonly case?: string; readonly value?: unknown }
        | undefined;
      if (group?.case === field.localName && group.value !== undefined) {
        const hydrated =
          field.fieldKind === "message"
            ? hydrateRecord(field.message, group.value as Record<string, unknown>)
            : group.value;
        target[field.oneof.localName] = { case: field.localName, value: hydrated };
      }
      continue;
    }
    const raw = init[field.localName];
    if (raw === undefined) continue;
    if (field.fieldKind === "message") {
      target[field.localName] = hydrateRecord(field.message, raw as Record<string, unknown>);
    } else if (field.fieldKind === "list") {
      const items = raw as readonly unknown[];
      target[field.localName] =
        field.listKind === "message"
          ? items.map((item) => hydrateRecord(field.message, item as Record<string, unknown>))
          : [...items];
    } else if (field.fieldKind === "map") {
      const source = raw as Record<string, unknown>;
      const next: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(source)) {
        next[key] =
          field.mapKind === "message"
            ? hydrateRecord(field.message, value as Record<string, unknown>)
            : value;
      }
      target[field.localName] = next;
    } else {
      target[field.localName] = raw;
    }
  }
  return target;
}

function writeMessage(
  desc: DescMessage,
  record: Record<string, unknown>,
  writer: BinaryWriter,
): void {
  for (const field of desc.fields) {
    let value: unknown;
    const isOneof = field.oneof !== undefined;
    if (field.oneof) {
      const group = record[field.oneof.localName] as
        | { readonly case?: string; readonly value?: unknown }
        | undefined;
      if (group?.case !== field.localName) continue;
      value = group.value;
    } else {
      value = record[field.localName];
    }
    if (value === undefined) continue;
    const explicit = isOneof || field.presence === FeatureSet_FieldPresence.EXPLICIT;
    switch (field.fieldKind) {
      case "scalar": {
        if (!explicit && isZeroScalar(value)) continue;
        writer.tag(field.number, scalarWireType(field.scalar));
        if (isJsNumberField(field)) writeJsNumberScalar(writer, field.scalar, value as number);
        else writeStandardScalar(writer, field.scalar, value);
        break;
      }
      case "enum": {
        if (!explicit && value === 0) continue;
        writer.tag(field.number, WireType.Varint).int32(value as number);
        break;
      }
      case "message": {
        writer.tag(field.number, WireType.LengthDelimited).fork();
        writeMessage(field.message, value as Record<string, unknown>, writer);
        writer.join();
        break;
      }
      case "list": {
        const items = value as readonly unknown[];
        if (items.length === 0) continue;
        if (field.listKind === "message") {
          for (const item of items) {
            writer.tag(field.number, WireType.LengthDelimited).fork();
            writeMessage(field.message, item as Record<string, unknown>, writer);
            writer.join();
          }
        } else if (field.listKind === "enum") {
          if (field.packed) {
            writer.tag(field.number, WireType.LengthDelimited).fork();
            for (const item of items) writer.int32(item as number);
            writer.join();
          } else {
            for (const item of items)
              writer.tag(field.number, WireType.Varint).int32(item as number);
          }
        } else {
          const wt = scalarWireType(field.scalar);
          const jsNum = isJsNumberField(field);
          if (field.packed && wt !== WireType.LengthDelimited) {
            writer.tag(field.number, WireType.LengthDelimited).fork();
            for (const item of items) {
              if (jsNum) writeJsNumberScalar(writer, field.scalar, item as number);
              else writeStandardScalar(writer, field.scalar, item);
            }
            writer.join();
          } else {
            for (const item of items) {
              writer.tag(field.number, wt);
              if (jsNum) writeJsNumberScalar(writer, field.scalar, item as number);
              else writeStandardScalar(writer, field.scalar, item);
            }
          }
        }
        break;
      }
      case "map": {
        const entries = Object.entries(value as Record<string, unknown>);
        for (const [k, v] of entries) {
          writer.tag(field.number, WireType.LengthDelimited).fork();
          writer.tag(1, scalarWireType(field.mapKey));
          writeStandardScalar(
            writer,
            field.mapKey,
            field.mapKey === ScalarType.STRING ? k : Number(k),
          );
          if (field.mapKind === "message") {
            writer.tag(2, WireType.LengthDelimited).fork();
            writeMessage(field.message, v as Record<string, unknown>, writer);
            writer.join();
          } else if (field.mapKind === "enum") {
            writer.tag(2, WireType.Varint).int32(v as number);
          } else {
            writer.tag(2, scalarWireType(field.scalar));
            writeStandardScalar(writer, field.scalar, v);
          }
          writer.join();
        }
        break;
      }
    }
  }
}

function readMessage(
  desc: DescMessage,
  reader: BinaryReader,
  buf: Uint8Array,
  end: number,
): Record<string, unknown> {
  const target = createEmptyRecord(desc);
  const byNumber = new Map<number, DescField>(desc.fields.map((f) => [f.number, f]));
  while (reader.pos < end) {
    const [fieldNo, wireType] = reader.tag();
    const field = byNumber.get(fieldNo);
    if (!field) {
      reader.skip(wireType);
      continue;
    }
    const assignField = (val: unknown) => {
      if (field.oneof) {
        target[field.oneof.localName] = { case: field.localName, value: val };
      } else {
        target[field.localName] = val;
      }
    };
    switch (field.fieldKind) {
      case "scalar":
        assignField(
          isJsNumberField(field)
            ? readJsNumberScalar(reader, buf, field.scalar)
            : readStandardScalar(reader, field.scalar, field.longAsString),
        );
        break;
      case "enum":
        assignField(reader.int32());
        break;
      case "message": {
        const length = reader.uint32();
        assignField(readMessage(field.message, reader, buf, reader.pos + length));
        break;
      }
      case "list": {
        const list = target[field.localName] as unknown[];
        if (field.listKind === "message") {
          const length = reader.uint32();
          list.push(readMessage(field.message, reader, buf, reader.pos + length));
        } else if (field.listKind === "enum") {
          if (wireType === WireType.LengthDelimited) {
            const len = reader.uint32();
            const packedEnd = reader.pos + len;
            while (reader.pos < packedEnd) list.push(reader.int32());
          } else {
            list.push(reader.int32());
          }
        } else {
          const jsNum = isJsNumberField(field);
          if (
            wireType === WireType.LengthDelimited &&
            scalarWireType(field.scalar) !== WireType.LengthDelimited
          ) {
            const len = reader.uint32();
            const packedEnd = reader.pos + len;
            while (reader.pos < packedEnd) {
              list.push(
                jsNum
                  ? readJsNumberScalar(reader, buf, field.scalar)
                  : readStandardScalar(reader, field.scalar, field.longAsString),
              );
            }
          } else {
            list.push(
              jsNum
                ? readJsNumberScalar(reader, buf, field.scalar)
                : readStandardScalar(reader, field.scalar, field.longAsString),
            );
          }
        }
        break;
      }
      case "map": {
        const map = target[field.localName] as Record<string, unknown>;
        const entryLen = reader.uint32();
        const entryEnd = reader.pos + entryLen;
        let key: unknown = field.mapKey === ScalarType.STRING ? "" : 0;
        let val: unknown =
          field.mapKind === "message"
            ? createEmptyRecord(field.message)
            : field.mapKind === "enum"
              ? 0
              : "";
        while (reader.pos < entryEnd) {
          const [entryFieldNo, entryWireType] = reader.tag();
          if (entryFieldNo === 1) {
            key = readStandardScalar(reader, field.mapKey, false);
          } else if (entryFieldNo === 2) {
            if (field.mapKind === "message") {
              const len = reader.uint32();
              val = readMessage(field.message, reader, buf, reader.pos + len);
            } else if (field.mapKind === "enum") {
              val = reader.int32();
            } else {
              val = readStandardScalar(reader, field.scalar, false);
            }
          } else {
            reader.skip(entryWireType);
          }
        }
        map[String(key)] = val;
        break;
      }
    }
  }
  return target;
}

export function createProto<T extends Message>(
  schema: ProtoMessageSchema<T>,
  init?: MessageInit<T>,
): T {
  if (!usesJsNumberCodec(schema.desc)) {
    return create(schema.desc, init as Record<string, unknown>) as T;
  }
  return hydrateRecord(schema.desc, init) as T;
}

export function encodeProto<T extends Message>(
  schema: ProtoMessageSchema<T>,
  init: MessageInit<T> | T,
): Uint8Array<ArrayBuffer> {
  if (!usesJsNumberCodec(schema.desc)) {
    const message = create(schema.desc, init as Record<string, unknown>);
    return Uint8Array.from(toBinary(schema.desc, message));
  }
  const writer = new BinaryWriter();
  writeMessage(schema.desc, hydrateRecord(schema.desc, init), writer);
  return writer.finish();
}

export function decodeProto<T extends Message>(
  schema: ProtoMessageSchema<T>,
  bytes: Uint8Array,
): T {
  if (!usesJsNumberCodec(schema.desc)) {
    return fromBinary(schema.desc, bytes) as T;
  }
  const reader = new BinaryReader(bytes);
  return readMessage(schema.desc, reader, bytes, reader.len) as T;
}
