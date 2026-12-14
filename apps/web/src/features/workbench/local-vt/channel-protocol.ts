// Main thread <-> data-channel worker messages (ADR-0028, SIGO-285). Structured-cloned and validated as external input on both sides.
// Terminal bytes flow only inside workers (WebSocket -> parse worker); main thread only sends control and encoded input, and receives screen SAB and control state.
import {
  CHANNEL_END_REASONS,
  CONTROL_OWNERS,
  controlHolderSchema,
  MAX_TERMINAL_IMAGE_BYTES,
  MAX_TERMINAL_UPLOAD_PATH_BYTES,
  PASTE_RESULTS,
  TAKE_RESULTS,
  terminalImageTypeSchema,
  terminalUploadNameSchema,
  UNMOUNT_REASONS,
} from "@sigo/terminals/contract";
import { z } from "zod";

const mountId = z.number().int().min(1).max(0xffff_ffff);
const size = z.number().int().min(1).max(0xffff);
const bytes = z.instanceof(Uint8Array);
const request = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const count = z.number().int().min(0).max(0xffff_ffff);
const pixels = z.number().int().min(0).max(0xffff);
/** Screen SAB frame corresponding to the result (SIGO-287): frame counter, history line count of that frame, and whether sync-output holds publishing. */
const stamp = { frame: count, scrollback: count, held: z.boolean() };
const point = z.strictObject({ x: count, y: count });
const words = z.custom<Uint32Array>((value) => value instanceof Uint32Array);
/**
 * Which computer a transport serves (SIGO-293): mounts are routed by `environmentId` -- loopback WebSocket or port for local computer,
 * one tunnel per computer via Relay.
 */
const route = z.string().min(1).max(1024);

/** Search returns at most this many matches (newest to oldest). */
export const LOCAL_SEARCH_LIMIT = 10_000;

/**
 * Transport for a data channel (SIGO-289): loopback WebSocket URL in browser or unmanaged-Host daemon desktop,
 * MessagePort from main process in managed-Host daemon desktop; `unavailable` when Host daemon cannot be reached.
 */
export const recordLinkOfferSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("port"), port: z.instanceof(MessagePort) }),
  z.strictObject({ kind: z.literal("websocket"), url: z.url({ protocol: /^wss?$/ }) }),
  /**
   * Remote computer via Relay (SIGO-293): worker opens its own E2E encrypted tunnel. `proof` is an observe key-possession proof
   * signed by the main thread with the device key (JSON, one-time, requested fresh each time a channel opens); `session` is this computer's AccessSession.
   */
  z.strictObject({
    kind: z.literal("relay"),
    /** Relay origin from Service discovery (ADR-0040), never the Service origin. */
    relay: z.url({ protocol: /^https?$/ }),
    environmentId: z.string().min(1).max(1024),
    pin: z.string().min(1).max(1024),
    credential: z.string().min(1).max(8192),
    session: z.string().max(8192).nullable(),
    proof: z.string().min(1).max(4096),
  }),
  z.strictObject({ kind: z.literal("unavailable") }),
]);
export type RecordLinkOffer = z.infer<typeof recordLinkOfferSchema>;

