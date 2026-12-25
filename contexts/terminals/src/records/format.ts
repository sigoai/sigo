import type { ControlHolder } from "../control-holder.ts";
import type { TerminalImageType } from "../image-paste-contract.ts";
import type { TerminalReference } from "../reference.ts";

// Binary records for the terminal data channel (ADR-0028): desktop, web, relay, and mobile share this single wire format.
//
// A record = u32 LE length (byte count after it, including type) + u8 type + fields. Integers are always little-endian; string str16 = u16 LE byte count + UTF-8.
// Strict decoding: truncation, oversized records, unknown types, or out-of-range fields throw `TerminalRecordError`; callers close the whole channel instead of skipping ahead.
// Upstream (client -> Host daemon) and downstream (Host daemon -> client) type codes are separate; receiving a code from the opposite direction is treated as an unknown type.
//
// Upstream:
//   0x01 mount       mountId u32, clientInstance 16 bytes, flags u8 (bit0 visible, bit1 screen-only without history), environmentId str16, coreId str16,
//                    address str16, cols u16, rows u16 -- the grid the client measured (revision 10); a mount never resizes the PTY
//   0x02 unmount     mountId u32
//   0x03 visibility  mountId u32, visible u8 (0/1)
//   0x04 take        mountId u32, takeId u32 (>=1, client-assigned), cols u16, rows u16 -- combines take control and RESIZE into one record
//   0x05 resize      mountId u32, epoch u32, seq u32 (>=1, counts this mount's resizes since its last take), cols u16, rows u16 -- resize
//                    while already holding input control
//   0x06 input       mountId u32, epoch u32, seq u32 (>=1, client-incremented per mount), bytes (1..64 KiB) -- every record receives a receipt
//   0x07 image       mountId u32, pasteId u32, epoch u32, seq u32 (same sequence space as input), type u8,
//                    flags u8 (bit0 last chunk, bit1 bracketed paste), total u32, offset u32, bytes (1..32 KiB)
//   0x08 paste_cancel mountId u32, pasteId u32 -- cancel an uncommitted image paste (pane switch, blur, etc., ADR-0027)
//   0x09 budget      bytesPerSecond u32 (0 = unlimited) -- channel-level (no mountId): client declares the output rate cap for this channel,
//                    and Host daemon defers forwarding terminal output accordingly (2 MB/s for relayed computers, ADR-0028 "Mount policy")
//   0x0a cell        mountId u32, width u16, height u16 (1..65535 each) -- revision 2: this pane's cell size in device pixels; Host daemon
//                    reports it to core as FACTS on the mount's active stream (only while this mount holds a lease) so core can answer
//                    pixel-size queries (CSI 14/16 t) (SIGO-353)
//   0x0b reply       mountId u32, epoch u32, seq u32 (same sequence space as input), bytes (1..4 KiB) -- revision 2: the local VT's answer
//                    to a program query (kitty graphics `ESC _ G ... ESC \` only), written to core as automatic input; receipted like input,
//                    never replayed (SIGO-353)
//   0x0c traced input: same fields as 0x06, requests a timestamped receipt (revision 3, local Dev HUD).
//   0x0e resume mount: same mount fields as 0x01, then cursor-present u8 and (if present) stream ID str16 and byte offset f64.
//   0x10 retired in revision 10 (initial grid mount); do not assign it again.
//   0x0f resume take: same fields as 0x04, refuses to displace another holder or take a replacement terminal; cols x rows is this client's own grid.
//   0x0d file_upload mountId u32, pasteId u32, epoch u32, total u32, offset u32, name str16, bytes (0..32 KiB)
//   0x11 colors      mountId u32, fg u32, bg u32, cursor u32 (0xRRGGBB each, 0..0xFFFFFF) -- revision 7: this pane's default colors;
//                    Host daemon reports them to core as FACTS like `cell`, and core answers OSC 10/11/12 and CSI ? 996 n from them
// Downstream:
//   0x41 hello       version u16, maxRecordBytes u32 -- first record after the channel opens
//   0x42 mounted     mountId u32
//   0x43 unmounted   mountId u32, reason u8
//   0x44 output      mountId u32, raw core bytes (1..64 KiB)
//   0x45 size        mountId u32, cols u16, rows u16 -- PTY dimensions
//   0x46 control     mountId u32, epoch u32 (server-assigned monotonically per mount), takeId u32 (0 = not a take reply), take u8, stated u8, [cols u16, rows u16 when stated],
//                    owner u8, [sameDevice u8, holder when owner=other], viewers u8 + holder * n
//                    holder = kind u8 (1 computer, 2 device) [device: name u16 byte length, 0xffff for null, + UTF-8]
//   0x47 paste       mountId u32, pasteId u32, result u8 (1 written, 2 not written, 3 unsupported, 4 invalid format, 5 upload or disk write failed,
//                    6 path returned by target machine cannot be pasted)
//   0x48 end         reason u8 -- channel end reason, after which Host daemon closes the connection
//   0x49 input_receipt mountId u32, seq u32, result u8 (1 accepted, 2 rejected), reason u8 (0 when accepted; rejected: 1 stale epoch,
//                    2 input control not held by this client, 3 cannot write to terminal, 4 mount no longer exists, 5 write issued but outcome unknown) -- exactly one receipt
//                    per input and per image chunk (SIGO-300, SIGO-260)
//   0x4a timestamped receipt: same fields as accepted 0x49, followed by core socket write time in epoch ms (f64).

