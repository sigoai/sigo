// Messages between the main thread and parser worker (structured clone via postMessage). Both sides narrow with Zod schemas before use.
// Types are hand-written (required by isolatedDeclarations); schemas are annotated with z.ZodType<T> so the compiler verifies parity.
import { z } from "zod";

import type { StampedHistory, StampedSearch } from "./vt.ts";

export type ToWorker =
  | { readonly t: "init"; readonly module: WebAssembly.Module; readonly memoryLimitBytes: number }
  | {
      readonly t: "mount";
      readonly id: string;
      readonly cols: number;
      readonly rows: number;
      readonly scrollback: number;
      readonly scrollbackBytes?: number | undefined;
      readonly trackOutputCwd?: boolean | undefined;
      /** Layout-predicted grid (ADR-0049): sizes the first screen SAB compactly instead of padding the mount grid. */
      readonly hint?: { readonly cols: number; readonly rows: number } | undefined;
      /** Hidden pane not yet at its grid: no capture until the first resize or `capture` (see `MountOptions.deferCapture`). */
      readonly deferCapture?: boolean | undefined;
    }
  | { readonly t: "unmount"; readonly id: string }
  | { readonly t: "capture"; readonly id: string }
  | {
      readonly t: "write";
      readonly id: string;
      readonly bytes: Uint8Array;
      /** Optional diagnostics: trace IDs at the end of their output records (byte offsets from the start of this write). */
      readonly traces?: readonly OutputTrace[] | undefined;
    }
  | { readonly t: "resize"; readonly id: string; readonly cols: number; readonly rows: number }
  /** Cell size in device pixels (0 = unknown) for kitty placement geometry (SIGO-304). */
  | { readonly t: "cell"; readonly id: string; readonly width: number; readonly height: number }
  | {
      readonly t: "scrollback";
      readonly id: string;
      readonly lines: number;
      readonly maxBytes?: number | undefined;
    }
  | {
      readonly t: "history";
      readonly id: string;
      readonly req: number;
      readonly start: number;
      readonly count: number;
    }
  | {
      readonly t: "search";
      readonly id: string;
      readonly req: number;
      readonly needle: string;
      readonly caseSensitive: boolean;
      readonly limit: number;
    }
  | { readonly t: "flush"; readonly req: number }
  | { readonly t: "stats"; readonly req: number }
  | { readonly t: "priority"; readonly id: string | null };

export type ClipboardTarget = "standard" | "selection" | "primary";

/**
 * Pixels of a kitty image referenced by a published placement (SIGO-304), sent once per image generation while it stays placed.
 * `frame` is the SAB frame that first referenced it: a reader may drop cached pixels that its snapshot no longer references only
 * once that snapshot's frame is at least `frame`.
 */
export interface KittyImagePixels {
  readonly image: number;
  readonly generation: number;
  readonly frame: number;
  readonly width: number;
  readonly height: number;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly rgba: Uint8Array<ArrayBuffer>;
}

export interface OutputTrace {
  readonly id: number;
  readonly end: number;
}

export type FromWorker =
  | { readonly t: "ready" }
  | {
      readonly t: "tracedFrame";
      readonly id: string;
      readonly frame: number;
      readonly traces: readonly number[];
    }
  | { readonly t: "screen"; readonly id: string; readonly buffer: SharedArrayBuffer }
  | { readonly t: "bell"; readonly id: string }
  | ({ readonly t: "image"; readonly id: string } & KittyImagePixels)
  | { readonly t: "title"; readonly id: string; readonly title: string }
  | {
      readonly t: "clipboard";
      readonly id: string;
      readonly target: ClipboardTarget;
      readonly text: string;
    }
  /** The VT answered a program query (SIGO-353, kitty graphics only); posted right after the write that produced it. */
  | { readonly t: "answer"; readonly id: string; readonly data: Uint8Array<ArrayBuffer> }
  | { readonly t: "reply"; readonly req: number; readonly value: unknown }
  | { readonly t: "failed"; readonly req: number; readonly reason: string }
  /** Wasm memory exceeded the limit: worker stops processing and waits for main-thread recreation. */
  | { readonly t: "overflow"; readonly memoryBytes: number }
  | { readonly t: "crash"; readonly reason: string };

export interface WorkerStats {
  readonly memoryBytes: number;
  readonly terminals: number;
}

const id = z.string().min(1).max(256);
const size = z.number().int().min(1).max(0xffff);
const request = z.number().int().nonnegative();
const count = z.number().int().nonnegative();
const u32 = z.number().int().min(0).max(0xffff_ffff);
const pixels = z.number().int().min(0).max(0xffff);