export const toChannelSchema = z.discriminatedUnion("t", [
  /** Wasm build of libghostty-vt compiled on the main thread (shared with main-thread key encoding). */
  z.strictObject({ t: z.literal("init"), module: z.instanceof(WebAssembly.Module) }),
  /** Reply to worker's `link` request (`route` identifies the computer served by this transport; see `mount.environmentId`). */
  z.strictObject({ t: z.literal("link"), route, link: recordLinkOfferSchema }),
  z.strictObject({
    t: z.literal("mount"),
    mountId,
    visible: z.boolean(),
    retainScreen: z.boolean().optional(),
    retainFinalScreen: z.boolean().optional(),
    trackOutputCwd: z.boolean().optional(),
    /** Grid the layout predicts for this pane: the first screen buffer is sized to it (ADR-0049 decision 4). */
    sizeHint: z.strictObject({ cols: size, rows: size }).optional(),
    initialGrid: z.strictObject({ cols: size, rows: size }).optional(),
    /** Hidden pane the stage will presize: skip screen captures until Presize or `capture` (SIGO-524 follow-up M1). */
    deferCapture: z.boolean().optional(),
    environmentId: z.string().min(1).max(1024),
    coreId: z.string().min(1).max(1024),
    address: z.string().min(1).max(1024),
  }),
  z.strictObject({ t: z.literal("unmount"), mountId }),
  z.strictObject({ t: z.literal("visibility"), mountId, visible: z.boolean() }),
  /** Pane gained keyboard focus: priority hint for local data-channel / parse workers only; sends no new protocol record to Host daemon (SIGO-323). */
  z.strictObject({ t: z.literal("focus"), mountId }),
  /** Take control + RESIZE (without waiting for receipt); subsequent input queues in worker until epoch confirmation. */
  z.strictObject({ t: z.literal("take"), mountId, takeId: mountId, cols: size, rows: size }),
  z.strictObject({ t: z.literal("resize"), mountId, cols: size, rows: size }),
  /** Presize left this pane at its current grid (already sized, or held elsewhere): capture its screen now. */
  z.strictObject({ t: z.literal("capture"), mountId }),
  /**
   * Cell size in device pixels for kitty image geometry in the local VT (SIGO-304); also sent to Host daemon as a `cell` record so core can answer
   * pixel-size queries while this client holds the terminal (SIGO-353).
   */
  z.strictObject({ t: z.literal("cell"), mountId, width: pixels, height: pixels }),
  /** Click fallback (SIGO-299): reply `redrawn` once the program finishes redrawing at this size (output pauses after PTY reaches this size). */
  z.strictObject({ t: z.literal("redraw"), mountId, cols: size, rows: size }),
  /** Input bytes already encoded on the main thread (keys, paste, IME-committed text). */
  z.strictObject({
    t: z.literal("input"),
    mountId,
    data: bytes,
    trace: mountId.optional(),
    local: z.literal(true).optional(),
    /** When set, input is a guarded paste (SIGO-431): never retries/retakes on stale_epoch and reports its outcome via `guardedInput`. */
    guardedId: mountId.optional(),
    heldEpoch: mountId.optional(),
  }),
  /**
   * Whole image (ADR-0027, SIGO-288): worker splits into image records, ordered in the same queue as input with the sending epoch;
   * `bracketed` is DEC 2004 read on the main thread at this moment.
   */
  z.strictObject({
    t: z.literal("image"),
    mountId,
    pasteId: mountId,
    type: terminalImageTypeSchema,
    bracketed: z.boolean(),
    data: bytes.refine(
      (data) => data.byteLength > 0 && data.byteLength <= MAX_TERMINAL_IMAGE_BYTES,
      "image size",
    ),
  }),
  z.strictObject({
    t: z.literal("fileUpload"),
    mountId,
    pasteId: mountId,
    name: terminalUploadNameSchema,
    epoch: mountId,
    data: bytes.refine((data) => data.byteLength <= MAX_TERMINAL_IMAGE_BYTES),
  }),
  /** Main thread cannot retake after input rejection (pane is hidden): discard inputs waiting to resend and reply `unsent` (SIGO-300). */
  z.strictObject({ t: z.literal("dropUnsent"), mountId }),
  /** Cancel an uncommitted image paste (switched pane, blurred, terminal changed). */
  z.strictObject({ t: z.literal("pasteCancel"), mountId, pasteId: mountId }),
  /** Read `count` lines of local history starting at line `start` (0 is oldest) (SIGO-287). */
  z.strictObject({
    t: z.literal("history"),
    mountId,
    req: request,
    start: count,
    count: z.number().int().min(1).max(1000),
  }),
  /** Search local screen and history (SIGO-287). */
  z.strictObject({
    t: z.literal("search"),
    mountId,
    req: request,
    needle: z.string().min(1).max(4096),
    caseSensitive: z.boolean(),
    limit: z.number().int().min(1).max(LOCAL_SEARCH_LIMIT),
  }),
]);
export type ToChannel = z.infer<typeof toChannelSchema>;