//   0x4c resume_started: mountId u32, stream ID str16, byte offset f64, snapshot u8. Subsequent output bytes advance the offset.
//   0x4d moved       mountId u32, seq u32, cols u16, rows u16 -- the holder's PTY has a size the holder did not ask for, or has its own size
//                    again; true after the holder's resize `seq` (0 = none since its take)
//   0x4b file_uploaded mountId u32, pasteId u32, result u8, [received u32 when progress or path str16 when done].

/**
 * Record-set revision Host daemon announces in `hello` (SIGO-353). Both peers must speak exactly this revision.
 * Changing it also raises the Environment protocol version, so a mismatched peer stops at the Environment hello with its
 * update action; a client that still meets another revision here reports the same (ADR-0095).
 * - 1: initial set (0x01-0x09 up, 0x41-0x49 down).
 * - 2: upstream `cell` (0x0a) and `reply` (0x0b).
 * - 3: opt-in local input timing (0x0c upstream, 0x4a downstream).
 * - 4: file landing without PTY input (0x0d upstream, 0x4b downstream).
 * - 5: opt-in resumable mounts and guarded takes.
 * - 6: initial grid on a fresh resumable mount.
 * - 7: upstream `colors` (0x11).
 * - 8: no new records; control survives a reconnect. The Host daemon keeps a holder's control through a Control grace
 *   and a guarded `take { resume: true }` reclaims it (ADR-0095).
 * - 9: `control` states the PTY's actual grid: always when it answers a granted take, and in an unsolicited record when the
 *   holder's PTY moved. A guarded take no longer resizes; the holder compares the stated grid with its own. Every mount
 *   names its running client, so a returning client is told apart from another client of the same device. `moved` tells a
 *   holder that something else resized its PTY; `size` alone cannot, because core merges and delays the sizes it reports.
 * - 10: every mount, standard and resume, states the grid that its client measured. The initial grid mount (0x10) is gone.
 */
export const TERMINAL_RECORDS_VERSION = 10;
/**
 * WebSocket subprotocol: names the framing (length-prefixed records), not the record set. The handshake fails (426) on a framing mismatch;
 * the record set has its own revision in `hello.version`, so this string stays `.v1`.
 */
export const TERMINAL_RECORDS_PROTOCOL = "sigo.terminal-records.v1";
/** Data channel on Host daemon's local listener (WebSocket upgrade). */
export const TERMINAL_RECORDS_PATH = "/api/terminal/records";
/** Content-Type header for terminal data-channel responses over the Relay streaming tunnel. */
export const TERMINAL_RECORDS_CONTENT_TYPE = "application/vnd.sigo.terminal-records";
/** Max size of a single terminal data-channel message (allows batching records while keeping messages bounded). */
export const MAX_TERMINAL_RECORDS_MESSAGE_BYTES: number = 1024 * 1024;

/**
 * History tiers for client-local terminal engines (ADR-0028): `recent` for visible and recently visited terminals, `background` for all other background mounts.
 * Host daemon asks core to replay the same tier of history lines based on mount visibility; `@sigo/terminal-vt` scrollback limits match this (verified by web tests).
 */
