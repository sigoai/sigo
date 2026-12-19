import { create, fromBinary, toBinary, type MessageInitShape } from "@bufbuild/protobuf";

import {
  NativeToWebSchema,
  WebToNativeSchema,
  type NativeToWeb,
  type WebToNative,
} from "./gen/sigo/desktop_bridge/v1/desktop_bridge_pb.ts";

export type WebToNativeInit = MessageInitShape<typeof WebToNativeSchema>;
export type NativeToWebInit = MessageInitShape<typeof NativeToWebSchema>;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP: Uint8Array = (() => {
  const table = new Uint8Array(128).fill(255);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

/** Pure standard base64 encoder (RFC 4648) with zero Node/DOM global dependencies. */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const hasB = i + 1 < bytes.length;
    const hasC = i + 2 < bytes.length;
    const b = hasB ? (bytes[i + 1] ?? 0) : 0;
    const c = hasC ? (bytes[i + 2] ?? 0) : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_ALPHABET.charAt((triple >>> 18) & 0x3f);
    out += BASE64_ALPHABET.charAt((triple >>> 12) & 0x3f);
    out += hasB ? BASE64_ALPHABET.charAt((triple >>> 6) & 0x3f) : "=";
    out += hasC ? BASE64_ALPHABET.charAt(triple & 0x3f) : "=";
  }
  return out;
}

/** Pure standard base64 decoder (RFC 4648) that rejects malformed characters or padding. */
export function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const clean = encoded.trim();
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new Error("Invalid base64 payload length.");
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outputLength = (clean.length / 4) * 3 - padding;
  const out = new Uint8Array(outputLength);
  let outIndex = 0;

  for (let i = 0; i < clean.length; i += 4) {
    const isLast = i + 4 === clean.length;
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (BASE64_LOOKUP[c0] ?? 255) : 255;
    const v1 = c1 < 128 ? (BASE64_LOOKUP[c1] ?? 255) : 255;
    const pad2 = isLast && padding === 2 && c2 === 61;
    const pad3 = isLast && padding >= 1 && c3 === 61;
    const v2 = pad2 ? 0 : c2 < 128 ? (BASE64_LOOKUP[c2] ?? 255) : 255;
    const v3 = pad3 ? 0 : c3 < 128 ? (BASE64_LOOKUP[c3] ?? 255) : 255;
    if (v0 === 255 || v1 === 255 || v2 === 255 || v3 === 255) {
      throw new Error("Invalid base64 payload character.");
    }
    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIndex] = (triple >>> 16) & 0xff;
    outIndex += 1;
    if (outIndex < outputLength) {
      out[outIndex] = (triple >>> 8) & 0xff;
      outIndex += 1;
    }
    if (outIndex < outputLength) {
      out[outIndex] = triple & 0xff;
      outIndex += 1;
    }
  }
  return out;
}

export function encodeWebToNative(message: WebToNativeInit): Uint8Array<ArrayBuffer> {
  const bytes = toBinary(WebToNativeSchema, create(WebToNativeSchema, message));
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function decodeWebToNative(bytes: Uint8Array): WebToNative {
  return fromBinary(WebToNativeSchema, bytes);
}

export function encodeNativeToWeb(message: NativeToWebInit): Uint8Array<ArrayBuffer> {
  const bytes = toBinary(NativeToWebSchema, create(NativeToWebSchema, message));
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

export function decodeNativeToWeb(bytes: Uint8Array): NativeToWeb {
  return fromBinary(NativeToWebSchema, bytes);
}

export function encodeWebToNativeBase64(message: WebToNativeInit): string {
  return bytesToBase64(encodeWebToNative(message));
}

export function decodeWebToNativeBase64(encoded: string): WebToNative {
  return decodeWebToNative(base64ToBytes(encoded));
}

export function encodeNativeToWebBase64(message: NativeToWebInit): string {
  return bytesToBase64(encodeNativeToWeb(message));
}

export function decodeNativeToWebBase64(encoded: string): NativeToWeb {
  return decodeNativeToWeb(base64ToBytes(encoded));
}