export const fromChannelSchema = z.discriminatedUnion("t", [
  /** Worker needs to open (or reopen) a computer's data channel: main thread replies with a transport for that computer and shell. */
  z.strictObject({ t: z.literal("link"), route }),
  /** Screen for this mount switched to a new SAB (on mount, capacity growth, or parse worker rebuild). */
  z.strictObject({
    t: z.literal("screen"),
    mountId,
    buffer: z.custom<SharedArrayBuffer>((value) => value instanceof SharedArrayBuffer),
  }),
  /**
   * Pixels of a kitty image placed on this mount's screen (SIGO-304, transferred): straight-alpha RGBA. `frame` is the screen SAB
   * frame that first referenced it; the renderer prunes by it.
   */
  z
    .strictObject({
      t: z.literal("kittyImage"),
      mountId,
      image: count,
      generation: count,
      frame: count,
      width: size,
      height: size,
      imageWidth: count,
      imageHeight: count,
      rgba: z.custom<Uint8Array<ArrayBuffer>>(
        (value) => value instanceof Uint8Array && value.buffer instanceof ArrayBuffer,
      ),
    })
    .refine((value) => value.rgba.byteLength === value.width * value.height * 4, "image size"),
  /** PTY size reported by core (header cols/rows). */
  z.strictObject({ t: z.literal("size"), mountId, cols: size, rows: size }),
  /**
   * Grid for local display (engine and view) (SIGO-291): set local-first when sending take or resize, ignoring intermediate sizes until PTY catches up;
   * follows PTY when held by another client or take is rejected.
   */
  z.strictObject({ t: z.literal("grid"), mountId, cols: size, rows: size }),
  z.strictObject({
    t: z.literal("control"),
    mountId,
    epoch: z.number().int().min(0),
    takeId: z.number().int().min(0),
    take: z.enum(TAKE_RESULTS),
    owner: z.enum(CONTROL_OWNERS),
    holder: controlHolderSchema.optional(),
    viewers: z.array(controlHolderSchema),
  }),
  /**
   * Input rejected by Host daemon for stale epoch or not held (SIGO-300): worker keeps them and asks main thread to retake per ADR-0016,
   * resending in original order once receipt arrives; reply `dropUnsent` if unable to retake.
   */
  z.strictObject({ t: z.literal("retake"), mountId }),
  /** Input could not be sent (take rejected, rejected again after resend, unwritable). */
  z.strictObject({ t: z.literal("recovering"), mountId }),
  z.strictObject({
    t: z.literal("reconnectInput"),
    mountId,
    reason: z.enum(["capacity", "expired", "changed"]),
  }),
  z.strictObject({ t: z.literal("unsent"), mountId, bytes: z.number().int().min(0) }),
  /** Input sent but receipt lost (in flight at unmount, or Host daemon reported lost receipt): outcome unknown, do not replay (SIGO-260). */
  z.strictObject({ t: z.literal("unknown"), mountId, bytes: z.number().int().min(0) }),
  /** Guarded paste receipt outcome (SIGO-431): never retried on stale_epoch/not_held so concurrent takeovers abort cleanly. */
  z.strictObject({
    t: z.literal("guardedInput"),
    mountId,
    guardedId: mountId,
    result: z.enum(["accepted", "aborted", "unknown"]),
  }),
  z.strictObject({ t: z.literal("traceSent"), mountId, trace: mountId, at: z.number() }),
  z.strictObject({
    t: z.literal("traceReceipt"),
    mountId,
    trace: mountId,
    at: z.number().optional(),
  }),
  z.strictObject({ t: z.literal("traceDropped"), mountId, trace: mountId }),
  z.strictObject({ t: z.literal("traceEcho"), mountId, trace: mountId, at: z.number() }),
  z.strictObject({
    t: z.literal("tracedFrame"),
    mountId,
    frame: count,
    traces: z.array(mountId).readonly(),
  }),
  z.strictObject({ t: z.literal("unmounted"), mountId, reason: z.enum(UNMOUNT_REASONS) }),
  z.strictObject({ t: z.literal("clipboard"), mountId, text: z.string() }),
  /** Image paste result (Host daemon paste record; queued rejections are replied directly by worker as rejected). */
  z.strictObject({
    t: z.literal("paste"),
    mountId,
    pasteId: mountId,
    /** `unknown`: chunks already sent without result before mount ended (SIGO-260), only between worker and main thread. */
    result: z.enum([...PASTE_RESULTS, "unknown"]),
  }),
  z.strictObject({
    t: z.literal("fileUploaded"),
    mountId,
    pasteId: mountId,
    status: z.discriminatedUnion("result", [
      z.strictObject({ result: z.literal("progress"), received: count }),
      z.strictObject({
        result: z.literal("done"),
        path: z.string().max(MAX_TERMINAL_UPLOAD_PATH_BYTES),
      }),
      z.strictObject({ result: z.enum(["rejected", "failed", "unsupported"]) }),
    ]),
  }),
  /** Local history read result (packed in the same format as screen SAB). */
  z.strictObject({
    t: z.literal("history"),
    req: request,
    ...stamp,
    start: count,
    rows: count,
    cols: count,
    cells: words,
    extras: words,
  }),
  /** Local search result: full-screen coordinates (y counted from oldest history line), newest to oldest. */
  z.strictObject({
    t: z.literal("search"),
    req: request,
    ...stamp,
    total: count,
    matches: z.array(z.strictObject({ start: point, end: point })).max(LOCAL_SEARCH_LIMIT),
  }),
  /** History or search request failed (mount unmounted, parse worker rebuilt, etc.). */
  z.strictObject({ t: z.literal("failed"), req: request }),
  /**
   * Full first screen is in SAB (SIGO-293): core's replay screen after mount has arrived (output paused briefly or hit cap on flood) and been published;
   * reports again after redraw completes when PTY size changes (e.g. program redraws after takeover). Unmounted remote terminal switches wait for this before switching on that frame.
   */
  z.strictObject({ t: z.literal("ready"), mountId }),
  /** Program finished redrawing to the size requested by `redraw`, and it has been published to SAB (SIGO-299). */
  z.strictObject({ t: z.literal("redrawn"), mountId }),
  /** Whether the program redraws on SIGWINCH (learned from whether output follows PTY size changes; emitted only when conclusion changes, SIGO-296). */
  z.strictObject({ t: z.literal("winch"), mountId, redraws: z.boolean() }),
  /** Whole channel for a computer ended (revoked, Host daemon stopped, disconnected): mounts on this transport end with it. */
  z.strictObject({
    t: z.literal("end"),
    route,
    reason: z.union([z.enum(CHANNEL_END_REASONS), z.literal("closed")]),
  }),
]);
export type FromChannel = z.infer<typeof fromChannelSchema>;