export const TERMINAL_HISTORY_LINES: Readonly<{ recent: number; background: number }> = {
  recent: 10_000,
  background: 2000,
};

/** Max byte size per terminal output or input record (ADR-0028: writes are chunked at <=64 KB). */
export const MAX_TERMINAL_OUTPUT_CHUNK_BYTES: number = 64 * 1024;
export const MAX_TERMINAL_INPUT_CHUNK_BYTES: number = 64 * 1024;
/** Max byte size of one `reply` record: kitty graphics answers are encoded into a 1 KiB buffer by the VT, with headroom. */
export const MAX_TERMINAL_REPLY_BYTES: number = 4 * 1024;
/** Max encoded record length (value of the length field): largest byte payload plus fixed-field headroom. */
export const MAX_TERMINAL_RECORD_BYTES: number = 64 * 1024 + 64;

export type TerminalRecordFailure = "truncated" | "too_large" | "unknown_type" | "out_of_range";

export class TerminalRecordError extends Error {
  readonly code: TerminalRecordFailure;
  constructor(code: TerminalRecordFailure, detail: string) {
    super(`Terminal record ${code}: ${detail}`);
    this.name = "TerminalRecordError";
    this.code = code;
  }
}

export const UNMOUNT_REASONS = [
  "unmounted",
  "terminal_unavailable",
  "terminal_ended",
  "core_unavailable",
  "denied",
  "limit",
] as const;
export type UnmountReason = (typeof UNMOUNT_REASONS)[number];

export const CHANNEL_END_REASONS = [
  "session_ended",
  "access_revoked",
  "core_changed",
  "shutdown",
  "protocol_error",
  "backlog",
] as const;
export type ChannelEndReason = (typeof CHANNEL_END_REASONS)[number];

export const TAKE_RESULTS = ["none", "taken", "conflict", "unavailable"] as const;
export type TakeResult = (typeof TAKE_RESULTS)[number];

/** A granted take always states the PTY's grid and a refused one never does; an unsolicited record may. */
export function statesControlGrid(take: TakeResult, stated: boolean): boolean {
  return take === "none" || (take === "taken") === stated;
}

export const CONTROL_OWNERS = ["none", "self", "other"] as const;
export type ControlOwner = (typeof CONTROL_OWNERS)[number];

/**
 * Image paste result (ADR-0027: upload failure and path write failure are reported separately). `rejected` means the path was not written:
 * cancelled, superseded by subsequent input, control epoch changed, or target instance changed. Append new results at the end only; keep existing wire codes unchanged.
 */
export const PASTE_RESULTS = [
  "done",
  "rejected",
  "unsupported",
  "invalid",
  "failed",
  "path_invalid",
] as const;
export type PasteResult = (typeof PASTE_RESULTS)[number];

/**
 * Input rejection reasons (SIGO-300): `stale_epoch` means the record's epoch is not the mount's current lease epoch (another client took control);
 * `not_held` means this client does not hold input control (not taken or lease suspended); `unavailable` means the terminal cannot be written to (core connection lost);
 * `unmounted` means the mount has ended; `outcome_unknown` means bytes were handed to core but the receipt was lost (SIGO-260) -- it may already be written, so the client reports an unknown outcome and must not replay.
 * For the first two reasons, the client can re-take control and resend. Append new reasons at the end only.
 */
export const INPUT_REJECTIONS = [
  "stale_epoch",
  "not_held",
  "unavailable",
  "unmounted",
  "outcome_unknown",
] as const;
export type InputRejection = (typeof INPUT_REJECTIONS)[number];

/** Receipt for a single input record. */
export type InputReceipt = { kind: "input_receipt"; mountId: number; seq: number } & (
  | { result: "accepted"; writtenAt?: number }
  | { result: "rejected"; reason: InputRejection }
);

/** Byte position in one daemon-owned terminal stream. */
export interface TerminalResumeCursor {
  id: string;
  offset: number;
}

/** 16 bytes as lowercase hex. */
export const clientInstancePattern: RegExp = /^[0-9a-f]{32}$/u;

