import { z } from "zod";

import {
  type DecodedFilesFrame,
  FilesFrameError,
  MAX_FILES_FRAME_BYTES,
  MAX_FILES_HEADER_BYTES,
} from "./protocol-frame.ts";
import { filesRequestHeaderSchema, type FilesRequestHeader } from "./protocol-requests.ts";
import { filesResponseHeaderSchema, type FilesResponseHeader } from "./protocol-responses.ts";

export {
  FILES_CHANNEL_CONTENT_TYPE,
  FILES_CHANNEL_PATH,
  FILES_CHANNEL_PROTOCOL,
  FILES_CHANNEL_VERSION,
  FILES_CHUNK_BYTES,
  FILES_DIFF_DEADLINE_MS,
  FILES_DIR_LIST_DEADLINE_MS,
  FILES_DIR_LIST_MAX_CHAIN_DEPTH,
  FILES_DIR_LIST_MAX_ENTRIES,
  FILES_FILE_READ_DEADLINE_MS,
  FILES_MAX_CONCURRENT_OPS,
  FILES_ROOT_OPEN_DEADLINE_MS,
  FilesFrameError,
  MAX_FILES_FRAME_BYTES,
  MAX_FILES_HEADER_BYTES,
  filesChannelEndReasonSchema,
  filesErrorCodeSchema,
  relativePathSchema,
  type DecodedFilesFrame,
  type FilesChannelEndReason,
  type FilesErrorCode,
  type FilesOperationPriority,
} from "./protocol-frame.ts";
export {
  filesRequestHeaderSchema,
  type FilesCancelRequest,
  type FilesDirListRequest,
  type FilesRequestHeader,
  type FilesRootOpenFileRequest,
  type FilesRootOpenRequest,
  type FilesRootOpenSpaceRequest,
} from "./protocol-requests.ts";
export {
  filesDirEntrySchema,
  filesResponseHeaderSchema,
  filesRootInfoSchema,
  type FilesDirEntry,
  type FilesDirListResponse,
  type FilesEndResponse,
  type FilesEntryKind,
  type FilesErrorResponse,
  type FilesHelloResponse,
  type FilesResponseHeader,
  type FilesRootInfo,
  type FilesRootOpenResponse,
} from "./protocol-responses.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const EMPTY_PAYLOAD: Uint8Array = new Uint8Array(0);

/** Encode a validated Files channel header plus an optional raw binary payload into one binary frame. */
export function encodeFilesFrame(
  header: FilesRequestHeader | FilesResponseHeader,
  payload?: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const headerBytes = textEncoder.encode(JSON.stringify(header));
  if (headerBytes.byteLength > MAX_FILES_HEADER_BYTES) {
    throw new FilesFrameError("Files frame header exceeds maximum length.");
  }
  const payloadLength = payload?.byteLength ?? 0;
  const totalLength = 4 + headerBytes.byteLength + payloadLength;
  if (totalLength > MAX_FILES_FRAME_BYTES) {
    throw new FilesFrameError("Files frame exceeds maximum frame size.");
  }
  const buffer = new ArrayBuffer(totalLength);
  const out = new Uint8Array(buffer);
  new DataView(buffer).setUint32(0, headerBytes.byteLength, false);
  out.set(headerBytes, 4);
  if (payload && payloadLength > 0) {
    out.set(payload, 4 + headerBytes.byteLength);
  }
  return out;
}

function decodeFrameHeader<THeader>(
  bytes: Uint8Array,
  schema: z.ZodType<THeader>,
): DecodedFilesFrame<THeader> {
  if (bytes.byteLength < 6 || bytes.byteLength > MAX_FILES_FRAME_BYTES) {
    throw new FilesFrameError("Files frame size is out of bounds.");
  }
  const headerLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(
    0,
    false,
  );
  if (
    headerLength < 2 ||
    headerLength > MAX_FILES_HEADER_BYTES ||
    4 + headerLength > bytes.byteLength
  ) {
    throw new FilesFrameError("Files frame header length is invalid.");
  }
  let rawJson: string;
  try {
    rawJson = textDecoder.decode(bytes.subarray(4, 4 + headerLength));
  } catch {
    throw new FilesFrameError("Files frame header is not valid UTF-8.");
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawJson);
  } catch {
    throw new FilesFrameError("Files frame header is not valid JSON.");
  }
  const parsed = schema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new FilesFrameError("Files frame header failed schema validation.");
  }
  const payload =
    4 + headerLength < bytes.byteLength ? bytes.subarray(4 + headerLength) : EMPTY_PAYLOAD;
  return { header: parsed.data, payload };
}

export function decodeFilesFrame(
  bytes: Uint8Array,
  direction: "up",
): DecodedFilesFrame<FilesRequestHeader>;
export function decodeFilesFrame(
  bytes: Uint8Array,
  direction: "down",
): DecodedFilesFrame<FilesResponseHeader>;
export function decodeFilesFrame(
  bytes: Uint8Array,
  direction: "up" | "down",
): DecodedFilesFrame<FilesRequestHeader | FilesResponseHeader> {
  return direction === "up"
    ? decodeFrameHeader(bytes, filesRequestHeaderSchema)
    : decodeFrameHeader(bytes, filesResponseHeaderSchema);
}
