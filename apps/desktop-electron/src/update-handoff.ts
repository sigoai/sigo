import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { releaseUrlSchema, semverSchema } from "./update-manifest.ts";
import type { DownloadedDesktopUpdate } from "./updates.ts";

export const MAX_UPDATE_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_FRAME_AGE_MS = 10 * 60 * 1000;
const MAX_HANDOFF_BYTES = Math.ceil((MAX_UPDATE_FRAME_BYTES * 4) / 3) + 8192;

export const updateTabSchema = z
  .string()
  .min(1)
  .max(512)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const windowSchema = z.strictObject({
  url: z.string().max(4096),
  tab: updateTabSchema.optional(),
  bounds: z.object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  maximized: z.boolean(),
  fullScreen: z.boolean(),
  frame: z
    .base64()
    .max(Math.ceil(MAX_UPDATE_FRAME_BYTES / 3) * 4)
    .optional(),
});
const handoffSchema = z.strictObject({
  version: semverSchema,
  releaseNotesUrl: releaseUrlSchema.optional(),
  capturedAt: z.number().int().nonnegative(),
  window: windowSchema.optional(),
});

export type UpdateWindow = z.infer<typeof windowSchema>;
type Handoff = z.infer<typeof handoffSchema>;

/** Frame pixels and the completion receipt are private to this Desktop profile. */
export class DesktopUpdateHandoff {
  readonly #file: string;
  readonly #temporary: string;
  #window: { readonly state: UpdateWindow; readonly capturedAt: number } | undefined;
  #completed: DownloadedDesktopUpdate | undefined;
  #pending: Handoff | undefined;

  constructor(userData: string, version: string, isWorkbench: (url: string) => boolean) {
    this.#file = join(userData, "update-handoff.json");
    this.#temporary = this.#file + ".tmp";
    this.#remove(this.#temporary);
    const stored = this.#read();
    if (!stored || stored.version !== version) {
      this.#remove();
      return;
    }
    const { window, ...receipt } = stored;
    // Remove the frame from disk before exposing it. Keep the receipt if launched without a window.
    if (window) {
      try {
        this.#write(receipt);
      } catch {
        this.#remove();
        return;
      }
    }
    this.#completed = {
      version: receipt.version,
      ...(receipt.releaseNotesUrl && { releaseNotesUrl: receipt.releaseNotesUrl }),
    };
    if (window && isWorkbench(window.url))
      this.#window = { state: window, capturedAt: stored.capturedAt };
  }

  takeWindow(): UpdateWindow | undefined {
    const window = this.#window;
    this.#window = undefined;
    if (!window) return;
    const { frame, ...state } = window.state;
    return frame && Date.now() - window.capturedAt < MAX_FRAME_AGE_MS ? { ...state, frame } : state;
  }

  takeCompletion(): DownloadedDesktopUpdate | undefined {
    const completed = this.#completed;
    if (!completed) return;
    if (!this.#pending && !this.#remove()) return;
    this.#completed = undefined;
    return completed;
  }

  prepare(update: DownloadedDesktopUpdate, window: UpdateWindow | undefined): () => void {
    const record = handoffSchema.parse({
      ...update,
      capturedAt: Date.now(),
      ...(window && { window }),
    });
    this.#write(record);
    this.#pending = record;
    return () => {
      if (this.#pending !== record) return;
      this.#pending = undefined;
      try {
        if (this.#completed) this.#write({ ...this.#completed, capturedAt: Date.now() });
        else this.#remove();
      } catch {
        this.#remove();
      }
    };
  }

  #read(): Handoff | undefined {
    try {
      const info = lstatSync(this.#file);
      if (!info.isFile() || info.size > MAX_HANDOFF_BYTES) return;
      if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0)) return;
      return handoffSchema.parse(JSON.parse(readFileSync(this.#file, "utf8")));
    } catch {
      return;
    }
  }

  #write(record: Handoff) {
    try {
      mkdirSync(dirname(this.#file), { recursive: true });
      writeFileSync(this.#temporary, JSON.stringify(record), { flag: "wx", mode: 0o600 });
      renameSync(this.#temporary, this.#file);
    } finally {
      this.#remove(this.#temporary);
    }
  }

  #remove(path = this.#file) {
    try {
      rmSync(path, { force: true });
      return true;
    } catch {
      return false;
    }
  }
}
