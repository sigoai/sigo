import { fileTypeFromBuffer } from "file-type";
import { isBinaryFile } from "isbinaryfile";

import { FILES_IMAGE_MAX_BYTES, isPreviewableImageMime, type FilesFileKind } from "../contract.ts";

// Magic-byte (`file-type`), NUL-byte (`isbinaryfile`), and SVG classification (ADR-0038, SIGO-421).

const utf8Lenient = new TextDecoder("utf-8", { fatal: false });

export interface FileClassification {
  readonly kind: FilesFileKind;
  readonly mime: string;
}

function looksLikeSvg(sample: Uint8Array): boolean {
  let text = utf8Lenient.decode(sample);
  if (text.startsWith("\ufeff")) text = text.slice(1);
  let cursor = text.trimStart();
  // Strip leading XML declarations, DOCTYPEs, and XML comments cleanly.
  let advanced = true;
  while (advanced) {
    advanced = false;
    if (cursor.startsWith("<?")) {
      const end = cursor.indexOf("?>");
      if (end >= 0) {
        cursor = cursor.slice(end + 2).trimStart();
        advanced = true;
      }
    } else if (cursor.startsWith("<!--")) {
      const end = cursor.indexOf("-->");
      if (end >= 0) {
        cursor = cursor.slice(end + 3).trimStart();
        advanced = true;
      }
    } else if (/^<!doctype\b/i.test(cursor)) {
      const end = cursor.indexOf(">");
      if (end >= 0) {
        cursor = cursor.slice(end + 1).trimStart();
        advanced = true;
      }
    }
  }
  if (!/^<svg(?=[\s>/])/i.test(cursor)) return false;
  const lower = cursor.toLowerCase();
  return (
    lower.includes("http://www.w3.org/2000/svg") ||
    lower.includes("viewbox=") ||
    lower.includes("</svg>") ||
    lower.includes("/>")
  );
}

/**
 * Classify a file from its leading bytes and total byte size using magic bytes (`file-type`),
 * NUL/control-byte analysis (`isbinaryfile`), and SVG root-element sniffing — never file extensions alone.
 */
export async function classifyFileBytes(
  sample: Uint8Array,
  totalSize: number,
): Promise<FileClassification> {
  if (totalSize === 0 || sample.byteLength === 0) {
    return { kind: "text", mime: "text/plain" };
  }

  const detected = await fileTypeFromBuffer(sample);
  if (detected) {
    if (isPreviewableImageMime(detected.mime)) {
      return {
        kind: totalSize <= FILES_IMAGE_MAX_BYTES ? "image" : "binary",
        mime: detected.mime,
      };
    }
    if (detected.mime !== "application/xml") {
      return { kind: "binary", mime: detected.mime };
    }
  }

  const sampleBuffer = Buffer.from(sample.buffer, sample.byteOffset, sample.byteLength);
  const binary = await isBinaryFile(sampleBuffer, { size: sample.byteLength });
  if (binary) {
    return { kind: "binary", mime: detected?.mime ?? "application/octet-stream" };
  }

  if (looksLikeSvg(sample)) {
    return {
      kind: totalSize <= FILES_IMAGE_MAX_BYTES ? "image" : "binary",
      mime: "image/svg+xml",
    };
  }

  return {
    kind: "text",
    mime: detected?.mime === "application/xml" ? "application/xml" : "text/plain",
  };
}

/** Count lines in a UTF-8 byte buffer using POSIX line semantics (trailing LF does not add an extra line). */
export function countTextLines(bytes: Uint8Array): number {
  if (bytes.byteLength === 0) return 0;
  let newlines = 0;
  for (let i = 0; i < bytes.byteLength; i += 1) {
    if (bytes[i] === 0x0a) newlines += 1;
  }
  return bytes[bytes.byteLength - 1] === 0x0a ? newlines : newlines + 1;
}