/**
 * Names one running client of a device: a browser page, a Mobile app process or a CLI attach. Keep it in memory only and
 * send the same one on every mount, so a returning client can resume control. It proves no identity.
 */
export function createClientInstanceId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type UpstreamRecord =
  | {
      kind: "mount";
      mountId: number;
      /** See `createClientInstanceId`. */
      clientInstance: string;
      visible: boolean;
      reference: TerminalReference;
      /** What the client measured. It asks for no control: only a take or a resize changes the PTY's size (ADR-0095). */
      grid: { cols: number; rows: number };
      /** Initial screen only without core's recent history (native mobile terminal reuses the observe stream's first screen to save relay traffic). */
      screenOnly?: boolean;
      resume?: { cursor?: TerminalResumeCursor };
    }
  | { kind: "unmount"; mountId: number }
  | { kind: "visibility"; mountId: number; visible: boolean }
  | { kind: "take"; mountId: number; takeId: number; cols: number; rows: number; resume?: true }
  | { kind: "resize"; mountId: number; epoch: number; seq: number; cols: number; rows: number }
  | { kind: "input"; mountId: number; epoch: number; seq: number; data: Uint8Array; trace?: true }
  | {
      kind: "image";
      mountId: number;
      pasteId: number;
      epoch: number;
      /** Shares the same sequence space as input, receipted per chunk (`input_receipt`). */
      seq: number;
      imageType: TerminalImageType;
      total: number;
      offset: number;
      last: boolean;
      bracketed: boolean;
      data: Uint8Array;
    }
  | {
      kind: "file_upload";
      mountId: number;
      pasteId: number;
      epoch: number;
      name: string;
      total: number;
      offset: number;
      data: Uint8Array;
    }
  | { kind: "paste_cancel"; mountId: number; pasteId: number }
  | { kind: "budget"; bytesPerSecond: number }
  /** Revision 2: cell size in device pixels for core's pixel-size answers (FACTS). */
  | { kind: "cell"; mountId: number; width: number; height: number }
  /** Revision 7: default colors (0xRRGGBB) for core's color answers (FACTS). */
  | { kind: "colors"; mountId: number; fg: number; bg: number; cursor: number }
  /**
   * Revision 2: the local VT's answer to a program query (kitty graphics only), sent only while holding input control.
   * Shares the input sequence space and receives an `input_receipt`; a rejected reply is dropped, never replayed after a retake.
   */
  | { kind: "reply"; mountId: number; epoch: number; seq: number; data: Uint8Array };

export type ControlRecord = {
  kind: "control";
  mountId: number;
  epoch: number;
  takeId: number;
  take: TakeResult;
  /** The PTY's actual grid as core confirmed it: always present on `taken`, never on a refused take. */
  grid?: { cols: number; rows: number };
  viewers: ControlHolder[];
} & (
  | { owner: "none" | "self" }
  /** `sameDevice`: the holder is another running client of this device, such as a second tab of this browser. */
  | { owner: "other"; holder: ControlHolder; sameDevice: boolean }
);

export const FILE_UPLOAD_STATUSES = [
  "progress",
  "done",
  "rejected",
  "failed",
  "unsupported",
] as const;
export type FileUploadStatus =
  | { result: "progress"; received: number }
  | { result: "done"; path: string }
  | { result: "rejected" | "failed" | "unsupported" };

export type DownstreamRecord =
  | { kind: "hello"; version: number; maxRecordBytes: number }
  | { kind: "mounted"; mountId: number }
  | ({ kind: "resume_started"; mountId: number; snapshot: boolean } & TerminalResumeCursor)
  | { kind: "unmounted"; mountId: number; reason: UnmountReason }
  | { kind: "output"; mountId: number; data: Uint8Array }
  | { kind: "size"; mountId: number; cols: number; rows: number }
  | { kind: "moved"; mountId: number; seq: number; cols: number; rows: number }
  | ControlRecord
  | { kind: "paste"; mountId: number; pasteId: number; result: PasteResult }
  | ({ kind: "file_uploaded"; mountId: number; pasteId: number } & FileUploadStatus)
  | { kind: "end"; reason: ChannelEndReason }
  | InputReceipt;

export type TerminalRecord = UpstreamRecord | DownstreamRecord;
export type RecordDirection = "up" | "down";