const toWorkerSchema: z.ZodType<ToWorker> = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("init"),
    module: z.instanceof(WebAssembly.Module),
    memoryLimitBytes: z.number().positive(),
  }),
  z.object({
    t: z.literal("mount"),
    id,
    cols: size,
    rows: size,
    scrollback: count,
    scrollbackBytes: u32.optional(),
    trackOutputCwd: z.boolean().optional(),
    hint: z.object({ cols: size, rows: size }).optional(),
    deferCapture: z.boolean().optional(),
  }),
  z.object({ t: z.literal("unmount"), id }),
  z.object({ t: z.literal("capture"), id }),
  z
    .object({
      t: z.literal("write"),
      id,
      bytes: z.instanceof(Uint8Array),
      traces: z.array(z.object({ id: request, end: z.number().int().positive() })).optional(),
    })
    .refine((write) => write.traces?.every(({ end }) => end <= write.bytes.length) ?? true),
  z.object({ t: z.literal("resize"), id, cols: size, rows: size }),
  z.object({ t: z.literal("cell"), id, width: pixels, height: pixels }),
  z.object({ t: z.literal("scrollback"), id, lines: count, maxBytes: u32.optional() }),
  z.object({ t: z.literal("history"), id, req: request, start: count, count }),
  z.object({
    t: z.literal("search"),
    id,
    req: request,
    needle: z.string().max(4096),
    caseSensitive: z.boolean(),
    limit: count,
  }),
  z.object({ t: z.literal("flush"), req: request }),
  z.object({ t: z.literal("stats"), req: request }),
  z.object({ t: z.literal("priority"), id: id.nullable() }),
]);

const fromWorkerSchema: z.ZodType<FromWorker> = z.discriminatedUnion("t", [
  z.object({ t: z.literal("ready") }),
  z.object({ t: z.literal("tracedFrame"), id, frame: count, traces: z.array(request) }),
  z.object({ t: z.literal("screen"), id, buffer: z.instanceof(SharedArrayBuffer) }),
  z.object({ t: z.literal("bell"), id }),
  z
    .object({
      t: z.literal("image"),
      id,
      image: u32,
      generation: u32,
      frame: count,
      width: size,
      height: size,
      imageWidth: u32,
      imageHeight: u32,
      rgba: z.custom<Uint8Array<ArrayBuffer>>(
        (value) => value instanceof Uint8Array && value.buffer instanceof ArrayBuffer,
      ),
    })
    .refine((value) => value.rgba.byteLength === value.width * value.height * 4, "image size"),
  z.object({ t: z.literal("title"), id, title: z.string() }),
  z.object({
    t: z.literal("clipboard"),
    id,
    target: z.enum(["standard", "selection", "primary"]),
    text: z.string(),
  }),
  z.object({
    t: z.literal("answer"),
    id,
    data: z.custom<Uint8Array<ArrayBuffer>>(
      (value) => value instanceof Uint8Array && value.buffer instanceof ArrayBuffer,
    ),
  }),
  z.object({ t: z.literal("reply"), req: request, value: z.unknown() }),
  z.object({ t: z.literal("failed"), req: request, reason: z.string() }),
  z.object({ t: z.literal("overflow"), memoryBytes: z.number() }),
  z.object({ t: z.literal("crash"), reason: z.string() }),
]);

const point = z.object({ x: z.number().int(), y: z.number().int() });

const stamp = {
  frame: z.number().int().nonnegative(),
  scrollback: z.number().int().nonnegative(),
  held: z.boolean(),
};

const historySchema: z.ZodType<StampedHistory> = z.object({
  ...stamp,
  start: z.number().int(),
  rows: z.number().int(),
  cols: z.number().int(),
  cells: z.instanceof(Uint32Array),
  extras: z.instanceof(Uint32Array),
});

const searchResultSchema: z.ZodType<StampedSearch> = z.object({
  ...stamp,
  total: z.number().int(),
  matches: z.array(z.object({ start: point, end: point })),
});

const statsSchema: z.ZodType<WorkerStats> = z.object({ memoryBytes: z.number(), terminals: count });

export function parseToWorker(raw: unknown): ToWorker | undefined {
  const parsed = toWorkerSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function parseFromWorker(raw: unknown): FromWorker | undefined {
  const parsed = fromWorkerSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function parseHistory(raw: unknown): StampedHistory {
  return historySchema.parse(raw);
}

export function parseSearchResult(raw: unknown): StampedSearch {
  return searchResultSchema.parse(raw);
}

export function parseStats(raw: unknown): WorkerStats {
  return statsSchema.parse(raw);
}
